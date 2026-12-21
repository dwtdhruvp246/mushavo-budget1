package com.mushavobudget.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;
import org.json.JSONException;

/**
 * Receive data-only FCM messages. A notification payload would let Google Play
 * display alerts without checking the current local account after sign-out.
 * Do not make network requests here. Opening a route still requires authorization.
 */
public final class MushavoMessagingService extends FirebaseMessagingService {
    private static final String CHANNEL = "budget_alerts";
    private static final String ACTION = "com.mushavobudget.app.OPEN_ALERT";
    private static final long TAP_LIFETIME = 7L * 24 * 60 * 60 * 1000;

    static SharedPreferences state(Context context) {
        return context.getSharedPreferences("budget-notifications-v1", Context.MODE_PRIVATE);
    }

    static synchronized String device(Context context) {
        SharedPreferences prefs = state(context);
        String id = prefs.getString("device", null);
        if (id == null) {
            id = UUID.randomUUID().toString();
            if (!prefs.edit().putString("device", id).commit()) throw new IllegalStateException();
        }
        return id;
    }

    static synchronized void clearBinding(Context context) {
        clearBinding(context,null);
    }

    static synchronized void clearBinding(Context context, String forget) {
        SharedPreferences prefs = state(context);
        SharedPreferences.Editor edit = prefs.edit().remove("active").remove("device")
            .remove("pending").remove("seen").remove("lastTest");
        if (forget != null) edit.remove("choices."+forget).putBoolean("asked."+forget,true);
        for (String key : prefs.getAll().keySet()) if (key.startsWith("tap.")) edit.remove(key);
        boolean stored = edit.commit();
        context.getSystemService(NotificationManager.class).cancelAll();
        if (!stored) throw new IllegalStateException();
    }

    static boolean allowed(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (!nm.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = nm.getNotificationChannel(CHANNEL);
            if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
        }
        return true;
    }

    @Override public void onNewToken(String ignored) {
        // Never send or log tokens as broadcast extras. The signed-in client
        // reads the current registration on refresh, cold start, and resume.
        if (state(this).contains("active")) MushavoPushPlugin.signal("pushToken");
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        if (message.getNotification() != null) return;
        try {
            display(this, message.getData());
        } catch (RuntimeException | JSONException ignored) {
            // A malformed or expired alert must never crash the app.
        }
    }

    private static boolean uuid(String value) {
        return value != null && value.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");
    }

    private static boolean printable(String s, int limit) {
        return s != null && !s.trim().isEmpty() && s.codePointCount(0,s.length()) <= limit
            && !s.matches("(?s).*[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f\\u202a-\\u202e\\u2066-\\u2069].*");
    }

    static synchronized boolean display(Context context, Map<String,String> fields) throws JSONException {
        SharedPreferences prefs = state(context);
        String device = fields.get("device"), id = fields.get("id");
        if (!prefs.contains("active") || !uuid(device) || !device.equals(prefs.getString("device", null))
                || !uuid(id) || !allowed(context)) return false;
        String title = fields.get("title"), body = fields.get("body"), route = fields.get("route");
        String kind = fields.get("kind"), reference = fields.getOrDefault("reference", "");
        if (!printable(title,180) || !printable(body,620)
                || route == null || !route.matches("[a-zA-Z0-9_.-]{1,64}")
                || kind == null || !kind.matches("[a-zA-Z0-9_.-]{1,64}")
                || !reference.matches("[a-zA-Z0-9_.:-]{0,128}")) return false;
        String seen = prefs.getString("seen", "");
        if (seen.contains(id)) return false;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Mushavo Budget alerts",
                NotificationManager.IMPORTANCE_DEFAULT);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            nm.createNotificationChannel(channel);
        }

        // Only an unguessable one-use ticket is present in the launch intent.
        // Another app opening our exported launcher cannot supply a route or URL.
        String ticket = UUID.randomUUID().toString();
        Intent launch = new Intent(context, MainActivity.class).setAction(ACTION)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("ticket",ticket);
        PendingIntent open = PendingIntent.getActivity(context, ticket.hashCode(), launch,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification redacted = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_budget_alert).setContentTitle("Mushavo Budget")
            .setContentText("Open the app to view your notification.").build();
        Notification alert = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_budget_alert).setColor(0xff00695c)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(redacted)
            .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true)
            .setContentTitle(title).setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body)).build();
        long now = System.currentTimeMillis();
        JSONObject tap = new JSONObject().put("id",id).put("kind",kind).put("route",route)
            .put("reference",reference).put("expires",now + TAP_LIFETIME);
        // Bound deduplication and retained navigation data to 64 recent alerts.
        String kept = id + seen.substring(0, Math.min(seen.length(), 63 * 36));
        SharedPreferences.Editor edit = prefs.edit().putString("seen",kept);
        for (Map.Entry<String,?> pair : prefs.getAll().entrySet()) {
            if (!pair.getKey().startsWith("tap.")) continue;
            JSONObject old = new JSONObject((String)pair.getValue());
            if (old.optLong("expires") < now || !kept.contains(old.optString("id"))) {
                edit.remove(pair.getKey());
                nm.cancel(old.optString("id"), 1);
            }
        }
        if (!edit.putString("tap."+ticket,tap.toString()).commit()) return false;
        try {
            nm.notify(id,1,alert);
            // Keep a local acknowledgement for this binding only. It never leaves the phone.
            if ("test".equals(route) && "updates".equals(kind)) {
                prefs.edit().putString("lastTest",id).apply();
                MushavoPushPlugin.signal("pushTestShown");
            }
            return true;
        } catch (RuntimeException declined) {
            prefs.edit().remove("tap."+ticket).putString("seen",seen).apply();
            return false;
        }
    }

    static synchronized void capture(Context context, Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return;
        String ticket = intent.getStringExtra("ticket");
        if (!uuid(ticket)) return;
        SharedPreferences prefs = state(context);
        String key = "tap." + ticket;
        String value = prefs.getString(key,null);
        if (value == null || !prefs.contains("active")) return;
        if (prefs.edit().remove(key).putString("pending",value).commit()) {
            MushavoPushPlugin.signal("pushTap");
        }
    }

    static synchronized JSONObject take(Context context, String account) throws JSONException {
        SharedPreferences prefs = state(context);
        if (!account.equals(prefs.getString("active",null))) return null;
        String value = prefs.getString("pending",null);
        if (value == null || !prefs.edit().remove("pending").commit()) return null;
        JSONObject tap = new JSONObject(value);
        return tap.optLong("expires") >= System.currentTimeMillis() ? tap : null;
    }
}
