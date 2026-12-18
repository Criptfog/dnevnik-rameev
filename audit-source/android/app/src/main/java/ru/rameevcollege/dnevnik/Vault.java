package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Необязательное хранилище логина и пароля для «автовхода в фоне».
 * Включается только самим пользователем. Данные шифруются AES-256-GCM, ключ живёт в Android Keystore
 * (достать его из приложения нельзя, он привязан к устройству). Без включения ничего не пишется.
 */
final class Vault {
    private static final String ALIAS = "rameev_bg_vault";
    private static final String SP = "bgvault";

    private Vault() {}

    static boolean supported() { return Build.VERSION.SDK_INT >= 23; }

    static boolean has(Context c) { return c.getSharedPreferences(SP, Context.MODE_PRIVATE).contains("blob"); }

    static void clear(Context c) {
        c.getSharedPreferences(SP, Context.MODE_PRIVATE).edit().clear().apply();
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
        } catch (Exception ignore) {}
    }

    static boolean save(Context c, String login, String password) {
        if (!supported()) return false;
        try {
            JSONObject o = new JSONObject();
            o.put("l", login);
            o.put("p", password);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] ct = cipher.doFinal(o.toString().getBytes(StandardCharsets.UTF_8));
            String blob = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
            c.getSharedPreferences(SP, Context.MODE_PRIVATE).edit().putString("blob", blob).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** {логин, пароль} или null, если не сохранено или ключ недоступен. */
    static String[] load(Context c) {
        if (!supported()) return null;
        try {
            SharedPreferences sp = c.getSharedPreferences(SP, Context.MODE_PRIVATE);
            String blob = sp.getString("blob", null);
            if (blob == null) return null;
            String[] parts = blob.split(":");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            JSONObject o = new JSONObject(new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
            return new String[] { o.getString("l"), o.getString("p") };
        } catch (Exception e) {
            return null;
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey) ks.getKey(ALIAS, null);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return g.generateKey();
    }
}
