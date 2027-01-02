package io.github.engineemomo.yixu;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import java.io.File;
import java.io.FileNotFoundException;
import java.security.SecureRandom;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Single files that pass between this app and another one, each for one use:
 * <ul>
 * <li>shots/NAME.jpg: an empty file that the phone's camera app writes the photo into, and that the page then reads;</li>
 * <li>out/NAME/TITLE: a file that the page made and that is being shared, or a newer version of this app on its way to the phone's installer; the app that receives it reads it under its title.</li>
 * </ul>
 * They lie in the app's cache. Another app reaches one only through the address it was handed, for as long as Android lets it use
 * that address; nothing can list them or ask for one on its own. What is older than a day is deleted at the next start.
 */
public final class Files extends ContentProvider {
    private static final String SHOTS = "shots", OUT = "out";
    private static final Pattern NAME = Pattern.compile("[0-9a-f]{32}"), SHOT = Pattern.compile("[0-9a-f]{32}\\.jpg");
    private static final long DAY = 24L * 60 * 60 * 1000;

    /** A name that nobody can guess. */
    static String name() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder text = new StringBuilder();
        for (byte one : bytes) text.append(String.format(Locale.ROOT, "%02x", one));
        return text.toString();
    }

    private static File folder(Context context, String name) {
        File folder = new File(context.getCacheDir(), name);
        folder.mkdirs();
        return folder;
    }
    private static Uri address(Context context, String... parts) {
        Uri.Builder address = new Uri.Builder().scheme("content").authority(context.getPackageName() + ".files");
        for (String part : parts) address.appendPath(part);
        return address.build();
    }

    static File shotFile(Context context, String name) { return new File(folder(context, SHOTS), name + ".jpg"); }
    static Uri shotAddress(Context context, String name) { return address(context, SHOTS, name + ".jpg"); }
    static File outFile(Context context, String name) { return new File(folder(context, OUT), name); }
    static Uri outAddress(Context context, String name, String title) { return address(context, OUT, name, title); }

    /** Deletes what was left behind: a photo that was taken and read long ago, a picture that was shared yesterday. */
    static void tidy(Context context) {
        long old = System.currentTimeMillis() - DAY;
        for (String name : new String[] { SHOTS, OUT }) {
            File[] files = folder(context, name).listFiles();
            if (files != null) for (File file : files) if (file.lastModified() < old) file.delete();
        }
    }

    /** What a file is, by the ending of its name, in the words Android uses. */
    static String type(String title) {
        int dot = title.lastIndexOf('.');
        String known = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(title.substring(dot + 1).toLowerCase(Locale.ROOT));
        return known != null ? known : "application/octet-stream";
    }

    @Override public boolean onCreate() { return true; }

    @Override public void attachInfo(Context context, ProviderInfo info) {
        super.attachInfo(context, info);
        // Whoever changes the manifest so that other apps could ask freely gets no app at all.
        if (info.exported || !info.grantUriPermissions) throw new SecurityException("The files of this app are handed over one at a time only.");
    }

    private File find(Uri address) throws FileNotFoundException {
        Context context = getContext();
        List<String> parts = address.getPathSegments();
        File file = null;
        if (context != null && parts.size() == 2 && SHOTS.equals(parts.get(0)) && SHOT.matcher(parts.get(1)).matches()) file = new File(folder(context, SHOTS), parts.get(1));
        else if (context != null && parts.size() == 3 && OUT.equals(parts.get(0)) && NAME.matcher(parts.get(1)).matches()) file = new File(folder(context, OUT), parts.get(1));
        if (file == null || !file.isFile()) throw new FileNotFoundException(address.toString());
        return file;
    }

    @Override public ParcelFileDescriptor openFile(Uri address, String mode) throws FileNotFoundException {
        File file = find(address);
        // Only the place for a photo may be written to: that is what the camera app does.
        boolean shot = SHOTS.equals(address.getPathSegments().get(0));
        if (!shot && !"r".equals(mode)) throw new FileNotFoundException(address.toString());
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode));
    }

    @Override public String getType(Uri address) {
        try { find(address); } catch (FileNotFoundException gone) { return null; }
        return type(address.getLastPathSegment());
    }

    /** The name and the size of a file: what an app asks before it takes a file over. */
    @Override public Cursor query(Uri address, String[] wanted, String selection, String[] arguments, String order) {
        File file;
        try { file = find(address); } catch (FileNotFoundException gone) { return null; }
        String[] columns = wanted != null ? wanted : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        Object[] row = new Object[columns.length];
        for (int at = 0; at < columns.length; at++) {
            if (OpenableColumns.DISPLAY_NAME.equals(columns[at])) row[at] = address.getLastPathSegment();
            else if (OpenableColumns.SIZE.equals(columns[at])) row[at] = file.length();
        }
        MatrixCursor answer = new MatrixCursor(columns, 1);
        answer.addRow(row);
        return answer;
    }

    @Override public Uri insert(Uri address, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri address, ContentValues values, String selection, String[] arguments) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri address, String selection, String[] arguments) { throw new UnsupportedOperationException(); }
}
