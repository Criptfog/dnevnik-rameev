package ru.rameevcollege.dnevnik;

import android.annotation.SuppressLint;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.JSObject;

import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Работа с порталом app.rameevcollege.ru через скрытый WebView: у сайта нет публичного API,
 * поэтому приложение входит и читает страницы так же, как браузер, а данные забирает
 * из уже отрисованной страницы (скрипт extract.js).
 */
public final class PortalExtract {

    public static final String BASE = "https://app.rameevcollege.ru";
    /** Страницы, которые читаем. Последняя («Предметы») нужна только для названий дисциплин и необязательна. */
    public static final String[] KEYS = {"schedule", "grades", "debts", "programs"};
    public static final String[] PATHS = {
        "/study/schedule",
        "/study/diary",
        "/study/spo/education-tabs/debts",
        "/study/spo/education-tabs/programs"
    };
    private static final int OPTIONAL_FROM = 3;
    /** Сколько ждём, пока страница вообще загрузится. Дольше — «портал отвечает слишком долго», а не «нет связи». */
    private static final long LOAD_TIMEOUT_MS = 40000;
    /** После загрузки ждём, пока дорисуется однастраничный сайт; потом читаем что есть. */
    private static final long SETTLE_MAX_MS = 18000;
    /** Сколько времени отводим на обход уроков (нажатие на каждую карточку). */
    public static final long DRILL_BUDGET_MS = 60000;
    /** Сколько ждём ответ API (api.js): запросы идут параллельно и обычно укладываются в пару секунд. */
    private static final long API_BUDGET_MS = 45000;
    private static final String API_STATE = "(function(){var d=window.__rcApi;return d?d.state:'none'})()";
    private static final String API_RESULT = "(function(){try{return JSON.stringify(window.__rcApi||null)}catch(e){return null}})()";
    private static final String DRILL_STATE = "(function(){var d=window.__rcDrill;return d?d.state:'none'})()";
    private static final String DRILL_RESULT = "(function(){try{return JSON.stringify(window.__rcDrill||null)}catch(e){return null}})()";

    private PortalExtract() {}

    public static boolean isLoggedInUrl(String url) {
        if (url == null || !url.startsWith(BASE + "/study")) return false;
        String u = url.toLowerCase();
        return !(u.contains("login") || u.contains("auth") || u.contains("sign"));
    }

    @SuppressLint("SetJavaScriptEnabled")
    public static WebView makeWebView(Context ctx) {
        return makeWebView(ctx, true);
    }

    /** nativeHttp = false для чужих страниц (например, «Моя карточка»): им нативный запрос к порталу не нужен и не выдаётся. */
    @SuppressLint("SetJavaScriptEnabled")
    public static WebView makeWebView(Context ctx, boolean nativeHttp) {
        WebView wv = new WebView(ctx);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(wv, true);
        // Нативный GET к API портала для api.js (см. PortalHttp): обходит CORS/preflight, которые режут fetch из страницы.
        if (nativeHttp) wv.addJavascriptInterface(new PortalHttp(s.getUserAgentString()), "RcNative");
        return wv;
    }

    /** Результат evaluateJavascript приходит как JSON-строка в кавычках; разворачиваем её. */
    static JSONObject parseEval(String val) {
        try {
            if (val == null || val.equals("null")) return null;
            Object v = new JSONTokener(val).nextValue();
            return v instanceof String ? new JSONObject((String) v) : null;
        } catch (Exception e) {
            return null;
        }
    }

    public interface Callback {
        void onDone(JSObject pages);
        /** Коды: AUTH — сессия истекла; NET — нет сети до портала; TIMEOUT — портал не ответил вовремя; HTTP — ошибка сервера; SCRIPT — страница открылась, но не прочиталась. */
        void onError(String code);
    }

    /**
     * Последовательно открывает страницы портала в скрытом WebView с текущей сессией и ждёт,
     * пока однастраничный сайт дорисуется (длина текста перестаёт меняться), затем читает данные.
     * На странице расписания дополнительно «заходит» в каждый урок (drill.js).
     * Вызывать на главном потоке.
     */
    public static void harvest(Context ctx, Callback cb) {
        harvest(ctx, cb, true);
    }

    /** drill = false: не заходить в каждый урок (быстрее; подробности уроков берутся из прошлого чтения). */
    public static void harvest(Context ctx, Callback cb, boolean drill) {
        new Harvest(ctx, cb, drill).next();
    }

    private static class Harvest {
        final Callback cb;
        final WebView wv;
        final JSObject out = new JSObject();
        final Handler ui = new Handler(Looper.getMainLooper());
        int i = 0, gen = 0, lastLen = -1, stableCount = 0, probeMiss = 0, extractTries = 0, finishedGen = -1;
        long finishedAt = 0, drillStart = 0;
        boolean dead = false, retried = false;
        final boolean drill;
        /** Что уже получено из API: дневник, долги. Эти страницы больше не открываем. */
        boolean apiDiary = false, apiDebts = false;

        Harvest(Context ctx, Callback cb, boolean drill) {
            this.cb = cb;
            this.drill = drill;
            wv = makeWebView(ctx);
            wv.setWebViewClient(new WebViewClient() {
                // Перехват fetch/XHR самого портала: журнал запросов для «Диагностики» (см. nethook.js).
                @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                    if (!dead) v.evaluateJavascript(PortalScripts.NETHOOK, null);
                }
                @Override public void onPageFinished(WebView v, String url) {
                    if (dead || finishedGen == gen) return;
                    finishedGen = gen;
                    finishedAt = SystemClock.uptimeMillis();
                    final int g = gen;
                    ui.postDelayed(() -> probe(g), 800);
                }
                @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                    if (dead || !r.isForMainFrame()) return;
                    // Чужой адрес или загрузка, отменённая нами же (переход на следующую страницу), — не ошибка сети.
                    if (i >= PATHS.length || !r.getUrl().toString().startsWith(BASE + PATHS[i])) return;
                    int c = e.getErrorCode();
                    boolean net = c == ERROR_HOST_LOOKUP || c == ERROR_CONNECT || c == ERROR_TIMEOUT || c == ERROR_IO || c == ERROR_FAILED_SSL_HANDSHAKE;
                    if (net) fail("NET");
                    else if (c != ERROR_UNKNOWN) fail("HTTP");
                }
                @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse resp) {
                    if (dead || !r.isForMainFrame()) return;
                    if (resp.getStatusCode() >= 500) fail("HTTP");
                }
            });
        }

        /**
         * Сбой страницы. Сетевые сбои и таймаут пробуем один раз повторить. Необязательная страница ничего не ломает.
         * Если часть страниц уже прочитана, отдаём прочитанное, а остальные помечаем в _err: приложение покажет «Не прочитано: …»,
         * а не «Нет связи», и не потеряет то, что получилось.
         */
        void fail(String code) {
            if (dead) return;
            if (!retried && ("NET".equals(code) || "HTTP".equals(code) || "TIMEOUT".equals(code)) && i < KEYS.length) {
                retried = true;
                gen++;
                final int g = gen;
                ui.postDelayed(() -> { if (!dead && g == gen) load(g); }, 1500);
                return;
            }
            if (i >= OPTIONAL_FROM && !"AUTH".equals(code)) { finish(null); return; }
            if (!"AUTH".equals(code) && out.length() > 0) {
                try {
                    JSONArray missing = new JSONArray();
                    for (int j = i; j < OPTIONAL_FROM; j++) {
                        JSONObject m = new JSONObject();
                        m.put("page", KEYS[j]);
                        m.put("code", code);
                        missing.put(m);
                    }
                    out.put("_err", missing);
                } catch (Exception ignore) {}
                finish(null);
                return;
            }
            finish(code);
        }

        /** Страница не нужна, если её данные уже пришли из API. «Предметы» нужны только для названий при чтении долгов со страницы. */
        boolean haveFromApi(int idx) {
            switch (KEYS[idx]) {
                case "grades": return apiDiary;
                case "debts":
                case "programs": return apiDebts;
                default: return false;
            }
        }

        void next() {
            while (i < KEYS.length && i > 0 && haveFromApi(i)) i++;
            if (i >= KEYS.length) { finish(null); return; }
            gen++;
            retried = false;
            load(gen);
        }

        /** Открывает текущую страницу и сбрасывает счётчики ожидания. */
        void load(final int g) {
            lastLen = -1;
            stableCount = 0;
            probeMiss = 0;
            extractTries = 0;
            finishedGen = -1;
            wv.loadUrl(BASE + PATHS[i]);
            // Страница так и не загрузилась.
            ui.postDelayed(() -> { if (!dead && g == gen && finishedGen != g) fail("TIMEOUT"); }, LOAD_TIMEOUT_MS);
        }

        /**
         * Ждём, пока сайт дорисуется. Раньше для этого каждые 0,7 с запускался полный разбор страницы (тяжёлый, на слабом телефоне — секунды),
         * и 14 таких запусков не помещались в 30 секунд: получалось ложное «Нет связи». Теперь опрос лёгкий, а полный разбор запускается один раз.
         */
        void probe(final int g) {
            if (dead || g != gen) return;
            wv.evaluateJavascript(PortalScripts.PROBE, val -> {
                if (dead || g != gen) return;
                JSONObject o = parseEval(val);
                long waited = SystemClock.uptimeMillis() - finishedAt;
                if (o == null) {
                    if (++probeMiss > 6 || waited > SETTLE_MAX_MS) extractNow(g); else ui.postDelayed(() -> probe(g), 700);
                    return;
                }
                if (!isLoggedInUrl(o.optString("u"))) { finish("AUTH"); return; }
                int len = o.optInt("len");
                boolean stable = !o.optBoolean("ld") && len > 300 && len == lastLen;
                stableCount = stable ? stableCount + 1 : 0;
                lastLen = len;
                if (stableCount >= 1 || waited > SETTLE_MAX_MS) extractNow(g); else ui.postDelayed(() -> probe(g), 700);
            });
        }

        void extractNow(final int g) {
            if (dead || g != gen) return;
            wv.evaluateJavascript(PortalScripts.EXTRACT, val -> {
                if (dead || g != gen) return;
                JSONObject o = parseEval(val);
                if (o == null) {
                    // Скрипт не вернул результат: один повтор, потом это «страница не прочиталась», а не «нет сети».
                    if (extractTries++ < 1) { ui.postDelayed(() -> extractNow(g), 1500); return; }
                    fail("SCRIPT");
                    return;
                }
                if (!isLoggedInUrl(o.optString("u"))) { finish("AUTH"); return; }
                if (i == 0 && drill) startDrill(g, o); else store(o);
            });
        }

        void store(JSONObject o) {
            try { out.put(KEYS[i], o); } catch (Exception ignore) {}
            boolean first = i == 0;
            i++;
            // После расписания страница уже открыта с сессией: забираем оценки и долги из API, это быстрее и надёжнее вёрстки.
            if (first) startApi(gen); else next();
        }

        /** Запускает api.js и ждёт, пока он закончит. Без ответа API ничего не ломается: оценки и долги читаются со страниц, как раньше. */
        void startApi(final int g) {
            wv.evaluateJavascript(PortalScripts.API, started -> {
                if (dead || g != gen) return;
                final long t0 = SystemClock.uptimeMillis();
                final Runnable[] poll = new Runnable[1];
                poll[0] = () -> {
                    if (dead || g != gen) return;
                    wv.evaluateJavascript(API_STATE, val -> {
                        if (dead || g != gen) return;
                        boolean done = val != null && val.contains("done");
                        boolean none = val == null || val.contains("none") || val.equals("null");
                        if (done || none || SystemClock.uptimeMillis() - t0 > API_BUDGET_MS) readApi(g);
                        else ui.postDelayed(poll[0], 400);
                    });
                };
                ui.postDelayed(poll[0], 500);
            });
        }

        void readApi(final int g) {
            wv.evaluateJavascript(API_RESULT, val -> {
                if (dead || g != gen) return;
                JSONObject a = parseEval(val);
                if (a != null) {
                    try {
                        out.put("api", a);
                        JSONObject ok = a.optJSONObject("ok");
                        apiDiary = ok != null && ok.optBoolean("diary") && a.has("diary") && !a.isNull("diary");
                        apiDebts = ok != null && ok.optBoolean("debts") && a.has("debts") && !a.isNull("debts");
                    } catch (Exception ignore) {}
                }
                next();
            });
        }

        /** Расписание: после обычного чтения нажимаем на каждый урок и забираем данные из его окна. */
        void startDrill(final int g, final JSONObject page) {
            final String js = PortalScripts.DRILL.replace("__BUDGET__", String.valueOf(DRILL_BUDGET_MS));
            wv.evaluateJavascript(js, started -> {
                if (dead || g != gen) return;
                drillStart = SystemClock.uptimeMillis();
                ui.postDelayed(() -> pollDrill(g, page), 800);
            });
        }

        void pollDrill(final int g, final JSONObject page) {
            if (dead || g != gen) return;
            wv.evaluateJavascript(DRILL_STATE, val -> {
                if (dead || g != gen) return;
                boolean done = val != null && val.contains("done");
                boolean none = val == null || val.contains("none") || val.equals("null");
                long el = SystemClock.uptimeMillis() - drillStart;
                if (done || none || el > DRILL_BUDGET_MS + 15000) readDrill(g, page);
                else ui.postDelayed(() -> pollDrill(g, page), 800);
            });
        }

        void readDrill(final int g, final JSONObject page) {
            wv.evaluateJavascript(DRILL_RESULT, val -> {
                if (dead || g != gen) return;
                JSONObject d = parseEval(val);
                // Обход — дополнение: если он не удался, расписание всё равно читается из сетки и JSON.
                if (d != null) { try { page.put("drill", d); } catch (Exception ignore) {} }
                store(page);
            });
        }

        void finish(String err) {
            if (dead) return;
            dead = true;
            try { wv.destroy(); } catch (Exception ignore) {}
            if (err == null) cb.onDone(out); else cb.onError(err);
        }
    }
}
