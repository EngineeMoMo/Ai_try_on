package io.github.engineemomo.yixu;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * A newer version of this app: looked for, fetched and checked here. The phone's own installer then puts it in the place of this one,
 * and asks the person first. The page starts every step and shows how it stands (apps/mobile/src/platform/appUpdate.ts).
 *
 * The package lies on a branch of the project on GitHub, with a small file beside it that says which version it is
 * (tools/android/publish-apk.py puts both there). Both are asked for at api.github.com, and when that does not give them, at
 * codeload.github.com. The files of GitHub's page for releases come from another name, which the name servers of some networks do not
 * give out, and there these two still work.
 *
 * What is asked tells GitHub nothing about the phone or the person. And nothing here trusts the answer: a package goes to the installer
 * only when it has the name and the signature of this app and is newer. Whoever could change what lies on GitHub could still not sign it,
 * and Android itself does not put a package with another signature in the place of this one.
 */
final class Update {
    static final String PROJECT = "https://api.github.com/repos/EngineeMoMo/Ai_try_on";
    static final String NEWEST = "/contents/latest.json?ref=android-package", CONTENT = "/git/blobs/";
    /**
     * The same branch as one archive. api.github.com answers sixty questions an hour for each address on the internet, and the phones of a
     * whole town may go out through one. Here nothing is counted. But an archive only comes as a whole and through one connection, so this is the second way.
     */
    static final String ARCHIVE = "https://codeload.github.com/EngineeMoMo/Ai_try_on/zip/refs/heads/android-package";
    private static final String ABOUT = "latest.json";
    /** GitHub gives a file as it is when it is asked with this. */
    private static final String RAW = "application/vnd.github.raw+json";
    /** What is said about a package is a few lines, and a package a few megabytes. */
    private static final int LONGEST = 100_000;
    private static final long MOST = 200L * 1024 * 1024;
    /** A package comes in pieces, several at a time: where one connection is slow, four are four times as fast, and one that breaks costs little. */
    private static final int PIECE = 512 * 1024, AT_ONCE = 4, ATTEMPTS = 4, PATIENCE = 20_000;

    /** What is known about a package on GitHub. */
    private static final class Offer {
        final String name, version, blob, sha256, certificate;
        final int code, android;
        final long size;
        final JSONArray notes;

        Offer(JSONObject from) throws JSONException {
            name = text(from, "package", "[a-z0-9_.]{3,150}");
            version = text(from, "version", "\\d{1,4}(\\.\\d{1,4}){1,3}");
            blob = text(from, "blob", "[0-9a-f]{40,64}");
            sha256 = text(from, "sha256", "[0-9a-f]{64}");
            certificate = text(from, "certificate", "[0-9a-f]{64}");
            code = from.getInt("code");
            android = from.getInt("android");
            size = from.getLong("size");
            if (code < 1 || size < 1 || size > MOST) throw new JSONException("out of range");
            notes = new JSONArray();
            JSONArray given = from.optJSONArray("notes");
            for (int at = 0; given != null && at < given.length() && at < 20; at++) notes.put(given.getString(at));
        }
        private static String text(JSONObject from, String key, String form) throws JSONException {
            String value = from.getString(key);
            if (!value.matches(form)) throw new JSONException(key);
            return value;
        }
    }

    /** A package on its way. It stays when a connection breaks: the next try goes on where this one stopped. */
    private static final class Coming {
        final Offer offer;
        final String ticket;
        final File file;
        final int[] got;
        final AtomicLong loaded = new AtomicLong();
        /** The connections it comes through right now, and the word for them to end. */
        final Set<HttpURLConnection> open = ConcurrentHashMap.newKeySet();
        volatile boolean over;
        Coming(Offer offer, String ticket, File file) { this.offer = offer; this.ticket = ticket; this.file = file; got = new int[(int) ((offer.size + PIECE - 1) / PIECE)]; }
    }

    /** GitHub answered, but not with what it was asked for. */
    private static final class Refused extends IOException {
        final int status;
        Refused(int status) { super("status " + status); this.status = status; }
    }
    /** Why there is no update, in one word for the page, which has the sentences. */
    private static final class Trouble extends Exception {
        final String why;
        Trouble(String why) { super(why); this.why = why; }
    }
    private interface Step { String take() throws Exception; }

    private static Update one;
    /** There is one for the whole app, so that a window that Android builds anew finds the package that was fetched. */
    static synchronized Update of(Context context) { if (one == null) one = new Update(context.getApplicationContext()); return one; }

    private final Context app;
    private final String project, archive;
    /** "" at the start, then looking, current, found, loading, ready or failed; with failed goes the reason. */
    private String at = "", why = "";
    private Offer offer;
    private Coming coming;

    private Update(Context app) {
        this.app = app;
        String[] places = places(app);
        project = places[0];
        archive = places[1];
    }

    /** Where packages come from. A package built for testing, and only such a one, asks a stand-in when a file among the app's own names one: a line for each of the two. */
    private static String[] places(Context app) {
        String[] real = { PROJECT, ARCHIVE };
        if ((app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) return real;
        try (BufferedReader named = new BufferedReader(new FileReader(new File(app.getFilesDir(), "update-from.txt")))) {
            String[] played = { named.readLine(), named.readLine() };
            return played[0] == null || played[1] == null ? real : played;
        } catch (IOException none) { return real; }
    }

    /** This app as it is installed. */
    private PackageInfo own() throws PackageManager.NameNotFoundException { return app.getPackageManager().getPackageInfo(app.getPackageName(), SIGNED); }
    /** Android 10 tells the signature of a file only when it is asked in the older way as well. */
    @SuppressWarnings("deprecation")
    private static final int SIGNED = PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES;

    String version() { try { return own().versionName; } catch (PackageManager.NameNotFoundException never) { return ""; } }

    /** How it stands, for the page. */
    synchronized String state() {
        try {
            JSONObject state = new JSONObject().put("at", at);
            if (!why.isEmpty()) state.put("why", why);
            if (offer != null) state.put("version", offer.version).put("size", offer.size).put("notes", offer.notes).put("loaded", coming == null ? 0 : coming.loaded.get());
            return state.toString();
        } catch (JSONException never) { return "{}"; }
    }

    /** One step at a time, on a thread of its own. It says where it ended; what goes wrong is kept for the page. */
    private synchronized void start(String during, Step step) {
        if (at.equals("looking") || at.equals("loading")) return;
        at = during;
        why = "";
        Thread thread = new Thread(() -> {
            String end = "failed", reason = "";
            try { end = step.take(); }
            catch (Trouble trouble) { reason = trouble.why; }
            catch (Refused refused) { reason = refused.status == 404 ? "none" : refused.status == 403 || refused.status == 429 ? "busy" : "network"; }
            catch (IOException broken) { reason = "network"; }
            catch (Exception other) { reason = "wrong"; }
            synchronized (this) { at = end; why = reason; }
        }, "update");
        thread.setDaemon(true);
        thread.start();
    }

    /** Asks which version is the newest. */
    void look() { start("looking", this::findOut); }

    /** What latest.json says, from the first of the two that gives it. */
    private byte[] newest() throws IOException {
        try {
            HttpURLConnection connection = ask(project + NEWEST, null);
            try (InputStream answer = connection.getInputStream()) { return all(answer); } finally { connection.disconnect(); }
        } catch (IOException failed) {
            if (gone(failed)) throw failed;
            // It stands in front of the package, so little more than itself is fetched.
            try (ZipInputStream from = archive(ABOUT)) { return all(from); } catch (IOException neither) { throw failed; }
        }
    }
    /** GitHub says that there is no such thing. The other way leads to the same place. */
    private static boolean gone(IOException failed) { return failed instanceof Refused && ((Refused) failed).status == 404; }

    private String findOut() throws Exception {
        Offer found = new Offer(new JSONObject(new String(newest(), StandardCharsets.UTF_8)));
        PackageInfo own = own();
        // A package that somebody built for themselves has another signature or another name, and none of these ever goes in its place.
        if (!found.name.equals(own.packageName) || !signers(own).contains(found.certificate)) throw new Trouble("foreign");
        boolean newer = found.code > own.getLongVersionCode(), fits = found.android <= Build.VERSION.SDK_INT;
        // One that this phone cannot take is not offered: there is nothing that the person could do with it.
        synchronized (this) { offer = newer && fits ? found : null; }
        if (newer && !fits) throw new Trouble("old");
        return newer ? "found" : "current";
    }

    /** Fetches the version that was found. */
    synchronized void load() { if (offer != null) start("loading", this::bring); }

    private String bring() throws Exception {
        Offer wanted = offer;
        Coming now = coming;
        if (now == null || !now.offer.blob.equals(wanted.blob) || !now.file.isFile()) {
            if (now != null) now.file.delete();
            String ticket = Files.name();
            now = new Coming(wanted, ticket, Files.outFile(app, ticket));
            synchronized (this) { coming = now; }
        }
        // The installer makes a copy of its own, and the app that comes out of it needs room as well.
        if (app.getCacheDir().getUsableSpace() < 4 * wanted.size) throw new Trouble("full");
        try { pieces(now); } catch (IOException failed) {
            if (gone(failed)) throw failed;
            try { whole(now); } catch (IOException neither) { throw failed; }
        }
        check(now);
        return "ready";
    }

    /** All the pieces that are not there yet. The first that cannot be had ends it for all. */
    private void pieces(Coming now) throws Exception {
        ExecutorService hands = Executors.newFixedThreadPool(AT_ONCE);
        now.over = false;
        try {
            List<Future<Void>> work = new ArrayList<>();
            for (int at = 0; at < now.got.length; at++) { int piece = at; work.add(hands.submit(() -> { piece(now, piece); return null; })); }
            for (Future<Void> one : work) one.get();
        } catch (ExecutionException failed) {
            throw failed.getCause() instanceof Exception ? (Exception) failed.getCause() : failed;
        } finally {
            // The others are stopped, and waited for: the next try must not meet them at the same piece.
            now.over = true;
            hands.shutdownNow();
            for (HttpURLConnection one : now.open) one.disconnect();
            hands.awaitTermination(2 * PATIENCE, TimeUnit.MILLISECONDS);
        }
    }

    private void piece(Coming now, int at) throws IOException {
        long from = (long) at * PIECE;
        int size = (int) Math.min(PIECE, now.offer.size - from);
        for (int attempt = 1; now.got[at] < size; attempt++) {
            int before = now.got[at];
            try { part(now, at, from, size); } catch (Refused no) { throw no; } catch (IOException broken) {
                if (now.got[at] > before) attempt = 1;
                if (now.over || attempt >= ATTEMPTS) throw broken;
                SystemClock.sleep(1000L * attempt);
            }
        }
    }

    /** As much of a piece as one connection brings. */
    private void part(Coming now, int at, long from, int size) throws IOException {
        if (now.over) throw new IOException("over");
        long next = from + now.got[at];
        HttpURLConnection connection = ask(project + CONTENT + now.offer.blob, "bytes=" + next + "-" + (from + size - 1));
        now.open.add(connection);
        try (InputStream answer = connection.getInputStream(); RandomAccessFile file = new RandomAccessFile(now.file, "rw")) {
            // An answer that heeds no range begins at the beginning.
            if (connection.getResponseCode() == 200) for (long skipped = 0; skipped < next; ) { long more = answer.skip(next - skipped); if (more <= 0) throw new EOFException(); skipped += more; }
            file.seek(next);
            byte[] buffer = new byte[16 * 1024];
            while (now.got[at] < size) {
                int read = answer.read(buffer, 0, Math.min(buffer.length, size - now.got[at]));
                if (read < 0 || now.over) throw new EOFException();
                file.write(buffer, 0, read);
                now.got[at] += read;
                now.loaded.addAndGet(read);
            }
        } finally { now.open.remove(connection); connection.disconnect(); }
    }

    /** The package out of the archive. It is tried again as long as each time brings something that was not there before. */
    private void whole(Coming now) throws IOException {
        for (int attempt = 1; ; attempt++) {
            long before = now.loaded.get();
            try { through(now); return; } catch (IOException broken) { if (now.loaded.get() == before || attempt >= ATTEMPTS) throw broken; }
        }
    }

    /** Once through the package from its beginning. What is there already comes once more and is passed over. */
    private void through(Coming now) throws IOException {
        try (ZipInputStream from = archive("yixu-" + now.offer.version + ".apk"); RandomAccessFile file = new RandomAccessFile(now.file, "rw")) {
            byte[] buffer = new byte[16 * 1024];
            for (long next = 0; next < now.offer.size; ) {
                int at = (int) (next / PIECE), into = (int) (next % PIECE);
                int read = from.read(buffer, 0, (int) Math.min(Math.min(buffer.length, PIECE - into), now.offer.size - next));
                if (read < 0) throw new EOFException();
                int known = Math.min(read, now.got[at] - into);
                if (known < read) {
                    file.seek(next + known);
                    file.write(buffer, known, read - known);
                    now.got[at] += read - known;
                    now.loaded.addAndGet(read - known);
                }
                next += read;
            }
        }
    }

    /** The archive, read up to the beginning of one of its files. They stand in it in the order of their names, all in one folder. */
    private ZipInputStream archive(String name) throws IOException {
        HttpURLConnection connection = ask(archive, null);
        ZipInputStream files = new ZipInputStream(connection.getInputStream()) {
            // What is not wanted is not waited for.
            @Override public void close() { connection.disconnect(); try { super.close(); } catch (IOException ended) { /* as it was meant to */ } }
        };
        boolean there = false;
        try { for (ZipEntry file; !there && (file = files.getNextEntry()) != null; ) there = file.getName().endsWith("/" + name); } finally { if (!there) files.close(); }
        if (!there) throw new EOFException(name);
        return files;
    }

    /** Whether what came is what was announced: every byte, and a newer version of this app with the signature of this app. What is not is thrown away. */
    private void check(Coming now) throws Exception {
        PackageInfo own = own(), inside = null;
        if (now.file.length() == now.offer.size && sha256(now.file).equals(now.offer.sha256)) inside = app.getPackageManager().getPackageArchiveInfo(now.file.getPath(), SIGNED);
        if (inside != null && own.packageName.equals(inside.packageName) && inside.getLongVersionCode() == now.offer.code && now.offer.code > own.getLongVersionCode()
            && !signers(own).isEmpty() && signers(own).equals(signers(inside))) return;
        now.file.delete();
        synchronized (this) { coming = null; }
        throw new Trouble("wrong");
    }

    /** Opens the phone's installer with the package. False when it is not there (any more). */
    synchronized boolean install(MainActivity window) {
        if (!at.equals("ready")) return false;
        if (coming == null || !coming.file.isFile()) { at = "found"; coming = null; return false; }
        Uri address = Files.outAddress(app, coming.ticket, app.getString(R.string.app_name) + "-" + coming.offer.version + ".apk");
        window.runOnUiThread(() -> window.install(address));
        return true;
    }

    /** One question to GitHub. A project that was given another name answers with a new address at the same host; no other host is asked. */
    private HttpURLConnection ask(String what, String range) throws IOException {
        URL address = new URL(what);
        String host = address.getHost();
        for (int step = 0; step < 4; step++) {
            if (!"https".equals(address.getProtocol()) || !host.equals(address.getHost())) throw new IOException("led to another place");
            HttpURLConnection connection = (HttpURLConnection) address.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(PATIENCE);
            connection.setReadTimeout(PATIENCE);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", RAW);
            // GitHub wants a name. The one Android gives by itself would say which phone this is.
            connection.setRequestProperty("User-Agent", "Yixu");
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (range != null) connection.setRequestProperty("Range", range);
            int status = connection.getResponseCode();
            if (status == 200 || range != null && status == 206) return connection;
            String onward = connection.getHeaderField("Location");
            connection.disconnect();
            if (onward == null || status < 301 || status > 308) throw new Refused(status);
            address = new URL(address, onward);
        }
        throw new IOException("led in a circle");
    }

    private static byte[] all(InputStream from) throws IOException {
        ByteArrayOutputStream kept = new ByteArrayOutputStream();
        byte[] buffer = new byte[8 * 1024];
        for (int read; (read = from.read(buffer)) > 0; ) { kept.write(buffer, 0, read); if (kept.size() > LONGEST) throw new IOException("too long"); }
        return kept.toByteArray();
    }

    /** The certificates a package is signed with, by their SHA-256. */
    @SuppressWarnings("deprecation")
    private static Set<String> signers(PackageInfo of) throws NoSuchAlgorithmException {
        Signature[] signed = of.signingInfo != null ? of.signingInfo.getApkContentsSigners() : of.signatures;
        Set<String> found = new HashSet<>();
        if (signed != null) for (Signature by : signed) found.add(hex(MessageDigest.getInstance("SHA-256").digest(by.toByteArray())));
        return found;
    }
    private static String sha256(File file) throws IOException, NoSuchAlgorithmException {
        MessageDigest sum = MessageDigest.getInstance("SHA-256");
        try (InputStream from = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = from.read(buffer)) > 0; ) sum.update(buffer, 0, read);
        }
        return hex(sum.digest());
    }
    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte one : bytes) text.append(String.format(Locale.ROOT, "%02x", one));
        return text.toString();
    }
}
