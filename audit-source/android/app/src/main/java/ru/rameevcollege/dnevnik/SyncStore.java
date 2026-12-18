package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.FileInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Состояние фоновой синхронизации. Живёт в нативном слое, потому что в фоне веб-часть приложения не запущена.
 *
 *  - настройки (включено, период, какие уведомления слать) приходят из JS через BackgroundSync.configure();
 *  - «снимок» страниц портала (bg_pages.json) — то, с чем сравниваются новые данные, и то, что JS подхватывает
 *    при открытии приложения (флаг pending);
 *  - его обновляют и фоновый воркер, и обычное обновление из открытого приложения, чтобы об одной и той же
 *    оценке не уведомляли дважды.
 */
final class SyncStore {
    private static final String SP = "bgsync";
    private static final String FILE = "bg_pages.json";

    /** Приложение на экране: воркер в этот момент молчит, обновлением занимается сама веб-часть. Живёт, пока жив процесс. */
    static volatile boolean foreground = false;

    private SyncStore() {}

    private static SharedPreferences sp(Context c) { return c.getSharedPreferences(SP, Context.MODE_PRIVATE); }

    /* ---------- настройки ---------- */

    static void setConfig(Context c, boolean enabled, int everyMin, boolean notify, boolean grades, boolean tasks) {
        sp(c).edit().putBoolean("enabled", enabled).putInt("every", everyMin).putBoolean("notify", notify)
            .putBoolean("n_grades", grades).putBoolean("n_tasks", tasks).apply();
    }
    static boolean enabled(Context c) { return sp(c).getBoolean("enabled", false); }
    static int everyMin(Context c) { return sp(c).getInt("every", 30); }
    static boolean notify(Context c) { return sp(c).getBoolean("notify", false); }
    static boolean notifyGrades(Context c) { return sp(c).getBoolean("n_grades", true); }
    static boolean notifyTasks(Context c) { return sp(c).getBoolean("n_tasks", true); }

    /* ---------- итог последнего запуска ---------- */

    static void setResult(Context c, String state, int changes) {
        SharedPreferences.Editor e = sp(c).edit().putLong("last_ms", System.currentTimeMillis()).putString("state", state);
        if ("ok".equals(state)) { e.putInt("changes", changes); e.putBoolean("auth_notified", false); }
        e.apply();
    }
    static long lastRunMs(Context c) { return sp(c).getLong("last_ms", 0); }
    static String lastState(Context c) { return sp(c).getString("state", ""); }
    static int lastChanges(Context c) { return sp(c).getInt("changes", 0); }
    static boolean authNotified(Context c) { return sp(c).getBoolean("auth_notified", false); }
    static void setAuthNotified(Context c) { sp(c).edit().putBoolean("auth_notified", true).apply(); }

    static boolean pending(Context c) { return sp(c).getBoolean("pending", false); }
    static void setPending(Context c, boolean v) { sp(c).edit().putBoolean("pending", v).apply(); }

    /* ---------- снимок страниц ---------- */

    static synchronized JSONObject loadPages(Context c) {
        File f = new File(c.getFilesDir(), FILE);
        if (!f.exists()) return null;
        try (FileInputStream in = new FileInputStream(f); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    /** Запись через временный файл: оборванная запись не оставит битый снимок. */
    static synchronized void savePages(Context c, JSONObject pages) {
        File tmp = new File(c.getFilesDir(), FILE + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(pages.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
            File dst = new File(c.getFilesDir(), FILE);
            if (!tmp.renameTo(dst)) { dst.delete(); tmp.renameTo(dst); }
        } catch (Exception ignore) {
            tmp.delete();
        }
    }

    /** Выход из аккаунта: ничего не оставляем. */
    static synchronized void clear(Context c) {
        sp(c).edit().clear().apply();
        new File(c.getFilesDir(), FILE).delete();
        Vault.clear(c);
    }
}
