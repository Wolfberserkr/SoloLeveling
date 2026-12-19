package com.wolfberserkr.thesystem;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.List;
import java.util.Locale;

import org.json.JSONArray;
import org.json.JSONObject;

/** What the "Next on your watch" widget shows. Pure (org.json only) so it is unit-tested on the JVM. */
final class WidgetRender {
    static final String NO_KEY = "Sign in to The System.";
    static final String NO_CACHE = "Can't reach the server.";
    static final String NO_PLAN = "Jarvis hasn't built a plan yet.";
    static final String REST = "Only rest days are planned.";

    private static final String[] MON = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};

    private WidgetRender() {}

    /** The first card dated today or later (ISO dates compare as strings), or null. */
    static JSONObject pickCard(JSONArray cards, String today) {
        if (cards == null) return null;
        for (int i = 0; i < cards.length(); i++) {
            JSONObject c = cards.optJSONObject(i);
            if (c != null && c.optString("date").compareTo(today) >= 0) return c;
        }
        return null;
    }

    /** "Today", "Tomorrow", else "28 Dec" (the web card's fmtD). */
    static String whenLabel(String date, String today) {
        if (date.equals(today)) return "Today";
        if (date.equals(plusDays(today, 1))) return "Tomorrow";
        String[] p = date.split("-");
        if (p.length != 3) return date;
        try {
            int m = Integer.parseInt(p[1]), d = Integer.parseInt(p[2]);
            return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? d + " " + MON[m - 1] : date;
        } catch (NumberFormatException e) {
            return date;
        }
    }

    /** The server refused this widget key (unknown or replaced). Any other 401, e.g. from the API gateway, is not that. */
    static boolean keyRefused(int code, String body) {
        return code == 401 && body != null && body.contains("Unknown widget key");
    }

    static String plusDays(String iso, int n) {
        String[] p = iso.split("-");
        Calendar c = new GregorianCalendar(Integer.parseInt(p[0]), Integer.parseInt(p[1]) - 1, Integer.parseInt(p[2]));
        c.add(Calendar.DAY_OF_MONTH, n);
        return String.format(Locale.US, "%04d-%02d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH));
    }

    /** "Zones Z2 · Z4" for a ride with zones, else "". */
    static String ridesLine(JSONObject card) {
        JSONArray z = card.optJSONArray("zones");
        if (z == null || z.length() == 0) return "";
        StringBuilder b = new StringBuilder("Zones ");
        for (int i = 0; i < z.length(); i++) {
            if (i > 0) b.append(" · ");
            b.append(z.optString(i));
        }
        return b.toString();
    }

    /** At most `max` {name, rx} pairs. */
    static List<String[]> rowsFor(JSONObject card, int max) {
        List<String[]> out = new ArrayList<>();
        JSONArray rows = card.optJSONArray("rows");
        if (rows == null) return out;
        for (int i = 0; i < rows.length() && out.size() < max; i++) {
            JSONObject r = rows.optJSONObject(i);
            if (r != null) out.add(new String[] {r.optString("name"), r.optString("rx")});
        }
        return out;
    }

    /** The one-line message to show instead of a card, or null when a card should show. */
    static String message(boolean hasKey, JSONObject cache, String today) {
        if (!hasKey) return NO_KEY;
        if (cache == null) return NO_CACHE;
        JSONArray cards = cache.optJSONArray("cards");
        if (cards == null || cards.length() == 0) return NO_PLAN;
        return pickCard(cards, today) == null ? REST : null;
    }

    /** The card's swap reason, or "" (JSON null comes back from optString as "null"). */
    static String reason(JSONObject card) {
        return card.isNull("reason") ? "" : card.optString("reason");
    }
}
