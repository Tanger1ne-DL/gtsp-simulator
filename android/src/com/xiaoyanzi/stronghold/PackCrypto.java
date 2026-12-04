package com.xiaoyanzi.stronghold;

import android.content.Context;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UnsupportedEncodingException;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.Locale;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** ECDSA P-256 signature checks and SHA-256 helpers for packs and update manifests. */
final class PackCrypto {

    static final int CONTENT_KEY_BYTES = 32;
    static final int CONTENT_KEY_XOR = 0xA7;
    static final int GCM_NONCE_BYTES = 12;
    static final int GCM_TAG_BITS = 128;
    static final String CONTENT_FORMAT = "gtsp-enc-v1";
    static final String CONTENT_KEY_ID = "gtsp-content-2026";
    static final String ENCRYPTION_ALG = "AES-256-GCM";

    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private PackCrypto() {
    }

    /**
     * Loads a PEM-encoded SubjectPublicKeyInfo (the key shipped at
     * assets/web/pack-public.pem). Only EC P-256 keys are accepted.
     */
    static PublicKey loadPublicKey(Context context, String assetPath) throws CryptoException {
        InputStream in = null;
        try {
            in = context.getAssets().open(assetPath);
            return parsePublicKey(readAll(in, 64 * 1024));
        } catch (IOException e) {
            throw new CryptoException("无法读取签名公钥: " + e.getMessage(), e);
        } finally {
            closeQuietly(in);
        }
    }

    static PublicKey parsePublicKey(byte[] pemBytes) throws CryptoException {
        String pem;
        try {
            pem = new String(pemBytes, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            throw new CryptoException("签名公钥编码错误", e);
        }
        String base64 = pem
                .replace("-----BEGIN PUBLIC KEY-----", "")
                .replace("-----END PUBLIC KEY-----", "")
                .replaceAll("\\s", "");
        byte[] encoded;
        try {
            encoded = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            throw new CryptoException("签名公钥格式无效", e);
        }
        try {
            PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(encoded));
            if (!(key instanceof ECPublicKey)) {
                throw new CryptoException("签名公钥不是 EC 密钥");
            }
            ECPublicKey ec = (ECPublicKey) key;
            int fieldSize = ec.getParams().getCurve().getField().getFieldSize();
            if (fieldSize != 256) {
                throw new CryptoException("签名公钥不是 P-256");
            }
            return key;
        } catch (CryptoException e) {
            throw e;
        } catch (Exception e) {
            throw new CryptoException("签名公钥解析失败", e);
        }
    }

    /**
     * Verifies a DER-encoded ECDSA signature over the raw data bytes. The
     * signature bytes are never re-encoded or canonicalized.
     */
    static boolean verify(PublicKey key, byte[] data, byte[] signature) {
        if (key == null || data == null || signature == null || signature.length == 0) {
            return false;
        }
        try {
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(key);
            verifier.update(data);
            return verifier.verify(signature);
        } catch (Exception e) {
            GLog.e("signature verify failed", e);
            return false;
        }
    }

    /**
     * Verifies a signature file in the canonical envelope form
     * {"keyId":"gtsp-pack-2026","alg":"ES256","sig":"base64(DER)"} over the raw
     * JSON bytes. A raw DER signature file is accepted as a legacy fallback.
     */
    static boolean verifySignatureFile(PublicKey key, byte[] data, byte[] signatureFileBytes) {
        if (signatureFileBytes == null || signatureFileBytes.length == 0) {
            return false;
        }
        String text = new String(signatureFileBytes, StandardCharsets.UTF_8).trim();
        if (text.startsWith("{")) {
            try {
                JSONObject envelope = new JSONObject(text);
                String alg = envelope.optString("alg", "");
                if (!alg.isEmpty() && !"ES256".equalsIgnoreCase(alg)) {
                    GLog.w("unsupported signature alg: " + alg);
                    return false;
                }
                String sigBase64 = envelope.optString("sig", "");
                if (sigBase64.isEmpty()) {
                    return false;
                }
                byte[] der = Base64.decode(sigBase64, Base64.DEFAULT);
                return verify(key, data, der);
            } catch (Exception e) {
                GLog.e("cannot parse signature envelope", e);
                return false;
            }
        }
        return verify(key, data, signatureFileBytes);
    }

    /**
     * Loads the obfuscated pack content key shipped at assets/web/pack-key.bin
     * (each byte XOR 0xA7) and returns the raw 32-byte AES-256 key.
     */
    static byte[] loadContentKey(Context context) throws CryptoException {
        byte[] obfuscated;
        try {
            obfuscated = readFileFromAssets(context, "web/pack-key.bin", 4096);
        } catch (IOException e) {
            throw new CryptoException("无法读取资源包内容密钥", e);
        }
        if (obfuscated.length != CONTENT_KEY_BYTES) {
            throw new CryptoException("资源包内容密钥长度错误: " + obfuscated.length);
        }
        byte[] key = new byte[obfuscated.length];
        for (int i = 0; i < obfuscated.length; i++) {
            key[i] = (byte) ((obfuscated[i] ^ CONTENT_KEY_XOR) & 0xFF);
        }
        return key;
    }

    /**
     * Decrypts [12-byte nonce][ciphertext][16-byte GCM tag] with AES-256-GCM.
     * The caller must still verify plaintext size and SHA-256.
     */
    static byte[] decryptContent(byte[] encrypted, byte[] key) throws CryptoException {
        if (key == null || key.length != CONTENT_KEY_BYTES) {
            throw new CryptoException("资源包内容密钥无效");
        }
        if (encrypted == null || encrypted.length < GCM_NONCE_BYTES + 16) {
            throw new CryptoException("资源包内容密文过短");
        }
        byte[] nonce = new byte[GCM_NONCE_BYTES];
        System.arraycopy(encrypted, 0, nonce, 0, GCM_NONCE_BYTES);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"),
                    new GCMParameterSpec(GCM_TAG_BITS, nonce));
            return cipher.doFinal(encrypted, GCM_NONCE_BYTES,
                    encrypted.length - GCM_NONCE_BYTES);
        } catch (Exception e) {
            throw new CryptoException("资源包内容解密/认证失败", e);
        }
    }

    static byte[] readAll(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int total = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) {
                throw new IOException("文件超过大小限制");
            }
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    static byte[] readFileFromAssets(Context context, String assetPath, int maxBytes)
            throws IOException {
        InputStream in = null;
        try {
            in = context.getAssets().open(assetPath);
            return readAll(in, maxBytes);
        } finally {
            closeQuietly(in);
        }
    }

    static byte[] readFile(File file, int maxBytes) throws IOException {
        if (!file.isFile()) {
            throw new IOException("文件不存在: " + file.getName());
        }
        if (file.length() > maxBytes) {
            throw new IOException("文件超过大小限制: " + file.getName());
        }
        FileInputStream in = null;
        try {
            in = new FileInputStream(file);
            return readAll(in, maxBytes);
        } finally {
            closeQuietly(in);
        }
    }

    static String sha256Hex(byte[] data) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return toHex(digest.digest(data));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    static String sha256Hex(File file) throws IOException {
        if (!file.isFile()) {
            throw new IOException("文件不存在: " + file.getName());
        }
        FileInputStream in = null;
        try {
            in = new FileInputStream(file);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                digest.update(buffer, 0, read);
            }
            return toHex(digest.digest());
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("SHA-256 计算失败", e);
        } finally {
            closeQuietly(in);
        }
    }

    static String sha256Hex(String text) {
        return sha256Hex(text.getBytes(StandardCharsets.UTF_8));
    }

    static boolean isSha256Hex(String value) {
        if (value == null || value.length() != 64) {
            return false;
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    static boolean sameSha256(String a, String b) {
        return a != null && b != null && a.toLowerCase(Locale.ROOT).equals(b.toLowerCase(Locale.ROOT));
    }

    private static String toHex(byte[] bytes) {
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int value = bytes[i] & 0xFF;
            out[i * 2] = HEX[value >>> 4];
            out[i * 2 + 1] = HEX[value & 0x0F];
        }
        return new String(out);
    }

    private static void closeQuietly(InputStream in) {
        if (in != null) {
            try {
                in.close();
            } catch (IOException ignored) {
            }
        }
    }

    static final class CryptoException extends Exception {
        CryptoException(String message) {
            super(message);
        }

        CryptoException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
