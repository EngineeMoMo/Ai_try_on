package io.github.engineemomo.yixu;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PersistableBundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * What the page asks of the app, as the object YixuShell on the page (apps/mobile/src/platform/shell.ts is the other side). A browser
 * keeps a file that a page made and opens the system's share sheet for it; a bare web view does neither, so the page hands the
 * file over here, piece by piece as text, and says what is to be done with it. A text for the clipboard goes the same way.
 *
 * The only page that can ever call this is the one in the package: pages of other origins are not shown in the window, and the
 * rules of the page (Assets.CSP) let it run no script but its own. Even so nothing here trusts what it is told: the name of a file
 * is cleaned, a file can only go to the photos or the downloads of the phone or into the share sheet, and its size has a limit; and
 * a newer version of the app comes from where Update gets it, the page has no say in that.
 *
 * Every method is called on a background thread of the web view, one call at a time.
 */
final class Bridge {
    /** A text for the clipboard is a line or two. */
    private static final int LONGEST_TEXT = 10_000;
    /** No file may be larger than this. A backup with a few thousand photos is far below it. */
    private static final long MOST = 8L * 1024 * 1024 * 1024;
    /** A page that is loaded anew forgets the files it was handing over. So many of them may wait here; the oldest goes first. */
    private static final int WAITING = 8;

    private static final class Coming {
        final String title;
        final File file;
        final OutputStream content;
        long size;
        Coming(String title, File file, OutputStream content) { this.title = title; this.file = file; this.content = content; }
    }

    private final MainActivity window;
    private final Update update;
    private final Map<String, Coming> coming = new LinkedHashMap<>();

    Bridge(MainActivity window) { this.window = window; update = Update.of(window); }

    /** A name as a file may have it everywhere: no folders, nothing a file system refuses, not too long, the ending kept. */
    static String clean(String title) {
        if (title == null) return "";
        StringBuilder kept = new StringBuilder();
        for (int at = 0; at < title.length(); ) {
            int sign = title.codePointAt(at);
            at += Character.charCount(sign);
            if (sign >= 0x20 && sign != 0x7f && "/\\:*?\"<>|".indexOf(sign) < 0) kept.appendCodePoint(sign);
        }
        String text = kept.toString().trim();
        while (text.startsWith(".")) text = text.substring(1);
        int dot = text.lastIndexOf('.');
        String ending = dot > 0 && text.length() - dot <= 12 ? text.substring(dot) : "", stem = text.substring(0, text.length() - ending.length());
        if (stem.codePointCount(0, stem.length()) > 100) stem = stem.substring(0, stem.offsetByCodePoints(0, 100));
        return stem.isEmpty() ? "" : stem + ending;
    }

    /** Starts a file. Gives back the ticket under which its pieces are handed over, or nothing when the name will not do. */
    @JavascriptInterface public synchronized String begin(String title) {
        String name = clean(title);
        if (name.isEmpty()) return "";
        while (coming.size() >= WAITING) {
            Iterator<Coming> oldest = coming.values().iterator();
            Coming left = oldest.next();
            oldest.remove();
            close(left);
            left.file.delete();
        }
        String ticket = Files.name();
        File file = Files.outFile(window, ticket);
        try { coming.put(ticket, new Coming(name, file, new FileOutputStream(file))); } catch (IOException failed) { return ""; }
        return ticket;
    }

    /** One more piece, as base64. False when it could not be kept (the phone is full, most likely): the file is gone then. */
    @JavascriptInterface public synchronized boolean write(String ticket, String piece) {
        Coming file = coming.get(ticket);
        if (file == null || piece == null) return false;
        try {
            byte[] bytes = Base64.decode(piece, Base64.DEFAULT);
            if (file.size + bytes.length > MOST) throw new IOException("too large");
            file.content.write(bytes);
            file.size += bytes.length;
            return true;
        } catch (IOException | IllegalArgumentException failed) {
            drop(ticket);
            return false;
        }
    }

    private synchronized Coming take(String ticket) {
        Coming file = coming.remove(ticket);
        return file != null && close(file) ? file : null;
    }
    private static boolean close(Coming file) {
        try { file.content.close(); return true; } catch (IOException failed) { file.file.delete(); return false; }
    }

    /** Forgets a file that was not handed over to its end. */
    @JavascriptInterface public synchronized void drop(String ticket) {
        Coming file = coming.remove(ticket);
        if (file == null) return;
        close(file);
        file.file.delete();
    }

    /**
     * Puts the file where the person looks for it: a picture or a video among the photos, in an album with the name of the app;
     * anything else into the downloads. Says where it went: "photos" or "downloads", and nothing when it could not be kept.
     */
    @JavascriptInterface public String save(String ticket) {
        Coming file = take(ticket);
        if (file == null) return "";
        try { return keep(file); } finally { file.file.delete(); }
    }

    /**
     * The phone's list of files may still know the name of a file that is long gone, and then takes no new file of that name.
     * A second try, under the name with the time of day in it, gets past that.
     */
    private String keep(Coming file) {
        String place = keepAs(file, file.title);
        return place.isEmpty() ? keepAs(file, withTime(file.title, new Date())) : place;
    }

    /** The name with the time of day before its ending: 搭配-2026-12-29.jpg becomes 搭配-2026-12-29-153012.jpg. */
    static String withTime(String title, Date now) {
        int dot = title.lastIndexOf('.');
        String time = new SimpleDateFormat("-HHmmss", Locale.ROOT).format(now);
        return dot > 0 ? title.substring(0, dot) + time + title.substring(dot) : title + time;
    }

    private String keepAs(Coming file, String title) {
        String type = Files.type(file.title), album = window.getString(R.string.app_name);
        boolean picture = type.startsWith("image/"), video = type.startsWith("video/");
        ContentResolver store = window.getContentResolver();
        Uri shelf = picture ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        ContentValues about = new ContentValues();
        about.put(MediaStore.MediaColumns.DISPLAY_NAME, title);
        about.put(MediaStore.MediaColumns.MIME_TYPE, type);
        about.put(MediaStore.MediaColumns.RELATIVE_PATH, picture ? Environment.DIRECTORY_PICTURES + "/" + album : video ? Environment.DIRECTORY_MOVIES + "/" + album : Environment.DIRECTORY_DOWNLOADS);
        // Nobody sees the file before all of it is there.
        about.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri place = null;
        try {
            place = store.insert(shelf, about);
            if (place == null) return "";
            try (InputStream from = new FileInputStream(file.file); OutputStream to = store.openOutputStream(place)) {
                if (to == null) throw new IOException("no place to write to");
                byte[] buffer = new byte[64 * 1024];
                for (int read; (read = from.read(buffer)) > 0; ) to.write(buffer, 0, read);
            }
            ContentValues whole = new ContentValues();
            whole.put(MediaStore.MediaColumns.IS_PENDING, 0);
            store.update(place, whole, null, null);
            return picture || video ? "photos" : "downloads";
        } catch (IOException | RuntimeException failed) {
            // Half a file is worse than none.
            if (place != null) try { store.delete(place, null, null); } catch (RuntimeException ignored) { /* Nothing more can be done about it. */ }
            return "";
        }
    }

    /**
     * Puts a text on the phone's clipboard: a web view lets a page do that itself only in its newer versions. What the app copies is
     * a secret (the recovery code of the cloud storage), so the phone is told not to show it in the note it puts up about a copy.
     * The clipboard can only be written here, never read.
     */
    @JavascriptInterface public boolean copy(String text) {
        if (text == null || text.isEmpty() || text.length() > LONGEST_TEXT) return false;
        try {
            ClipData clip = ClipData.newPlainText("", text);
            if (Build.VERSION.SDK_INT >= 33) {
                PersistableBundle more = new PersistableBundle();
                more.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                clip.getDescription().setExtras(more);
            }
            ((ClipboardManager) window.getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(clip);
            return true;
        } catch (RuntimeException failed) { return false; }
    }

    /** Opens the system's share sheet with the file. The file stays in the cache for the app that takes it, and is deleted a day later. */
    @JavascriptInterface public boolean share(String ticket, String heading) {
        Coming file = take(ticket);
        if (file == null) return false;
        Uri address = Files.outAddress(window, ticket, file.title);
        String type = Files.type(file.title), words = heading == null ? "" : heading;
        window.runOnUiThread(() -> window.share(address, type, words));
        return true;
    }

    /** The version of this app, as Android knows it. */
    @JavascriptInterface public String appVersion() { return update.version(); }
    /** Looks for a newer version, fetches the one that was found, and hands it to the phone's installer. The first two take their time, and updateState says how they stand. */
    @JavascriptInterface public void lookForUpdate() { update.look(); }
    @JavascriptInterface public void loadUpdate() { update.load(); }
    @JavascriptInterface public boolean installUpdate() { return update.install(window); }
    @JavascriptInterface public String updateState() { return update.state(); }
}
