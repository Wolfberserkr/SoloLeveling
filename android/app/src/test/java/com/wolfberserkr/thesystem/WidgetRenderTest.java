package com.wolfberserkr.thesystem;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class WidgetRenderTest {
    private static JSONObject card(String date) throws Exception {
        return new JSONObject().put("date", date).put("kind", "gym").put("title", "Upper A").put("sub", "")
            .put("rows", new JSONArray()).put("zones", new JSONArray()).put("reason", JSONObject.NULL);
    }

    private static JSONArray cards(String... dates) throws Exception {
        JSONArray a = new JSONArray();
        for (String d : dates) a.put(card(d));
        return a;
    }

    @Test
    public void pickCardSkipsPastDays() throws Exception {
        assertEquals("2026-12-20", WidgetRender.pickCard(cards("2026-12-18", "2026-12-20"), "2026-12-19").getString("date"));
    }

    @Test
    public void pickCardNullWhenAllPast() throws Exception {
        assertNull(WidgetRender.pickCard(cards("2026-12-17", "2026-12-18"), "2026-12-19"));
    }

    @Test
    public void whenLabelTodayTomorrowDate() {
        assertEquals("Today", WidgetRender.whenLabel("2026-12-19", "2026-12-19"));
        assertEquals("Tomorrow", WidgetRender.whenLabel("2027-01-01", "2026-12-31"));
        assertEquals("2 Jan", WidgetRender.whenLabel("2027-01-02", "2026-12-31"));
    }

    @Test
    public void rowsCappedAtThree() throws Exception {
        JSONObject c = card("2026-12-19");
        JSONArray rows = new JSONArray();
        for (int i = 0; i < 5; i++) rows.put(new JSONObject().put("name", "Ex " + i).put("rx", i + " × 5"));
        c.put("rows", rows);
        assertEquals(3, WidgetRender.rowsFor(c, 3).size());
        assertEquals("Ex 0", WidgetRender.rowsFor(c, 3).get(0)[0]);
        assertEquals("0 × 5", WidgetRender.rowsFor(c, 3).get(0)[1]);
    }

    @Test
    public void zonesLineForRide() throws Exception {
        JSONObject c = card("2026-12-19").put("zones", new JSONArray().put("Z2").put("Z4"));
        assertEquals("Zones Z2 · Z4", WidgetRender.ridesLine(c));
        assertEquals("", WidgetRender.ridesLine(card("2026-12-19")));
    }

    @Test
    public void messages() throws Exception {
        JSONObject empty = new JSONObject().put("builtAt", JSONObject.NULL).put("cards", new JSONArray());
        JSONObject past = new JSONObject().put("builtAt", "x").put("cards", cards("2026-12-17"));
        JSONObject ahead = new JSONObject().put("builtAt", "x").put("cards", cards("2026-12-20"));
        assertEquals("Sign in to The System.", WidgetRender.message(false, ahead, "2026-12-19"));
        assertEquals("Can't reach the server.", WidgetRender.message(true, null, "2026-12-19"));
        assertEquals("Jarvis hasn't built a plan yet.", WidgetRender.message(true, empty, "2026-12-19"));
        assertEquals("Only rest days are planned.", WidgetRender.message(true, past, "2026-12-19"));
        assertNull(WidgetRender.message(true, ahead, "2026-12-19"));
    }

    @Test
    public void onlyAnUnknownKeyIsRefused() {
        assertEquals(true, WidgetRender.keyRefused(401, "{\"error\":\"Unknown widget key\"}"));
        assertEquals(false, WidgetRender.keyRefused(401, "{\"message\":\"Invalid API key\"}"));
        assertEquals(false, WidgetRender.keyRefused(500, "Unknown widget key"));
        assertEquals(false, WidgetRender.keyRefused(401, null));
    }

    @Test
    public void whenLabelKeepsAMalformedDate() {
        assertEquals("2026-13-40", WidgetRender.whenLabel("2026-13-40", "2026-12-19"));
        assertEquals("soon", WidgetRender.whenLabel("soon", "2026-12-19"));
    }
}
