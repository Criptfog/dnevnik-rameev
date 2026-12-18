package ru.rameevcollege.dnevnik;

import android.content.res.Configuration;
import android.os.Bundle;
import android.view.View;

import com.getcapacitor.BridgeActivity;

/** Регистрирует нативные плагины и красит нижнюю системную панель до первого кадра веб-части. */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(GradeSharePlugin.class);
        registerPlugin(DevicePrefsPlugin.class);
        registerPlugin(LessonAlarmPlugin.class);
        registerPlugin(PortalPlugin.class);
        registerPlugin(IconPlugin.class);
        registerPlugin(BackgroundPlugin.class);
        registerPlugin(CardPlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        super.onCreate(savedInstanceState);

        // Пока веб-часть не прислала тему, берём системную: так внизу нет белой полосы при запуске.
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        SystemBarsPlugin.apply(getWindow(), night ? 0xFF0E0F12 : 0xFFF2F3F5, night);

        // Без «растягивания» при прокрутке до края
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setOverScrollMode(View.OVER_SCROLL_NEVER);
        }
    }
}
