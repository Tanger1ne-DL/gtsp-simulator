package com.xiaoyanzi.stronghold;

import android.content.ContentProvider;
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

/**
 * Minimal, dependency-free FileProvider replacement used only to hand a
 * downloaded APK to the system package installer.
 *
 * The provider exposes exactly one directory: filesDir/updates. The URI is
 * stable: content://com.xiaoyanzi.stronghold.updatefiles/<file-name>.
 */
public final class UpdateFileProvider extends ContentProvider {

    public static final String AUTHORITY = "com.xiaoyanzi.stronghold.updatefiles";
    private static final String MIME_APK = "application/vnd.android.package-archive";

    private File root;

    @Override
    public boolean onCreate() {
        Context context = getContext();
        if (context == null) {
            return false;
        }
        root = new File(context.getFilesDir(), "updates");
        if (!root.isDirectory() && !root.mkdirs()) {
            GLog.w("UpdateFileProvider: cannot create updates directory");
        }
        return true;
    }

    public static Uri uriFor(String fileName) {
        return new Uri.Builder()
                .scheme("content")
                .authority(AUTHORITY)
                .appendPath(fileName)
                .build();
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) {
            throw new FileNotFoundException("read-only provider");
        }
        File file = resolve(uri);
        if (file == null || !file.isFile()) {
            throw new FileNotFoundException("unknown update file");
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return MIME_APK;
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        File file = resolve(uri);
        if (file == null || !file.isFile()) {
            return null;
        }
        String[] columns = projection != null ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(columns, 1);
        Object[] row = new Object[columns.length];
        for (int i = 0; i < columns.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) {
                row[i] = file.getName();
            } else if (OpenableColumns.SIZE.equals(columns[i])) {
                row[i] = file.length();
            } else {
                row[i] = null;
            }
        }
        cursor.addRow(row);
        return cursor;
    }

    private File resolve(Uri uri) {
        if (uri == null || root == null) {
            return null;
        }
        if (!AUTHORITY.equals(uri.getAuthority())) {
            return null;
        }
        String name = uri.getLastPathSegment();
        if (name == null || name.isEmpty() || name.indexOf('/') >= 0
                || name.indexOf('\\') >= 0 || name.equals(".") || name.equals("..")) {
            return null;
        }
        File file = new File(root, name);
        try {
            String base = root.getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(base)) {
                return null;
            }
        } catch (IOException e) {
            return null;
        }
        return file;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
