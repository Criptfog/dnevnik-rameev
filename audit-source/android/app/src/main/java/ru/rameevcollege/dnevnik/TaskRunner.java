package ru.rameevcollege.dnevnik;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;

/**
 * Работа со страницами заданий (долгов) в скрытом WebView с текущей сессией:
 *  states() — для каждой ссылки читает, отправлена ли работа и что написано в условии (task.js);
 *  submit() — заполняет форму ответа и нажимает «Отправить» (tasksubmit.js).
 * Вызывать на главном потоке.
 */
final class TaskRunner {
    private TaskRunner() {}

    interface Done {
        void ok(JSONArray items);
        /** AUTH — сессия истекла; NET — портал недоступен; NOFORM / NOFILE / FAILED / TIMEOUT — форма не сработала. */
        void err(String code);
    }

    private static final long LOAD_TIMEOUT_MS = 30000;
    private static final long SETTLE_MAX_MS = 15000;
    private static final long SUBMIT_MAX_MS = 60000;
    private static final String STATE = "(function(){var d=window.__rcSubmit;return d?d.state+'|'+d.code:'none|'})()";

    static void states(Context ctx, final List<String> urls, final Done cb) {
        final Page page = new Page(ctx);
        final JSONArray out = new JSONArray();
        final int[] idx = { 0 };
        final Runnable[] step = new Runnable[1];
        step[0] = () -> {
            if (idx[0] >= urls.size()) { page.destroy(); cb.ok(out); return; }
            final String url = urls.get(idx[0]++);
            page.load(url, new Page.Ready() {
                @Override public void ready(WebView wv) {
                    wv.evaluateJavascript(PortalScripts.TASK, val -> {
                        JSONObject o = PortalExtract.parseEval(val);
                        try {
                            JSONObject r = new JSONObject();
                            r.put("url", url);
                            r.put("ok", o != null);
                            if (o != null) {
                                r.put("state", o.optString("state", "unknown"));
                                r.put("instruction", o.optString("instruction", ""));
                                r.put("file", o.optString("file", ""));
                                r.put("size", o.optString("size", ""));
                            }
                            out.put(r);
                        } catch (Exception ignore) {}
                        step[0].run();
                    });
                }
                @Override public void fail(String code) {
                    // Сессия кончилась — дальше идти бессмысленно; остальное (одна страница не открылась) пропускаем.
                    if ("AUTH".equals(code)) { page.destroy(); cb.err(code); return; }
                    try { out.put(new JSONObject().put("url", url).put("ok", false)); } catch (Exception ignore) {}
                    step[0].run();
                }
            });
        };
        step[0].run();
    }

    static void submit(Context ctx, final String url, String comment, String fileName, String mime, String data, final Done cb) {
        final Page page = new Page(ctx);
        final Handler ui = new Handler(Looper.getMainLooper());
        JSONObject payload = new JSONObject();
        try {
            payload.put("comment", comment == null ? "" : comment);
            if (data != null && !data.isEmpty()) {
                payload.put("fileName", fileName);
                payload.put("mime", mime == null ? "" : mime);
                payload.put("data", data);
            }
        } catch (Exception e) { cb.err("FAILED"); return; }
        final String script = PortalScripts.SUBMIT.replace("__PAYLOAD__", payload.toString());
        page.load(url, new Page.Ready() {
            @Override public void ready(final WebView wv) {
                wv.evaluateJavascript(script, started -> {
                    final long t0 = SystemClock.uptimeMillis();
                    final Runnable[] poll = new Runnable[1];
                    poll[0] = () -> {
                        wv.evaluateJavascript(STATE, val -> {
                            String v = val == null ? "" : val.replace("\"", "");
                            if (v.startsWith("done")) { page.destroy(); cb.ok(new JSONArray()); }
                            else if (v.startsWith("err")) { page.destroy(); cb.err(v.contains("|") && v.length() > 4 ? v.substring(4) : "FAILED"); }
                            else if (SystemClock.uptimeMillis() - t0 > SUBMIT_MAX_MS) { page.destroy(); cb.err("TIMEOUT"); }
                            else ui.postDelayed(poll[0], 500);
                        });
                    };
                    ui.postDelayed(poll[0], 500);
                });
            }
            @Override public void fail(String code) { page.destroy(); cb.err(code); }
        });
    }

    /** Открывает адрес, ждёт, пока однастраничный сайт дорисуется, и сообщает, что страница готова к чтению. */
    private static class Page {
        interface Ready {
            void ready(WebView wv);
            void fail(String code);
        }

        final WebView wv;
        final Handler ui = new Handler(Looper.getMainLooper());
        int gen = 0;
        boolean dead = false;
        Ready cb;

        Page(Context ctx) {
            wv = PortalExtract.makeWebView(ctx);
            wv.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView v, String url) {
                    if (dead) return;
                    final int g = gen;
                    ui.postDelayed(() -> settle(g, 0, -1, 0, SystemClock.uptimeMillis()), 800);
                }
                @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                    if (dead || !r.isForMainFrame()) return;
                    Ready c = cb;
                    cb = null;
                    if (c != null) c.fail("NET");
                }
            });
        }

        void load(String url, Ready ready) {
            gen++;
            cb = ready;
            final int g = gen;
            wv.loadUrl(url);
            ui.postDelayed(() -> {
                if (!dead && g == gen && cb != null) { Ready c = cb; cb = null; c.fail("TIMEOUT"); }
            }, LOAD_TIMEOUT_MS);
        }

        /** Ждёт, пока длина текста страницы перестанет меняться и появится форма ответа (или истечёт время). */
        void settle(final int g, final int stable, final int lastLen, final int tries, final long t0) {
            if (dead || g != gen || cb == null) return;
            wv.evaluateJavascript("(function(){var t=document.body?document.body.innerText:'';return t.length+'|'+(t.indexOf('Ответ на задание')>=0?1:0)+'|'+location.href})()", val -> {
                if (dead || g != gen || cb == null) return;
                String v = val == null ? "" : val.replace("\"", "");
                String[] p = v.split("\\|", 3);
                int len = p.length > 0 ? parse(p[0]) : 0;
                boolean form = p.length > 1 && "1".equals(p[1]);
                String href = p.length > 2 ? p[2] : "";
                if (!href.isEmpty() && !PortalExtract.isLoggedInUrl(href)) { Ready c = cb; cb = null; c.fail("AUTH"); return; }
                int st = len == lastLen ? stable + 1 : 0;
                boolean timeUp = SystemClock.uptimeMillis() - t0 > SETTLE_MAX_MS;
                if ((form && st >= 2) || (len > 0 && st >= 5) || timeUp) {
                    Ready c = cb;
                    cb = null;
                    c.ready(wv);
                } else {
                    ui.postDelayed(() -> settle(g, st, len, tries + 1, t0), 600);
                }
            });
        }

        static int parse(String s) {
            try { return Integer.parseInt(s.trim()); } catch (Exception e) { return 0; }
        }

        void destroy() {
            dead = true;
            ui.removeCallbacksAndMessages(null);
            try { wv.stopLoading(); wv.destroy(); } catch (Exception ignore) {}
        }
    }
}
