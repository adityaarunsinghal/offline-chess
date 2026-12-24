package com.adityasinghal.offlinechess;

import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Serves individual, immutable JSON snapshots through Android's temporary read grants. */
public final class HistoryProvider extends ContentProvider {
    private static final Pattern FILENAME = Pattern.compile(
        "(?:offline-chess-)?history-until-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}\\.\\d{3}Z\\.json");
    private static final Pattern TOKEN = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private static final long LIFETIME = TimeUnit.DAYS.toMillis(1);
    static final String JSON = "application/json";

    private static File directory(Context context) {
        return new File(context.getCacheDir(), "shared-history");
    }

    static void clearExpired(Context context) {
        File[] snapshots = directory(context).listFiles();
        if (snapshots == null) return;
        long cutoff = System.currentTimeMillis() - LIFETIME;
        for (File snapshot : snapshots) {
            if (snapshot.lastModified() < cutoff) snapshot.delete();
        }
    }

    static Uri createSnapshot(Context context, String filename, String text) throws IOException {
        if (filename == null || !FILENAME.matcher(filename).matches() || text == null) {
            throw new IllegalArgumentException("Invalid history export");
        }
        clearExpired(context);
        File directory = directory(context);
        Files.createDirectories(directory.toPath());
        // Identical display names can be shared concurrently. Each URI always reads its own bytes.
        String token = UUID.randomUUID().toString();
        File snapshot = new File(directory, token + "_" + filename);
        Files.createFile(snapshot.toPath());
        try {
            Files.write(snapshot.toPath(), text.getBytes(StandardCharsets.UTF_8), StandardOpenOption.WRITE);
        } catch (IOException | RuntimeException error) {
            snapshot.delete();
            throw error;
        }
        return new Uri.Builder().scheme(ContentResolver.SCHEME_CONTENT)
            .authority(context.getPackageName() + ".history").appendPath(token).appendPath(filename).build();
    }

    private static File snapshotFile(Context context, Uri uri) {
        List<String> parts = uri.getPathSegments();
        if (parts.size() != 2 || !TOKEN.matcher(parts.get(0)).matches()
            || !FILENAME.matcher(parts.get(1)).matches()) throw new IllegalArgumentException("Invalid history URI");
        return new File(directory(context), parts.get(0) + "_" + parts.get(1));
    }

    static void discard(Context context, Uri uri) {
        snapshotFile(context, uri).delete();
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) { return JSON; }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sortOrder) {
        File snapshot = snapshotFile(getContext(), uri);
        if (projection == null) projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(projection, 1);
        if (snapshot.isFile()) {
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : projection) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(uri.getLastPathSegment());
                else if (OpenableColumns.SIZE.equals(column)) row.add(snapshot.length());
                else row.add(null);
            }
        }
        return cursor;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("History is read-only");
        File snapshot = snapshotFile(getContext(), uri);
        if (snapshot.lastModified() < System.currentTimeMillis() - LIFETIME) {
            snapshot.delete();
            throw new FileNotFoundException("History export expired");
        }
        return ParcelFileDescriptor.open(snapshot, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
