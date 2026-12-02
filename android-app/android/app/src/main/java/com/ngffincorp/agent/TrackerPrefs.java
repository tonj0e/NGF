package com.ngffincorp.agent;

import android.content.Context;
import android.content.SharedPreferences;

/** What the tracking service needs to keep going on its own (also after the phone restarts the app). */
final class TrackerPrefs {
    private static final String FILE = "ngf_tracker";
    private final SharedPreferences sp;

    TrackerPrefs(Context c) { sp = c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE); }

    boolean active() { return sp.getBoolean("active", false); }
    String token() { return sp.getString("token", ""); }
    String baseUrl() { return sp.getString("baseUrl", ""); }
    long lastSent() { return sp.getLong("lastSent", 0); }
    String error() { return sp.getString("error", ""); }
    double lastLat() { return Double.longBitsToDouble(sp.getLong("lat", Double.doubleToLongBits(0))); }
    double lastLng() { return Double.longBitsToDouble(sp.getLong("lng", Double.doubleToLongBits(0))); }

    // a new start (attendance / sign in) is not a gap since yesterday's last position
    void start(String token, String baseUrl) {
        sp.edit().putBoolean("active", true).putString("token", token).putString("baseUrl", baseUrl).putString("error", "").putLong("lastFix", 0).apply();
    }
    void stop() { sp.edit().putBoolean("active", false).putString("token", "").putLong("lastFix", 0).putLong("offlineSince", 0).apply(); }
    long lastFix() { return sp.getLong("lastFix", 0); }
    void lastFix(long t) { sp.edit().putLong("lastFix", t).apply(); }
    long offlineSince() { return sp.getLong("offlineSince", 0); }
    void offlineSince(long t) { sp.edit().putLong("offlineSince", t).apply(); }
    boolean autostartDone() { return sp.getBoolean("autostartDone", false); }
    void autostartDone(boolean v) { sp.edit().putBoolean("autostartDone", v).apply(); }
    void sent(double lat, double lng) {
        sp.edit().putLong("lastSent", System.currentTimeMillis()).putString("error", "")
            .putLong("lat", Double.doubleToLongBits(lat)).putLong("lng", Double.doubleToLongBits(lng)).apply();
    }
    int pending() { return sp.getInt("pending", 0); }
    void pending(int n) { sp.edit().putInt("pending", n).apply(); if (n == 0) sp.edit().putLong("pendingNotified", 0).apply(); }
    long pendingNotified() { return sp.getLong("pendingNotified", 0); }
    void pendingNotified(long t) { sp.edit().putLong("pendingNotified", t).apply(); }
    void error(String e) { sp.edit().putString("error", e == null ? "" : e).apply(); }
}
