package com.ngffincorp.agent;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Keeps sharing the agent's live location with the office while the app is closed or the phone is locked,
 * until the day is punched out. Runs as a foreground service (Android requires a notification for that; since v1.7 it is
 * silent and folded away, and swiping it or tapping it never stops the tracking). It posts to the same
 * /api/agent/location the web app uses.
 * v1.7: without signal the positions are kept on the phone (TrackerQueue) and sent when the signal is back; every request
 * also carries the battery %, battery saver on/off, the app version and, after a gap, why it happened
 * (network / battery_saver / phone_paused); switching battery saver on or off is reported at once.
 */
public class TrackerService extends Service implements LocationListener {
    static final String CHANNEL = "ngf_tracking_quiet";       // v1.7: silent, minimised (a channel's importance cannot change, so a new one)
    private static final String OLD_CHANNEL = "ngf_tracking";
    private static final long FIX_GAP_MS = 90_000;            // no position for this long while tracking = a gap worth explaining
    private static final int NOTIFICATION_ID = 4711;
    private static final long INTERVAL_MS = 10_000;
    private static final long MIN_POST_GAP_MS = 8_000;

    private LocationManager lm;
    private TrackerPrefs prefs;
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private long lastPost = 0;
    private long lastGpsFix = 0;
    private Location previous;
    private TrackerQueue queue;                 // only touched on the `net` thread
    private JSONObject pendingGap;              // a gap still to report (net thread)
    private BroadcastReceiver powerReceiver;
    private ConnectivityManager.NetworkCallback netCallback;

    static void startIfActive(Context c) {
        if (new TrackerPrefs(c).active()) ContextCompat.startForegroundService(c, new Intent(c, TrackerService.class));
    }

    @Override public void onCreate() {
        super.onCreate();
        prefs = new TrackerPrefs(this);
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        net.execute(() -> queue = new TrackerQueue(this));
        // battery saver switched on or off: tell the office straight away (no need to wait for a position)
        powerReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) { if (prefs.active()) net.execute(TrackerService.this::postStatus); }
        };
        ContextCompat.registerReceiver(this, powerReceiver, new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED);
        // signal is back: send the saved positions now, even if the GPS is quiet
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            netCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network n) { if (prefs.active()) net.execute(TrackerService.this::flushSaved); }
            };
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) cm.registerDefaultNetworkCallback(netCallback);
        } catch (Exception ignored) { netCallback = null; }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!prefs.active() || prefs.token().isEmpty()) { stopSelf(); return START_NOT_STICKY; }
        showForeground();
        listen();
        return START_STICKY;   // if the phone ends the service, it brings it back by itself
    }

    private void showForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try { nm.deleteNotificationChannel(OLD_CHANNEL); } catch (Exception ignored) { }
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Location sharing", NotificationManager.IMPORTANCE_MIN);
            ch.setShowBadge(false);
            ch.setSound(null, null);
            ch.enableVibration(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        Notification n = new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle("NGF")
            .setContentText("Location sharing is on")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, piFlags))
            .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(NOTIFICATION_ID, n);
    }

    private void listen() {
        try {
            lm.removeUpdates(this);
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                prefs.error("Location permission is missing. Open the app and allow location all the time.");
                return;
            }
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, this, Looper.getMainLooper());
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, INTERVAL_MS, 0f, this, Looper.getMainLooper());
            if (!lm.isProviderEnabled(LocationManager.GPS_PROVIDER) && !lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) prefs.error("Phone location is switched off. Turn on Location in the phone settings.");
        } catch (SecurityException e) {
            prefs.error("Location permission is missing. Open the app and allow location all the time.");
        }
    }

    @Override public void onLocationChanged(Location loc) {
        long now = System.currentTimeMillis();
        // a long silence before this position (GPS stopped by battery saver, or the phone paused the app): explain it
        long lastFix = prefs.lastFix();
        prefs.lastFix(now);
        final JSONObject fixGap = lastFix > 0 && now - lastFix > FIX_GAP_MS ? gap(powerSave() ? "battery_saver" : "phone_paused", lastFix, now) : null;
        boolean gps = LocationManager.GPS_PROVIDER.equals(loc.getProvider());
        if (gps) lastGpsFix = now;
        else if (now - lastGpsFix < 25_000 && fixGap == null) return;        // a recent GPS fix is better than a network guess
        if (now - lastPost < MIN_POST_GAP_MS && fixGap == null) return;
        lastPost = now;
        float speed = loc.hasSpeed() ? loc.getSpeed() : 0f;
        float heading = loc.hasBearing() ? loc.getBearing() : (previous != null ? previous.bearingTo(loc) : 0f);
        previous = loc;
        final double lat = loc.getLatitude(), lng = loc.getLongitude();
        final float acc = loc.hasAccuracy() ? loc.getAccuracy() : 0f;
        final float spd = speed, hdg = heading < 0 ? heading + 360f : heading;
        net.execute(() -> { if (fixGap != null) pendingGap = fixGap; post(lat, lng, acc, spd, hdg, now); });
    }

    private static JSONObject gap(String reason, long from, long to) {
        try { JSONObject g = new JSONObject(); g.put("reason", reason); g.put("from", from); g.put("to", to); return g; }
        catch (Exception e) { return null; }
    }

    private boolean powerSave() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isPowerSaveMode();
    }

    private int battery() {
        try { BatteryManager bm = (BatteryManager) getSystemService(Context.BATTERY_SERVICE); int v = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY); return v >= 0 && v <= 100 ? v : -1; }
        catch (Exception e) { return -1; }
    }

    private boolean online() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network n = cm.getActiveNetwork();
                NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
                return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            }
            @SuppressWarnings("deprecation") android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Exception e) { return true; }   // cannot tell: just try
    }

    /** Battery, battery saver and app version: sent with every request. */
    private void addDevice(JSONObject b) throws Exception {
        int bat = battery();
        if (bat >= 0) b.put("battery", bat);
        b.put("powerSave", powerSave());
        try { b.put("appVersion", getPackageManager().getPackageInfo(getPackageName(), 0).versionName); } catch (Exception ignored) { }
    }

    /** A position: sent now with any saved ones, or saved on the phone when there is no signal (net thread). */
    private void post(double lat, double lng, float acc, float speed, float heading, long ts) {
        if (queue == null) queue = new TrackerQueue(this);
        if (!online()) { keep(lat, lng, acc, speed, ts); return; }
        try {
            JSONObject b = new JSONObject();
            b.put("latitude", lat); b.put("longitude", lng); b.put("accuracy", acc);
            b.put("speed", speed); b.put("heading", heading); b.put("timestamp", ts);
            JSONArray batch = queue.firstBatch();
            if (batch.length() > 0) b.put("points", batch);
            long offlineSince = prefs.offlineSince();
            JSONObject g = offlineSince > 0 ? gap("network", offlineSince, ts) : pendingGap;
            if (g != null) b.put("gap", g);
            addDevice(b);
            int code = send(b);
            if (code == 200) {
                queue.dropFirst(batch.length());
                prefs.offlineSince(0); pendingGap = null;
                prefs.sent(lat, lng);
            } else if (code == 409) { prefs.error("Day closed"); endTracking(); }               // punched out (maybe elsewhere) or no attendance
            else if (code == 401) { prefs.error("Signed out. Open the app and sign in again."); endTracking(); }
            else { keep(lat, lng, acc, speed, ts); prefs.error("Server answered " + code + ". Positions are saved on the phone."); }
        } catch (Exception e) {
            keep(lat, lng, acc, speed, ts);
        }
    }

    /** No signal: keep the position on the phone; the gap starts now if it has not started yet. */
    private void keep(double lat, double lng, float acc, float speed, long ts) {
        queue.add(lat, lng, acc, speed, ts);
        if (prefs.offlineSince() == 0) prefs.offlineSince(ts);
        prefs.error("No network. " + queue.size() + " positions saved on the phone, sent when the signal is back.");
    }

    /** Signal is back: send the saved positions (with the battery status) without waiting for the next position (net thread). */
    private void flushSaved() {
        if (queue == null) queue = new TrackerQueue(this);
        if (queue.size() == 0 || !online()) return;
        try {
            JSONObject b = new JSONObject();
            b.put("statusOnly", true);
            JSONArray batch = queue.firstBatch();
            b.put("points", batch);
            long offlineSince = prefs.offlineSince();
            if (offlineSince > 0) b.put("gap", gap("network", offlineSince, System.currentTimeMillis()));
            addDevice(b);
            int code = send(b);
            if (code == 200) { queue.dropFirst(batch.length()); if (queue.size() == 0) prefs.offlineSince(0); prefs.error(""); }
            else if (code == 409) { prefs.error("Day closed"); endTracking(); }
            else if (code == 401) { prefs.error("Signed out. Open the app and sign in again."); endTracking(); }
        } catch (Exception ignored) { }
    }

    /** Only the battery and battery saver (e.g. the moment battery saver is switched on) (net thread). */
    private void postStatus() {
        if (!online()) return;
        try { JSONObject b = new JSONObject(); b.put("statusOnly", true); addDevice(b); send(b); } catch (Exception ignored) { }
    }

    private int send(JSONObject b) throws Exception {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(prefs.baseUrl() + "/api/agent/location").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(10_000); c.setReadTimeout(20_000);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + prefs.token());
            c.setDoOutput(true);
            try (OutputStream os = c.getOutputStream()) { os.write(b.toString().getBytes(StandardCharsets.UTF_8)); }
            long t0 = System.currentTimeMillis();
            int code = c.getResponseCode();
            if (code == 200 && System.currentTimeMillis() - t0 < 2500) notifyPending();
            return code;
        } finally { if (c != null) c.disconnect(); }
    }

    /** A quick answer from the server means the network is good: tell the agent about saved verifications (at most every 15 minutes). */
    private void notifyPending() {
        long now = System.currentTimeMillis();
        if (prefs.pending() <= 0 || now - prefs.pendingNotified() < 15 * 60_000L) return;
        prefs.pendingNotified(now);
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(new NotificationChannel("ngf_pending", "Verifications to submit", NotificationManager.IMPORTANCE_HIGH));
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        Notification n = new NotificationCompat.Builder(this, "ngf_pending")
            .setContentTitle("Network is good now")
            .setContentText("Open NGF to submit your saved verification.")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(PendingIntent.getActivity(this, 1, open, piFlags))
            .build();
        try { nm.notify(2, n); } catch (SecurityException ignored) { }
    }

    private void endTracking() {
        prefs.stop();
        try { lm.removeUpdates(this); } catch (Exception ignored) { }
        stopForeground(true);
        stopSelf();
    }

    @Override public void onProviderEnabled(String p) { listen(); }
    @Override public void onProviderDisabled(String p) { }
    @Override @SuppressWarnings("deprecation") public void onStatusChanged(String p, int s, Bundle e) { }
    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onDestroy() {
        try { lm.removeUpdates(this); } catch (Exception ignored) { }
        try { if (powerReceiver != null) unregisterReceiver(powerReceiver); } catch (Exception ignored) { }
        try { if (netCallback != null) ((ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE)).unregisterNetworkCallback(netCallback); } catch (Exception ignored) { }
        net.shutdown();
        super.onDestroy();
    }
}
