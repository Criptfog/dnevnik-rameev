package ru.rameevcollege.dnevnik;

import android.os.Handler;
import android.os.Looper;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.Collections;

/**
 * Мост между веб-частью (src/services/card.ts) и платформой «Моя карточка» (Google Apps Script).
 *
 *  fetchCard({code}) — открывает платформу в скрытом WebView, скрипт card.js вводит код, ждёт страницу «Оценки»,
 *                      открывает вторую вкладку и присылает прочитанное через WebMessageListener (rcBridge).
 *                      Скрипт ставится во ВСЕ фреймы страницы: Apps Script рисует сайт внутри iframe.
 *                      Ответ: {ok, payload} либо {ok:false, code: CODE | TIMEOUT | NET | UNSUPPORTED, diag}.
 *
 * Куки и сессия портала колледжа не затрагиваются: у платформы своя страница, входа в Google не требуется.
 */
@CapacitorPlugin(name = "CardPortal")
public class CardPlugin extends Plugin {
    static final String URL = "https://script.google.com/macros/s/AKfycbxTTrnD8BiDWJWpAF-edMcfo9AwY9qI9iAGWgkM5RN6SnslZ_YTjjX8TcuEFR7UPng/exec";
    private static final long TIMEOUT_MS = 70000;

    @PluginMethod
    public void fetchCard(final PluginCall call) {
        final String code = call.getString("code", "").trim().toLowerCase();
        if (!code.matches("[a-z\u0430-\u044f0-9]{3}-[a-z\u0430-\u044f0-9]{3}")) { call.reject("CODE", "CODE"); return; }
        // Адрес платформы приходит из настроек приложения (src/config.ts); принимаем только адреса Apps Script.
        String u = call.getString("url", URL);
        final String url = u.startsWith("https://script.google.com/macros/s/") ? u : URL;
        getActivity().runOnUiThread(() -> run(call, code, url));
    }

    private void run(final PluginCall call, final String code, final String url) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            JSObject r = new JSObject();
            r.put("ok", false);
            r.put("code", "UNSUPPORTED");
            call.resolve(r);
            return;
        }
        final WebView wv = PortalExtract.makeWebView(getActivity(), false);
        // Скрытому окну даём размер, иначе «видимость» элементов на странице не определить.
        wv.measure(android.view.View.MeasureSpec.makeMeasureSpec(1080, android.view.View.MeasureSpec.EXACTLY),
                android.view.View.MeasureSpec.makeMeasureSpec(1920, android.view.View.MeasureSpec.EXACTLY));
        wv.layout(0, 0, 1080, 1920);
        final Job job = new Job(call, wv);

        WebViewCompat.addWebMessageListener(wv, "rcBridge", Collections.singleton("*"),
                (view, message, sourceOrigin, isMainFrame, replyProxy) -> {
                    String data = message.getData();
                    if (data == null) return;
                    try {
                        JSONObject o = new JSONObject(data);
                        String t = o.optString("t");
                        if ("result".equals(t)) job.finish(true, null, o.getJSONObject("payload").toString());
                        else if ("fail".equals(t)) job.finish(false, o.optString("code", "CODE"), null);
                        else if ("diag".equals(t)) job.diag = (job.diag + "\n" + o.optString("d")).trim();
                    } catch (Exception ignore) {}
                });
        WebViewCompat.addDocumentStartJavaScript(wv, PortalScripts.CARD.replace("__CODE__", JSONObject.quote(code)), Collections.singleton("*"));

        wv.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) job.finish(false, "NET", null);
            }
        });
        job.ui.postDelayed(job.timeout, TIMEOUT_MS);
        wv.loadUrl(url);
    }

    private static final class Job {
        final PluginCall call;
        final WebView wv;
        final Handler ui = new Handler(Looper.getMainLooper());
        final Runnable timeout = () -> finish(false, "TIMEOUT", null);
        boolean done;
        String diag = "";

        Job(PluginCall call, WebView wv) { this.call = call; this.wv = wv; }

        void finish(final boolean ok, final String code, final String payload) {
            ui.post(() -> {
                if (done) return;
                done = true;
                ui.removeCallbacks(timeout);
                try { wv.stopLoading(); wv.destroy(); } catch (Exception ignore) {}
                JSObject r = new JSObject();
                r.put("ok", ok);
                if (code != null) r.put("code", code);
                if (payload != null) r.put("payload", payload);
                r.put("diag", diag.length() > 4000 ? diag.substring(0, 4000) : diag);
                call.resolve(r);
            });
        }
    }
}
