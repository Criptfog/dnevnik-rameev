package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.getcapacitor.JSObject;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Фоновая проверка портала (WorkManager): работает, когда приложение закрыто.
 *
 *  1. читает страницы портала в скрытом WebView (WebView живёт только в главном потоке, поэтому воркер
 *     ставит задачу в главный Looper и ждёт результат);
 *  2. если сессия истекла и пользователь включил автовход, входит заново и читает ещё раз;
 *  3. сравнивает со снимком, шлёт уведомления о новых оценках и долгах;
 *  4. сохраняет снимок и помечает его pending: веб-часть подхватит свежие данные при открытии, даже без сети.
 */
public class SyncWorker extends Worker {
    static final String UNIQUE = "rameev-bg-sync";
    static final String KEY_FORCE = "force";
    private static final long HARVEST_TIMEOUT_S = 300;
    private static final long LOGIN_TIMEOUT_S = 70;

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    private static final class Outcome {
        JSONObject pages;
        String err = "NET";
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        boolean force = getInputData().getBoolean(KEY_FORCE, false);
        if (!force && (!SyncStore.enabled(ctx) || SyncStore.foreground)) return Result.success();

        Outcome o = harvest(ctx);
        if ("AUTH".equals(o.err)) {
            String[] cred = Vault.load(ctx);
            if (cred != null && login(ctx, cred[0], cred[1])) o = harvest(ctx);
        }

        if (o.pages != null) {
            JSONObject prev = SyncStore.loadPages(ctx);
            JSONObject merged = ChangeDetector.merge(prev, o.pages);
            // Первый снимок — только база: без него все долги и оценки показались бы новыми.
            List<ChangeDetector.Change> changes = ChangeDetector.diff(prev, merged);
            SyncStore.savePages(ctx, merged);
            SyncStore.setPending(ctx, true);
            SyncStore.setResult(ctx, "ok", changes.size());
            if (!changes.isEmpty()) SyncNotifier.post(ctx, changes);
            return Result.success();
        }
        if ("AUTH".equals(o.err)) {
            SyncStore.setResult(ctx, "auth", 0);
            SyncNotifier.authLost(ctx);
            return Result.success();
        }
        SyncStore.setResult(ctx, "net", 0);
        return getRunAttemptCount() < 2 ? Result.retry() : Result.success();
    }

    private Outcome harvest(final Context ctx) {
        final Outcome out = new Outcome();
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                PortalExtract.harvest(ctx, new PortalExtract.Callback() {
                    @Override public void onDone(JSObject pages) { out.pages = pages; out.err = null; latch.countDown(); }
                    @Override public void onError(String code) { out.err = code; latch.countDown(); }
                });
            } catch (Throwable t) {
                latch.countDown();
            }
        });
        try { latch.await(HARVEST_TIMEOUT_S, TimeUnit.SECONDS); } catch (InterruptedException ignore) { Thread.currentThread().interrupt(); }
        return out;
    }

    private boolean login(final Context ctx, final String login, final String password) {
        final boolean[] ok = {false};
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                PortalLogin.run(ctx, login, password, new PortalLogin.Callback() {
                    @Override public void onSuccess() { ok[0] = true; latch.countDown(); }
                    @Override public void onFail(String code) { latch.countDown(); }
                });
            } catch (Throwable t) {
                latch.countDown();
            }
        });
        try { latch.await(LOGIN_TIMEOUT_S, TimeUnit.SECONDS); } catch (InterruptedException ignore) { Thread.currentThread().interrupt(); }
        return ok[0];
    }
}
