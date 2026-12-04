package com.xiaoyanzi.stronghold;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.Locale;

/** HTTPS downloader with redirect checks, resume support and hard size caps. */
final class Downloader {

    interface Progress {
        void onProgress(long downloaded, long total);
    }

    private static final int CONNECT_TIMEOUT_MS = 20000;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final int MAX_REDIRECTS = 5;
    private static final String USER_AGENT = "GTSP-Android/1.0";

    /** Set only by -AllowCleartext test builds (assets/web/.allow-cleartext). */
    private static volatile boolean allowPrivateCleartext;

    private Downloader() {
    }

    static void setAllowPrivateCleartext(boolean allow) {
        allowPrivateCleartext = allow;
    }

    static void download(String url, File destination, long expectedSize, Progress progress)
            throws IOException {
        File parent = destination.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建下载目录");
        }

        long existing = destination.isFile() ? destination.length() : 0L;
        boolean resumed = false;
        HttpURLConnection connection = openFollowingRedirects(url, existing);
        int code = connection.getResponseCode();
        if (code == 416 && existing > 0) {
            // The partial is not usable any more; start over.
            connection.disconnect();
            closeAndDelete(destination);
            existing = 0L;
            connection = openFollowingRedirects(url, 0L);
            code = connection.getResponseCode();
        }
        if (code == 206) {
            resumed = existing > 0;
        } else if (code == 200) {
            resumed = false;
            existing = 0L;
        } else {
            connection.disconnect();
            throw new IOException("下载失败: HTTP " + code);
        }

        long total = expectedSize;
        String contentLength = connection.getHeaderField("Content-Length");
        if (contentLength != null) {
            try {
                long advertised = Long.parseLong(contentLength.trim());
                total = resumed ? existing + advertised : advertised;
            } catch (NumberFormatException ignored) {
            }
        }
        if (expectedSize > 0 && total > 0 && total != expectedSize) {
            connection.disconnect();
            throw new IOException("服务器返回的大小与清单不一致");
        }
        if (total > 0 && expectedSize > 0 && total < existing) {
            connection.disconnect();
            throw new IOException("下载大小异常");
        }

        InputStream in = null;
        BufferedOutputStream out = null;
        long written = resumed ? existing : 0L;
        try {
            in = new BufferedInputStream(connection.getInputStream(), 64 * 1024);
            out = new BufferedOutputStream(new FileOutputStream(destination, resumed), 64 * 1024);
            byte[] buffer = new byte[64 * 1024];
            int read;
            long lastReport = 0L;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
                written += read;
                long now = System.currentTimeMillis();
                if (progress != null && (now - lastReport > 150L || (total > 0 && written >= total))) {
                    lastReport = now;
                    progress.onProgress(written, total > 0 ? total : expectedSize);
                }
            }
            out.flush();
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                }
            }
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                }
            }
            connection.disconnect();
        }

        if (progress != null) {
            progress.onProgress(written, total > 0 ? total : written);
        }
        if (expectedSize > 0 && destination.length() != expectedSize) {
            closeAndDelete(destination);
            throw new IOException("下载不完整（" + destination.length() + "/" + expectedSize + " 字节）");
        }
    }

    static byte[] fetch(String url, int maxBytes) throws IOException {
        HttpURLConnection connection = openFollowingRedirects(url, 0L);
        int code = connection.getResponseCode();
        if (code != 200) {
            connection.disconnect();
            throw new IOException("HTTP " + code);
        }
        InputStream in = null;
        try {
            in = new BufferedInputStream(connection.getInputStream(), 32 * 1024);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[32 * 1024];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > maxBytes) {
                    throw new IOException("响应超过大小限制");
                }
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                }
            }
            connection.disconnect();
        }
    }

    static String resolve(String base, String reference) throws IOException {
        if (reference == null || reference.trim().isEmpty()) {
            throw new IOException("地址为空");
        }
        String ref = reference.trim();
        try {
            URL direct = new URL(ref);
            checkUrl(direct);
            return direct.toString();
        } catch (IOException e) {
            if (ref.toLowerCase(Locale.ROOT).startsWith("http://")
                    || ref.toLowerCase(Locale.ROOT).startsWith("https://")) {
                throw e;
            }
        }
        try {
            URI resolved = new URI(base).resolve(ref);
            URL url = resolved.toURL();
            checkUrl(url);
            return url.toString();
        } catch (Exception e) {
            throw new IOException("更新地址无效: " + reference);
        }
    }

    /** Sibling URL: index.json -> index.sig, android.json -> android.json.sig. */
    static String signatureUrl(String url) {
        String clean = url;
        int fragment = clean.indexOf('#');
        if (fragment >= 0) {
            clean = clean.substring(0, fragment);
        }
        int query = clean.indexOf('?');
        String suffix = "";
        if (query >= 0) {
            suffix = clean.substring(query);
            clean = clean.substring(0, query);
        }
        String lower = clean.toLowerCase(Locale.ROOT);
        if (lower.endsWith("/android.json") || lower.equals("android.json")) {
            // android.json.sig is a sibling with a compound extension, not
            // android.sig. The pack index intentionally uses index.sig.
            clean = clean + ".sig";
        } else if (lower.endsWith(".json")) {
            clean = clean.substring(0, clean.length() - 5) + ".sig";
        } else {
            clean = clean + ".sig";
        }
        return clean + suffix;
    }

    private static HttpURLConnection openFollowingRedirects(String url, long rangeStart)
            throws IOException {
        String current = url;
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            URL parsed = new URL(current);
            checkUrl(parsed);
            HttpURLConnection connection = (HttpURLConnection) parsed.openConnection();
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("User-Agent", USER_AGENT);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (rangeStart > 0) {
                connection.setRequestProperty("Range", "bytes=" + rangeStart + "-");
            }
            int code = connection.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("重定向缺少 Location");
                }
                current = resolve(current, location);
                rangeStart = 0L;
                continue;
            }
            return connection;
        }
        throw new IOException("重定向次数过多");
    }

    private static void checkUrl(URL url) throws IOException {
        String scheme = url.getProtocol() == null ? "" : url.getProtocol().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !scheme.equals("http")) {
            throw new IOException("不支持的地址协议: " + scheme);
        }
        if (scheme.equals("http") && !isLocalTestHost(url.getHost())
                && !(allowPrivateCleartext && isPrivateHost(url.getHost()))) {
            throw new IOException("仅允许 HTTPS 下载；本地测试仅允许 10.0.2.2/127.0.0.1/localhost");
        }
    }

    static boolean isLocalTestHost(String host) {
        if (host == null) {
            return false;
        }
        String h = host.toLowerCase(Locale.ROOT);
        return h.equals("10.0.2.2") || h.equals("127.0.0.1") || h.equals("localhost");
    }

    /** Debug-only: private LAN addresses permitted by -AllowCleartext builds. */
    static boolean isPrivateHost(String host) {
        if (host == null) {
            return false;
        }
        String h = host.toLowerCase(Locale.ROOT);
        if (h.equals("localhost") || h.endsWith(".localhost") || h.endsWith(".local")) {
            return true;
        }
        String[] parts = h.split("\\.");
        if (parts.length != 4) {
            return false;
        }
        try {
            int a = Integer.parseInt(parts[0]);
            int b = Integer.parseInt(parts[1]);
            int c = Integer.parseInt(parts[2]);
            int d = Integer.parseInt(parts[3]);
            if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255
                    || d < 0 || d > 255) {
                return false;
            }
            return a == 10 || a == 127
                    || (a == 192 && b == 168)
                    || (a == 172 && b >= 16 && b <= 31)
                    || (a == 169 && b == 254);
        } catch (NumberFormatException e) {
            return false;
        }
    }

    private static void closeAndDelete(File file) {
        if (file.exists() && !file.delete()) {
            GLog.w("cannot delete " + file.getName());
        }
    }
}
