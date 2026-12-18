package ru.rameevcollege.dnevnik;

import android.app.Activity;
import android.content.Intent;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;

@CapacitorPlugin(name = "LessonAlarms")
public class LessonAlarmPlugin extends Plugin {
    private JSObject state() {
        JSObject r = new JSObject();
        r.put("enabled", LessonAlarmReceiver.prefs(getContext()).getBoolean("enabled", false));
        r.put("exact", LessonAlarmReceiver.exact(getContext()));
        r.put("notifications", LessonAlarmReceiver.notifications(getContext()));
        r.put("melody", LessonAlarmReceiver.prefs(getContext()).getString("melodyTitle", "Системный будильник"));
        int pending = 0;
        JSONArray list = LessonAlarmReceiver.plan(getContext());
        android.content.SharedPreferences prefs = LessonAlarmReceiver.prefs(getContext());
        r.put("failed", prefs.getBoolean("scheduleFailed", false));
        android.media.AudioManager audio = (android.media.AudioManager)getContext().getSystemService(android.content.Context.AUDIO_SERVICE);
        r.put("muted", audio.getStreamVolume(android.media.AudioManager.STREAM_ALARM) == 0);
        if (r.optBoolean("enabled") && r.optBoolean("notifications")) {
            java.util.Set<String> scheduled = prefs.getStringSet("scheduled", new java.util.HashSet<>());
            java.util.Set<String> fired = prefs.getStringSet("fired", new java.util.HashSet<>());
            for (int n = 0; n < list.length(); n++) {
                org.json.JSONObject alarm = list.optJSONObject(n);
                if (alarm == null || alarm.optLong("at") <= System.currentTimeMillis()) continue;
                String key = alarm.optString("key");
                if (!scheduled.contains(key) || fired.contains(key)) continue;
                if (pending++ == 0) r.put("next", alarm);
            }
        }
        r.put("pending", pending);
        return r;
    }
    @PluginMethod public void status(PluginCall call) { call.resolve(state()); }
    @PluginMethod public void checkSound(PluginCall call) {
        try { LessonAlarmReceiver.checkSound(getContext()); call.resolve(); }
        catch (Exception e) { call.reject("Не удалось поставить пробный будильник", e); }
    }
    @PluginMethod public void configure(PluginCall call) {
        try {
            String account = call.getString("account", "");
            if (!account.equals(LessonAlarmReceiver.prefs(getContext()).getString("account", ""))) {
                LessonAlarmReceiver.configure(getContext(), false, new JSONArray());
                LessonAlarmReceiver.prefs(getContext()).edit().putString("account", account).remove("fired").commit();
            }
            LessonAlarmReceiver.configure(getContext(), call.getBoolean("enabled", false), call.getArray("alarms", new com.getcapacitor.JSArray()));
            call.resolve(state());
        } catch (Exception e) { call.reject("Не удалось запланировать будильники", e); }
    }
    @PluginMethod public void openExactSettings(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 31) getActivity().startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getContext().getPackageName())));
            call.resolve();
        } catch (Exception e) { call.reject("Не удалось открыть настройки", e); }
    }
    @PluginMethod public void openNotificationSettings(PluginCall call) {
        try {
            Intent i = Build.VERSION.SDK_INT >= 26 ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
            getActivity().startActivity(i); call.resolve();
        } catch (Exception e) { call.reject("Не удалось открыть настройки", e); }
    }
    @PluginMethod public void pickMelody(PluginCall call) {
        Intent i = new Intent(RingtoneManager.ACTION_RINGTONE_PICKER);
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_ALARM);
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Мелодия перед парой");
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true);
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false);
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_DEFAULT_URI, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
        String old = LessonAlarmReceiver.prefs(getContext()).getString("melodyUri", "");
        i.putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, old.isEmpty() ? RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) : Uri.parse(old));
        try { startActivityForResult(call, i, "melodyPicked"); }
        catch (Exception e) { call.reject("Выбор мелодии недоступен", e); }
    }
    @ActivityCallback private void melodyPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Uri uri = result.getData().getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI);
            if (uri != null) {
                try { getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) {}
                Ringtone ringtone = RingtoneManager.getRingtone(getContext(), uri);
                String title = ringtone == null ? "Выбранная мелодия" : ringtone.getTitle(getContext());
                LessonAlarmReceiver.prefs(getContext()).edit().putString("melodyUri", uri.toString()).putString("melodyTitle", title).apply();
            }
        }
        call.resolve(state());
    }
}
