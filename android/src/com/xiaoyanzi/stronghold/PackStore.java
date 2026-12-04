package com.xiaoyanzi.stronghold;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.system.Os;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.PublicKey;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * Owns filesDir/gtsp: layered resource packs, effective file map, staging,
 * history snapshots and the three-failed-boots rollback watchdog.
 *
 * Runtime layout:
 *   gtsp/active.json          active layer chain and pack metadata
 *   gtsp/effective.json       path -> {layer,size,sha256}
 *   gtsp/packs/<layer>/       pack.json + pack.sig + payload files
 *   gtsp/staging/             extraction / local import scratch space
 *   gtsp/downloads/           downloaded pack zips
 *   gtsp/history/             snapshots used by rollback
 *   gtsp/logs/                GLog output
 *
 * All mutating methods are synchronized on one lock; reads used by the
 * WebView interceptor go through a volatile immutable map snapshot.
 */
final class PackStore {

    interface Progress {
        void update(String phase, int percent, String message);
    }

    static class PackFailure extends Exception {
        PackFailure(String message) {
            super(message);
        }

        PackFailure(String message, Throwable cause) {
            super(message, cause);
        }
    }

    static final class UnsignedPackException extends PackFailure {
        UnsignedPackException(String message) {
            super(message);
        }
    }

    static final class Entry {
        final String layer;
        final long size;
        final String sha256;
        /** Ciphertext size on disk, or -1 for legacy plaintext packs. */
        final long encSize;
        /** SHA-256 of the ciphertext, or "" for legacy plaintext packs. */
        final String encSha256;

        Entry(String layer, long size, String sha256) {
            this(layer, size, sha256, -1L, "");
        }

        Entry(String layer, long size, String sha256, long encSize, String encSha256) {
            this.layer = layer;
            this.size = size;
            this.sha256 = sha256;
            this.encSize = encSize;
            this.encSha256 = encSha256 == null ? "" : encSha256;
        }

        boolean isEncrypted() {
            return encSize >= 0L && !encSha256.isEmpty();
        }

        /** Size of the stored (ciphertext) bytes on disk. */
        long diskSize() {
            return encSize >= 0L ? encSize : size;
        }
    }

    private static final class Layer {
        String id;
        String type;
        int packVersion;
        String dataVersion;
        String versionLabel;
        long totalBytes;
        int fileCount;
        long activatedAt;
    }

    private static final class Active {
        int schemaVersion = 1;
        String packId = "gtsp-main";
        int packVersion;
        String dataVersion = "";
        String versionLabel = "";
        String activeLayer = "";
        String lastPackJsonSha256 = "";
        String effectiveSha256 = "";
        long activatedAt;
        final ArrayList<Layer> layers = new ArrayList<Layer>();
    }

    private static final class FileSpec {
        final String path;
        long size;
        String sha256;
        long encSize = -1L;
        String encSha256 = "";

        FileSpec(String path) {
            this.path = path;
        }

        boolean hasEncryption() {
            return encSize >= 0L && !encSha256.isEmpty();
        }

        long diskSize() {
            return encSize >= 0L ? encSize : size;
        }

        String diskSha256() {
            return encSize >= 0L ? encSha256 : sha256;
        }
    }

    private static final int MAX_ACTIVE_JSON = 1 * 1024 * 1024;
    private static final int MAX_EFFECTIVE_JSON = 16 * 1024 * 1024;
    private static final int MAX_PACK_JSON = 32 * 1024 * 1024;
    private static final int MAX_SIG_BYTES = 16 * 1024;
    private static final int MAX_ZIP_ENTRIES = 8000;
    private static final long MAX_ENTRY_BYTES = 256L * 1024 * 1024;
    private static final long MAX_TOTAL_BYTES = 2L * 1024 * 1024 * 1024;
    private static final long MAX_COMPRESSION_RATIO = 500L;
    private static final int MAX_HISTORY_SNAPSHOTS = 3;
    private static final int PACK_FORMAT_PLAIN = 1;
    private static final int PACK_FORMAT_ENCRYPTED = 2;
    private static final String BOOT_PREFS = "gtsp_boot";
    private static final String BOOT_ATTEMPTS = "bootAttempts";

    private final Context context;
    private final File root;
    private final File packsDir;
    private final File stagingDir;
    private final File downloadsDir;
    private final File historyDir;
    private final SharedPreferences bootPrefs;

    private final Object mutex = new Object();
    private volatile Active active;
    private Map<String, Entry> effective = Collections.emptyMap();
    private volatile boolean valid;
    private volatile Map<String, Entry> effectiveSnapshot = Collections.emptyMap();

    private final PublicKey packKey;
    private final PackCrypto.CryptoException packKeyError;
    private final long appVersionCode;

    PackStore(Context context) {
        this.context = context.getApplicationContext();
        this.root = new File(context.getFilesDir(), "gtsp");
        this.packsDir = new File(root, "packs");
        this.stagingDir = new File(root, "staging");
        this.downloadsDir = new File(root, "downloads");
        this.historyDir = new File(root, "history");
        this.bootPrefs = context.getSharedPreferences(BOOT_PREFS, Context.MODE_PRIVATE);
        ensureDir(root);
        ensureDir(packsDir);
        ensureDir(stagingDir);
        ensureDir(downloadsDir);
        ensureDir(historyDir);
        ensureDir(new File(context.getFilesDir(), "updates"));

        PublicKey key = null;
        PackCrypto.CryptoException keyError = null;
        try {
            key = PackCrypto.loadPublicKey(context, "web/pack-public.pem");
        } catch (PackCrypto.CryptoException e) {
            keyError = e;
            GLog.e("pack public key unavailable", e);
        }
        this.packKey = key;
        this.packKeyError = keyError;

        long code = 0L;
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception e) {
            GLog.e("cannot read own versionCode", e);
        }
        this.appVersionCode = code;

        reload();
    }

    PublicKey publicKey() throws PackFailure {
        if (packKey == null) {
            throw new PackFailure("缺少资源包签名公钥（assets/web/pack-public.pem）",
                    packKeyError);
        }
        return packKey;
    }

    PublicKey publicKeyOrNull() {
        return packKey;
    }

    File downloadsDir() {
        return downloadsDir;
    }

    File stagingDir() {
        return stagingDir;
    }

    File updatesDir() {
        return new File(context.getFilesDir(), "updates");
    }

    synchronized boolean reload() {
        synchronized (mutex) {
            active = null;
            effective = Collections.emptyMap();
            effectiveSnapshot = Collections.emptyMap();
            valid = false;
            try {
                Active loaded = readActive();
                if (loaded == null) {
                    return false;
                }
                Map<String, Entry> map = readEffective(loaded);
                if (!verifyStateHashes(loaded)) {
                    GLog.w("active/effective hashes mismatch; rebuilding from layer manifests");
                    map = replayLayers(loaded);
                    if (map.isEmpty()) {
                        return false;
                    }
                    Layer head = loaded.layers.get(loaded.layers.size() - 1);
                    loaded.activeLayer = head.id;
                    byte[] headPackJson = PackCrypto.readFile(
                            new File(new File(packsDir, head.id), "pack.json"), MAX_PACK_JSON);
                    writeState(loaded, map, headPackJson);
                }
                if (!validateLayerFiles(loaded, map)) {
                    GLog.w("active pack is missing files; treating as invalid");
                    return false;
                }
                active = loaded;
                effective = Collections.unmodifiableMap(map);
                effectiveSnapshot = effective;
                valid = true;
                return true;
            } catch (Exception e) {
                GLog.e("cannot load active pack state", e);
                return false;
            }
        }
    }

    boolean hasValidPack() {
        return valid && active != null;
    }

    int packVersion() {
        Active a = active;
        return a == null ? 0 : a.packVersion;
    }

    String dataVersion() {
        Active a = active;
        return a == null ? "" : a.dataVersion;
    }

    String versionLabel() {
        Active a = active;
        return a == null ? "" : a.versionLabel;
    }

    boolean canRollback() {
        Active a = active;
        return a != null && (a.layers.size() > 1 || latestSnapshot() != null);
    }

    int layerCount() {
        Active a = active;
        return a == null ? 0 : a.layers.size();
    }

    Map<String, Entry> effectiveMap() {
        return effectiveSnapshot;
    }

    Entry entryFor(String relativePath) {
        if (!isSafeRelativePath(relativePath)) {
            return null;
        }
        return effectiveSnapshot.get(relativePath);
    }

    /** Resolves a mapped pack path, always inside filesDir/gtsp/packs. */
    File resolve(String relativePath) {
        if (!isSafeRelativePath(relativePath)) {
            return null;
        }
        Map<String, Entry> map = effectiveSnapshot;
        Entry entry = map.get(relativePath);
        if (entry == null) {
            return null;
        }
        File layerDir = new File(packsDir, entry.layer);
        File file = new File(layerDir, relativePath);
        try {
            String base = layerDir.getCanonicalPath() + File.separator;
            if (!file.getCanonicalPath().startsWith(base)) {
                return null;
            }
        } catch (IOException e) {
            return null;
        }
        return file;
    }

    // ------------------------------------------------------------------
    // Boot watchdog
    // ------------------------------------------------------------------

    /** Call once per process launch before deciding setup vs index. */
    void beginBoot() {
        synchronized (mutex) {
            if (!hasValidPack()) {
                bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
                return;
            }
            int attempts = bootPrefs.getInt(BOOT_ATTEMPTS, 0) + 1;
            if (attempts < 3) {
                bootPrefs.edit().putInt(BOOT_ATTEMPTS, attempts).apply();
                GLog.i("boot attempt " + attempts);
                return;
            }
            GLog.w("three consecutive boot failures; rolling back one layer");
            boolean rolledBack = false;
            try {
                rolledBack = rollbackInternal(null);
            } catch (Exception e) {
                GLog.e("automatic rollback failed", e);
            }
            bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
            if (!rolledBack) {
                deactivate("连续三次启动失败，已停用资源包");
            } else {
                GLog.i("automatic rollback succeeded");
            }
        }
    }

    void bootSucceeded() {
        if (bootPrefs.getInt(BOOT_ATTEMPTS, 0) != 0) {
            bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
        }
    }

    // ------------------------------------------------------------------
    // Install / activate
    // ------------------------------------------------------------------

    /**
     * Verifies and activates a pack zip. Full packs replace the chain; delta
     * packs are appended to the current chain and checked against their
     * complete target map.
     *
     * @param allowUnsigned only honoured for local imports; downloaded packs
     *                      always require a valid pack.sig
     */
    void installZip(File zip, boolean allowUnsigned, Progress progress) throws PackFailure {
        synchronized (mutex) {
            if (!zip.isFile()) {
                throw new PackFailure("资源包文件不存在");
            }
            PublicKey key = publicKey();
            File staging = new File(stagingDir, "pack-" + UUID.randomUUID().toString());
            File newLayerDir = null;
            String oldActiveRaw = null;
            String oldEffectiveRaw = null;
            try {
                ensureDir(staging);
                report(progress, "verifying", 0, "正在解压资源包...");
                List<String> payload = extractZip(zip, staging, progress);

                File packJsonFile = new File(staging, "pack.json");
                if (!packJsonFile.isFile()) {
                    throw new PackFailure("资源包缺少 pack.json");
                }
                byte[] packJsonBytes = PackCrypto.readFile(packJsonFile, MAX_PACK_JSON);
                File sigFile = new File(staging, "pack.sig");
                if (!sigFile.isFile()) {
                    if (!allowUnsigned) {
                        throw new UnsignedPackException("资源包未签名");
                    }
                    GLog.w("installing unsigned local pack (user explicitly allowed)");
                } else {
                    byte[] sig = PackCrypto.readFile(sigFile, MAX_SIG_BYTES);
                    if (!PackCrypto.verifySignatureFile(key, packJsonBytes, sig)) {
                        throw new PackFailure("资源包签名无效，已拒绝安装");
                    }
                }

                JSONObject pack = parseObject(packJsonBytes, "pack.json");
                int schemaVersion = pack.optInt("schemaVersion", 1);
                if (schemaVersion != 1) {
                    throw new PackFailure("不支持的资源包 schemaVersion: " + schemaVersion);
                }
                String packId = pack.optString("packId", "gtsp-main");
                if (!"gtsp-main".equals(packId)) {
                    throw new PackFailure("资源包 packId 不匹配: " + packId);
                }
                int packFormat = pack.optInt("packFormat", PACK_FORMAT_PLAIN);
                if (packFormat != PACK_FORMAT_PLAIN
                        && packFormat != PACK_FORMAT_ENCRYPTED) {
                    throw new PackFailure("不支持的资源包 packFormat: " + packFormat);
                }
                boolean encrypted = packFormat == PACK_FORMAT_ENCRYPTED;
                if (encrypted) {
                    validateEncryptionBlock(pack);
                }
                String type = pack.optString("type", "full").trim().toLowerCase(Locale.ROOT);
                if (!type.equals("full") && !type.equals("delta")) {
                    throw new PackFailure("未知的资源包类型: " + type);
                }
                int packVersion = pack.optInt("packVersion",
                        pack.optInt("toPackVersion", -1));
                if (packVersion <= 0) {
                    throw new PackFailure("资源包缺少有效的 packVersion/toPackVersion");
                }
                if (pack.has("toPackVersion")
                        && pack.optInt("toPackVersion", -1) != packVersion) {
                    throw new PackFailure("资源包 toPackVersion 与 packVersion 不一致");
                }
                String dataVersion = pack.optString("dataVersion", "");
                String versionLabel = pack.optString("versionLabel", "");
                checkMinApp(pack);

                JSONObject filesObject = pack.optJSONObject("files");
                if (filesObject == null) {
                    throw new PackFailure("资源包缺少 files 清单");
                }
                Map<String, FileSpec> manifest = parseFileMap(filesObject, "files", encrypted);
                if (encrypted) {
                    requireEncryptedSpecs(manifest, "files");
                }

                Set<String> payloadSet = new HashSet<String>(payload);
                if (!payloadSet.equals(manifest.keySet())) {
                    throw new PackFailure("资源包文件清单与压缩包内容不一致");
                }

                Map<String, Entry> computed = new LinkedHashMap<String, Entry>();
                boolean delta = type.equals("delta");
                if (delta) {
                    Active current = active;
                    if (current == null || current.layers.isEmpty()) {
                        throw new PackFailure("增量包需要已安装的资源包");
                    }
                    if (pack.optInt("fromPackVersion", -1) != current.packVersion) {
                        throw new PackFailure("增量包起始版本与当前资源包不匹配");
                    }
                    String baseHash = pack.optString("basePackJsonSha256", "");
                    if (!PackCrypto.isSha256Hex(baseHash)) {
                        throw new PackFailure("增量包缺少 basePackJsonSha256");
                    }
                    Layer head = current.layers.get(current.layers.size() - 1);
                    File headPackJson = new File(new File(packsDir, head.id), "pack.json");
                    String actualBase = PackCrypto.sha256Hex(
                            PackCrypto.readFile(headPackJson, MAX_PACK_JSON));
                    if (!PackCrypto.sameSha256(baseHash, actualBase)) {
                        // A delta produced from the full manifest of this version
                        // cannot match the delta layer's own pack.json when the
                        // current version was itself installed as a delta. The
                        // exact target-map comparison below remains authoritative.
                        GLog.w("delta basePackJsonSha256 differs from head layer pack.json "
                                + "(chained delta); exact target validation still applies");
                    }
                    computed.putAll(effective);
                    if (pack.optJSONObject("target") == null) {
                        throw new PackFailure("增量包缺少完整 target 映射");
                    }
                }

                report(progress, "verifying", 15, "正在校验资源文件...");
                int index = 0;
                int count = Math.max(1, manifest.size());
                for (FileSpec spec : manifest.values()) {
                    File payloadFile = new File(staging, spec.path);
                    if (!payloadFile.isFile()) {
                        throw new PackFailure("资源包缺少文件: " + spec.path);
                    }
                    long actualSize = payloadFile.length();
                    long expectedDiskSize = spec.diskSize();
                    if (expectedDiskSize >= 0 && actualSize != expectedDiskSize) {
                        throw new PackFailure("文件大小不符: " + spec.path
                                + "（" + actualSize + "/" + expectedDiskSize + "）");
                    }
                    String actualHash = PackCrypto.sha256Hex(payloadFile);
                    if (!PackCrypto.sameSha256(spec.diskSha256(), actualHash)) {
                        throw new PackFailure((spec.hasEncryption()
                                ? "密文校验失败: " : "文件校验失败: ") + spec.path);
                    }
                    if (spec.size < 0) {
                        spec.size = actualSize; // legacy plaintext pack only
                    }
                    index++;
                    if (index % 40 == 0 || index == count) {
                        int pct = 15 + (int) (45L * index / count);
                        report(progress, "verifying", pct,
                                "正在校验资源文件 " + index + "/" + count);
                    }
                }

                report(progress, "applying", 62, "正在构建资源层...");
                String layerId = nextLayerId(type, delta, active == null ? 0 : active.packVersion,
                        packVersion);
                for (FileSpec spec : manifest.values()) {
                    computed.put(spec.path, new Entry(layerId, spec.size, spec.sha256,
                            spec.encSize, spec.encSha256));
                }
                JSONArray deletes = pack.optJSONArray("deletes");
                Set<String> deleteSet = new HashSet<String>();
                if (deletes != null) {
                    for (int i = 0; i < deletes.length(); i++) {
                        String path = deletes.optString(i, "");
                        if (!isSafeRelativePath(path)) {
                            throw new PackFailure("删除列表包含非法路径: " + path);
                        }
                        deleteSet.add(path);
                    }
                }
                for (String path : deleteSet) {
                    computed.remove(path);
                }

                JSONObject targetObject = pack.optJSONObject("target");
                Map<String, FileSpec> target;
                if (targetObject != null) {
                    // target maps are plaintext-only in every pack format.
                    target = parseFileMap(targetObject, "target", false);
                } else {
                    target = manifest;
                }
                compareTarget(computed, target);

                newLayerDir = new File(packsDir, layerId);
                if (newLayerDir.exists()) {
                    if (containsLayer(active, layerId)) {
                        throw new PackFailure("该资源包版本已安装: " + layerId);
                    }
                    deleteRecursive(newLayerDir);
                }
                if (!staging.renameTo(newLayerDir)) {
                    throw new PackFailure("无法写入资源层目录");
                }
                staging = null;

                if (active != null) {
                    snapshotHistory();
                    oldActiveRaw = readText(new File(root, "active.json"));
                    oldEffectiveRaw = readText(new File(root, "effective.json"));
                }

                Active next = active == null ? new Active() : copyActive(active);
                if (!delta) {
                    // A full pack starts a new base layer and replaces the chain.
                    next.layers.clear();
                }
                next.packVersion = packVersion;
                next.dataVersion = dataVersion;
                next.versionLabel = versionLabel;
                next.activeLayer = layerId;
                next.activatedAt = System.currentTimeMillis();
                Layer layer = new Layer();
                layer.id = layerId;
                layer.type = type;
                layer.packVersion = packVersion;
                layer.dataVersion = dataVersion;
                layer.versionLabel = versionLabel;
                layer.totalBytes = pack.optLong("totalBytes", 0L);
                layer.fileCount = pack.optInt("fileCount", manifest.size());
                layer.activatedAt = next.activatedAt;
                next.layers.add(layer);

                try {
                    writeState(next, computed, packJsonBytes);
                } catch (IOException writeError) {
                    if (oldActiveRaw != null && oldEffectiveRaw != null) {
                        try {
                            writeActiveRaw(oldActiveRaw);
                            writeEffectiveRaw(oldEffectiveRaw);
                        } catch (IOException restoreError) {
                            GLog.e("cannot restore previous state after failed activation",
                                    restoreError);
                        }
                    }
                    throw writeError;
                }
                active = next;
                effective = Collections.unmodifiableMap(computed);
                effectiveSnapshot = effective;
                valid = true;
                newLayerDir = null; // ownership transferred to the active layer chain
                pruneOrphanLayers();
                bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
                report(progress, "applying", 100, "资源包已激活");
                GLog.i("activated pack layer " + layerId + " packVersion " + packVersion
                        + " files " + computed.size());
            } catch (PackFailure e) {
                throw e;
            } catch (Exception e) {
                throw new PackFailure("资源包安装失败: " + safeMessage(e), e);
            } finally {
                if (staging != null && staging.exists()) {
                    deleteRecursive(staging);
                }
                if (newLayerDir != null && newLayerDir.exists()
                        && !containsLayer(active, newLayerDir.getName())) {
                    // Activation failed after the move: remove the orphan layer.
                    deleteRecursive(newLayerDir);
                }
            }
        }
    }

    /** Rolls back one layer using the newest history snapshot (or replay). */
    boolean rollback(Progress progress) throws PackFailure {
        synchronized (mutex) {
            report(progress, "applying", 0, "正在回滚资源包...");
            boolean ok = rollbackInternal(progress);
            if (ok) {
                report(progress, "applying", 100, "已回滚到上一版本");
            }
            return ok;
        }
    }

    private boolean rollbackInternal(Progress progress) throws PackFailure {
        Active current = active;
        if (current == null) {
            throw new PackFailure("没有可回滚的版本");
        }
        File snapshot = latestSnapshot();
        if (snapshot == null && current.layers.size() < 2) {
            throw new PackFailure("没有可回滚的版本");
        }
        if (snapshot != null) {
            try {
                JSONObject snap = parseObject(PackCrypto.readFile(snapshot, MAX_EFFECTIVE_JSON + MAX_ACTIVE_JSON),
                        "history");
                String activeRaw = snap.optString("active", "");
                String effectiveRaw = snap.optString("effective", "");
                Active previous = parseActiveObject(new JSONObject(activeRaw));
                Map<String, Entry> map = parseEffectiveObject(new JSONObject(effectiveRaw), previous);
                if (validateLayerFiles(previous, map)) {
                    if (progress != null) {
                        report(progress, "applying", 50, "正在恢复上一版本...");
                    }
                    writeEffectiveRaw(effectiveRaw);
                    writeActiveRaw(activeRaw);
                    active = previous;
                    effective = Collections.unmodifiableMap(map);
                    effectiveSnapshot = effective;
                    valid = true;
                    if (!snapshot.delete()) {
                        GLog.w("cannot delete used history snapshot");
                    }
                    pruneOrphanLayers();
                    bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
                    GLog.i("rolled back to packVersion " + previous.packVersion);
                    return true;
                }
                GLog.w("history snapshot is incomplete; rebuilding from layers");
            } catch (Exception e) {
                GLog.e("history snapshot unusable; rebuilding from layers", e);
            }
        }

        // Fallback: drop the last layer and replay the remaining chain.
        Active previous = copyActive(current);
        previous.layers.remove(previous.layers.size() - 1);
        try {
            Map<String, Entry> map = replayLayers(previous);
            if (map.isEmpty()) {
                throw new PackFailure("回滚后的资源映射为空");
            }
            Layer head = previous.layers.get(previous.layers.size() - 1);
            byte[] headPackJson = PackCrypto.readFile(
                    new File(new File(packsDir, head.id), "pack.json"), MAX_PACK_JSON);
            JSONObject headPack = parseObject(headPackJson, "pack.json");
            previous.packVersion = headPack.optInt("packVersion",
                    headPack.optInt("toPackVersion", head.packVersion));
            previous.dataVersion = headPack.optString("dataVersion", previous.dataVersion);
            previous.versionLabel = headPack.optString("versionLabel", previous.versionLabel);
            previous.activeLayer = head.id;
            previous.activatedAt = System.currentTimeMillis();
            if (progress != null) {
                report(progress, "applying", 50, "正在重建资源映射...");
            }
            writeState(previous, map, headPackJson);
            active = previous;
            effective = Collections.unmodifiableMap(map);
            effectiveSnapshot = effective;
            valid = true;
            pruneOrphanLayers();
            bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
            GLog.i("rebuilt and rolled back to packVersion " + previous.packVersion);
            return true;
        } catch (PackFailure e) {
            throw e;
        } catch (Exception e) {
            throw new PackFailure("回滚失败: " + safeMessage(e), e);
        }
    }

    // ------------------------------------------------------------------
    // State serialization
    // ------------------------------------------------------------------

    private Active readActive() throws Exception {
        File file = new File(root, "active.json");
        if (!file.isFile()) {
            return null;
        }
        JSONObject object = parseObject(PackCrypto.readFile(file, MAX_ACTIVE_JSON), "active.json");
        try {
            return parseActiveObject(object);
        } catch (IllegalArgumentException e) {
            GLog.e("invalid active.json", e);
            return null;
        }
    }

    private Active parseActiveObject(JSONObject object) {
        int schema = object.optInt("schemaVersion", 1);
        if (schema != 1) {
            throw new IllegalArgumentException("unsupported active schema " + schema);
        }
        Active result = new Active();
        result.schemaVersion = schema;
        result.packId = object.optString("packId", "gtsp-main");
        result.packVersion = object.optInt("packVersion", 0);
        result.dataVersion = object.optString("dataVersion", "");
        result.versionLabel = object.optString("versionLabel", "");
        result.activeLayer = object.optString("activeLayer", "");
        result.lastPackJsonSha256 = object.optString("lastPackJsonSha256", "");
        result.effectiveSha256 = object.optString("effectiveSha256", "");
        result.activatedAt = object.optLong("activatedAt", 0L);
        JSONArray layers = object.optJSONArray("layers");
        if (layers == null || layers.length() == 0) {
            throw new IllegalArgumentException("active.json has no layers");
        }
        for (int i = 0; i < layers.length(); i++) {
            Object raw = layers.opt(i);
            Layer layer;
            if (raw instanceof String) {
                layer = layerFromId((String) raw);
            } else {
                JSONObject item = layers.optJSONObject(i);
                if (item == null) {
                    throw new IllegalArgumentException("bad layer entry");
                }
                layer = new Layer();
                layer.id = item.optString("id",
                        item.optString("dir", item.optString("name", "")));
                layer.type = item.optString("type",
                        layer.id.startsWith("delta-") ? "delta" : "full");
                layer.packVersion = item.optInt("packVersion", versionFromLayerId(layer.id));
                layer.dataVersion = item.optString("dataVersion", "");
                layer.versionLabel = item.optString("versionLabel", "");
                layer.totalBytes = item.optLong("totalBytes", 0L);
                layer.fileCount = item.optInt("fileCount", 0);
                layer.activatedAt = item.optLong("activatedAt", 0L);
            }
            if (!isSafeLayerId(layer.id)) {
                throw new IllegalArgumentException("bad layer id " + layer.id);
            }
            result.layers.add(layer);
        }
        if (result.activeLayer.isEmpty()) {
            result.activeLayer = result.layers.get(result.layers.size() - 1).id;
        }
        return result;
    }

    private Map<String, Entry> readEffective(Active owner) throws Exception {
        File file = new File(root, "effective.json");
        if (!file.isFile()) {
            throw new IOException("effective.json missing");
        }
        JSONObject object = parseObject(PackCrypto.readFile(file, MAX_EFFECTIVE_JSON), "effective.json");
        return parseEffectiveObject(object, owner);
    }

    private Map<String, Entry> parseEffectiveObject(JSONObject object, Active owner)
            throws PackFailure {
        JSONObject files = object.optJSONObject("files");
        if (files == null) {
            throw new PackFailure("effective.json 缺少 files");
        }
        Set<String> layerIds = new HashSet<String>();
        for (Layer layer : owner.layers) {
            layerIds.add(layer.id);
        }
        if (files.length() == 0) {
            throw new PackFailure("effective.json 为空");
        }
        if (files.length() > MAX_ZIP_ENTRIES) {
            throw new PackFailure("effective.json 条目过多");
        }
        Map<String, Entry> map = new LinkedHashMap<String, Entry>();
        JSONArray names = files.names();
        if (names == null) {
            throw new PackFailure("effective.json 缺少 files");
        }
        for (int i = 0; i < names.length(); i++) {
            String path = names.optString(i, "");
            if (!isSafeRelativePath(path)) {
                throw new PackFailure("effective.json 含非法路径: " + path);
            }
            JSONObject value = files.optJSONObject(path);
            if (value == null) {
                throw new PackFailure("effective.json 条目格式错误: " + path);
            }
            String layer = value.optString("layer", "");
            String sha = value.optString("sha256", "");
            long size = value.optLong("size", -1L);
            long encSize = value.optLong("encSize", -1L);
            String encSha = value.optString("encSha256", "");
            if (!layerIds.contains(layer)) {
                throw new PackFailure("effective.json 引用了未知资源层: " + layer);
            }
            if (!PackCrypto.isSha256Hex(sha)) {
                throw new PackFailure("effective.json 条目缺少 sha256: " + path);
            }
            if (value.has("encSize") || value.has("encSha256")) {
                if (encSize < 28L || !PackCrypto.isSha256Hex(encSha)) {
                    throw new PackFailure("effective.json 条目加密字段无效: " + path);
                }
                encSha = encSha.toLowerCase(Locale.ROOT);
            }
            map.put(path, new Entry(layer, size, sha, encSize, encSha));
        }
        return map;
    }

    /**
     * Writes effective.json then active.json using the canonical cross-platform
     * field names. active.json carries hashes of the head pack.json and of the
     * effective map so PC tooling can audit the chain.
     */
    private void writeState(Active value, Map<String, Entry> map, byte[] headPackJson)
            throws IOException {
        value.lastPackJsonSha256 = PackCrypto.sha256Hex(headPackJson);
        String effectiveJson = buildEffectiveJson(value, map);
        value.effectiveSha256 = PackCrypto.sha256Hex(
                effectiveJson.getBytes(StandardCharsets.UTF_8));
        String activeJson = buildActiveJson(value);
        writeAtomic(new File(root, "effective.json"), effectiveJson);
        writeAtomic(new File(root, "active.json"), activeJson);
    }

    private String buildEffectiveJson(Active value, Map<String, Entry> map) throws IOException {
        try {
            JSONObject files = new JSONObject();
            for (Map.Entry<String, Entry> item : map.entrySet()) {
                Entry mapped = item.getValue();
                JSONObject entry = new JSONObject();
                entry.put("layer", mapped.layer);
                entry.put("size", mapped.size);
                entry.put("sha256", mapped.sha256);
                if (mapped.isEncrypted()) {
                    entry.put("encSize", mapped.encSize);
                    entry.put("encSha256", mapped.encSha256);
                }
                files.put(item.getKey(), entry);
            }
            JSONObject object = new JSONObject();
            object.put("schemaVersion", 1);
            object.put("packVersion", value.packVersion);
            object.put("dataVersion", value.dataVersion);
            object.put("versionLabel", value.versionLabel);
            object.put("layers", buildLayerIds(value));
            object.put("files", files);
            object.put("updatedAt", System.currentTimeMillis());
            return object.toString();
        } catch (Exception e) {
            throw new IOException("无法序列化 effective.json", e);
        }
    }

    private String buildActiveJson(Active value) throws IOException {
        try {
            JSONObject object = new JSONObject();
            object.put("schemaVersion", 1);
            object.put("packId", value.packId);
            object.put("packVersion", value.packVersion);
            object.put("dataVersion", value.dataVersion);
            object.put("versionLabel", value.versionLabel);
            object.put("layers", buildLayerIds(value));
            object.put("activeLayer", value.activeLayer);
            object.put("lastPackJsonSha256", value.lastPackJsonSha256);
            object.put("effectiveSha256", value.effectiveSha256);
            object.put("activatedAt", isoTime(value.activatedAt));
            object.put("updatedAt", System.currentTimeMillis());
            return object.toString();
        } catch (Exception e) {
            throw new IOException("无法序列化 active.json", e);
        }
    }

    private JSONArray buildLayerIds(Active value) throws Exception {
        JSONArray layers = new JSONArray();
        for (Layer layer : value.layers) {
            layers.put(layer.id);
        }
        return layers;
    }

    private static String isoTime(long millis) {
        if (millis <= 0L) {
            return "";
        }
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US);
        return format.format(new Date(millis));
    }

    private void writeActiveRaw(String content) throws IOException {
        writeAtomic(new File(root, "active.json"), content);
    }

    private void writeEffectiveRaw(String content) throws IOException {
        writeAtomic(new File(root, "effective.json"), content);
    }

    private void snapshotHistory() {
        try {
            File activeFile = new File(root, "active.json");
            File effectiveFile = new File(root, "effective.json");
            if (!activeFile.isFile() || !effectiveFile.isFile()) {
                return;
            }
            JSONObject snapshot = new JSONObject();
            snapshot.put("savedAt", System.currentTimeMillis());
            snapshot.put("active", new String(PackCrypto.readFile(activeFile, MAX_ACTIVE_JSON),
                    StandardCharsets.UTF_8));
            snapshot.put("effective", new String(
                    PackCrypto.readFile(effectiveFile, MAX_EFFECTIVE_JSON),
                    StandardCharsets.UTF_8));
            String name = new SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(new Date())
                    + "-" + UUID.randomUUID().toString().substring(0, 8) + ".json";
            writeAtomic(new File(historyDir, name), snapshot.toString());
            pruneHistory();
        } catch (Exception e) {
            GLog.e("cannot write history snapshot", e);
        }
    }

    private File latestSnapshot() {
        File[] files = historyDir.listFiles();
        if (files == null) {
            return null;
        }
        File newest = null;
        for (File file : files) {
            if (!file.isFile() || !file.getName().endsWith(".json")) {
                continue;
            }
            if (newest == null || file.lastModified() > newest.lastModified()) {
                newest = file;
            }
        }
        return newest;
    }

    private void pruneHistory() {
        File[] files = historyDir.listFiles();
        if (files == null || files.length <= MAX_HISTORY_SNAPSHOTS) {
            return;
        }
        List<File> snapshots = new ArrayList<File>();
        for (File file : files) {
            if (file.isFile() && file.getName().endsWith(".json")) {
                snapshots.add(file);
            }
        }
        Collections.sort(snapshots, new java.util.Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                return Long.compare(b.lastModified(), a.lastModified());
            }
        });
        for (int i = MAX_HISTORY_SNAPSHOTS; i < snapshots.size(); i++) {
            if (!snapshots.get(i).delete()) {
                GLog.w("cannot prune history " + snapshots.get(i).getName());
            }
        }
    }

    private Map<String, Entry> replayLayers(Active owner) throws Exception {
        Map<String, Entry> map = new LinkedHashMap<String, Entry>();
        for (Layer layer : owner.layers) {
            File layerDir = new File(packsDir, layer.id);
            JSONObject pack = parseObject(
                    PackCrypto.readFile(new File(layerDir, "pack.json"), MAX_PACK_JSON), "pack.json");
            String type = pack.optString("type", "full").toLowerCase(Locale.ROOT);
            int packFormat = pack.optInt("packFormat", PACK_FORMAT_PLAIN);
            if (packFormat != PACK_FORMAT_PLAIN && packFormat != PACK_FORMAT_ENCRYPTED) {
                throw new PackFailure("资源层 packFormat 无效: " + layer.id);
            }
            boolean encrypted = packFormat == PACK_FORMAT_ENCRYPTED;
            if (encrypted) {
                validateEncryptionBlock(pack);
            }
            JSONObject files = pack.optJSONObject("files");
            if (files == null) {
                throw new PackFailure("资源层缺少 files: " + layer.id);
            }
            JSONArray names = files.names();
            if (names == null) {
                continue;
            }
            for (int i = 0; i < names.length(); i++) {
                String path = names.optString(i, "");
                JSONObject value = files.optJSONObject(path);
                if (!isSafeRelativePath(path) || value == null) {
                    throw new PackFailure("资源层清单无效: " + layer.id);
                }
                String sha = value.optString("sha256", "");
                if (!PackCrypto.isSha256Hex(sha)) {
                    throw new PackFailure("资源层清单缺少 sha256: " + path);
                }
                long size = value.optLong("size", -1L);
                long encSize = value.optLong("encSize", -1L);
                String encSha = value.optString("encSha256", "");
                if (value.has("encSize") || value.has("encSha256")) {
                    if (!encrypted || encSize < 28L || !PackCrypto.isSha256Hex(encSha)) {
                        throw new PackFailure("资源层清单加密字段无效: " + path);
                    }
                    encSha = encSha.toLowerCase(Locale.ROOT);
                } else if (encrypted) {
                    throw new PackFailure("资源层清单缺少加密字段: " + path);
                }
                if (encrypted && size < 0L) {
                    throw new PackFailure("资源层清单缺少明文大小: " + path);
                }
                map.put(path, new Entry(layer.id, size, sha, encSize, encSha));
            }
            JSONArray deletes = pack.optJSONArray("deletes");
            if (type.equals("delta") && deletes != null) {
                for (int i = 0; i < deletes.length(); i++) {
                    map.remove(deletes.optString(i, ""));
                }
            }
        }
        return map;
    }

    private void deactivate(String reason) {
        try {
            String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
            File activeFile = new File(root, "active.json");
            File effectiveFile = new File(root, "effective.json");
            if (activeFile.isFile()) {
                File target = new File(historyDir, "broken-" + stamp + "-active.json");
                if (!activeFile.renameTo(target)) {
                    GLog.w("cannot archive broken active.json");
                }
            }
            if (effectiveFile.isFile()) {
                File target = new File(historyDir, "broken-" + stamp + "-effective.json");
                if (!effectiveFile.renameTo(target)) {
                    GLog.w("cannot archive broken effective.json");
                }
            }
        } catch (Exception e) {
            GLog.e("cannot archive broken state", e);
        }
        active = null;
        effective = Collections.emptyMap();
        effectiveSnapshot = effective;
        valid = false;
        bootPrefs.edit().putInt(BOOT_ATTEMPTS, 0).apply();
        GLog.w("pack deactivated: " + reason);
    }

    // ------------------------------------------------------------------
    // Zip extraction and limits
    // ------------------------------------------------------------------

    private List<String> extractZip(File zip, File staging, Progress progress) throws Exception {
        ZipFile zipFile = null;
        List<String> payload = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        int entryCount = 0;
        long totalBytes = 0L;
        try {
            rejectSymlinkEntries(zip);
            zipFile = new ZipFile(zip);
            Enumeration<? extends ZipEntry> entries = zipFile.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                entryCount++;
                if (entryCount > MAX_ZIP_ENTRIES) {
                    throw new PackFailure("压缩包条目过多（上限 " + MAX_ZIP_ENTRIES + "）");
                }
                String name = entry.getName();
                if (name == null) {
                    throw new PackFailure("压缩包包含无名条目");
                }
                if (name.endsWith("/") || entry.isDirectory()) {
                    if (!isSafeRelativePath(name.endsWith("/")
                            ? name.substring(0, name.length() - 1) : name, true)) {
                        throw new PackFailure("压缩包包含非法目录: " + name);
                    }
                    continue;
                }
                if (!isSafeRelativePath(name)) {
                    throw new PackFailure("压缩包包含非法路径: " + name);
                }
                String lower = name.toLowerCase(Locale.ROOT);
                if (!seen.add(lower)) {
                    throw new PackFailure("压缩包包含重复路径: " + name);
                }
                long declared = entry.getSize();
                long compressed = entry.getCompressedSize();
                if (declared > MAX_ENTRY_BYTES) {
                    throw new PackFailure("压缩包条目过大: " + name);
                }
                if (declared > 8L * 1024 * 1024 && compressed > 0
                        && declared / Math.max(1L, compressed) > MAX_COMPRESSION_RATIO) {
                    throw new PackFailure("压缩包疑似解压炸弹: " + name);
                }
                if (declared > 0) {
                    totalBytes += declared;
                    if (totalBytes > MAX_TOTAL_BYTES) {
                        throw new PackFailure("压缩包解压后超过大小限制");
                    }
                }
                File target = new File(staging, name);
                String base = staging.getCanonicalPath() + File.separator;
                if (!target.getCanonicalPath().startsWith(base)) {
                    throw new PackFailure("压缩包路径越界: " + name);
                }
                File parent = target.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                    throw new PackFailure("无法创建解压目录");
                }
                InputStream in = null;
                OutputStream out = null;
                long written = 0L;
                try {
                    in = new BufferedInputStream(zipFile.getInputStream(entry), 64 * 1024);
                    out = new BufferedOutputStream(new FileOutputStream(target), 64 * 1024);
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        written += read;
                        if (written > MAX_ENTRY_BYTES) {
                            throw new PackFailure("解压条目超过大小限制: " + name);
                        }
                        out.write(buffer, 0, read);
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
                }
                if (declared >= 0 && written != declared) {
                    throw new PackFailure("解压大小不符: " + name);
                }
                if (!name.equals("pack.json") && !name.equals("pack.sig")) {
                    payload.add(name);
                }
                if (entryCount % 50 == 0) {
                    report(progress, "verifying", Math.min(12, entryCount / 100),
                            "正在解压资源包...");
                }
            }
        } finally {
            if (zipFile != null) {
                try {
                    zipFile.close();
                } catch (IOException ignored) {
                }
            }
        }
        return payload;
    }

    /**
     * Android's java.util.zip.ZipEntry does not expose external attributes, so
     * the central directory is scanned directly to reject Unix symlink entries.
     */
    private static void rejectSymlinkEntries(File zip) throws PackFailure {
        RandomAccessFile raf = null;
        try {
            raf = new RandomAccessFile(zip, "r");
            long length = raf.length();
            if (length < 22L) {
                throw new PackFailure("压缩包无效（文件过短）");
            }
            long scanStart = Math.max(0L, length - 65557L);
            long eocdPos = -1L;
            for (long pos = length - 22L; pos >= scanStart; pos--) {
                raf.seek(pos);
                if (readIntBE(raf) == 0x504b0506) {
                    raf.seek(pos + 20L);
                    int commentLength = readShortLE(raf);
                    if (pos + 22L + commentLength == length) {
                        eocdPos = pos;
                        break;
                    }
                }
            }
            if (eocdPos < 0L) {
                throw new PackFailure("压缩包缺少目录尾记录");
            }
            raf.seek(eocdPos + 8L);
            int entriesThisDisk = readShortLE(raf);
            int totalEntries = readShortLE(raf);
            long cdSize = readIntLE(raf) & 0xFFFFFFFFL;
            long cdOffset = readIntLE(raf) & 0xFFFFFFFFL;
            if (entriesThisDisk == 0xFFFF || totalEntries == 0xFFFF
                    || cdSize == 0xFFFFFFFFL || cdOffset == 0xFFFFFFFFL) {
                throw new PackFailure("不支持 ZIP64 资源包");
            }
            if (totalEntries == 0) {
                throw new PackFailure("压缩包为空");
            }
            if (totalEntries > MAX_ZIP_ENTRIES) {
                throw new PackFailure("压缩包条目过多（上限 " + MAX_ZIP_ENTRIES + "）");
            }
            if (cdOffset + cdSize > length) {
                throw new PackFailure("压缩包目录越界");
            }
            raf.seek(cdOffset);
            for (int i = 0; i < totalEntries; i++) {
                long headerPos = raf.getFilePointer();
                if (readIntBE(raf) != 0x504b0102) {
                    throw new PackFailure("压缩包目录损坏");
                }
                raf.seek(headerPos + 28L);
                int nameLength = readShortLE(raf);
                int extraLength = readShortLE(raf);
                int commentLength = readShortLE(raf);
                raf.seek(headerPos + 38L);
                long externalAttributes = readIntLE(raf) & 0xFFFFFFFFL;
                long unixMode = (externalAttributes >>> 16) & 0xFFFFL;
                if ((unixMode & 0xF000L) == 0xA000L) {
                    throw new PackFailure("压缩包包含符号链接，已拒绝");
                }
                long next = headerPos + 46L + nameLength + extraLength + commentLength;
                if (next > length) {
                    throw new PackFailure("压缩包目录越界");
                }
                raf.seek(next);
            }
        } catch (PackFailure e) {
            throw e;
        } catch (Exception e) {
            throw new PackFailure("无法检查压缩包目录: " + safeMessage(e), e);
        } finally {
            if (raf != null) {
                try {
                    raf.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static int readShortLE(RandomAccessFile raf) throws IOException {
        int b0 = raf.read();
        int b1 = raf.read();
        if (b0 < 0 || b1 < 0) {
            throw new java.io.EOFException();
        }
        return b0 | (b1 << 8);
    }

    private static long readIntLE(RandomAccessFile raf) throws IOException {
        long b0 = raf.read();
        long b1 = raf.read();
        long b2 = raf.read();
        long b3 = raf.read();
        if ((b0 | b1 | b2 | b3) < 0L) {
            throw new java.io.EOFException();
        }
        return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
    }

    private static int readIntBE(RandomAccessFile raf) throws IOException {
        int b0 = raf.read();
        int b1 = raf.read();
        int b2 = raf.read();
        int b3 = raf.read();
        if ((b0 | b1 | b2 | b3) < 0) {
            throw new java.io.EOFException();
        }
        return (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
    }

    // ------------------------------------------------------------------
    // Manifest helpers
    // ------------------------------------------------------------------

    private Map<String, FileSpec> parseFileMap(JSONObject object, String label,
                                               boolean allowEncryption) throws PackFailure {
        Map<String, FileSpec> map = new LinkedHashMap<String, FileSpec>();
        JSONArray names = object.names();
        if (names == null) {
            if (label.equals("files")) {
                throw new PackFailure("资源包 files 清单为空");
            }
            return map;
        }
        if (names.length() > MAX_ZIP_ENTRIES) {
            throw new PackFailure(label + " 条目过多");
        }
        for (int i = 0; i < names.length(); i++) {
            String path = names.optString(i, "");
            if (!isSafeRelativePath(path)) {
                throw new PackFailure(label + " 含非法路径: " + path);
            }
            JSONObject value = object.optJSONObject(path);
            if (value == null) {
                throw new PackFailure(label + " 条目格式错误: " + path);
            }
            String sha = value.optString("sha256", "");
            if (!PackCrypto.isSha256Hex(sha)) {
                throw new PackFailure(label + " 条目缺少有效 sha256: " + path);
            }
            FileSpec spec = new FileSpec(path);
            spec.sha256 = sha.toLowerCase(Locale.ROOT);
            spec.size = value.optLong("size", -1L);
            if (spec.size < -1L) {
                throw new PackFailure(label + " 条目大小无效: " + path);
            }
            boolean hasEncFields = value.has("encSize") || value.has("encSha256");
            if (hasEncFields) {
                if (!allowEncryption) {
                    throw new PackFailure(label + " 条目不允许加密字段: " + path);
                }
                long encSize = value.optLong("encSize", -1L);
                String encSha = value.optString("encSha256", "");
                if (encSize < 28L || !PackCrypto.isSha256Hex(encSha)) {
                    throw new PackFailure(label + " 条目加密字段无效: " + path);
                }
                spec.encSize = encSize;
                spec.encSha256 = encSha.toLowerCase(Locale.ROOT);
            }
            map.put(path, spec);
        }
        return map;
    }

    private static void requireEncryptedSpecs(Map<String, FileSpec> map, String label)
            throws PackFailure {
        for (FileSpec spec : map.values()) {
            if (spec.size < 0L || !spec.hasEncryption()) {
                throw new PackFailure(label + " 条目缺少加密信息: " + spec.path);
            }
        }
    }

    private void compareTarget(Map<String, Entry> computed, Map<String, FileSpec> target)
            throws PackFailure {
        if (target.size() != computed.size()) {
            throw new PackFailure("资源包目标映射与计算结果不一致（条目数 "
                    + target.size() + " vs " + computed.size() + "）");
        }
        for (Map.Entry<String, FileSpec> item : target.entrySet()) {
            Entry actual = computed.get(item.getKey());
            if (actual == null) {
                throw new PackFailure("资源包目标映射缺少文件: " + item.getKey());
            }
            if (!PackCrypto.sameSha256(actual.sha256, item.getValue().sha256)) {
                throw new PackFailure("资源包目标映射哈希不符: " + item.getKey());
            }
            if (item.getValue().size >= 0 && actual.size >= 0
                    && item.getValue().size != actual.size) {
                throw new PackFailure("资源包目标映射大小不符: " + item.getKey());
            }
        }
    }

    private static void validateEncryptionBlock(JSONObject pack) throws PackFailure {
        JSONObject encryption = pack.optJSONObject("encryption");
        if (encryption == null) {
            throw new PackFailure("加密资源包缺少 encryption 声明");
        }
        String alg = encryption.optString("alg", "");
        String format = encryption.optString("format", "");
        String keyId = encryption.optString("keyId", "");
        if (!PackCrypto.ENCRYPTION_ALG.equals(alg)
                || !PackCrypto.CONTENT_FORMAT.equals(format)
                || !PackCrypto.CONTENT_KEY_ID.equals(keyId)) {
            throw new PackFailure("不支持的资源包加密参数（alg=" + alg
                    + ", format=" + format + ", keyId=" + keyId + "）");
        }
    }

    private void checkMinApp(JSONObject pack) throws PackFailure {
        JSONObject minApp = pack.optJSONObject("minApp");
        if (minApp == null) {
            return;
        }
        long required = minApp.optLong("androidVersionCode", 0L);
        if (required > 0 && appVersionCode > 0 && appVersionCode < required) {
            throw new PackFailure("该资源包需要更高版本的应用（需要 versionCode "
                    + required + "，当前 " + appVersionCode + "）");
        }
    }

    // ------------------------------------------------------------------
    // Validation helpers
    // ------------------------------------------------------------------

    private boolean verifyStateHashes(Active owner) {
        if (owner.layers.isEmpty()) {
            return false;
        }
        Layer head = owner.layers.get(owner.layers.size() - 1);
        if (!owner.activeLayer.isEmpty() && !owner.activeLayer.equals(head.id)) {
            return false;
        }
        try {
            if (!owner.lastPackJsonSha256.isEmpty()) {
                File headPackJson = new File(new File(packsDir, head.id), "pack.json");
                if (!PackCrypto.sameSha256(owner.lastPackJsonSha256,
                        PackCrypto.sha256Hex(headPackJson))) {
                    return false;
                }
            }
            if (!owner.effectiveSha256.isEmpty()) {
                File effectiveFile = new File(root, "effective.json");
                if (!PackCrypto.sameSha256(owner.effectiveSha256,
                        PackCrypto.sha256Hex(effectiveFile))) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            GLog.e("cannot verify state hashes", e);
            return false;
        }
    }

    private boolean validateLayerFiles(Active owner, Map<String, Entry> map) {
        Set<String> ids = new HashSet<String>();
        for (Layer layer : owner.layers) {
            if (!isSafeLayerId(layer.id)) {
                return false;
            }
            File dir = new File(packsDir, layer.id);
            if (!dir.isDirectory()) {
                return false;
            }
            ids.add(layer.id);
        }
        for (Map.Entry<String, Entry> item : map.entrySet()) {
            Entry entry = item.getValue();
            if (!ids.contains(entry.layer)) {
                return false;
            }
            File file = new File(new File(packsDir, entry.layer), item.getKey());
            if (!file.isFile()) {
                return false;
            }
            long diskSize = entry.diskSize();
            if (diskSize >= 0 && file.length() != diskSize) {
                return false;
            }
        }
        return true;
    }

    /**
     * Deletes layer directories that are neither part of the active chain nor
     * referenced by a retained rollback snapshot.
     */
    private void pruneOrphanLayers() {
        Set<String> keepIds = new HashSet<String>();
        Active current = active;
        if (current != null) {
            for (Layer layer : current.layers) {
                keepIds.add(layer.id);
            }
        }
        File[] snapshots = historyDir.listFiles();
        if (snapshots != null) {
            for (File snapshot : snapshots) {
                if (!snapshot.isFile() || !snapshot.getName().endsWith(".json")) {
                    continue;
                }
                try {
                    JSONObject object = new JSONObject(new String(
                            PackCrypto.readFile(snapshot, MAX_EFFECTIVE_JSON + MAX_ACTIVE_JSON),
                            StandardCharsets.UTF_8));
                    String activeRaw = object.optString("active", "");
                    if (activeRaw.isEmpty()) {
                        continue; // e.g. archived broken active.json
                    }
                    Active saved = parseActiveObject(new JSONObject(activeRaw));
                    for (Layer layer : saved.layers) {
                        keepIds.add(layer.id);
                    }
                } catch (Exception e) {
                    GLog.w("skipping unreadable history snapshot " + snapshot.getName());
                }
            }
        }
        File[] dirs = packsDir.listFiles();
        if (dirs == null) {
            return;
        }
        for (File dir : dirs) {
            if (!dir.isDirectory() || keepIds.contains(dir.getName())) {
                continue;
            }
            if (isSafeLayerId(dir.getName())) {
                GLog.i("pruning orphan layer " + dir.getName());
                deleteRecursive(dir);
            }
        }
    }

    private boolean containsLayer(Active owner, String id) {
        if (owner == null) {
            return false;
        }
        for (Layer layer : owner.layers) {
            if (layer.id.equals(id)) {
                return true;
            }
        }
        return false;
    }

    private String nextLayerId(String type, boolean delta, int fromVersion, int toVersion) {
        return delta ? "delta-" + fromVersion + "-" + toVersion : "base-" + toVersion;
    }

    private static Layer layerFromId(String id) {
        Layer layer = new Layer();
        layer.id = id;
        layer.type = id.startsWith("delta-") ? "delta" : "full";
        layer.packVersion = versionFromLayerId(id);
        return layer;
    }

    private static int versionFromLayerId(String id) {
        try {
            if (id.startsWith("base-")) {
                return Integer.parseInt(id.substring("base-".length()));
            }
            if (id.startsWith("delta-")) {
                String[] parts = id.split("-");
                if (parts.length >= 3) {
                    return Integer.parseInt(parts[parts.length - 1]);
                }
            }
        } catch (NumberFormatException ignored) {
        }
        return 0;
    }

    static boolean isSafeLayerId(String id) {
        if (id == null || id.isEmpty() || id.length() > 80) {
            return false;
        }
        if (id.equals(".") || id.equals("..")) {
            return false;
        }
        for (int i = 0; i < id.length(); i++) {
            char c = id.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.';
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    static boolean isSafeRelativePath(String path) {
        return isSafeRelativePath(path, false);
    }

    static boolean isSafeRelativePath(String path, boolean allowEmpty) {
        if (path == null || path.length() == 0) {
            return allowEmpty;
        }
        if (path.length() > 1024) {
            return false;
        }
        if (path.startsWith("/") || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0
                || path.indexOf(':') >= 0) {
            return false;
        }
        String[] parts = path.split("/", -1);
        for (String part : parts) {
            if (part.length() == 0 || part.equals(".") || part.equals("..")) {
                return false;
            }
        }
        return true;
    }

    // ------------------------------------------------------------------
    // JSON / file helpers
    // ------------------------------------------------------------------

    private static JSONObject parseObject(byte[] bytes, String label) throws PackFailure {
        try {
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new PackFailure(label + " 不是有效 JSON", e);
        }
    }

    private static Active copyActive(Active source) {
        Active copy = new Active();
        copy.schemaVersion = source.schemaVersion;
        copy.packId = source.packId;
        copy.packVersion = source.packVersion;
        copy.dataVersion = source.dataVersion;
        copy.versionLabel = source.versionLabel;
        copy.activeLayer = source.activeLayer;
        copy.lastPackJsonSha256 = source.lastPackJsonSha256;
        copy.effectiveSha256 = source.effectiveSha256;
        copy.activatedAt = source.activatedAt;
        copy.layers.addAll(source.layers);
        return copy;
    }

    private static void report(Progress progress, String phase, int percent, String message) {
        if (progress != null) {
            progress.update(phase, Math.max(0, Math.min(100, percent)), message);
        }
    }

    private static void ensureDir(File dir) {
        if (!dir.isDirectory() && !dir.mkdirs()) {
            GLog.w("cannot create directory " + dir);
        }
    }

    static void deleteRecursive(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        if (!file.delete()) {
            GLog.w("cannot delete " + file);
        }
    }

    private static String readText(File file) throws IOException {
        return new String(PackCrypto.readFile(file, MAX_EFFECTIVE_JSON), StandardCharsets.UTF_8);
    }

    private static void writeAtomic(File target, String content) throws IOException {
        File parent = target.getParentFile();
        if (parent != null) {
            ensureDir(parent);
        }
        File temp = new File(parent, target.getName() + ".tmp");
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(temp, false);
            out.write(content.getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                }
            }
        }
        try {
            Os.rename(temp.getAbsolutePath(), target.getAbsolutePath());
        } catch (Exception e) {
            // Fallback for unusual filesystems.
            if (target.exists() && !target.delete()) {
                throw new IOException("无法替换 " + target.getName());
            }
            if (!temp.renameTo(target)) {
                throw new IOException("无法写入 " + target.getName());
            }
        }
    }

    private static String safeMessage(Throwable error) {
        String message = error.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return error.getClass().getSimpleName();
        }
        return message;
    }
}
