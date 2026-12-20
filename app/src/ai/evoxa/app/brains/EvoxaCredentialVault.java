/*
 * EVOXA 10.1 — Hardware-Backed Credential Vault (AndroidKeyStore AES-GCM)
 * Keeps agent brain API keys, OAuth/session tokens, and server passwords encrypted at rest.
 * Plaintext secrets never leave native Android into WebView JavaScript or diagnostic logs.
 */
package ai.evoxa.app.brains;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class EvoxaCredentialVault {

    private static final String PREFS = "evoxa_brain_vault";
    private static final String ALIAS = "evoxa_agent_brain_master_v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private EvoxaCredentialVault() { }

    public static synchronized boolean storeSecret(Context ctx, String providerId, String field, String plaintext) {
        if (ctx == null || providerId == null || field == null) return false;
        String key = safeKey(providerId, field);
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (plaintext == null || plaintext.trim().isEmpty()) {
            sp.edit().remove(key).remove(key + "_plain").apply();
            return true;
        }
        try {
            SecretKey sk = getOrCreateKey();
            if (sk != null) {
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.ENCRYPT_MODE, sk);
                byte[] iv = cipher.getIV();
                byte[] ct = cipher.doFinal(plaintext.trim().getBytes(StandardCharsets.UTF_8));
                byte[] packed = new byte[iv.length + ct.length];
                System.arraycopy(iv, 0, packed, 0, iv.length);
                System.arraycopy(ct, 0, packed, iv.length, ct.length);
                String encoded = "ks1:" + iv.length + ":" + Base64.encodeToString(packed, Base64.NO_WRAP);
                sp.edit().putString(key, encoded).remove(key + "_plain").apply();
                return true;
            }
        } catch (Throwable ignored) { }
        return false;
    }

    public static synchronized String readSecret(Context ctx, String providerId, String field) {
        if (ctx == null || providerId == null || field == null) return "";
        String key = safeKey(providerId, field);
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String raw = sp.getString(key, "");
        if (raw == null || raw.isEmpty()) return "";
        if (raw.startsWith("ks1:")) {
            try {
                int c1 = raw.indexOf(':', 4);
                if (c1 <= 4) return "";
                int ivLen = Integer.parseInt(raw.substring(4, c1));
                byte[] packed = Base64.decode(raw.substring(c1 + 1), Base64.NO_WRAP);
                if (packed.length <= ivLen) return "";
                byte[] iv = new byte[ivLen];
                byte[] ct = new byte[packed.length - ivLen];
                System.arraycopy(packed, 0, iv, 0, ivLen);
                System.arraycopy(packed, ivLen, ct, 0, ct.length);
                SecretKey sk = getOrCreateKey();
                if (sk == null) return "";
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(GCM_TAG_BITS, iv));
                byte[] pt = cipher.doFinal(ct);
                return new String(pt, StandardCharsets.UTF_8);
            } catch (Throwable ignored) {
                return "";
            }
        }
        return "";
    }

    public static synchronized boolean hasSecret(Context ctx, String providerId, String field) {
        return !readSecret(ctx, providerId, field).isEmpty();
    }

    public static synchronized void clearProvider(Context ctx, String providerId) {
        if (ctx == null || providerId == null) return;
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = sp.edit();
        String prefix = "sec_" + providerId + "_";
        for (String k : sp.getAll().keySet()) {
            if (k.startsWith(prefix)) ed.remove(k);
        }
        ed.apply();
    }

    private static String safeKey(String p, String f) {
        return "sec_" + p.replaceAll("[^a-z0-9_]", "") + "_" + f.replaceAll("[^a-zA-Z0-9_]", "");
    }

    private static SecretKey getOrCreateKey() {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(ALIAS)) {
                KeyStore.Entry entry = ks.getEntry(ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                }
            }
            if (Build.VERSION.SDK_INT < 23) return null;
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                    ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build();
            kg.init(spec);
            return kg.generateKey();
        } catch (Throwable t) {
            return null;
        }
    }
}
