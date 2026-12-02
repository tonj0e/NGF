package com.ngffincorp.agent;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.content.ContentValues;
import android.os.Environment;
import android.os.PowerManager;
import android.os.BatteryManager;
import android.content.ComponentName;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.provider.MediaStore;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** The bridge the web app uses (window.Capacitor.Plugins.NgfTracker) to start and stop background location sharing. */
@CapacitorPlugin(
    name = "NgfTracker",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "background", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class NgfTrackerPlugin extends Plugin {

    private JSObject status() {
        TrackerPrefs p = new TrackerPrefs(getContext());
        JSObject o = new JSObject();
        o.put("active", p.active());
        o.put("lastSent", p.lastSent());
        o.put("error", p.error());
        o.put("lat", p.lastLat());
        o.put("lng", p.lastLng());
        o.put("location", getPermissionState("location") == PermissionState.GRANTED);
        o.put("background", Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || getPermissionState("background") == PermissionState.GRANTED);
        o.put("notifications", Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED);
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        o.put("batteryUnrestricted", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        // v1.7: what the "Setup for tracking" checklist and the battery saver screen need
        o.put("powerSave", pm != null && pm.isPowerSaveMode());
        o.put("precise", ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED);
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        boolean locOn = true;
        try { locOn = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? lm.isLocationEnabled() : (lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)); } catch (Exception ignored) { }
        o.put("locationOn", locOn);
        o.put("autostartBrand", autostartBrand());
        o.put("autostartDone", p.autostartDone());
        int bat = -1;
        try { BatteryManager bm = (BatteryManager) getContext().getSystemService(Context.BATTERY_SERVICE); bat = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY); } catch (Exception ignored) { }
        o.put("battery", bat);
        String version = "";
        try { version = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Exception ignored) { }
        o.put("version", version);
        return o;
    }

    @PluginMethod
    public void status(PluginCall call) { call.resolve(status()); }

    /** Asks, one after the other: location, "all the time" location, notifications. */
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        // notifications first: the "all the time" location step opens the system settings page and may never call back
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifications") != PermissionState.GRANTED) requestPermissionForAlias("notifications", call, "afterNotifications");
        else afterNotifications(call);
    }

    @PermissionCallback
    private void afterNotifications(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) requestPermissionForAlias("location", call, "afterLocation");
        else afterLocation(call);
    }

    @PermissionCallback
    private void afterLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) { call.resolve(status()); return; }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && getPermissionState("background") != PermissionState.GRANTED) requestPermissionForAlias("background", call, "finished");
        else finished(call);
    }

    @PermissionCallback
    private void finished(PluginCall call) { call.resolve(status()); }

    /** How many saved verifications are waiting for a good network: the service notifies when it has one. */
    @PluginMethod
    public void setPending(PluginCall call) {
        new TrackerPrefs(getContext()).pending(call.getInt("count", 0));
        call.resolve();
    }

    /** Saves a camera photo into the phone's gallery (Pictures/NGF) as a spare copy. */
    @PluginMethod
    public void saveImage(PluginCall call) {
        try {
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            String name = call.getString("name", "ngf-" + System.currentTimeMillis() + ".jpg");
            if (bytes.length == 0) { call.reject("No image"); return; }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/NGF");
                Uri uri = getContext().getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                if (uri == null) { call.reject("Could not save"); return; }
                try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) { out.write(bytes); }
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "NGF");
                dir.mkdirs();
                File f = new File(dir, name);
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(bytes); }
                android.media.MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, null, null);
            }
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage() == null ? "Could not save" : e.getMessage()); }
    }

    /** Saves a file (the collection sheet PDF) into Downloads and opens it. */
    @PluginMethod
    public void saveFile(PluginCall call) {
        try {
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            String name = call.getString("name", "ngf-file.pdf");
            String mime = call.getString("mime", "application/pdf");
            if (bytes.length == 0) { call.reject("No file"); return; }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) { call.reject("Could not save"); return; }
                try (OutputStream out = getContext().getContentResolver().openOutputStream(uri)) { out.write(bytes); }
                try {
                    Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(open);
                } catch (Exception ignored) { /* no PDF viewer: the file is still in Downloads */ }
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                dir.mkdirs();
                File f = new File(dir, name);
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(bytes); }
                android.media.MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, null, null);
            }
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage() == null ? "Could not save" : e.getMessage()); }
    }

    @PluginMethod
    public void start(PluginCall call) {
        String token = call.getString("token", "");
        String baseUrl = call.getString("baseUrl", "");
        if (token.isEmpty() || !baseUrl.startsWith("https://")) { call.reject("A token and an https address are needed"); return; }
        new TrackerPrefs(getContext()).start(token, baseUrl.replaceAll("/+$", ""));
        ContextCompat.startForegroundService(getContext(), new Intent(getContext(), TrackerService.class));
        call.resolve(status());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        new TrackerPrefs(getContext()).stop();
        getContext().stopService(new Intent(getContext(), TrackerService.class));
        call.resolve(status());
    }

    /** Opens the phone's "let this app run in the background" question (some phones stop apps otherwise). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    /** Phones from these makers stop background apps unless "auto-start" is allowed for the app ("" = not needed). */
    private static String autostartBrand() {
        String m = (Build.MANUFACTURER == null ? "" : Build.MANUFACTURER).toLowerCase();
        for (String b : new String[] { "xiaomi", "redmi", "poco", "oppo", "realme", "vivo", "iqoo", "oneplus", "huawei", "honor", "asus", "letv", "tecno", "infinix", "itel" })
            if (m.contains(b)) return b;
        return "";
    }

    /** Opens the maker's auto-start page (each maker hides it somewhere else); falls back to the app's own settings page. */
    @PluginMethod
    public void openAutostartSettings(PluginCall call) {
        String[][] pages = {
            { "com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity" },
            { "com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity" },
            { "com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity" },
            { "com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity" },
            { "com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity" },
            { "com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity" },
            { "com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity" },
            { "com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager" },
            { "com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity" },
            { "com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity" },
            { "com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity" },
            { "com.oneplus.security", "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity" },
            { "com.asus.mobilemanager", "com.asus.mobilemanager.powersaver.PowerSaverSettings" },
            { "com.letv.android.letvsafe", "com.letv.android.letvsafe.AutobootManageActivity" },
            { "com.transsion.phonemaster", "com.cyin.himgr.autostart.AutoStartActivity" },
        };
        for (String[] pg : pages) {
            try {
                Intent i = new Intent().setComponent(new ComponentName(pg[0], pg[1])).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (getContext().getPackageManager().resolveActivity(i, 0) == null) continue;
                getContext().startActivity(i);
                call.resolve(); return;
            } catch (Exception ignored) { }
        }
        openAppSettings(call);
    }

    /** The agent says auto-start is on (Android cannot check it). */
    @PluginMethod
    public void setAutostartDone(PluginCall call) {
        new TrackerPrefs(getContext()).autostartDone(call.getBoolean("done", true));
        call.resolve(status());
    }

    /** Opens the phone's battery saver switch. */
    @PluginMethod
    public void openBatterySaverSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Intent.ACTION_POWER_USAGE_SUMMARY).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { getContext().startActivity(i); } catch (Exception ignored) { }
        }
        call.resolve();
    }

    /** Opens the phone's Location on/off page. */
    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        try { getContext().startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
