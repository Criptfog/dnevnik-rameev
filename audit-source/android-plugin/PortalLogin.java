package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * Вход по логину и паролю: открывает страницу портала в скрытом WebView, находит форму входа,
 * подставляет данные и нажимает кнопку, как это сделал бы человек. Пароль живёт только
 * в этом вызове, на диск не пишется; сессия остаётся в cookies и хранилище WebView.
 */
public final class PortalLogin {

    public interface Callback {
        void onSuccess();
        /** CREDENTIALS — форма на месте, но портал не пустил; NOFORM — формы входа не нашли; NET — нет связи. */
        void onFail(String code);
    }

    private interface End { void run(String code); }

    private static final int FIND_TRIES = 30;   // ~21 с на появление формы
    private static final int WAIT_TRIES = 28;   // ~20 с на ответ портала после нажатия

    private PortalLogin() {}

    // Limit cleanup to the portal. Global WebStorage deletion also wipes the diary.
    static void clearPortal(Context ctx, Runnable ready) {
        WebStorage.getInstance().deleteOrigin(PortalExtract.BASE);
        CookieManager.getInstance().removeAllCookies(removed -> {
            CookieManager.getInstance().flush();
            WebView cleaner = PortalExtract.makeWebView(ctx);
            cleaner.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView view, String url) {
                    view.setWebViewClient(new WebViewClient());
                    view.destroy();
                    ready.run();
                }
            });
            cleaner.loadDataWithBaseURL(PortalExtract.BASE + "/", "<script>localStorage.clear();sessionStorage.clear()</script>", "text/html", "UTF-8", null);
        });
    }

    public static void run(Context ctx, final String login, final String password, final Callback cb) {
        clearPortal(ctx, () -> loginAfterCleanup(ctx, login, password, cb));
    }

    private static void loginAfterCleanup(Context ctx, final String login, final String password, final Callback cb) {

        final WebView wv = PortalExtract.makeWebView(ctx);
        final Handler ui = new Handler(Looper.getMainLooper());
        final boolean[] dead = {false};
        final boolean[] submitted = {false};
        final int[] tries = {0};

        final boolean[] filling = {false};
        final Runnable[] tick = new Runnable[1];

        final End end = (code) -> {
            if (dead[0]) return;
            dead[0] = true;
            CookieManager.getInstance().flush();
            try { wv.destroy(); } catch (Exception ignore) {}
            if (code == null) cb.onSuccess(); else cb.onFail(code);
        };

        tick[0] = () -> {
            if (dead[0]) return;
            wv.evaluateJavascript(
                "JSON.stringify({u:location.href,pw:!!document.querySelector('input[type=password]')})",
                val -> {
                    if (dead[0]) return;
                    JSONObject o = PortalExtract.parseEval(val);
                    String url = o == null ? "" : o.optString("u");
                    boolean hasPw = o != null && o.optBoolean("pw");

                    // Успехом считаем только вход после нашей отправки формы: пока SPA грузится,
                    // адрес /study/... может быть виден ещё до перенаправления на страницу входа.
                    if (submitted[0] && PortalExtract.isLoggedInUrl(url) && !hasPw) { end.run(null); return; }

                    if (!submitted[0]) {
                        if (hasPw && !filling[0]) {
                            filling[0] = true;
                            String js = PortalScripts.AUTOLOGIN
                                .replace("__LOGIN__", JSONObject.quote(login))
                                .replace("__PASSWORD__", JSONObject.quote(password));
                            wv.evaluateJavascript(js, r -> {
                                String res = r == null ? "" : r.replace("\"", "");
                                if (res.equals("noform") || res.equals("nouser")) { end.run("NOFORM"); return; }
                                submitted[0] = true;
                                tries[0] = 0;
                            });
                            ui.postDelayed(tick[0], 700);
                            return;
                        }
                        if (!filling[0] && ++tries[0] > FIND_TRIES) { end.run("NOFORM"); return; }
                    } else if (++tries[0] > WAIT_TRIES) {
                        end.run(hasPw ? "CREDENTIALS" : "NET");
                        return;
                    }
                    ui.postDelayed(tick[0], 700);
                });
        };

        wv.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedError(WebView v, android.webkit.WebResourceRequest r, android.webkit.WebResourceError e) {
                if (r.isForMainFrame()) end.run("NET");
            }
        });
        wv.loadUrl(PortalExtract.BASE + PortalExtract.PATHS[0]);
        ui.postDelayed(tick[0], 1200);
    }
}
