package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

/**
 * Мост к фоновой синхронизации (src/services/background.ts).
 *
 *  configure({enabled, everyMin, notify, notifyGrades, notifyTasks}) — включает/выключает периодическую работу;
 *  status()                  — когда была последняя проверка и чем закончилась;
 *  takePending()             — свежие страницы, собранные в фоне (один раз), чтобы показать их сразу;
 *  runNow()                  — внеочередная проверка (для кнопки «Проверить сейчас»);
 *  saveCredentials / clearCredentials — необязательный автовход в фоне (Android Keystore);
 *  openBatterySettings()     — экран «без ограничений батареи» для приложения.
 */
@CapacitorPlugin(name = "BackgroundSync")
public class BackgroundPlugin extends Plugin {

    @Override protected void handleOnResume() { SyncStore.foreground = true; }
    @Override protected void handleOnPause() { SyncStore.foreground = false; }

    @PluginMethod
    public void configure(PluginCall call) {
        Context ctx = getContext();
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Integer ev = call.getInt("everyMin", 30);
        int every = Math.max(15, ev == null ? 30 : ev); // меньше 15 минут WorkManager не умеет
        int before = SyncStore.everyMin(ctx);
        SyncStore.setConfig(ctx, enabled, every, Boolean.TRUE.equals(call.getBoolean("notify", false)),
            !Boolean.FALSE.equals(call.getBoolean("notifyGrades", true)), !Boolean.FALSE.equals(call.getBoolean("notifyTasks", true)));
        SyncNotifier.ensureChannels(ctx);

        WorkManager wm = WorkManager.getInstance(ctx);
        if (enabled) {
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(SyncWorker.class, every, TimeUnit.MINUTES)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build();
            // KEEP — чтобы запуск приложения не сдвигал расписание; UPDATE — только если период поменяли.
            wm.enqueueUniquePeriodicWork(SyncWorker.UNIQUE, before != every ? ExistingPeriodicWorkPolicy.UPDATE : ExistingPeriodicWorkPolicy.KEEP, req);
        } else {
            wm.cancelUniqueWork(SyncWorker.UNIQUE);
        }
        call.resolve(status(ctx));
    }

    @PluginMethod
    public void status(PluginCall call) { call.resolve(status(getContext())); }

    private JSObject status(Context ctx) {
        JSObject r = new JSObject();
        r.put("enabled", SyncStore.enabled(ctx));
        r.put("everyMin", SyncStore.everyMin(ctx));
        r.put("lastRunMs", SyncStore.lastRunMs(ctx));
        r.put("lastState", SyncStore.lastState(ctx));
        r.put("lastChanges", SyncStore.lastChanges(ctx));
        r.put("pending", SyncStore.pending(ctx));
        r.put("vault", Vault.has(ctx));
        r.put("vaultSupported", Vault.supported());
        r.put("notificationsOn", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        return r;
    }

    @PluginMethod
    public void takePending(PluginCall call) {
        Context ctx = getContext();
        JSObject r = new JSObject();
        if (SyncStore.pending(ctx)) {
            JSONObject pages = SyncStore.loadPages(ctx);
            if (pages != null) {
                r.put("pages", pages);
                r.put("atMs", SyncStore.lastRunMs(ctx));
                r.put("changes", SyncStore.lastChanges(ctx));
            }
            SyncStore.setPending(ctx, false);
        }
        call.resolve(r);
    }

    @PluginMethod
    public void runNow(PluginCall call) {
        Data in = new Data.Builder().putBoolean(SyncWorker.KEY_FORCE, true).build();
        WorkManager.getInstance(getContext()).enqueue(new OneTimeWorkRequest.Builder(SyncWorker.class).setInputData(in)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build());
        call.resolve();
    }

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        String login = call.getString("login", "");
        String password = call.getString("password", "");
        if (login == null || login.isEmpty() || password == null || password.isEmpty()) { call.reject("empty", "CREDENTIALS"); return; }
        if (!Vault.save(getContext(), login, password)) { call.reject("unsupported", "UNSUPPORTED"); return; }
        call.resolve(status(getContext()));
    }

    @PluginMethod
    public void clearCredentials(PluginCall call) {
        Vault.clear(getContext());
        call.resolve(status(getContext()));
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context ctx = getContext();
        // Сначала системный диалог «Разрешить работу в фоне» (один тап); если приложение уже исключено или диалог недоступен — общий экран.
        try {
            android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(ctx.getPackageName())) {
                ctx.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                call.resolve();
                return;
            }
        } catch (Exception ignore) {}
        try {
            ctx.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            try {
                ctx.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception ignore) {}
        }
        call.resolve();
    }
}
