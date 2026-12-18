package ru.rameevcollege.dnevnik;

import android.app.Dialog;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Мост между веб-частью (src/services/native.ts) и порталом колледжа.
 *
 *  signIn({login, password}) — вход в скрытом WebView. Ошибки: CREDENTIALS / NOFORM / NET.
 *  openLogin()               — запасной вариант: страница входа портала на весь экран, человек
 *                              входит сам (если на сайте капча или нестандартная форма).
 *  fetchPages({drill})       — читает расписание, оценки и долги (из API портала, иначе со страниц).
 *  taskStates({urls})        — для каждого долга: отправлена ли работа и текст задания.
 *  submitTask({...})         — заполняет форму ответа на странице задания и отправляет.
 *  signOut()                 — стирает сессию портала на устройстве.
 */
@CapacitorPlugin(name = "Portal")
public class PortalPlugin extends Plugin {

    @PluginMethod
    public void signIn(final PluginCall call) {
        final String login = call.getString("login", "");
        final String password = call.getString("password", "");
        if (login.isEmpty() || password.isEmpty()) { call.reject("empty", "CREDENTIALS"); return; }
        getActivity().runOnUiThread(() -> PortalLogin.run(getActivity(), login, password, new PortalLogin.Callback() {
            @Override public void onSuccess() {
                JSObject r = new JSObject();
                r.put("ok", true);
                call.resolve(r);
            }
            @Override public void onFail(String code) { call.reject(code, code); }
        }));
    }

    @PluginMethod
    public void openLogin(final PluginCall call) {
        getActivity().runOnUiThread(() -> PortalLogin.clearPortal(getActivity(), () -> {

            final Dialog dlg = new Dialog(getActivity(), android.R.style.Theme_Black_NoTitleBar_Fullscreen);
            final WebView wv = PortalExtract.makeWebView(getActivity());
            FrameLayout root = new FrameLayout(getActivity());
            root.addView(wv, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            Button close = new Button(getActivity());
            close.setText("Закрыть");
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.END);
            lp.setMargins(0, 80, 24, 0);
            root.addView(close, lp);
            dlg.setContentView(root);

            final boolean[] done = {false};
            final Runnable ok = () -> {
                if (done[0]) return;
                done[0] = true;
                CookieManager.getInstance().flush();
                dlg.dismiss();
                wv.destroy();
                JSObject r = new JSObject();
                r.put("ok", true);
                call.resolve(r);
            };
            final Runnable cancel = () -> {
                if (done[0]) return;
                done[0] = true;
                dlg.dismiss();
                wv.destroy();
                call.reject("Cancelled", "CANCEL");
            };

            close.setOnClickListener(v -> cancel.run());
            dlg.setOnCancelListener(d -> cancel.run());
            wv.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView v, String url) {
                    if (PortalExtract.isLoggedInUrl(url)) ok.run();
                }
                @Override public void doUpdateVisitedHistory(WebView v, String url, boolean isReload) {
                    if (PortalExtract.isLoggedInUrl(url)) ok.run();
                }
            });
            dlg.show();
            wv.loadUrl(PortalExtract.BASE + PortalExtract.PATHS[0]);
        }));
    }

    @PluginMethod
    public void taskStates(final PluginCall call) {
        final java.util.List<String> urls = new java.util.ArrayList<>();
        try {
            org.json.JSONArray a = call.getArray("urls");
            for (int i = 0; a != null && i < a.length() && i < 30; i++) {
                String u = a.getString(i);
                // Только страницы портала: чужие адреса в скрытом окне с сессией не открываем.
                if (u.startsWith(PortalExtract.BASE + "/study/")) urls.add(u);
            }
        } catch (Exception ignore) {}
        getActivity().runOnUiThread(() -> TaskRunner.states(getActivity(), urls, new TaskRunner.Done() {
            @Override public void ok(org.json.JSONArray items) {
                JSObject r = new JSObject();
                try { r.put("items", items); } catch (Exception ignore) {}
                call.resolve(r);
            }
            @Override public void err(String code) { call.reject(code, code); }
        }));
    }

    @PluginMethod
    public void submitTask(final PluginCall call) {
        final String url = call.getString("url", "");
        if (!url.startsWith(PortalExtract.BASE + "/study/")) { call.reject("FAILED", "FAILED"); return; }
        final String data = call.getString("data", "");
        // Файл идёт через JS-строку: ограничиваем размер (≈3 МБ файла).
        if (data.length() > 4_200_000) { call.reject("TOOBIG", "TOOBIG"); return; }
        getActivity().runOnUiThread(() -> TaskRunner.submit(getActivity(), url, call.getString("comment", ""), call.getString("fileName", ""), call.getString("mime", ""), data, new TaskRunner.Done() {
            @Override public void ok(org.json.JSONArray items) {
                JSObject r = new JSObject();
                r.put("ok", true);
                call.resolve(r);
            }
            @Override public void err(String code) { call.reject(code, code); }
        }));
    }

    @PluginMethod
    public void fetchPages(final PluginCall call) {
        final boolean drill = call.getBoolean("drill", true);
        getActivity().runOnUiThread(() -> PortalExtract.harvest(getActivity(), new PortalExtract.Callback() {
            @Override public void onDone(JSObject pages) {
                // Обычное обновление тоже двигает снимок: фоновый воркер не должен потом «открывать» то, что вы уже видели.
                org.json.JSONObject merged = ChangeDetector.merge(SyncStore.loadPages(getContext()), pages);
                SyncStore.savePages(getContext(), merged);
                call.resolve(pages);
            }
            @Override public void onError(String code) { call.reject(code, code); }
        }, drill));
    }

    @PluginMethod
    public void signOut(final PluginCall call) {
        androidx.work.WorkManager.getInstance(getContext()).cancelUniqueWork(SyncWorker.UNIQUE);
        SyncStore.clear(getContext());
        getActivity().runOnUiThread(() -> PortalLogin.clearPortal(getActivity(), call::resolve));
    }
}
