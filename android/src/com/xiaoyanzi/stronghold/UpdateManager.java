package com.xiaoyanzi.stronghold;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.PublicKey;
import java.util.Locale;

/**
 * Downloads and validates APK self-updates described by android.json.
 * Validation covers SHA-256, package name, versionCode (no downgrades) and the
 * signer certificate must equal the installed app certificate.
 */
final class UpdateManager {

    static final class UpdateFailure extends Exception {
        UpdateFailure(String message) {
            super(message);
        }

        UpdateFailure(String message, Throwable cause) {
            super(message, cause);
        }
    }

    interface Progress {
        void update(String phase, int percent, String message);
    }

    private static final class Pending {
        long versionCode;
        String versionName = "";
        String apkUrl = "";
        String sha256 = "";
        String notes = "";
        long size;
        boolean mandatory;
    }

    private static final String PREFS = "gtsp_update";
    private static final String KEY_PENDING = "pending";
    private static final String KEY_DOWNLOADED = "downloadedPath";
    private static final int MAX_MANIFEST_BYTES = 1024 * 1024;
    private static final int MAX_SIGNATURE_BYTES = 64 * 1024;

    private final Context context;
    private final File updatesDir;
    private final SharedPreferences prefs;
    private final Object lock = new Object();
    private final long installedVersionCode;
    private final String packageName;

    private Pending pending;
    private File downloaded;

    UpdateManager(Context context, long installedVersionCode) {
        this.context = context.getApplicationContext();
        this.installedVersionCode = installedVersionCode;
        this.packageName = context.getPackageName();
        this.updatesDir = new File(context.getFilesDir(), "updates");
        this.prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!updatesDir.isDirectory() && !updatesDir.mkdirs()) {
            GLog.w("cannot create updates directory");
        }
        loadCached();
    }

    private void loadCached() {
        try {
            String raw = prefs.getString(KEY_PENDING, "");
            if (!raw.isEmpty()) {
                pending = fromJson(new JSONObject(raw));
            }
            String path = prefs.getString(KEY_DOWNLOADED, "");
            if (!path.isEmpty()) {
                File file = new File(path);
                if (file.isFile() && pending != null
                        && file.getName().equals(apkName(pending.versionCode))) {
                    downloaded = file;
                } else if (!file.isFile()) {
                    prefs.edit().remove(KEY_DOWNLOADED).apply();
                }
            }
        } catch (Exception e) {
            GLog.e("cannot load cached app update", e);
        }
    }

    boolean isAvailable() {
        synchronized (lock) {
            return pending != null && pending.versionCode > installedVersionCode;
        }
    }

    /** Result of the latest check, as embedded in the bridge State object. */
    JSONObject stateJson() {
        synchronized (lock) {
            try {
                JSONObject state = new JSONObject();
                boolean available = pending != null
                        && pending.versionCode > installedVersionCode;
                state.put("available", available);
                state.put("version", pending == null ? "" : pending.versionName);
                state.put("notes", pending == null ? "" : pending.notes);
                boolean hasFile = available && downloaded != null && downloaded.isFile();
                state.put("downloaded", hasFile);
                state.put("canInstall", hasFile);
                state.put("manualUrl", pending == null ? "" : pending.apkUrl);
                return state;
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    /**
     * Fetches and validates android.json (and android.json.sig when present).
     * Returns true when a strictly newer versionCode is offered.
     */
    boolean check(String manifestUrl, PublicKey publicKey) throws UpdateFailure {
        if (manifestUrl == null || manifestUrl.trim().isEmpty()) {
            throw new UpdateFailure("未配置应用更新地址（androidManifestUrl）");
        }
        String url = manifestUrl.trim();
        byte[] manifestBytes;
        try {
            manifestBytes = Downloader.fetch(url, MAX_MANIFEST_BYTES);
        } catch (IOException e) {
            throw new UpdateFailure("无法获取 android.json: " + safeMessage(e), e);
        }

        PublicKey key = publicKey;
        try {
            byte[] sig = Downloader.fetch(Downloader.signatureUrl(url), MAX_SIGNATURE_BYTES);
            if (key == null) {
                throw new UpdateFailure("缺少 android.json 验签公钥");
            }
            if (!PackCrypto.verifySignatureFile(key, manifestBytes, sig)) {
                throw new UpdateFailure("android.json 签名无效，已拒绝更新");
            }
        } catch (UpdateFailure e) {
            throw e;
        } catch (IOException e) {
            String message = e.getMessage() == null ? "" : e.getMessage();
            if (message.startsWith("HTTP 404") || message.startsWith("HTTP 410")) {
                GLog.w("android.json.sig not published; continuing over HTTPS without "
                        + "manifest signature");
            } else {
                throw new UpdateFailure("无法获取 android.json.sig: " + message, e);
            }
        }

        JSONObject manifest;
        try {
            manifest = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new UpdateFailure("android.json 不是有效 JSON", e);
        }
        Pending candidate = new Pending();
        candidate.versionCode = manifest.optLong("versionCode", -1L);
        if (candidate.versionCode <= 0) {
            throw new UpdateFailure("android.json 缺少有效的 versionCode");
        }
        candidate.versionName = manifest.optString("versionName", "");
        candidate.notes = manifest.optString("notes", "");
        candidate.mandatory = manifest.optBoolean("mandatory", false);
        candidate.size = manifest.optLong("size", 0L);
        candidate.sha256 = manifest.optString("sha256", "").trim().toLowerCase(Locale.ROOT);
        if (!PackCrypto.isSha256Hex(candidate.sha256)) {
            throw new UpdateFailure("android.json 缺少有效的 sha256");
        }
        String apkUrl = manifest.optString("apkUrl", "").trim();
        if (apkUrl.isEmpty()) {
            throw new UpdateFailure("android.json 缺少 apkUrl");
        }
        try {
            candidate.apkUrl = Downloader.resolve(url, apkUrl);
        } catch (IOException e) {
            throw new UpdateFailure("android.json 的 apkUrl 无效", e);
        }

        synchronized (lock) {
            pending = candidate;
            persist();
            if (downloaded != null && pending.versionCode > installedVersionCode
                    && downloaded.isFile()
                    && downloaded.getName().equals(apkName(pending.versionCode))) {
                // keep previously downloaded package for this version
            } else {
                downloaded = null;
                prefs.edit().remove(KEY_DOWNLOADED).apply();
            }
            GLog.i("app update check: remote versionCode " + pending.versionCode
                    + " installed " + installedVersionCode);
            return pending.versionCode > installedVersionCode;
        }
    }

    /**
     * Downloads the pending APK to filesDir/updates and verifies hash, package,
     * versionCode and signer before exposing it for installation.
     */
    File download(Progress progress) throws UpdateFailure {
        Pending snapshot;
        synchronized (lock) {
            snapshot = pending;
            if (snapshot == null) {
                throw new UpdateFailure("请先检查应用更新");
            }
            if (snapshot.versionCode <= installedVersionCode) {
                throw new UpdateFailure("当前已是最新版本");
            }
        }
        String apkUrl = snapshot.apkUrl;
        String sha256 = snapshot.sha256;
        long versionCode = snapshot.versionCode;
        long expectedSize = snapshot.size;

        File part = new File(updatesDir, apkName(versionCode) + ".part");
        File destination = new File(updatesDir, apkName(versionCode));
        try {
            report(progress, "downloading", 0, "正在下载应用更新...");
            Downloader.download(apkUrl, part, expectedSize, new Downloader.Progress() {
                @Override
                public void onProgress(long done, long total) {
                    int percent = total > 0 ? (int) Math.min(75L, done * 75L / total) : 0;
                    report(progress, "downloading", percent,
                            "正在下载应用更新... " + formatBytes(done)
                                    + (total > 0 ? " / " + formatBytes(total) : ""));
                }
            });
            report(progress, "verifying", 78, "正在校验安装包...");
            String actual = PackCrypto.sha256Hex(part);
            if (!PackCrypto.sameSha256(actual, sha256)) {
                deleteQuietly(part);
                throw new UpdateFailure("安装包 SHA-256 校验失败");
            }
            if (expectedSize > 0 && part.length() != expectedSize) {
                deleteQuietly(part);
                throw new UpdateFailure("安装包大小与清单不一致");
            }
            verifyCandidateApk(part, versionCode);
            if (destination.exists() && !destination.delete()) {
                throw new UpdateFailure("无法替换旧的安装包");
            }
            if (!part.renameTo(destination)) {
                throw new UpdateFailure("无法保存安装包");
            }
            synchronized (lock) {
                downloaded = destination;
                prefs.edit().putString(KEY_DOWNLOADED, destination.getAbsolutePath()).apply();
            }
            report(progress, "done", 100, "安装包已下载，可以安装");
            return destination;
        } catch (UpdateFailure e) {
            if (!part.equals(destination)) {
                deleteQuietly(part);
            }
            throw e;
        } catch (IOException e) {
            deleteQuietly(part);
            throw new UpdateFailure("下载安装包失败: " + safeMessage(e), e);
        }
    }

    /** Re-validates the downloaded package immediately before installing. */
    File verifiedDownloadedFile() throws UpdateFailure {
        File file;
        long versionCode;
        String sha256;
        synchronized (lock) {
            file = downloaded;
            if (pending == null) {
                throw new UpdateFailure("请先检查应用更新");
            }
            versionCode = pending.versionCode;
            sha256 = pending.sha256;
        }
        if (file == null || !file.isFile()) {
            throw new UpdateFailure("请先下载应用更新");
        }
        try {
            if (!PackCrypto.sameSha256(PackCrypto.sha256Hex(file), sha256)) {
                deleteQuietly(file);
                synchronized (lock) {
                    downloaded = null;
                    prefs.edit().remove(KEY_DOWNLOADED).apply();
                }
                throw new UpdateFailure("安装包已损坏，请重新下载");
            }
        } catch (IOException e) {
            throw new UpdateFailure("无法读取安装包: " + safeMessage(e), e);
        }
        verifyCandidateApk(file, versionCode);
        return file;
    }

    private void verifyCandidateApk(File apk, long expectedVersionCode) throws UpdateFailure {
        PackageManager pm = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo archive;
        PackageInfo installed;
        try {
            archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            installed = pm.getPackageInfo(packageName, flags);
        } catch (Exception e) {
            throw new UpdateFailure("无法解析安装包: " + safeMessage(e), e);
        }
        if (archive == null) {
            throw new UpdateFailure("无法解析安装包（文件损坏或不是 APK）");
        }
        if (!packageName.equals(archive.packageName)) {
            throw new UpdateFailure("安装包包名与当前应用不一致");
        }
        long archiveVersion = Build.VERSION.SDK_INT >= 28
                ? archive.getLongVersionCode() : archive.versionCode;
        if (archiveVersion != expectedVersionCode) {
            throw new UpdateFailure("安装包 versionCode 与清单不一致");
        }
        if (archiveVersion <= installedVersionCode) {
            throw new UpdateFailure("拒绝安装降级版本");
        }
        String archiveSigner = signerSha256(archive);
        String installedSigner = signerSha256(installed);
        if (archiveSigner == null || installedSigner == null
                || !archiveSigner.equals(installedSigner)) {
            throw new UpdateFailure("安装包签名与当前应用不一致，已拒绝安装");
        }
    }

    @android.annotation.TargetApi(28)
    private static Signature signer28(PackageInfo info) {
        try {
            SigningInfo signingInfo = info.signingInfo;
            if (signingInfo != null) {
                Signature[] signers = signingInfo.getApkContentsSigners();
                if (signers != null && signers.length > 0) {
                    return signers[0];
                }
            }
        } catch (Exception e) {
            GLog.w("cannot read API 28 signer info: " + e.getMessage());
        }
        return null;
    }

    private static String signerSha256(PackageInfo info) {
        try {
            Signature signature = null;
            if (Build.VERSION.SDK_INT >= 28) {
                signature = signer28(info);
            }
            if (signature == null && info.signatures != null && info.signatures.length > 0) {
                signature = info.signatures[0];
            }
            if (signature == null) {
                return null;
            }
            return PackCrypto.sha256Hex(signature.toByteArray());
        } catch (Exception e) {
            GLog.e("cannot read signer", e);
            return null;
        }
    }

    private void persist() {
        synchronized (lock) {
            if (pending == null) {
                prefs.edit().remove(KEY_PENDING).apply();
                return;
            }
            try {
                JSONObject object = new JSONObject();
                object.put("versionCode", pending.versionCode);
                object.put("versionName", pending.versionName);
                object.put("apkUrl", pending.apkUrl);
                object.put("sha256", pending.sha256);
                object.put("notes", pending.notes);
                object.put("size", pending.size);
                object.put("mandatory", pending.mandatory);
                prefs.edit().putString(KEY_PENDING, object.toString()).apply();
            } catch (Exception e) {
                GLog.e("cannot persist app update manifest", e);
            }
        }
    }

    private static Pending fromJson(JSONObject object) {
        Pending pending = new Pending();
        pending.versionCode = object.optLong("versionCode", -1L);
        pending.versionName = object.optString("versionName", "");
        pending.apkUrl = object.optString("apkUrl", "");
        pending.sha256 = object.optString("sha256", "");
        pending.notes = object.optString("notes", "");
        pending.size = object.optLong("size", 0L);
        pending.mandatory = object.optBoolean("mandatory", false);
        return pending;
    }

    private static String apkName(long versionCode) {
        return "GTSP-" + versionCode + ".apk";
    }

    private static void report(Progress progress, String phase, int percent, String message) {
        if (progress != null) {
            progress.update(phase, Math.max(0, Math.min(100, percent)), message);
        }
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists() && !file.delete()) {
            GLog.w("cannot delete " + file);
        }
    }

    private static String formatBytes(long bytes) {
        if (bytes >= 1024L * 1024L) {
            return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0));
        }
        if (bytes >= 1024L) {
            return String.format(Locale.US, "%.0f KB", bytes / 1024.0);
        }
        return bytes + " B";
    }

    private static String safeMessage(Throwable error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return error.getClass().getSimpleName();
        }
        return message;
    }
}
