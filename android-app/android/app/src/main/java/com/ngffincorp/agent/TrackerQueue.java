package com.ngffincorp.agent;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Positions taken while the phone had no signal (app v1.7). They are kept in a small file, so they survive the app or the
 * phone being restarted, and are sent in batches with the next positions once the signal is back: the office then sees the
 * real path instead of a jump. Used only from the tracking service's single network thread (no locking needed).
 */
final class TrackerQueue {
    static final int MAX_KEPT = 2000;      // about 5.5 hours at one position every 10 s; older ones are dropped first
    static final int BATCH = 700;          // the server takes at most 720 per request (lib/trackingTrail.ts MAX_POINTS)
    private final File file;
    private JSONArray items;

    TrackerQueue(Context c) {
        file = new File(c.getApplicationContext().getFilesDir(), "ngf_offline_positions.json");
        items = load();
    }

    private JSONArray load() {
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] b = new byte[(int) file.length()];
            int n = 0;
            while (n < b.length) { int r = in.read(b, n, b.length - n); if (r < 0) break; n += r; }
            return new JSONArray(new String(b, 0, n, StandardCharsets.UTF_8));
        } catch (Exception e) { return new JSONArray(); }
    }

    private void save() {
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(items.toString().getBytes(StandardCharsets.UTF_8)); }
        catch (Exception ignored) { }
    }

    int size() { return items.length(); }

    void add(double lat, double lng, float acc, float speed, long ts) {
        try {
            JSONObject o = new JSONObject();
            o.put("latitude", lat); o.put("longitude", lng); o.put("accuracy", acc); o.put("speed", speed); o.put("timestamp", ts);
            items.put(o);
            if (items.length() > MAX_KEPT) {
                JSONArray keep = new JSONArray();
                for (int i = items.length() - MAX_KEPT; i < items.length(); i++) keep.put(items.get(i));
                items = keep;
            }
            save();
        } catch (Exception ignored) { }
    }

    /** The oldest positions, at most one batch, to send with the next request. */
    JSONArray firstBatch() {
        JSONArray out = new JSONArray();
        try { for (int i = 0; i < Math.min(BATCH, items.length()); i++) out.put(items.get(i)); } catch (Exception ignored) { }
        return out;
    }

    /** The server saved the first `n` positions: forget them. */
    void dropFirst(int n) {
        if (n <= 0) return;
        JSONArray keep = new JSONArray();
        try { for (int i = n; i < items.length(); i++) keep.put(items.get(i)); } catch (Exception ignored) { }
        items = keep;
        save();
    }
}
