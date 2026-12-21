package com.mushavobudget.app;

import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.tasks.Task;
import com.google.firebase.messaging.FirebaseMessaging;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import org.json.JSONObject;

@CapacitorPlugin(name = "MushavoPush", permissions = {
    @Permission(alias = "alerts", strings = {Manifest.permission.POST_NOTIFICATIONS})
})
public final class MushavoPushPlugin extends Plugin {
    private static final Handler UI = new Handler(Looper.getMainLooper());
    private static final String UNAVAILABLE = "Could not connect notifications. Please try again.";
    private static final String DENIED = "Allow notifications for Mushavo Budget in Android settings.";
    private static WeakReference<MushavoPushPlugin> active = new WeakReference<>(null);
    private static Task<Void> deleting;
    // All bridge operations and continuations are serialized on the main thread.
    private static int generation;
    private int request;
    private PluginCall enabling;
    private boolean fetching;

    @Override public void load() {
        UI.post(() -> active = new WeakReference<>(this));
    }

    static void signal(String event) {
        UI.post(() -> {
            MushavoPushPlugin client = active.get();
            if (client != null && client.localPage()) client.notifyListeners(event, new JSObject());
        });
    }

    private boolean localPage() {
        try {
            String url = getBridge().getWebView().getUrl();
            if (url == null || getActivity().isDestroyed()) return false;
            Uri page = Uri.parse(url);
            return "https".equals(page.getScheme()) && "localhost".equals(page.getEncodedAuthority())
                && Arrays.asList("/", "/index.html", "/app.html", "/admin.html", "/admin", "/admin/",
                    "/workspace", "/workspace/", "/v1", "/v1/").contains(page.getEncodedPath());
        } catch (RuntimeException gone) { return false; }
    }

    private interface Action { void run(String account) throws Exception; }
    private void local(PluginCall call, boolean needsUser, Action action) {
        UI.post(() -> {
            try {
                if (!localPage()) throw new IllegalStateException();
                String key = "";
                if (needsUser) {
                    String uid = call.getString("userId");
                    if (uid == null || !uid.matches("[0-9a-fA-F-]{36}")) throw new IllegalArgumentException();
                    byte[] hash = MessageDigest.getInstance("SHA-256").digest(uid.getBytes(StandardCharsets.UTF_8));
                    key = Base64.encodeToString(hash,Base64.NO_WRAP | Base64.URL_SAFE);
                }
                action.run(key);
            } catch (Exception unavailable) {
                if (enabling == call) enabling = null;
                call.reject(UNAVAILABLE);
            }
        });
    }

    private SharedPreferences state() { return MushavoMessagingService.state(getContext()); }

    private boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 &&
            getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED;
    }

    private String permission() {
        if (needsPermission()) return state().getBoolean("requested",false) ? "denied" : "prompt";
        return MushavoMessagingService.allowed(getContext()) ? "granted" : "denied";
    }

    @PluginMethod public void status(PluginCall call) {
        local(call,true,account -> {
            JSObject result = new JSObject();
            String bound = state().getString("active",null);
            result.put("device", MushavoMessagingService.device(getContext()));
            result.put("bound",bound != null);
            result.put("enabled",account.equals(bound));
            if (account.equals(bound)) result.put("lastTest",state().getString("lastTest",""));
            result.put("asked",state().getBoolean("asked."+account,false));
            result.put("permission",permission());
            call.resolve(result);
        });
    }

    @PluginMethod public void decline(PluginCall call) {
        local(call,true,account -> {
            if (!state().edit().putBoolean("asked."+account,true).commit()) throw new IllegalStateException();
            call.resolve();
        });
    }

    @PluginMethod public void openSettings(PluginCall call) {
        local(call,false,ignored -> {
            String packageName = getContext().getPackageName();
            Intent intent = Build.VERSION.SDK_INT >= 26
                ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,packageName)
                : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:"+packageName));
            getActivity().startActivity(intent);
            call.resolve();
        });
    }

    @PluginMethod public void takeTap(PluginCall call) {
        local(call,true,account -> {
            MushavoBiometricPlugin.Gate gate = ((MainActivity) getActivity()).gate;
            if (gate == null || gate.blocked()) { call.resolve(new JSObject()); return; }
            JSONObject pending = MushavoMessagingService.take(getContext(),account);
            JSObject result = new JSObject();
            if (pending != null) {
                for (String key : new String[]{"id","route","reference","kind"}) result.put(key,pending.getString(key));
            }
            call.resolve(result);
        });
    }

    private void stop() {
        ++generation;
        boolean erase = state().contains("active") || fetching;
        if (enabling != null) {
            enabling.reject(UNAVAILABLE);
            enabling = null;
        }
        fetching = false;
        MushavoMessagingService.clearBinding(getContext());
        if (!erase) return;
        // Local revocation and removal of displayed messages happen first and
        // require no connection. Old deliveries cannot match the new device ID.
        try {
            FirebaseMessaging fcm = FirebaseMessaging.getInstance();
            fcm.setAutoInitEnabled(false);
            deleting = fcm.deleteToken();
        } catch (RuntimeException ignored) {}
    }

    @PluginMethod public void disable(PluginCall call) {
        local(call,false,ignored -> {
            String id = MushavoMessagingService.device(getContext());
            stop();
            JSObject result = new JSObject();
            result.put("device",id);
            call.resolve(result);
        });
    }

    @PluginMethod public void enable(PluginCall call) {
        local(call,true,account -> {
            String bound = state().getString("active",null);
            if (bound != null && !bound.equals(account)) stop();
            if (enabling != null) { call.reject(UNAVAILABLE); return; }
            enabling = call;
            request = ++generation;
            state().edit().putBoolean("asked."+account,true).apply();
            if (needsPermission()) {
                state().edit().putBoolean("requested",true).apply();
                requestPermissionForAlias("alerts",call,"afterPermission");
            } else {
                start(call,account);
            }
        });
    }

    @PermissionCallback private void afterPermission(PluginCall call) {
        if (call == null || enabling != call) return;
        local(call,true,account -> start(call,account));
    }

    private boolean current(PluginCall call) {
        if (enabling != call) return false;
        if (request == generation && localPage()) return true;
        fail(call,UNAVAILABLE);
        return false;
    }

    private void fail(PluginCall call, String message) {
        if (enabling != call) return;
        enabling = null;
        fetching = false;
        call.reject(message);
    }

    private void start(PluginCall call,String account) {
        if (!current(call)) return;
        if (!"granted".equals(permission())) { fail(call,DENIED); return; }
        UI.postDelayed(() -> fail(call,UNAVAILABLE),25000);
        if (deleting != null && !deleting.isComplete()) {
            deleting.addOnCompleteListener(task -> fetch(call,account));
        } else fetch(call,account);
    }

    private void fetch(PluginCall call,String account) {
        if (!current(call)) return;
        try {
            fetching = true;
            FirebaseMessaging fcm = FirebaseMessaging.getInstance();
            fcm.getToken().addOnCompleteListener(task -> {
                if (!current(call)) return;
                try {
                    if (!task.isSuccessful() || task.getResult() == null || task.getResult().isEmpty()) {
                        fail(call,UNAVAILABLE); return;
                    }
                    if (!"granted".equals(permission())) { fail(call,DENIED); return; }
                    JSObject result = new JSObject();
                    result.put("token",task.getResult());
                    result.put("device",MushavoMessagingService.device(getContext()));
                    result.put("permission","granted");
                    if (!state().edit().putString("active",account).commit()) throw new IllegalStateException();
                    fcm.setAutoInitEnabled(true);
                    fetching = false;
                    enabling = null;
                    call.resolve(result);
                } catch (RuntimeException badState) { fail(call,UNAVAILABLE); }
            });
        } catch (RuntimeException unavailable) { fail(call,UNAVAILABLE); }
    }
}
