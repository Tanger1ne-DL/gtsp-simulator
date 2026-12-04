package com.xiaoyanzi.stronghold;

import android.content.Context;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;

/** Tiny file logger used by the setup screen ("open logs") and crash diagnosis. */
final class GLog {

    private static final String TAG = "GTSP";
    private static final long MAX_BYTES = 512L * 1024L;
    private static final int MAX_LINES = 4000;

    private static File logFile;
    private static final Object LOCK = new Object();

    private GLog() {
    }

    static void init(Context context) {
        synchronized (LOCK) {
            File dir = new File(context.getFilesDir(), "gtsp/logs");
            if (!dir.isDirectory() && !dir.mkdirs()) {
                Log.w(TAG, "cannot create log directory " + dir);
            }
            logFile = new File(dir, "gtsp.log");
            rotateIfNeeded();
            writeLine("INFO", "---- session start ----", null);
        }
    }

    static void i(String message) {
        Log.i(TAG, message);
        synchronized (LOCK) {
            writeLine("INFO", message, null);
        }
    }

    static void w(String message) {
        Log.w(TAG, message);
        synchronized (LOCK) {
            writeLine("WARN", message, null);
        }
    }

    static void e(String message, Throwable error) {
        Log.e(TAG, message, error);
        synchronized (LOCK) {
            writeLine("ERROR", message, error);
        }
    }

    static File file() {
        synchronized (LOCK) {
            return logFile;
        }
    }

    /** Returns at most maxLines most recent log lines (oldest first). */
    static String tail(int maxLines) {
        synchronized (LOCK) {
            if (logFile == null || !logFile.isFile()) {
                return "(no log yet)";
            }
            ArrayDeque<String> lines = new ArrayDeque<String>();
            BufferedReader reader = null;
            try {
                reader = new BufferedReader(new InputStreamReader(
                        new FileInputStream(logFile), StandardCharsets.UTF_8));
                String line;
                while ((line = reader.readLine()) != null) {
                    lines.addLast(line);
                    if (lines.size() > maxLines) {
                        lines.removeFirst();
                    }
                }
            } catch (IOException e) {
                return "读取日志失败: " + e.getMessage();
            } finally {
                if (reader != null) {
                    try {
                        reader.close();
                    } catch (IOException ignored) {
                    }
                }
            }
            StringBuilder sb = new StringBuilder();
            for (String line : lines) {
                sb.append(line).append('\n');
            }
            return sb.toString();
        }
    }

    private static void writeLine(String level, String message, Throwable error) {
        if (logFile == null) {
            return;
        }
        String stamp = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
        StringBuilder sb = new StringBuilder();
        sb.append(stamp).append(' ').append(level).append(' ').append(message).append('\n');
        if (error != null) {
            sb.append(Log.getStackTraceString(error)).append('\n');
        }
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(logFile, true);
            out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (IOException e) {
            Log.w(TAG, "cannot write log", e);
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                }
            }
        }
        rotateIfNeeded();
    }

    private static void rotateIfNeeded() {
        if (logFile == null || !logFile.isFile() || logFile.length() < MAX_BYTES) {
            return;
        }
        File old = new File(logFile.getParentFile(), "gtsp.log.1");
        if (old.exists() && !old.delete()) {
            Log.w(TAG, "cannot delete old log");
        }
        if (!logFile.renameTo(old)) {
            Log.w(TAG, "cannot rotate log");
        }
    }

    static final int MAX_PERSISTED_LINES = MAX_LINES;
}
