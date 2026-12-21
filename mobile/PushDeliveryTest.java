package com.mushavobudget.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Android instrumentation runs on an empty, offline emulator. No Firebase credentials or tokens. */
@RunWith(AndroidJUnit4.class)
public class PushDeliveryTest {
    private StatusBarNotification[] waitCount(NotificationManager nm, int count) throws Exception {
        for (int i=0; i<50; i++) {
            StatusBarNotification[] found = nm.getActiveNotifications();
            if (found.length == count) return found;
            Thread.sleep(100);
        }
        throw new AssertionError("Incorrect number of visible Android alerts");
    }

    @Test public void preferencesAreNotADeliveryBinding() throws Exception {
        Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences prefs = MushavoMessagingService.state(ctx);
        String owner = "fixture-owner";
        String other = "fixture-guest";
        try {
            String original = MushavoMessagingService.device(ctx);
            assertTrue(prefs.edit().putString("active",owner)
                .putString("choices."+owner,"owner-settings")
                .putString("choices."+other,"guest-settings").commit());
            MushavoMessagingService.clearBinding(ctx);
            assertFalse(prefs.contains("active"));
            assertNotEquals(original,MushavoMessagingService.device(ctx));
            assertEquals("owner-settings",prefs.getString("choices."+owner,""));
            MushavoMessagingService.clearBinding(ctx,owner);
            assertFalse(prefs.contains("choices."+owner));
            assertTrue(prefs.getBoolean("asked."+owner,false));
            assertEquals("guest-settings",prefs.getString("choices."+other,""));
        } finally {
            MushavoMessagingService.clearBinding(ctx);
            assertTrue(prefs.edit().remove("choices."+owner).remove("asked."+owner)
                .remove("choices."+other).commit());
        }
    }

    @Test public void accountSafeDelivery() throws Exception {
        Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        SharedPreferences prefs = MushavoMessagingService.state(ctx);
        assertFalse(prefs.contains("active"));
        String binding = MushavoMessagingService.device(ctx);
        Map<String,String> data = new HashMap<>();
        data.put("id",UUID.randomUUID().toString());
        data.put("device",binding);
        data.put("kind","invoice");
        data.put("route","invoice");
        data.put("reference",UUID.randomUUID().toString());
        data.put("title","Test payment review");
        data.put("body","Open the fixture to review a payment.");
        assertFalse(MushavoMessagingService.display(ctx,data));
        assertTrue(prefs.edit().putString("active","fictional").commit());
        try {
            data.put("device",UUID.randomUUID().toString());
            assertFalse(MushavoMessagingService.display(ctx,data));
            data.put("device",binding);
            data.put("route","https://example.invalid");
            assertFalse(MushavoMessagingService.display(ctx,data));
            data.put("route","invoice");
            assertTrue(MushavoMessagingService.display(ctx,data));
            assertFalse(MushavoMessagingService.display(ctx,data));
            Notification posted = waitCount(nm,1)[0].getNotification();
            assertEquals(Notification.VISIBILITY_PRIVATE,posted.visibility);
            assertNotNull(posted.contentIntent);
            assertNotNull(posted.publicVersion);
            assertEquals("Mushavo Budget",posted.publicVersion.extras.getString(Notification.EXTRA_TITLE));
            assertEquals("Test payment review",posted.extras.getString(Notification.EXTRA_TITLE));
            Intent tap = new Intent("com.mushavobudget.app.OPEN_ALERT");
            tap.putExtra("ticket",UUID.randomUUID().toString());
            MushavoMessagingService.capture(ctx,tap);
            assertNull(MushavoMessagingService.take(ctx,"fictional"));
            for (String key : prefs.getAll().keySet()) {
                if (key.startsWith("tap.")) tap.putExtra("ticket",key.substring(4));
            }
            MushavoMessagingService.capture(ctx,tap);
            assertNull(MushavoMessagingService.take(ctx,"other"));
            JSONObject route = MushavoMessagingService.take(ctx,"fictional");
            assertNotNull(route);
            assertEquals("invoice",route.getString("route"));
            assertEquals(data.get("reference"),route.getString("reference"));
            MushavoMessagingService.capture(ctx,tap);
            assertNull(MushavoMessagingService.take(ctx,"fictional"));
            assertFalse(prefs.contains("lastTest"));
            data.put("id",UUID.randomUUID().toString());
            data.put("kind","updates");
            data.put("route","test");
            data.put("reference","");
            assertTrue(MushavoMessagingService.display(ctx,data));
            waitCount(nm,2);
            assertEquals(data.get("id"),prefs.getString("lastTest",""));
            assertFalse(MushavoMessagingService.display(ctx,data));
            MushavoMessagingService.clearBinding(ctx);
            assertFalse(prefs.contains("lastTest"));
            waitCount(nm,0);
            assertNotEquals(binding,MushavoMessagingService.device(ctx));
            assertTrue(prefs.edit().putString("active","other").commit());
            data.put("id",UUID.randomUUID().toString());
            assertFalse(MushavoMessagingService.display(ctx,data));
        } finally {
            MushavoMessagingService.clearBinding(ctx);
        }
    }
}
