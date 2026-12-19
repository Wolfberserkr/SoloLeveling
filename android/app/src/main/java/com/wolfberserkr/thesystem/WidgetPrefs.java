package com.wolfberserkr.thesystem;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/** The widget's own storage. Never holds the web app's Supabase session, only the widget key. */
final class WidgetPrefs {
    private static final String FILE = "watch_widget";
    static final String KEY = "key", URL = "url", ANON = "anonKey", CACHE = "cache", FETCHED_AT = "fetchedAt", STALE = "stale";

    private WidgetPrefs() {}

    static SharedPreferences of(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static boolean hasKey(Context ctx) {
        return of(ctx).getString(KEY, null) != null;
    }

    static void setKey(Context ctx, String key, String url, String anonKey) {
        of(ctx).edit().putString(KEY, key).putString(URL, url).putString(ANON, anonKey)
            .remove(CACHE).remove(FETCHED_AT).putBoolean(STALE, false).apply();
    }

    /** Signed out or the key was refused: forget the key and the plan it fetched. */
    static void clear(Context ctx) {
        of(ctx).edit().clear().apply();
    }

    static void saveCache(Context ctx, String body, long now) {
        of(ctx).edit().putString(CACHE, body).putLong(FETCHED_AT, now).putBoolean(STALE, false).apply();
    }

    static void markStale(Context ctx) {
        of(ctx).edit().putBoolean(STALE, true).apply();
    }

    static JSONObject cache(Context ctx) {
        String s = of(ctx).getString(CACHE, null);
        if (s == null) return null;
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            return null;
        }
    }
}
