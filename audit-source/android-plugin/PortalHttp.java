package ru.rameevcollege.dnevnik;

import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;

/**
 * Нативный GET к API портала для api.js (объект RcNative в скрытом WebView).
 * Зачем: запросы fetch из страницы портала могут отклоняться самим браузером (CORS/preflight), а здесь их нет.
 * Что берётся из браузера: куки из CookieManager и заголовки авторизации, которые поймал nethook.js.
 * Ограничения: только https и только хост API портала; ответ до 1,5 МБ; значения заголовков не логируются.
 */
public class PortalHttp {
    private static final String HOST = "app-api.rameevcollege.ru";
    private static final int MAX_BYTES = 1_500_000;
    private final String userAgent;

    public PortalHttp(String userAgent) { this.userAgent = userAgent; }

    /** Возвращает JSON {"s": статус, "b": тело} либо {"s":0,"e":"NET|TIMEOUT|DENIED"}. */
    @JavascriptInterface
    public String get(String url, String headersJson) {
        JSONObject out = new JSONObject();
        HttpURLConnection c = null;
        try {
            URL u = new URL(url);
            if (!"https".equals(u.getProtocol()) || !HOST.equalsIgnoreCase(u.getHost())) return out.put("s", 0).put("e", "DENIED").toString();
            c = (HttpURLConnection) u.openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(8000);
            c.setReadTimeout(15000);
            c.setRequestProperty("Accept", "application/json");
            if (userAgent != null) c.setRequestProperty("User-Agent", userAgent);
            String cookie = CookieManager.getInstance().getCookie("https://" + HOST);
            if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);
            if (headersJson != null && !headersJson.isEmpty()) {
                JSONObject h = new JSONObject(headersJson);
                for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                    String k = it.next();
                    // Только авторизационные заголовки портала: произвольные заголовки из страницы не пропускаем.
                    if (k.matches("(?i)authorization|x-[\\w-]*(token|auth|session)[\\w-]*")) c.setRequestProperty(k, h.optString(k));
                }
            }
            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            String body = "";
            if (in != null) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) > 0 && buf.size() < MAX_BYTES) buf.write(chunk, 0, n);
                in.close();
                body = buf.toString("UTF-8");
            }
            return out.put("s", code).put("b", body).toString();
        } catch (java.net.SocketTimeoutException e) {
            try { return out.put("s", 0).put("e", "TIMEOUT").toString(); } catch (Exception ignore) { return "{\"s\":0}"; }
        } catch (Exception e) {
            try { return out.put("s", 0).put("e", "NET").toString(); } catch (Exception ignore) { return "{\"s\":0}"; }
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
