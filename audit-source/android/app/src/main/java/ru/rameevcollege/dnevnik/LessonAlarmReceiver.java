package ru.rameevcollege.dnevnik;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.HashSet;
import java.util.Set;

/** Durable, one-shot alarms. Only future entries are restored after boot or a clock change. */
public class LessonAlarmReceiver extends BroadcastReceiver {
    static final String FIRE = "ru.rameevcollege.dnevnik.LESSON_ALARM";
    static final String CHECK = "sound-check";
    static final String DISMISS = "ru.rameevcollege.dnevnik.LESSON_DISMISS";
    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("lesson_alarms", Context.MODE_PRIVATE); }
    static AlarmManager manager(Context c) { return (AlarmManager)c.getSystemService(Context.ALARM_SERVICE); }
    static boolean exact(Context c) { return Build.VERSION.SDK_INT < 31 || manager(c).canScheduleExactAlarms(); }
    static boolean notifications(Context c) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            android.app.NotificationChannel channel = ((NotificationManager)c.getSystemService(Context.NOTIFICATION_SERVICE)).getNotificationChannel(LessonAlarmService.CHANNEL);
            if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        return true;
    }
    static JSONArray plan(Context c) {
        try { return new JSONArray(prefs(c).getString("plan", "[]")); } catch (Exception e) { return new JSONArray(); }
    }
    static PendingIntent pending(Context c, JSONObject alarm) {
        Intent i = new Intent(c, LessonAlarmReceiver.class).setAction(FIRE)
            .setData(Uri.parse("dnevnik-alarm://pair/" + Uri.encode(alarm.optString("key"))))
            .putExtra("alarm", alarm.toString());
        return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    static synchronized void configure(Context c, boolean enabled, JSONArray alarms) {
        JSONArray previous = plan(c);
        for (int n = 0; n < previous.length(); n++) {
            JSONObject old = previous.optJSONObject(n);
            if (old != null) { PendingIntent p = pending(c, old); manager(c).cancel(p); p.cancel(); }
        }
        prefs(c).edit().putBoolean("enabled", enabled).putString("plan", alarms.toString()).commit();
        if (!enabled) {
            prefs(c).edit().remove("checkAt").apply();
            c.stopService(new Intent(c, LessonAlarmService.class));
        }
        restore(c);
    }
    static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 73052, new Intent(c, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    private static void schedule(Context c, JSONObject alarm) {
        long at = alarm.optLong("at");
        PendingIntent operation = pending(c, alarm);
        if (exact(c)) {
            manager(c).setAlarmClock(new AlarmManager.AlarmClockInfo(at, open(c)), operation);
        } else if (Build.VERSION.SDK_INT >= 23) {
            manager(c).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, operation);
        } else {
            manager(c).set(AlarmManager.RTC_WAKEUP, at, operation);
        }
    }
    static synchronized void checkSound(Context c) throws Exception {
        if (!exact(c) || !notifications(c) || !prefs(c).getBoolean("enabled", false)) throw new IllegalStateException();
        long at = System.currentTimeMillis() + 10_000;
        JSONObject alarm = new JSONObject().put("key", CHECK).put("at", at).put("subject", "Проверка будильника");
        schedule(c, alarm);
        prefs(c).edit().putLong("checkAt", at).apply();
    }
    static synchronized void restore(Context c) {
        prefs(c).edit().remove("scheduled").remove("scheduleFailed").apply();
        if (!prefs(c).getBoolean("enabled", false) || !notifications(c)) return;
        JSONArray list = plan(c);
        Set<String> fired = prefs(c).getStringSet("fired", new HashSet<>());
        Set<String> scheduled = new HashSet<>();
        boolean failed = false;
        for (int n = 0; n < list.length(); n++) {
            JSONObject alarm = list.optJSONObject(n);
            if (alarm == null || fired.contains(alarm.optString("key")) || alarm.optLong("at") <= System.currentTimeMillis()) continue;
            try {
                schedule(c, alarm);
                scheduled.add(alarm.optString("key"));
            } catch (RuntimeException e) { failed = true; }
        }
        prefs(c).edit().putStringSet("scheduled", scheduled).putBoolean("scheduleFailed", failed).apply();
    }
    static synchronized boolean claim(Context c, JSONObject alarm) {
        if (!prefs(c).getBoolean("enabled", false) || !notifications(c)) return false;
        long age = System.currentTimeMillis() - alarm.optLong("at");
        if (age < -1000) return false;
        if (CHECK.equals(alarm.optString("key"))) {
            if (age > 30_000 || prefs(c).getLong("checkAt", 0) != alarm.optLong("at")) return false;
            prefs(c).edit().remove("checkAt").apply();
            return true;
        }
        if (System.currentTimeMillis() >= alarm.optLong("startsAt")) return false;
        boolean current = false;
        JSONArray list = plan(c);
        for (int n = 0; n < list.length(); n++) {
            JSONObject a = list.optJSONObject(n);
            if (a != null && a.optString("key").equals(alarm.optString("key")) && a.optLong("at") == alarm.optLong("at")) current = true;
        }
        if (!current) return false;
        Set<String> fired = new HashSet<>(prefs(c).getStringSet("fired", new HashSet<>()));
        if (!fired.add(alarm.optString("key"))) return false;
        // Date-prefixed keys: retain only the last month of duplicate guards.
        String cutoff = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT).format(new java.util.Date(System.currentTimeMillis() - 31L * 86400000));
        java.util.Iterator<String> iterator = fired.iterator();
        while (iterator.hasNext()) if (iterator.next().compareTo(cutoff) < 0) iterator.remove();
        prefs(c).edit().putStringSet("fired", fired).commit();
        return true;
    }
    @Override public void onReceive(Context c, Intent i) {
        if (DISMISS.equals(i.getAction())) {
            NotificationManagerCompat.from(c).cancel(LessonAlarmService.BACKUP_ID);
            return;
        }
        if (!FIRE.equals(i.getAction())) { restore(c); return; }
        try {
            JSONObject alarm = new JSONObject(i.getStringExtra("alarm"));
            if (!claim(c, alarm)) return;
            if (!exact(c)) {
                LessonAlarmService.notifyFallback(c, alarm);
                return;
            }
            try {
                Intent service = new Intent(c, LessonAlarmService.class).putExtra("alarm", alarm.toString());
                if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(service); else c.startService(service);
            } catch (RuntimeException blocked) {
                LessonAlarmService.notifyFallback(c, alarm);
            }
        } catch (Exception error) { android.util.Log.w("LessonAlarm", "Could not deliver alarm", error); }
    }
}
