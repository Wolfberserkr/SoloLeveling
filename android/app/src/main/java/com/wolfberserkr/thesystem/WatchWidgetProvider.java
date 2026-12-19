package com.wolfberserkr.thesystem;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import org.json.JSONObject;

/** "Next on your watch" home-screen widget. Fetches the watch-widget edge function about hourly. */
public class WatchWidgetProvider extends AppWidgetProvider {
    private static final int TIMEOUT_MS = 8000;
    private static final int SMALL_BELOW_DP = 180;
    private static final int[] ROWS = {R.id.row1, R.id.row2, R.id.row3};
    private static final int[] ROW_NAMES = {R.id.row1_name, R.id.row2_name, R.id.row3_name};
    private static final int[] ROW_RX = {R.id.row1_rx, R.id.row2_rx, R.id.row3_rx};

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        final Context app = ctx.getApplicationContext();
        final PendingResult done = goAsync();
        new Thread(() -> {
            try {
                fetch(app);
            } finally {
                try {
                    renderAll(app);
                } catch (Exception e) {
                    // never let a bad draw take the app's process down
                } finally {
                    done.finish();
                }
            }
        }).start();
    }

    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager mgr, int id, Bundle opts) {
        render(ctx, mgr, id);
    }

    /** Ask every placed widget to fetch and redraw. */
    static void requestUpdate(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, WatchWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        Intent i = new Intent(ctx, WatchWidgetProvider.class)
            .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
        ctx.sendBroadcast(i);
    }

    private static void fetch(Context ctx) {
        android.content.SharedPreferences p = WidgetPrefs.of(ctx);
        String key = p.getString(WidgetPrefs.KEY, null);
        if (key == null) return;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(p.getString(WidgetPrefs.URL, "") + "/functions/v1/watch-widget").openConnection();
            c.setConnectTimeout(TIMEOUT_MS);
            c.setReadTimeout(TIMEOUT_MS);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            String anon = p.getString(WidgetPrefs.ANON, "");
            c.setRequestProperty("apikey", anon);
            c.setRequestProperty("Authorization", "Bearer " + anon);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-widget-key", key);
            try (OutputStream out = c.getOutputStream()) {
                out.write("{}".getBytes(StandardCharsets.UTF_8));
            }
            int code = c.getResponseCode();
            if (code == 200) {
                String body = read(c.getInputStream());
                new JSONObject(body); // only cache what parses
                WidgetPrefs.saveCache(ctx, body, System.currentTimeMillis());
            } else if (WidgetRender.keyRefused(code, readQuietly(c.getErrorStream()))) {
                WidgetPrefs.clear(ctx); // key refused: the app makes a new one on its next plan load
            } else {
                WidgetPrefs.markStale(ctx);
            }
        } catch (Exception e) {
            WidgetPrefs.markStale(ctx);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(InputStream in) throws java.io.IOException {
        try (InputStream s = in; ByteArrayOutputStream b = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            for (int n; (n = s.read(buf)) > 0; ) b.write(buf, 0, n);
            return b.toString("UTF-8");
        }
    }

    private static String readQuietly(InputStream in) {
        if (in == null) return null;
        try {
            return read(in);
        } catch (Exception e) {
            return null;
        }
    }

    private static void renderAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        for (int id : mgr.getAppWidgetIds(new ComponentName(ctx, WatchWidgetProvider.class))) render(ctx, mgr, id);
    }

    private static void render(Context ctx, AppWidgetManager mgr, int id) {
        Bundle opts = mgr.getAppWidgetOptions(id);
        boolean small = opts != null && opts.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250) < SMALL_BELOW_DP;
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        android.content.SharedPreferences p = WidgetPrefs.of(ctx);
        JSONObject cache = WidgetPrefs.cache(ctx);
        String msg = WidgetRender.message(WidgetPrefs.hasKey(ctx), cache, today);
        JSONObject card = msg == null ? WidgetRender.pickCard(cache.optJSONArray("cards"), today) : null;
        String stale = p.getBoolean(WidgetPrefs.STALE, false) && cache != null
            ? "as of " + new SimpleDateFormat("HH:mm", Locale.US).format(new Date(p.getLong(WidgetPrefs.FETCHED_AT, 0)))
            : "";

        RemoteViews v = new RemoteViews(ctx.getPackageName(), small ? R.layout.widget_watch_small : R.layout.widget_watch_wide);
        if (card == null) {
            v.setTextViewText(R.id.title, msg);
            v.setViewVisibility(R.id.when, View.GONE);
        } else {
            v.setTextViewText(R.id.title, card.optString("title"));
            v.setTextViewText(R.id.when, WidgetRender.whenLabel(card.optString("date"), today));
            v.setViewVisibility(R.id.when, View.VISIBLE);
        }
        if (!small) fillWide(v, card, stale);

        Intent open = new Intent(ctx, MainActivity.class)
            .putExtra(WidgetBridgePlugin.EXTRA_TAB, "today")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.widget_root, pi);
        mgr.updateAppWidget(id, v);
    }

    private static void fillWide(RemoteViews v, JSONObject card, String stale) {
        String sub = card == null ? "" : card.optString("sub");
        setOrHide(v, R.id.sub, sub);
        List<String[]> rows = card == null ? java.util.Collections.<String[]>emptyList() : WidgetRender.rowsFor(card, ROWS.length);
        for (int i = 0; i < ROWS.length; i++) {
            if (i < rows.size()) {
                v.setTextViewText(ROW_NAMES[i], rows.get(i)[0]);
                v.setTextViewText(ROW_RX[i], rows.get(i)[1]);
                v.setViewVisibility(ROWS[i], View.VISIBLE);
            } else {
                v.setViewVisibility(ROWS[i], View.GONE);
            }
        }
        setOrHide(v, R.id.zones, card == null ? "" : WidgetRender.ridesLine(card));
        String reason = card == null ? "" : WidgetRender.reason(card);
        setOrHide(v, R.id.reason, reason.isEmpty() ? "" : "↻ " + reason);
        setOrHide(v, R.id.stale, stale);
    }

    private static void setOrHide(RemoteViews v, int id, String text) {
        v.setTextViewText(id, text);
        v.setViewVisibility(id, text.isEmpty() ? View.GONE : View.VISIBLE);
    }
}
