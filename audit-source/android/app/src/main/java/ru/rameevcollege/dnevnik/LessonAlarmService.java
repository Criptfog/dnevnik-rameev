package ru.rameevcollege.dnevnik;

import android.app.Service;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.AudioFocusRequest;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;

/** Owns audio lifetime, so a short ringtone loops for exactly one 30-second signal. */
public class LessonAlarmService extends Service {
    static final String CHANNEL = "lesson_alarm";
    private static final int NOTICE = 73051;
    private static final String STOP = "lesson-alarm-stop";
    private static final String BACKUP = "lesson_reminder";
    static void notifyFallback(Context c, JSONObject alarm) {
        NotificationManager nm = (NotificationManager)c.getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(BACKUP, "Напоминания о парах", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true);
            nm.createNotificationChannel(channel);
        }
        Intent dismiss = new Intent(c, LessonAlarmReceiver.class).setAction(LessonAlarmReceiver.DISMISS);
        PendingIntent done = PendingIntent.getBroadcast(c, 0, dismiss, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(c, BACKUP)
            .setSmallIcon(R.drawable.ic_stat_icon).setContentTitle(alarm.optString("subject"))
            .setContentText(alarm.has("time") ? "Онлайн-пара в " + alarm.optString("time") + " · МСК" : "Проверка уведомления")
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE)
            .setContentIntent(LessonAlarmReceiver.open(c)).setAutoCancel(true)
            .addAction(0, "На месте", done).setTimeoutAfter(30_000).build();
        nm.notify(BACKUP_ID, notification);
    }
    static final int BACKUP_ID = 73053;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private MediaPlayer player;
    private PowerManager.WakeLock wake;
    private AudioFocusRequest focus;
    private AudioManager audio;
    private String currentKey = "";
    private final AudioManager.OnAudioFocusChangeListener focusListener = change -> {
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stopSelf();
    };
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) { stopSelf(); return START_NOT_STICKY; }
        if (STOP.equals(intent.getAction())) {
            if (currentKey.equals(intent.getStringExtra("key"))) stopSelf();
            return START_NOT_STICKY;
        }
        try {
            JSONObject alarm = new JSONObject(intent.getStringExtra("alarm"));
            if (!LessonAlarmReceiver.prefs(this).getBoolean("enabled", false)) { stopSelf(); return START_NOT_STICKY; }
            releaseAudio();
            currentKey = alarm.getString("key");
            NotificationManager nm = (NotificationManager)getSystemService(NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel channel = new NotificationChannel(CHANNEL, "Будильники занятий", NotificationManager.IMPORTANCE_HIGH);
                channel.setDescription("Один сигнал за 5 минут до пары, до 30 секунд");
                channel.setSound(null, null); // Audio is owned by this service and uses Android's alarm volume.
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(channel);
            }
            Intent stop = new Intent(this, LessonAlarmService.class).setAction(STOP)
                .setData(Uri.parse("dnevnik-alarm://dismiss/" + Uri.encode(currentKey))).putExtra("key", currentKey);
            PendingIntent dismiss = PendingIntent.getService(this, 0, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            boolean check = LessonAlarmReceiver.CHECK.equals(currentKey);
            String body = check ? "Пробный сигнал · 30 секунд" : "Онлайн-пара в " + alarm.optString("time") + " · МСК";
            Notification notification = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_icon).setContentTitle(alarm.optString("subject"))
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body + "\nМелодия отключится через 30 секунд."))
                .setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setOngoing(true).setOnlyAlertOnce(true)
                .setContentIntent(LessonAlarmReceiver.open(this)).setDeleteIntent(dismiss).addAction(0, "На месте", dismiss)
                .setTimeoutAfter(30_000).build();
            startForeground(NOTICE, notification);
            wake = ((PowerManager)getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "dnevnik:lessonAlarm");
            wake.acquire(35_000);
            timer.removeCallbacksAndMessages(null);
            timer.postDelayed(this::stopSelf, 30_000);
            AudioAttributes attributes = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build();
            audio = (AudioManager)getSystemService(Context.AUDIO_SERVICE);
            int granted;
            if (Build.VERSION.SDK_INT >= 26) {
                focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes).setOnAudioFocusChangeListener(focusListener).build();
                granted = audio.requestAudioFocus(focus);
            } else granted = audio.requestAudioFocus(focusListener, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
            if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return START_NOT_STICKY;
            String selected = LessonAlarmReceiver.prefs(this).getString("melodyUri", "");
            Uri uri = selected.isEmpty() ? RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) : Uri.parse(selected);
            play(uri, attributes, true);
        } catch (Exception e) {
            android.util.Log.w("LessonAlarm", "Could not start alarm", e);
            try { notifyFallback(this, new JSONObject(intent.getStringExtra("alarm"))); }
            catch (Exception failure) { android.util.Log.w("LessonAlarm", "Notification unavailable", failure); }
            stopSelf();
        }
        return START_NOT_STICKY;
    }
    private void play(Uri uri, AudioAttributes attrs, boolean retry) {
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(attrs);
            player.setDataSource(this, uri);
            player.setLooping(true);
            player.setOnPreparedListener(p -> {
                if (p != player) return;
                try { p.start(); } catch (Exception e) { audioFailed(attrs, retry); }
            });
            player.setOnErrorListener((p, what, extra) -> {
                if (p == player) audioFailed(attrs, retry);
                return true;
            });
            player.prepareAsync();
        } catch (Exception e) { audioFailed(attrs, retry); }
    }
    private void audioFailed(AudioAttributes attrs, boolean retry) {
        if (player != null) { player.release(); player = null; }
        if (retry) {
            Uri fallback = RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_ALARM);
            play(fallback != null ? fallback : RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION), attrs, false);
        }
    }
    private void releaseAudio() {
        if (player != null) { player.release(); player = null; }
        if (audio != null) {
            if (Build.VERSION.SDK_INT >= 26 && focus != null) audio.abandonAudioFocusRequest(focus);
            else audio.abandonAudioFocus(focusListener);
        }
        if (wake != null && wake.isHeld()) wake.release();
        wake = null; focus = null; audio = null;
    }
    @Override public void onDestroy() {
        timer.removeCallbacksAndMessages(null); releaseAudio(); stopForeground(true); super.onDestroy();
    }
}
