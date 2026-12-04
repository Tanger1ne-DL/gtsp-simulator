package com.xiaoyanzi.stronghold;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Serves the virtual origin https://gts.local from two sources:
 *
 *   code files     APK assets/web/<path>
 *   data files     active layered pack map from filesDir/gtsp
 *
 * Only /data.json, /data.js and /assets/* are served from the pack; every other
 * path (including unknown /assets/* paths) comes from the code assets. Nothing
 * is ever read from the network. All responses are no-store.
 */
final class LocalContentClient {

    static final String HOST = "gts.local";
    static final String URL_SETUP = "https://" + HOST + "/setup.html";
    static final String URL_INDEX = "https://" + HOST + "/index.html";

    private static final String CSP = "default-src 'self'; "
            + "script-src 'self'; "
            + "style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data: blob: https://prts.wiki https://media.prts.wiki "
            + "https://torappu.prts.wiki; "
            + "connect-src 'self' https://prts.wiki https://torappu.prts.wiki "
            + "https://media.prts.wiki; "
            + "font-src 'self' data:; "
            + "media-src 'self' blob:; "
            + "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

    private static final int MAX_PACK_FILE_BYTES = 256 * 1024 * 1024;

    private final Context context;
    private final PackStore store;
    private final byte[] contentKey;
    private final String contentKeyError;

    LocalContentClient(Context context, PackStore store) {
        this.context = context.getApplicationContext();
        this.store = store;
        byte[] key = null;
        String keyError = null;
        try {
            key = PackCrypto.loadContentKey(this.context);
        } catch (PackCrypto.CryptoException e) {
            keyError = e.getMessage();
            GLog.e("pack content key unavailable", e);
        }
        this.contentKey = key;
        this.contentKeyError = keyError;
    }

    WebResourceResponse handle(Uri uri, String method) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                || !HOST.equalsIgnoreCase(uri.getHost())) {
            return null;
        }
        if (method != null && !"GET".equalsIgnoreCase(method)
                && !"HEAD".equalsIgnoreCase(method)) {
            return response("text/plain", "UTF-8", 405, "Method Not Allowed",
                    null, "Method Not Allowed");
        }
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "index.html";
        } else if (path.startsWith("/")) {
            path = path.substring(1);
        }
        if (!PackStore.isSafeRelativePath(path)) {
            return notFound(path);
        }
        if (isBlockedKeyPath(path)) {
            GLog.w("blocked request for pack content key: " + path);
            return notFound(path);
        }
        if (isPackPath(path)) {
            return servePack(path);
        }
        return serveAsset(path);
    }

    private static boolean isBlockedKeyPath(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.equals("pack-key.bin") || lower.endsWith("/pack-key.bin");
    }

    private static boolean isPackPath(String path) {
        return path.equals("data.json") || path.equals("data.js") || path.startsWith("assets/");
    }

    private WebResourceResponse servePack(String path) {
        if (isExecutablePackAsset(path)) {
            // Resource packs are data/media only. /data.js is the one format-
            // mandated exception and is served from the pack root.
            GLog.w("refusing executable pack asset: " + path);
            return notFound(path);
        }
        PackStore.Entry entry = store.entryFor(path);
        File file = store.resolve(path);
        if (entry == null || file == null || !file.isFile()) {
            return notFound(path);
        }
        if (entry.isEncrypted()) {
            return serveEncryptedPack(path, file, entry);
        }

        // Legacy packFormat 1 (plaintext) files.
        InputStream in = null;
        try {
            in = new FileInputStream(file);
            Map<String, String> headers = baseHeaders();
            headers.put("Content-Length", Long.toString(file.length()));
            String mime = mimeFor(path);
            if ("text/html".equals(mime)) {
                headers.put("Content-Security-Policy", CSP);
            }
            return new WebResourceResponse(mime, encodingFor(mime), 200, "OK", headers, in);
        } catch (IOException e) {
            closeQuietly(in);
            GLog.w("cannot serve pack file " + path + ": " + e.getMessage());
            return notFound(path);
        }
    }

    /**
     * packFormat 2 payloads are [nonce][ciphertext][tag]. Verify the stored
     * ciphertext size/hash, then decrypt and verify the plaintext size/hash
     * from the effective map before handing bytes to the WebView.
     */
    private WebResourceResponse serveEncryptedPack(String path, File file,
                                                   PackStore.Entry entry) {
        String mime = mimeFor(path);
        if (entry.size < 0L || !PackCrypto.isSha256Hex(entry.sha256)
                || !PackCrypto.isSha256Hex(entry.encSha256)) {
            GLog.e("invalid encrypted effective entry for " + path, null);
            return serverError("资源包索引条目无效");
        }
        long fileLength = file.length();
        if (entry.encSize >= 0L && fileLength != entry.encSize) {
            GLog.w("ciphertext size mismatch for " + path);
            return serverError("资源包文件大小校验失败");
        }
        if (fileLength > MAX_PACK_FILE_BYTES) {
            return serverError("资源包文件过大");
        }
        byte[] ciphertext;
        InputStream in = null;
        try {
            in = new FileInputStream(file);
            ciphertext = PackCrypto.readAll(in, MAX_PACK_FILE_BYTES);
        } catch (IOException e) {
            GLog.w("cannot read pack file " + path + ": " + e.getMessage());
            return serverError("无法读取资源包文件");
        } finally {
            closeQuietly(in);
        }
        if (!PackCrypto.sameSha256(entry.encSha256, PackCrypto.sha256Hex(ciphertext))) {
            GLog.w("ciphertext hash mismatch for " + path);
            return serverError("资源包密文校验失败");
        }
        if (contentKey == null) {
            GLog.e("missing pack content key: " + contentKeyError, null);
            return serverError("缺少资源包内容密钥");
        }
        byte[] plaintext;
        try {
            plaintext = PackCrypto.decryptContent(ciphertext, contentKey);
        } catch (PackCrypto.CryptoException e) {
            GLog.e("cannot decrypt pack file " + path, e);
            return serverError("资源包内容解密失败");
        }
        if (plaintext.length != entry.size) {
            GLog.w("plaintext size mismatch for " + path);
            return serverError("资源包明文大小校验失败");
        }
        if (!PackCrypto.sameSha256(entry.sha256, PackCrypto.sha256Hex(plaintext))) {
            GLog.w("plaintext hash mismatch for " + path);
            return serverError("资源包明文校验失败");
        }
        Map<String, String> headers = baseHeaders();
        headers.put("Content-Length", Integer.toString(plaintext.length));
        if ("text/html".equals(mime)) {
            headers.put("Content-Security-Policy", CSP);
        }
        return new WebResourceResponse(mime, encodingFor(mime), 200, "OK", headers,
                new ByteArrayInputStream(plaintext));
    }

    private WebResourceResponse serverError(String message) {
        return response("text/plain", "UTF-8", 500, "Internal Server Error", null, message);
    }

    private WebResourceResponse serveAsset(String path) {
        InputStream in = null;
        try {
            in = context.getAssets().open("web/" + path);
            String mime = mimeFor(path);
            Map<String, String> headers = baseHeaders();
            if ("text/html".equals(mime)) {
                headers.put("Content-Security-Policy", CSP);
            }
            return new WebResourceResponse(mime, encodingFor(mime), 200, "OK", headers, in);
        } catch (IOException e) {
            closeQuietly(in);
            return notFound(path);
        }
    }

    private WebResourceResponse notFound(String path) {
        GLog.w("404 gts.local/" + path);
        return response("text/plain", "UTF-8", 404, "Not Found", null, "Not Found");
    }

    private static WebResourceResponse response(String mime, String encoding, int status,
                                                String reason, Map<String, String> extra,
                                                String body) {
        Map<String, String> headers = baseHeaders();
        if (extra != null) {
            headers.putAll(extra);
        }
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        headers.put("Content-Length", Integer.toString(bytes.length));
        return new WebResourceResponse(mime, encoding, status, reason, headers,
                new ByteArrayInputStream(bytes));
    }

    private static Map<String, String> baseHeaders() {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
        headers.put("Pragma", "no-cache");
        headers.put("Expires", "0");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Referrer-Policy", "no-referrer");
        return headers;
    }

    private static String encodingFor(String mime) {
        if (mime.startsWith("text/") || mime.equals("application/json")
                || mime.equals("application/javascript") || mime.equals("image/svg+xml")) {
            return "UTF-8";
        }
        return null;
    }

    private static boolean isExecutablePackAsset(String path) {
        if (!path.startsWith("assets/")) {
            return false;
        }
        int dot = path.lastIndexOf('.');
        if (dot < 0) {
            return false;
        }
        String ext = path.substring(dot + 1).toLowerCase(Locale.ROOT);
        return ext.equals("js") || ext.equals("mjs") || ext.equals("html")
                || ext.equals("htm") || ext.equals("xhtml") || ext.equals("wasm");
    }

    static String mimeFor(String path) {
        int dot = path.lastIndexOf('.');
        if (dot < 0) {
            return "application/octet-stream";
        }
        String ext = path.substring(dot + 1).toLowerCase(Locale.ROOT);
        if (ext.equals("html") || ext.equals("htm")) {
            return "text/html";
        }
        if (ext.equals("js") || ext.equals("mjs")) {
            return "application/javascript";
        }
        if (ext.equals("css")) {
            return "text/css";
        }
        if (ext.equals("json") || ext.equals("map")) {
            return "application/json";
        }
        if (ext.equals("webp")) {
            return "image/webp";
        }
        if (ext.equals("png")) {
            return "image/png";
        }
        if (ext.equals("jpg") || ext.equals("jpeg")) {
            return "image/jpeg";
        }
        if (ext.equals("gif")) {
            return "image/gif";
        }
        if (ext.equals("svg")) {
            return "image/svg+xml";
        }
        if (ext.equals("ico")) {
            return "image/x-icon";
        }
        if (ext.equals("woff2")) {
            return "font/woff2";
        }
        if (ext.equals("woff")) {
            return "font/woff";
        }
        if (ext.equals("ttf")) {
            return "font/ttf";
        }
        if (ext.equals("otf")) {
            return "font/otf";
        }
        if (ext.equals("mp3")) {
            return "audio/mpeg";
        }
        if (ext.equals("ogg")) {
            return "audio/ogg";
        }
        if (ext.equals("wav")) {
            return "audio/wav";
        }
        if (ext.equals("webm")) {
            return "video/webm";
        }
        if (ext.equals("mp4")) {
            return "video/mp4";
        }
        if (ext.equals("txt") || ext.equals("log")) {
            return "text/plain";
        }
        if (ext.equals("xml")) {
            return "application/xml";
        }
        return "application/octet-stream";
    }

    private static void closeQuietly(InputStream in) {
        if (in != null) {
            try {
                in.close();
            } catch (IOException ignored) {
            }
        }
    }
}
