package com.xiaoyanzi.stronghold;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.PublicKey;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * @JavascriptInterface exposed to gts.local as window.GTSPNative. Every method
 * returns a JSON string. Long operations are queued on a single worker thread
 * and only update the shared state; native-bridge.js polls stateJson().
 */
public final class GTSPNative {

    public static final String JS_NAME = "GTSPNative";
    public static final int REQ_IMPORT = 4101;
    public static final int REQ_INSTALL_PERMISSION = 4102;

    private static final int MAX_INDEX_BYTES = 8 * 1024 * 1024;
    private static final int MAX_INDEX_SIG_BYTES = 64 * 1024;
    private static final long MAX_IMPORT_BYTES = 2L * 1024 * 1024 * 1024;
    private static final String SETTINGS_PREFS = "gtsp_settings";

    private final MainActivity activity;
    private final Context context;
    private final WebView webView;
    private final PackStore store;
    private final UpdateManager updates;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final SharedPreferences settingsPrefs;
    private final Object lock = new Object();
    private final String packageName;
    private final long versionCode;
    private final String versionName;

    private volatile boolean busy;
    private volatile String phase = "idle";
    private volatile int percent;
    private volatile String message = "";
    private volatile String error = "";

    private volatile int latestPackVersion;
    private volatile String latestDataVersion = "";
    private volatile boolean packUpdateAvailable;
    private volatile String packNotes = "";
    private volatile IndexEntry pendingPack;

    private volatile String packIndexUrl = "";
    private volatile String appUpdateUrl = "";
    private volatile String androidManifestUrl = "";
    private volatile boolean allowUnsignedLocalPacks;
    private volatile boolean autoCheckPacks = true;
    private volatile boolean autoCheckUpdates = true;

    private static final class IndexEntry {
        int packVersion;
        int fromPackVersion;
        String type = "full";
        String url = "";
        long size;
        String sha256 = "";
        String dataVersion = "";
        String versionLabel = "";
        String notes = "";
        long minAndroidVersionCode;
        String basePackJsonSha256 = "";
    }

    GTSPNative(MainActivity activity, WebView webView, PackStore store) {
        this.activity = activity;
        this.context = activity.getApplicationContext();
        this.webView = webView;
        this.store = store;
        this.settingsPrefs = context.getSharedPreferences(SETTINGS_PREFS, Context.MODE_PRIVATE);
        this.packageName = context.getPackageName();
        long code = 0L;
        String name = "";
        try {
            PackageInfo info = context.getPackageManager()
                    .getPackageInfo(packageName, 0);
            code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            name = info.versionName == null ? "" : info.versionName;
        } catch (Exception e) {
            GLog.e("cannot read app version", e);
        }
        this.versionCode = code;
        this.versionName = name;
        this.updates = new UpdateManager(context, code);
        loadSettings();
    }

    // ------------------------------------------------------------------
    // JavaScript interface
    // ------------------------------------------------------------------

    @JavascriptInterface
    public String stateJson() {
        return buildState().toString();
    }

    @JavascriptInterface
    public String versionJson() {
        try {
            JSONObject object = new JSONObject();
            object.put("platform", "android");
            object.put("packageName", packageName);
            object.put("versionCode", versionCode);
            object.put("versionName", versionName);
            object.put("minSdkVersion", 24);
            object.put("targetSdkVersion", 35);
            object.put("nativeBridge", JS_NAME);
            return object.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    @JavascriptInterface
    public String checkPack() {
        if (!startOp("checking", "正在检查资源包...")) {
            return stateJson();
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    checkIndexSync(currentPackIndexUrl());
                    IndexEntry chosen = pendingPack;
                    if (chosen == null) {
                        if (!store.hasValidPack()) {
                            finish("索引中没有适用于当前应用的资源包");
                        } else {
                            finish("资源包已是最新版本");
                        }
                    } else {
                        finish("发现资源包 v" + chosen.packVersion
                                + (chosen.versionLabel.isEmpty() ? "" : " " + chosen.versionLabel));
                    }
                } catch (PackStore.PackFailure e) {
                    fail(e.getMessage());
                } catch (Exception e) {
                    fail("检查资源包失败: " + safeMessage(e));
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String downloadPack(String indexUrl) {
        if (indexUrl != null && !indexUrl.trim().isEmpty()) {
            try {
                packIndexUrl = validateUrl(indexUrl.trim(), "资源包索引地址");
                settingsPrefs.edit().putString("packIndexUrl", packIndexUrl).apply();
            } catch (IllegalArgumentException e) {
                return stateWithError(e.getMessage());
            }
        }
        if (!startOp("checking", "正在准备下载资源包...")) {
            return stateJson();
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                File zip = null;
                try {
                    String indexUrl = currentPackIndexUrl();
                    setPhase("checking", 0, "正在获取资源包索引...");
                    checkIndexSync(indexUrl);
                    final IndexEntry chosen = pendingPack;
                    if (chosen == null) {
                        if (!store.hasValidPack()) {
                            fail("索引中没有适用于当前应用的资源包");
                        } else {
                            finish("资源包已是最新版本");
                        }
                        return;
                    }
                    if (chosen.url.isEmpty()) {
                        throw new PackStore.PackFailure("索引中的资源包地址为空");
                    }
                    if (!PackCrypto.isSha256Hex(chosen.sha256)) {
                        throw new PackStore.PackFailure("索引中的资源包缺少 sha256，已拒绝下载");
                    }
                    zip = new File(store.downloadsDir(),
                            "pack-" + chosen.packVersion + "-" + System.currentTimeMillis() + ".zip");
                    final File downloadFile = zip;
                    setPhase("downloading", 0, "正在下载资源包 v" + chosen.packVersion + "...");
                    Downloader.download(chosen.url, downloadFile, chosen.size, new Downloader.Progress() {
                        @Override
                        public void onProgress(long done, long total) {
                            int pct = total > 0 ? (int) Math.min(70L, done * 70L / total) : 0;
                            setPhase("downloading", pct, "正在下载资源包 v" + chosen.packVersion
                                    + "... " + formatBytes(done)
                                    + (total > 0 ? " / " + formatBytes(total) : ""));
                        }
                    });
                    setPhase("verifying", 72, "正在校验下载文件...");
                    String actual = PackCrypto.sha256Hex(downloadFile);
                    if (!PackCrypto.sameSha256(actual, chosen.sha256)) {
                        throw new PackStore.PackFailure("资源包 SHA-256 校验失败，已拒绝安装");
                    }
                    store.installZip(downloadFile, false, new PackStore.Progress() {
                        @Override
                        public void update(String currentPhase, int pct, String msg) {
                            setPhase(currentPhase, 75 + Math.max(0, Math.min(100, pct)) / 4, msg);
                        }
                    });
                    finish("资源包已更新到 v" + chosen.packVersion);
                    reloadOnUiThread();
                } catch (PackStore.PackFailure e) {
                    fail(e.getMessage());
                } catch (IOException e) {
                    fail("下载资源包失败: " + safeMessage(e));
                } catch (Exception e) {
                    fail("资源包更新失败: " + safeMessage(e));
                } finally {
                    if (zip != null && zip.exists() && !zip.delete()) {
                        GLog.w("cannot delete downloaded pack zip");
                    }
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String importPack() {
        synchronized (lock) {
            if (busy) {
                return stateJson();
            }
            busy = true;
            phase = "idle";
            percent = 0;
            message = "请选择资源包文件...";
            error = "";
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (!activity.startImportPicker()) {
                    resetIdle("无法打开文件选择器");
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String rollbackPack() {
        if (!startOp("applying", "正在回滚资源包...")) {
            return stateJson();
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    boolean ok = store.rollback(new PackStore.Progress() {
                        @Override
                        public void update(String currentPhase, int pct, String msg) {
                            setPhase(currentPhase, pct, msg);
                        }
                    });
                    if (ok) {
                        finish("已回滚到上一版本");
                        reloadOnUiThread();
                    } else {
                        fail("没有可回滚的版本");
                    }
                } catch (PackStore.PackFailure e) {
                    fail(e.getMessage());
                } catch (Exception e) {
                    fail("回滚失败: " + safeMessage(e));
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String checkAppUpdate() {
        if (!startOp("checking", "正在检查应用更新...")) {
            return stateJson();
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    boolean available = updates.check(androidManifestUrl, store.publicKeyOrNull());
                    if (available) {
                        JSONObject update = updates.stateJson();
                        String version = update.optString("version", "");
                        finish("发现新版本 " + (version.isEmpty()
                                ? String.valueOf(update.optLong("versionCode", 0)) : version));
                    } else {
                        finish("应用已是最新版本");
                    }
                } catch (UpdateManager.UpdateFailure e) {
                    fail(e.getMessage());
                } catch (Exception e) {
                    fail("检查应用更新失败: " + safeMessage(e));
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String downloadApk() {
        if (!startOp("downloading", "正在准备下载应用更新...")) {
            return stateJson();
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    if (!updates.isAvailable()) {
                        setPhase("checking", 0, "正在检查应用更新...");
                        updates.check(androidManifestUrl, store.publicKeyOrNull());
                    }
                    if (!updates.isAvailable()) {
                        finish("应用已是最新版本");
                        return;
                    }
                    updates.download(new UpdateManager.Progress() {
                        @Override
                        public void update(String currentPhase, int pct, String msg) {
                            setPhase("done".equals(currentPhase) ? "verifying" : currentPhase,
                                    pct, msg);
                        }
                    });
                    finish("安装包已下载，可以安装");
                } catch (UpdateManager.UpdateFailure e) {
                    fail(e.getMessage());
                } catch (Exception e) {
                    fail("下载应用更新失败: " + safeMessage(e));
                }
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String installApk() {
        synchronized (lock) {
            if (busy) {
                return stateJson();
            }
            busy = true;
            phase = "applying";
            percent = 0;
            message = "正在校验安装包...";
            error = "";
        }
        worker.execute(new Runnable() {
            @Override
            public void run() {
                File apk;
                try {
                    apk = updates.verifiedDownloadedFile();
                } catch (UpdateManager.UpdateFailure e) {
                    fail(e.getMessage());
                    return;
                } catch (Exception e) {
                    fail("校验安装包失败: " + safeMessage(e));
                    return;
                }
                final File file = apk;
                activity.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        activity.launchInstaller(file);
                    }
                });
            }
        });
        return stateJson();
    }

    @JavascriptInterface
    public String setSettings(String json) {
        try {
            JSONObject object = new JSONObject(json == null ? "{}" : json);
            String newPack = packIndexUrl;
            String newApp = appUpdateUrl;
            String newManifest = androidManifestUrl;
            boolean newAllowUnsigned = allowUnsignedLocalPacks;
            boolean newAutoPacks = autoCheckPacks;
            boolean newAutoUpdates = autoCheckUpdates;

            if (object.has("packIndexUrl")) {
                newPack = validateUrl(object.optString("packIndexUrl", ""), "资源包索引地址");
            }
            if (object.has("appUpdateUrl")) {
                newApp = validateUrl(object.optString("appUpdateUrl", ""), "应用更新地址");
            }
            if (object.has("androidManifestUrl")) {
                newManifest = validateUrl(object.optString("androidManifestUrl", ""),
                        "android.json 地址");
            }
            JSONObject appUpdate = object.optJSONObject("appUpdate");
            if (appUpdate != null && appUpdate.has("url")) {
                newApp = validateUrl(appUpdate.optString("url", ""), "应用更新地址");
            }
            if (object.has("allowUnsignedLocalPacks")) {
                newAllowUnsigned = object.optBoolean("allowUnsignedLocalPacks");
            }
            if (object.has("autoCheckPacks")) {
                newAutoPacks = object.optBoolean("autoCheckPacks");
            }
            if (object.has("autoCheckUpdates")) {
                newAutoUpdates = object.optBoolean("autoCheckUpdates");
            }

            packIndexUrl = newPack;
            appUpdateUrl = newApp;
            androidManifestUrl = newManifest;
            allowUnsignedLocalPacks = newAllowUnsigned;
            autoCheckPacks = newAutoPacks;
            autoCheckUpdates = newAutoUpdates;
            settingsPrefs.edit()
                    .putString("packIndexUrl", newPack)
                    .putString("appUpdateUrl", newApp)
                    .putString("androidManifestUrl", newManifest)
                    .putBoolean("allowUnsignedLocalPacks", newAllowUnsigned)
                    .putBoolean("autoCheckPacks", newAutoPacks)
                    .putBoolean("autoCheckUpdates", newAutoUpdates)
                    .apply();
            synchronized (lock) {
                message = "设置已保存";
                error = "";
            }
        } catch (IllegalArgumentException e) {
            return stateWithError(e.getMessage());
        } catch (Exception e) {
            return stateWithError("设置保存失败: " + safeMessage(e));
        }
        return stateJson();
    }

    @JavascriptInterface
    public String openUrl(String url) {
        try {
            final String checked = validateExternalUrl(url);
            // Baidu's mobile share page force-launches its app. Handle it in
            // the activity so users without the app get an explanation rather
            // than a browser error page.
            if (isBaiduShareUrl(checked)) {
                return activity.openBaiduShare(checked);
            }
            activity.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(checked));
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(intent);
                    } catch (Exception e) {
                        GLog.e("cannot open external url", e);
                    }
                }
            });
            return okJson(true, "");
        } catch (IllegalArgumentException e) {
            return okJson(false, e.getMessage());
        }
    }

    private static boolean isBaiduShareUrl(String value) {
        try {
            URL url = new URL(value);
            String host = url.getHost() == null ? "" : url.getHost().toLowerCase(Locale.ROOT);
            return host.equals("pan.baidu.com") || host.equals("yun.baidu.com");
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public String openLogs() {
        final String text = GLog.tail(400);
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.showLogsDialog(text);
            }
        });
        return okJson(true, "");
    }

    // Aliases matching docs/BRIDGE.md method names, in case the web adapter
    // calls the native names directly.
    @JavascriptInterface
    public String getState() {
        return stateJson();
    }

    @JavascriptInterface
    public String downloadAppUpdate() {
        return downloadApk();
    }

    @JavascriptInterface
    public String installAppUpdate() {
        return installApk();
    }

    @JavascriptInterface
    public String openExternal(String url) {
        return openUrl(url);
    }

    // ------------------------------------------------------------------
    // Activity callbacks
    // ------------------------------------------------------------------

    void onImportPicked(final Uri uri) {
        if (uri == null) {
            resetIdle("未选择资源包");
            return;
        }
        setPhase("verifying", 0, "正在读取资源包...");
        worker.execute(new Runnable() {
            @Override
            public void run() {
                File zip = null;
                try {
                    zip = new File(store.stagingDir(),
                            "import-" + System.currentTimeMillis() + ".zip");
                    copyUri(uri, zip);
                    if (zip.length() == 0) {
                        throw new IOException("所选文件为空");
                    }
                    setPhase("verifying", 0, "正在校验资源包...");
                    installLocalZip(zip, false);
                } catch (IOException e) {
                    if (zip != null && zip.exists() && !zip.delete()) {
                        GLog.w("cannot delete import copy");
                    }
                    fail("无法读取所选文件: " + safeMessage(e));
                }
            }
        });
    }

    void onImportCancelled() {
        resetIdle("已取消导入");
    }

    /** Called by the activity after returning from unknown-sources settings. */
    void onInstallPermissionReturned(boolean granted) {
        if (!granted) {
            fail("未授予安装未知应用的权限，无法安装更新");
        }
        // If granted, MainActivity immediately retries launchInstaller().
    }

    void onInstallStarted() {
        finish("已打开系统安装程序");
    }

    void onInstallError(String message) {
        fail(message);
    }

    void onInstallPermissionNeeded() {
        finish("请在系统设置中允许本应用安装未知应用，然后返回重试");
    }

    // ------------------------------------------------------------------
    // Index parsing / selection
    // ------------------------------------------------------------------

    private String currentPackIndexUrl() throws PackStore.PackFailure {
        String url = packIndexUrl;
        if (url == null || url.trim().isEmpty()) {
            throw new PackStore.PackFailure("未配置资源包索引地址（packIndexUrl）");
        }
        return url.trim();
    }

    /**
     * Downloads index.json + index.sig, verifies the signature over the raw
     * bytes, parses the canonical index and selects the best update.
     */
    private void checkIndexSync(String indexUrl) throws PackStore.PackFailure {
        if (indexUrl == null || indexUrl.trim().isEmpty()) {
            throw new PackStore.PackFailure("未配置资源包索引地址（packIndexUrl）");
        }
        indexUrl = normalizeIndexUrl(indexUrl.trim());
        pendingPack = null;
        packUpdateAvailable = false;
        setPhase("checking", 0, "正在获取资源包索引...");
        byte[] indexBytes;
        byte[] signature;
        try {
            indexBytes = Downloader.fetch(indexUrl, MAX_INDEX_BYTES);
        } catch (IOException e) {
            throw new PackStore.PackFailure("无法获取资源包索引: " + safeMessage(e), e);
        }
        setPhase("checking", 20, "正在校验资源包索引签名...");
        try {
            signature = Downloader.fetch(Downloader.signatureUrl(indexUrl),
                    MAX_INDEX_SIG_BYTES);
        } catch (IOException e) {
            throw new PackStore.PackFailure("无法获取 index.sig: " + safeMessage(e), e);
        }
        PublicKey key = store.publicKey();
        if (!PackCrypto.verifySignatureFile(key, indexBytes, signature)) {
            throw new PackStore.PackFailure("资源包索引签名无效，已拒绝更新");
        }

        JSONObject root;
        try {
            root = new JSONObject(new String(indexBytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new PackStore.PackFailure("index.json 不是有效 JSON", e);
        }
        int schemaVersion = root.optInt("schemaVersion", 1);
        if (schemaVersion != 1) {
            throw new PackStore.PackFailure("不支持的索引 schemaVersion: " + schemaVersion);
        }
        String packId = root.optString("packId", "gtsp-main");
        if (!"gtsp-main".equals(packId)) {
            throw new PackStore.PackFailure("索引 packId 不匹配: " + packId);
        }
        int rootLatest = root.optInt("latestPackVersion", 0);
        int latestVersion = rootLatest;

        List<IndexEntry> packs = new ArrayList<IndexEntry>();
        JSONArray packArray = root.optJSONArray("packs");
        if (packArray == null) {
            packArray = root.optJSONArray("versions");
        }
        if (packArray == null) {
            packArray = root.optJSONArray("entries");
        }
        if (packArray != null) {
            for (int i = 0; i < packArray.length(); i++) {
                JSONObject object = packArray.optJSONObject(i);
                IndexEntry entry = parseIndexEntry(object, "full", indexUrl);
                if (entry != null) {
                    packs.add(entry);
                    latestVersion = Math.max(latestVersion, entry.packVersion);
                }
            }
        }
        List<IndexEntry> deltas = new ArrayList<IndexEntry>();
        JSONArray deltaArray = root.optJSONArray("deltas");
        if (deltaArray != null) {
            for (int i = 0; i < deltaArray.length(); i++) {
                JSONObject object = deltaArray.optJSONObject(i);
                IndexEntry entry = parseIndexEntry(object, "delta", indexUrl);
                if (entry != null) {
                    deltas.add(entry);
                    latestVersion = Math.max(latestVersion, entry.packVersion);
                }
            }
        }

        // Optional mirror: "latest": {"full": {...}, "deltas": [...]}.
        JSONObject latestObject = root.optJSONObject("latest");
        if (latestObject != null) {
            JSONObject full = latestObject.optJSONObject("full");
            if (full != null) {
                if (!full.has("packVersion") && latestVersion > 0) {
                    try {
                        full.put("packVersion", latestVersion);
                    } catch (Exception ignored) {
                    }
                }
                IndexEntry entry = parseIndexEntry(full, "full", indexUrl);
                if (entry != null) {
                    packs.add(entry);
                    latestVersion = Math.max(latestVersion, entry.packVersion);
                }
            }
            JSONArray deltasMirror = latestObject.optJSONArray("deltas");
            if (deltasMirror != null) {
                for (int i = 0; i < deltasMirror.length(); i++) {
                    IndexEntry entry = parseIndexEntry(deltasMirror.optJSONObject(i),
                            "delta", indexUrl);
                    if (entry != null) {
                        deltas.add(entry);
                        latestVersion = Math.max(latestVersion, entry.packVersion);
                    }
                }
            }
        }

        // Fill delta metadata from the matching full entry when absent.
        for (IndexEntry delta : deltas) {
            for (IndexEntry full : packs) {
                if (full.packVersion != delta.packVersion) {
                    continue;
                }
                if (delta.dataVersion.isEmpty()) {
                    delta.dataVersion = full.dataVersion;
                }
                if (delta.versionLabel.isEmpty()) {
                    delta.versionLabel = full.versionLabel;
                }
                if (delta.notes.isEmpty()) {
                    delta.notes = full.notes;
                }
                if (delta.minAndroidVersionCode <= 0) {
                    delta.minAndroidVersionCode = full.minAndroidVersionCode;
                }
                break;
            }
        }

        String latestDataVersion = "";
        String latestNotes = "";
        IndexEntry latestFull = null;
        for (IndexEntry entry : packs) {
            if (entry.packVersion == latestVersion) {
                if (latestFull == null || entry.size < latestFull.size) {
                    latestFull = entry;
                }
            }
        }
        if (latestFull != null) {
            latestDataVersion = latestFull.dataVersion;
            latestNotes = latestFull.notes;
        }
        for (IndexEntry entry : packs) {
            if (latestDataVersion.isEmpty() && !entry.dataVersion.isEmpty()) {
                latestDataVersion = entry.dataVersion;
            }
        }

        IndexEntry chosen = selectUpdate(packs, deltas, store.packVersion(), latestVersion);
        pendingPack = chosen;
        latestPackVersion = Math.max(latestVersion, store.packVersion());
        this.latestDataVersion = latestDataVersion;
        packUpdateAvailable = chosen != null;
        packNotes = chosen != null && !chosen.notes.isEmpty() ? chosen.notes : latestNotes;
        setPhase("checking", 100, chosen == null ? "资源包已是最新版本"
                : "发现资源包 v" + chosen.packVersion);
        GLog.i("pack index: latest " + latestVersion + " installed " + store.packVersion()
                + " chosen " + (chosen == null ? "none" : chosen.type + " v" + chosen.packVersion));
    }

    private IndexEntry parseIndexEntry(JSONObject object, String type, String indexUrl) {
        if (object == null) {
            return null;
        }
        IndexEntry entry = new IndexEntry();
        entry.type = type;
        entry.packVersion = type.equals("delta")
                ? object.optInt("toPackVersion", object.optInt("packVersion", -1))
                : object.optInt("packVersion", -1);
        entry.fromPackVersion = object.optInt("fromPackVersion", -1);
        if (entry.packVersion <= 0) {
            GLog.w("skipping index entry without packVersion");
            return null;
        }
        String url = firstNonEmpty(object, "url", "downloadUrl", "path", "file");
        if (url.isEmpty()) {
            GLog.w("skipping index entry without url");
            return null;
        }
        try {
            entry.url = Downloader.resolve(indexUrl, url);
        } catch (IOException e) {
            GLog.w("skipping index entry with bad url: " + url);
            return null;
        }
        entry.size = optLongAny(object, 0L, "size", "bytes", "length");
        entry.sha256 = firstNonEmpty(object, "sha256", "zipSha256", "archiveSha256")
                .toLowerCase(Locale.ROOT);
        entry.dataVersion = object.optString("dataVersion", "");
        if (entry.dataVersion.isEmpty()) {
            JSONObject meta = object.optJSONObject("meta");
            if (meta != null) {
                entry.dataVersion = meta.optString("dataVersion", "");
            }
        }
        entry.versionLabel = object.optString("versionLabel", "");
        entry.notes = object.optString("notes", "");
        entry.basePackJsonSha256 = object.optString("basePackJsonSha256", "");
        JSONObject minApp = object.optJSONObject("minApp");
        if (minApp != null) {
            entry.minAndroidVersionCode = minApp.optLong("androidVersionCode", 0L);
        } else {
            entry.minAndroidVersionCode = object.optLong("minAndroidVersionCode", 0L);
        }
        if (!PackCrypto.isSha256Hex(entry.sha256)) {
            GLog.w("index entry v" + entry.packVersion + " has no sha256");
        }
        return entry;
    }

    private IndexEntry selectUpdate(List<IndexEntry> packs, List<IndexEntry> deltas,
                                    int current, int latestVersion) {
        List<IndexEntry> fulls = new ArrayList<IndexEntry>();
        for (IndexEntry entry : packs) {
            if (entry.minAndroidVersionCode > 0 && versionCode > 0
                    && versionCode < entry.minAndroidVersionCode) {
                continue;
            }
            if (PackCrypto.isSha256Hex(entry.sha256)) {
                fulls.add(entry);
            }
        }
        List<IndexEntry> deltasOk = new ArrayList<IndexEntry>();
        for (IndexEntry entry : deltas) {
            if (entry.minAndroidVersionCode > 0 && versionCode > 0
                    && versionCode < entry.minAndroidVersionCode) {
                continue;
            }
            if (PackCrypto.isSha256Hex(entry.sha256)) {
                deltasOk.add(entry);
            }
        }
        if (fulls.isEmpty() && deltasOk.isEmpty()) {
            return null;
        }

        if (current <= 0) {
            // First install: prefer the newest full base layer.
            int max = 0;
            for (IndexEntry entry : fulls) {
                max = Math.max(max, entry.packVersion);
            }
            return smallest(fulls, max);
        }
        if (latestVersion <= current) {
            return null;
        }
        IndexEntry delta = smallest(deltasOk, latestVersion, current);
        if (delta != null) {
            return delta;
        }
        IndexEntry full = smallest(fulls, latestVersion);
        if (full != null) {
            return full;
        }
        // Reachable fallback: highest delta from the installed version, then
        // any newer full pack.
        int bestTo = -1;
        for (IndexEntry entry : deltasOk) {
            if (entry.fromPackVersion == current && entry.packVersion > current) {
                bestTo = Math.max(bestTo, entry.packVersion);
            }
        }
        if (bestTo > current) {
            IndexEntry best = smallest(deltasOk, bestTo, current);
            if (best != null) {
                return best;
            }
        }
        int bestFull = -1;
        for (IndexEntry entry : fulls) {
            if (entry.packVersion > current) {
                bestFull = Math.max(bestFull, entry.packVersion);
            }
        }
        return bestFull > current ? smallest(fulls, bestFull) : null;
    }

    private static IndexEntry smallest(List<IndexEntry> entries, int packVersion,
                                       int fromVersion) {
        IndexEntry best = null;
        for (IndexEntry entry : entries) {
            if (entry.packVersion != packVersion) {
                continue;
            }
            if (fromVersion >= 0 && entry.fromPackVersion != fromVersion) {
                continue;
            }
            if (best == null || entry.size < best.size) {
                best = entry;
            }
        }
        return best;
    }

    private static IndexEntry smallest(List<IndexEntry> entries, int packVersion) {
        return smallest(entries, packVersion, -1);
    }

    // ------------------------------------------------------------------
    // Local import
    // ------------------------------------------------------------------

    private void installLocalZip(final File zip, final boolean allowUnsigned) {
        try {
            store.installZip(zip, allowUnsigned, new PackStore.Progress() {
                @Override
                public void update(String currentPhase, int pct, String msg) {
                    setPhase(currentPhase, pct, msg);
                }
            });
            if (zip.exists() && !zip.delete()) {
                GLog.w("cannot delete imported pack zip");
            }
            finish("资源包已导入");
            reloadOnUiThread();
        } catch (PackStore.UnsignedPackException e) {
            if (allowUnsigned) {
                deleteQuietly(zip);
                fail("未签名资源包导入失败");
                return;
            }
            if (!allowUnsignedLocalPacks) {
                deleteQuietly(zip);
                fail("资源包未签名，已拒绝导入（可在设置中允许未签名本地包）");
                return;
            }
            setPhase("idle", 0, "资源包未签名，等待确认...");
            activity.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    new AlertDialog.Builder(activity)
                            .setTitle("未签名的资源包")
                            .setMessage("该资源包没有有效的签名。只有在你完全信任其来源时才应导入。是否继续？")
                            .setPositiveButton("继续导入", new DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(DialogInterface dialog, int which) {
                                    setPhase("verifying", 0, "正在导入未签名资源包...");
                                    worker.execute(new Runnable() {
                                        @Override
                                        public void run() {
                                            installLocalZip(zip, true);
                                        }
                                    });
                                }
                            })
                            .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(DialogInterface dialog, int which) {
                                    deleteQuietly(zip);
                                    resetIdle("已取消导入");
                                }
                            })
                            .setCancelable(false)
                            .show();
                }
            });
        } catch (PackStore.PackFailure e) {
            deleteQuietly(zip);
            fail(e.getMessage());
        } catch (Exception e) {
            deleteQuietly(zip);
            fail("导入资源包失败: " + safeMessage(e));
        }
    }

    private void copyUri(Uri uri, File destination) throws IOException {
        InputStream in = null;
        OutputStream out = null;
        long total = 0L;
        try {
            in = context.getContentResolver().openInputStream(uri);
            if (in == null) {
                throw new IOException("无法打开所选文件");
            }
            out = new FileOutputStream(destination, false);
            byte[] buffer = new byte[64 * 1024];
            int read;
            long lastReport = 0L;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_IMPORT_BYTES) {
                    throw new IOException("资源包超过 2GB 限制");
                }
                out.write(buffer, 0, read);
                long now = System.currentTimeMillis();
                if (now - lastReport > 250L) {
                    lastReport = now;
                    setPhase("verifying", 0, "正在读取资源包... " + formatBytes(total));
                }
            }
            out.flush();
        } catch (IOException e) {
            deleteQuietly(destination);
            throw e;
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
        }
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    private void loadSettings() {
        String defPack = "";
        String defApp = "";
        String defManifest = "";
        boolean defAllowUnsigned = false;
        boolean defAutoPacks = true;
        boolean defAutoUpdates = true;
        try {
            byte[] bytes = PackCrypto.readFileFromAssets(context,
                    "web/default-config.json", 256 * 1024);
            if (bytes != null) {
                JSONObject config = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                defPack = config.optString("packIndexUrl", "");
                defManifest = config.optString("androidManifestUrl", "");
                JSONObject appUpdate = config.optJSONObject("appUpdate");
                if (appUpdate != null) {
                    defApp = appUpdate.optString("url", "");
                    if (defManifest.isEmpty()) {
                        defManifest = appUpdate.optString("manifestUrl", "");
                    }
                }
                if (defApp.isEmpty()) {
                    defApp = config.optString("appUpdateUrl", "");
                }
                defAllowUnsigned = config.optBoolean("allowUnsignedLocalPacks", false);
                JSONObject autoCheck = config.optJSONObject("autoCheck");
                if (autoCheck != null) {
                    defAutoPacks = autoCheck.optBoolean("pack", defAutoPacks);
                    defAutoUpdates = autoCheck.optBoolean("app", defAutoUpdates);
                }
                defAutoPacks = config.optBoolean("autoCheckPacks", defAutoPacks);
                defAutoUpdates = config.optBoolean("autoCheckUpdates", defAutoUpdates);
            }
        } catch (Exception e) {
            GLog.w("default-config.json unavailable: " + e.getMessage());
        }
        packIndexUrl = settingsPrefs.getString("packIndexUrl", defPack);
        appUpdateUrl = settingsPrefs.getString("appUpdateUrl", defApp);
        androidManifestUrl = settingsPrefs.getString("androidManifestUrl", defManifest);
        allowUnsignedLocalPacks = settingsPrefs.getBoolean("allowUnsignedLocalPacks",
                defAllowUnsigned);
        autoCheckPacks = settingsPrefs.getBoolean("autoCheckPacks", defAutoPacks);
        autoCheckUpdates = settingsPrefs.getBoolean("autoCheckUpdates", defAutoUpdates);
    }

    private static String normalizeIndexUrl(String value) {
        String url = value;
        if (url.endsWith("/")) {
            return url + "index.json";
        }
        try {
            URL parsed = new URL(url);
            String path = parsed.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) {
                return url + "/index.json";
            }
        } catch (Exception ignored) {
        }
        return url;
    }

    private static String validateUrl(String value, String label) {
        if (value == null) {
            return "";
        }
        String trimmed = value.trim();
        if (trimmed.isEmpty()) {
            return "";
        }
        if (trimmed.length() > 2048) {
            throw new IllegalArgumentException(label + "过长");
        }
        try {
            URL url = new URL(trimmed);
            String scheme = url.getProtocol() == null ? ""
                    : url.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !scheme.equals("http")) {
                throw new IllegalArgumentException(label + "只支持 http/https");
            }
            if (url.getHost() == null || url.getHost().isEmpty()) {
                throw new IllegalArgumentException(label + "缺少主机名");
            }
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalArgumentException(label + "无效");
        }
        return trimmed;
    }

    private static String validateExternalUrl(String value) {
        if (value == null) {
            throw new IllegalArgumentException("链接为空");
        }
        String trimmed = value.trim();
        if (trimmed.isEmpty() || trimmed.length() > 2048) {
            throw new IllegalArgumentException("链接无效");
        }
        try {
            URL url = new URL(trimmed);
            String scheme = url.getProtocol() == null ? ""
                    : url.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !scheme.equals("http")) {
                throw new IllegalArgumentException("只允许打开 http/https 链接");
            }
            return trimmed;
        } catch (IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalArgumentException("链接无效");
        }
    }

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    private JSONObject buildState() {
        JSONObject state = new JSONObject();
        try {
            synchronized (lock) {
                state.put("platform", "android");
                state.put("appVersion", versionName);
                state.put("hasPack", store.hasValidPack());
                state.put("packVersion", store.packVersion());
                state.put("dataVersion", store.dataVersion());
                state.put("versionLabel", store.versionLabel());
                state.put("canRollback", store.canRollback());
                state.put("busy", busy);
                state.put("phase", phase);
                state.put("percent", percent);
                state.put("message", message);
                state.put("error", error);
                int latest = latestPackVersion > 0 ? latestPackVersion : store.packVersion();
                state.put("latestPackVersion", latest);
                state.put("latestDataVersion", latestDataVersion.isEmpty()
                        ? store.dataVersion() : latestDataVersion);
                state.put("packUpdateAvailable", packUpdateAvailable);
                state.put("packNotes", packNotes);
                JSONObject settings = new JSONObject();
                settings.put("packIndexUrl", packIndexUrl);
                settings.put("appUpdateUrl", appUpdateUrl);
                settings.put("androidManifestUrl", androidManifestUrl);
                settings.put("allowUnsignedLocalPacks", allowUnsignedLocalPacks);
                state.put("settings", settings);
                state.put("appUpdate", updates.stateJson());
                state.put("portable", false);
            }
            return state;
        } catch (Exception e) {
            GLog.e("cannot build state json", e);
            try {
                state.put("platform", "android");
                state.put("error", "状态读取失败");
            } catch (Exception ignored) {
            }
            return state;
        }
    }

    private String stateWithError(String userMessage) {
        synchronized (lock) {
            error = userMessage == null ? "操作失败" : userMessage;
        }
        return stateJson();
    }

    private boolean startOp(String newPhase, String initialMessage) {
        synchronized (lock) {
            if (busy) {
                return false;
            }
            busy = true;
            phase = newPhase;
            percent = 0;
            message = initialMessage;
            error = "";
            return true;
        }
    }

    private void setPhase(String newPhase, int newPercent, String newMessage) {
        synchronized (lock) {
            busy = true;
            phase = newPhase;
            percent = Math.max(0, Math.min(100, newPercent));
            message = newMessage == null ? "" : newMessage;
        }
    }

    private void finish(String doneMessage) {
        synchronized (lock) {
            busy = false;
            phase = "done";
            percent = 100;
            message = doneMessage == null ? "" : doneMessage;
            error = "";
        }
    }

    private void fail(String userMessage) {
        synchronized (lock) {
            busy = false;
            phase = "error";
            percent = 0;
            message = "";
            error = userMessage == null ? "操作失败" : userMessage;
        }
        GLog.w("operation failed: " + userMessage);
    }

    private void resetIdle(String idleMessage) {
        synchronized (lock) {
            busy = false;
            phase = "idle";
            percent = 0;
            message = idleMessage == null ? "" : idleMessage;
            error = "";
        }
    }

    private void reloadOnUiThread() {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                activity.reloadMain(true);
            }
        });
    }

    void dispose() {
        worker.shutdownNow();
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static String firstNonEmpty(JSONObject object, String... keys) {
        for (String key : keys) {
            String value = object.optString(key, "");
            if (value != null && !value.trim().isEmpty()) {
                return value.trim();
            }
        }
        return "";
    }

    private static long optLongAny(JSONObject object, long fallback, String... keys) {
        for (String key : keys) {
            if (object.has(key)) {
                return object.optLong(key, fallback);
            }
        }
        return fallback;
    }

    private static String okJson(boolean ok, String errorMessage) {
        try {
            JSONObject object = new JSONObject();
            object.put("ok", ok);
            if (!ok) {
                object.put("error", errorMessage == null ? "操作失败" : errorMessage);
            }
            return object.toString();
        } catch (Exception e) {
            return ok ? "{\"ok\":true}" : "{\"ok\":false}";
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
