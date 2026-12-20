package ai.evoxa.app.capabilities;

import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Module 6 — Files through MediaStore (scoped-storage safe on Android
 * 10–15+): storage summary, name/category search, most-recent files, and
 * opening a result by its content URI with a read grant. No broad
 * MANAGE_EXTERNAL_STORAGE is needed for media, PDFs, APKs or downloads
 * that MediaStore can see; anything it cannot see simply does not match.
 */
public final class FileManagerHelper {

    private FileManagerHelper() { }

    public static CapabilityResult getStorageSummary(Context ctx) {
        try {
            File root = Environment.getExternalStorageDirectory();
            StatFs stat = new StatFs(root.getPath());
            long total = stat.getTotalBytes();
            long available = stat.getAvailableBytes();
            long free = stat.getFreeBytes();
            long used = total - free;
            return CapabilityResult.success(
                    "Storage: " + gb(total) + " GB total, " + gb(available) + " GB available, "
                            + gb(used) + " GB used.",
                    CapabilityResult.data(
                            "totalGB", gbValue(total),
                            "availableGB", gbValue(available),
                            "freeGB", gbValue(free),
                            "usedGB", gbValue(used),
                            "totalBytes", total,
                            "availableBytes", available));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not read storage space.");
        }
    }

    public static CapabilityResult searchFiles(Context ctx, String query, String category, int limit) {
        int lim = limit <= 0 ? 15 : Math.min(limit, 50);
        String cat = category == null ? "" : category.trim().toLowerCase(Locale.ROOT);
        List<String> selectionParts = new ArrayList<>();
        List<String> args = new ArrayList<>();
        String q = query == null ? "" : query.trim();
        if (!q.isEmpty()) {
            selectionParts.add("DISPLAY_NAME LIKE ? ESCAPE '\\'");
            args.add("%" + escapeLike(q) + "%");
        }
        String mimePart = mimeCategorySelection(cat, args);
        if (mimePart != null && !mimePart.isEmpty()) selectionParts.add(mimePart);
        if (cat.equals("download")) {
            if (Build.VERSION.SDK_INT >= 29) {
                selectionParts.add("RELATIVE_PATH LIKE ?");
                args.add("%/Download%");
            } else {
                selectionParts.add("_DATA LIKE ?");
                args.add("%/Download/%");
            }
        }
        String selection = selectionParts.isEmpty() ? null : join(selectionParts, " AND ");
        if (!CapabilityPermissionsChecker.hasMediaFilesAccess(ctx)) {
            return CapabilityResult.permissionRequired("MEDIA_FILES",
                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    "I need media/files access to search your files. "
                            + "Allow photos, videos and audio access for Evoxa when prompted, then ask again.");
        }
        CapabilityResult first = queryFiles(ctx, selection, args.toArray(new String[0]), lim,
                q.isEmpty() && cat.isEmpty() ? "Recent files" : "Files matching \"" + displayQuery(q, cat) + "\"");
        // "Latest PDF invoice": the descriptive word rarely appears in the
        // file name, so a name+category miss falls back to the newest files
        // in that category (results are DATE_MODIFIED-descending).
        Object count = first.isSuccess() ? first.values().get("count") : null;
        if (count instanceof Number && ((Number) count).intValue() == 0
                && !q.isEmpty() && !cat.isEmpty()) {
            List<String> args2 = new ArrayList<>();
            String sel2 = null;
            if (cat.equals("download")) {
                sel2 = Build.VERSION.SDK_INT >= 29 ? "RELATIVE_PATH LIKE ?" : "_DATA LIKE ?";
                args2.add(Build.VERSION.SDK_INT >= 29 ? "%/Download%" : "%/Download/%");
            } else {
                String mp = mimeCategorySelection(cat, args2);
                sel2 = mp == null || mp.isEmpty() ? null : mp;
            }
            CapabilityResult second = queryFiles(ctx, sel2,
                    args2.isEmpty() ? null : args2.toArray(new String[0]), lim,
                    "Latest " + cat + " files");
            Object c2 = second.isSuccess() ? second.values().get("count") : null;
            if (c2 instanceof Number && ((Number) c2).intValue() > 0) {
                return CapabilityResult.success(
                        "No file is named with \"" + q + "\". " + second.message(), second.values());
            }
        }
        return first;
    }

    public static CapabilityResult getRecentFiles(Context ctx, int limit) {
        int lim = limit <= 0 ? 10 : Math.min(limit, 50);
        return queryFiles(ctx, null, null, lim, "Most recent files");
    }

    public static CapabilityResult openFile(Context ctx, String uriString) {
        String s = uriString == null ? "" : uriString.trim();
        if (s.isEmpty()) return CapabilityResult.failure("Which file should I open?");
        Uri uri;
        try {
            uri = Uri.parse(s);
        } catch (Exception e) {
            return CapabilityResult.failure("That file link is not valid.");
        }
        String type = null;
        try {
            type = ctx.getContentResolver().getType(uri);
        } catch (Exception ignored) { }
        if (type == null) type = guessType(s);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, type == null ? "*/*" : type);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            ctx.startActivity(Intent.createChooser(intent, "Open file"));
            return CapabilityResult.success("Opening that file.",
                    CapabilityResult.data("uri", s, "type", type == null ? "" : type));
        } catch (Exception e) {
            try {
                intent.setData(uri);
                ctx.startActivity(intent);
                return CapabilityResult.success("Opening that file.",
                        CapabilityResult.data("uri", s, "type", type == null ? "" : type));
            } catch (Exception ignored) {
                return CapabilityResult.failure("No app on this phone can open that file.");
            }
        }
    }

    /** Saves a stream of PNG bytes is handled by ScreenshotManagerHelper; this
     *  helper only builds the Pictures/Evoxa MediaStore row values. */
    static ContentValues screenshotValues(String displayName) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
        if (Build.VERSION.SDK_INT >= 29) {
            values.put(MediaStore.Images.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_PICTURES + "/Evoxa");
        }
        return values;
    }

    private static CapabilityResult queryFiles(Context ctx, String selection,
                                               String[] selectionArgs, int limit, String label) {
        boolean hasRelPath = Build.VERSION.SDK_INT >= 29;
        List<String> cols = new ArrayList<>();
        cols.add(MediaStore.Files.FileColumns._ID);
        cols.add(MediaStore.Files.FileColumns.DISPLAY_NAME);
        cols.add(MediaStore.Files.FileColumns.SIZE);
        cols.add(MediaStore.Files.FileColumns.DATE_MODIFIED);
        cols.add(MediaStore.Files.FileColumns.MIME_TYPE);
        if (hasRelPath) cols.add(MediaStore.Files.FileColumns.RELATIVE_PATH);
        String[] projection = cols.toArray(new String[0]);
        Uri collection = MediaStore.Files.getContentUri("external");
        JSONArray files = new JSONArray();
        int count = 0;
        Cursor cursor = null;
        try {
            try {
                cursor = ctx.getContentResolver().query(collection, projection, selection,
                        selectionArgs, MediaStore.Files.FileColumns.DATE_MODIFIED + " DESC");
            } catch (IllegalArgumentException badColumn) {
                if (!hasRelPath) throw badColumn;
                // Slim retry without RELATIVE_PATH (some OEM builds lack it in
                // the Files provider): _DATA stands in for download paths.
                List<String> slim = new ArrayList<>(cols);
                slim.remove(MediaStore.Files.FileColumns.RELATIVE_PATH);
                slim.add(MediaStore.Files.FileColumns.DATA);
                String slimSelection = selection == null ? null
                        : selection.replace("RELATIVE_PATH", MediaStore.Files.FileColumns.DATA);
                cursor = ctx.getContentResolver().query(collection,
                        slim.toArray(new String[0]), slimSelection,
                        selectionArgs, MediaStore.Files.FileColumns.DATE_MODIFIED + " DESC");
            }
            if (cursor == null) {
                return CapabilityResult.failure("File search returned nothing. Media access may be denied.");
            }
            int idCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns._ID);
            int nameCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DISPLAY_NAME);
            int sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.SIZE);
            int dateCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DATE_MODIFIED);
            int mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.MIME_TYPE);
            int relCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.RELATIVE_PATH);
            if (relCol < 0) relCol = cursor.getColumnIndex(MediaStore.Files.FileColumns.DATA);
            SimpleDateFormat fmt = new SimpleDateFormat("d MMM yyyy HH:mm", Locale.getDefault());
            while (cursor.moveToNext() && count < limit) {
                long id = cursor.getLong(idCol);
                String name = cursor.getString(nameCol);
                long size = cursor.getLong(sizeCol);
                long modifiedSec = cursor.getLong(dateCol);
                String mime = mimeCol >= 0 ? cursor.getString(mimeCol) : null;
                String rel = relCol >= 0 ? cursor.getString(relCol) : null;
                Uri uri = ContentUris.withAppendedId(collection, id);
                JSONObject o = new JSONObject();
                CapabilityResult.put(o, "name", name == null ? "" : name);
                CapabilityResult.put(o, "uri", uri.toString());
                CapabilityResult.put(o, "sizeBytes", size);
                CapabilityResult.put(o, "size", humanSize(size));
                CapabilityResult.put(o, "modifiedMs", modifiedSec * 1000L);
                CapabilityResult.put(o, "modified", fmt.format(new Date(modifiedSec * 1000L)));
                CapabilityResult.put(o, "mime", mime == null ? "" : mime);
                if (rel != null) CapabilityResult.put(o, "path", rel);
                files.put(o);
                count++;
            }
        } catch (SecurityException se) {
            return CapabilityResult.permissionRequired("MEDIA_FILES",
                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    "I cannot search files yet because media access is not granted. "
                            + "Grant photos/videos/audio access to Evoxa, then ask again.");
        } catch (Exception e) {
            return CapabilityResult.failure("File search failed: " + safeMessage(e));
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) { }
            }
        }
        String message = count == 0
                ? "No files matched. Try a different name or category."
                : label + ": found " + count + ". The file list is in the tool result data.";
        return CapabilityResult.success(message, CapabilityResult.data(
                "count", count, "files", files));
    }

    private static String mimeCategorySelection(String cat, List<String> args) {
        if (cat.isEmpty() || cat.equals("all") || cat.equals("download")) return "";
        if (cat.equals("image") || cat.equals("images") || cat.equals("photo") || cat.equals("photos")) {
            args.add("image/%");
            return "MIME_TYPE LIKE ?";
        }
        if (cat.equals("video") || cat.equals("videos")) {
            args.add("video/%");
            return "MIME_TYPE LIKE ?";
        }
        if (cat.equals("audio") || cat.equals("music") || cat.equals("mp3")) {
            args.add("audio/%");
            return "MIME_TYPE LIKE ?";
        }
        if (cat.equals("apk") || cat.equals("app package")) {
            args.add("%.apk");
            return "DISPLAY_NAME LIKE ?";
        }
        if (cat.equals("pdf")) {
            args.add("application/pdf");
            return "MIME_TYPE = ?";
        }
        // document
        String[] mimes = {
                "application/pdf", "text/%", "application/msword",
                "application/vnd.openxmlformats-officedocument.%",
                "application/vnd.ms-%", "application/rtf"
        };
        StringBuilder sb = new StringBuilder("(");
        for (int i = 0; i < mimes.length; i++) {
            if (i > 0) sb.append(" OR ");
            sb.append(mimes[i].contains("%") ? "MIME_TYPE LIKE ?" : "MIME_TYPE = ?");
            args.add(mimes[i]);
        }
        sb.append(")");
        return sb.toString();
    }

    private static String displayQuery(String q, String cat) {
        if (!q.isEmpty() && !cat.isEmpty()) return q + "\" (" + cat + ")";
        if (!q.isEmpty()) return q;
        return cat;
    }

    private static String escapeLike(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' || c == '%' || c == '_') sb.append('\\');
            sb.append(c);
        }
        return sb.toString();
    }

    private static String guessType(String path) {
        try {
            String ext = MimeTypeMap.getFileExtensionFromUrl(path);
            if (ext == null || ext.isEmpty()) {
                int dot = path.lastIndexOf('.');
                if (dot >= 0) ext = path.substring(dot + 1);
            }
            if (ext != null && !ext.isEmpty()) {
                return MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                        ext.toLowerCase(Locale.ROOT).replaceAll("^[^a-z0-9]+|[^a-z0-9]+$", ""));
            }
        } catch (Exception ignored) { }
        return null;
    }

    private static String humanSize(long bytes) {
        if (bytes < 1024) return bytes + " B";
        double kb = bytes / 1024.0;
        if (kb < 1024) return round1(kb) + " KB";
        double mb = kb / 1024.0;
        if (mb < 1024) return round1(mb) + " MB";
        return round1(mb / 1024.0) + " GB";
    }

    private static String round1(double v) {
        return String.valueOf(Math.round(v * 10) / 10.0);
    }

    private static String gb(long bytes) {
        return String.valueOf(gbValue(bytes));
    }

    private static double gbValue(long bytes) {
        return Math.round(bytes / 1_000_000_000.0 * 100) / 100.0;
    }

    private static String join(List<String> parts, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.size(); i++) {
            if (i > 0) sb.append(sep);
            sb.append(parts.get(i));
        }
        return sb.toString();
    }

    private static String safeMessage(Exception e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }
}
