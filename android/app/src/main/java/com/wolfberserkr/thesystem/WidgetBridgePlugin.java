package com.wolfberserkr.thesystem;

import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Web ↔ home-screen widget: hands over the widget key, asks for a refresh, passes the widget's tap (open Today). */
@CapacitorPlugin(name = "WidgetBridge")
public class WidgetBridgePlugin extends Plugin {
    static final String EXTRA_TAB = "tab";
    private String pendingTab;

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("hasKey", WidgetPrefs.hasKey(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void setKey(PluginCall call) {
        String key = call.getString("key"), url = call.getString("url"), anon = call.getString("anonKey");
        if (key == null || url == null || anon == null) {
            call.reject("setKey needs key, url and anonKey");
            return;
        }
        WidgetPrefs.setKey(getContext(), key, url, anon);
        WatchWidgetProvider.requestUpdate(getContext());
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        WidgetPrefs.clear(getContext());
        WatchWidgetProvider.requestUpdate(getContext());
        call.resolve();
    }

    @PluginMethod
    public void refresh(PluginCall call) {
        WatchWidgetProvider.requestUpdate(getContext());
        call.resolve();
    }

    @PluginMethod
    public void takeLaunchTab(PluginCall call) {
        JSObject r = new JSObject();
        r.put("tab", pendingTab == null ? JSObject.NULL : pendingTab);
        pendingTab = null;
        call.resolve(r);
    }

    /** Capacitor passes the launch intent here at start-up, and every later one (the activity is singleTask). */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        String tab = intent == null ? null : intent.getStringExtra(EXTRA_TAB);
        if (tab == null) return;
        intent.removeExtra(EXTRA_TAB);
        pendingTab = tab;
        JSObject e = new JSObject();
        e.put("tab", tab);
        notifyListeners("openTab", e);
    }
}
