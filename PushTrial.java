package com.mushavobudget.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Disposable emulator only. Never include in a distributed app. */
@RunWith(AndroidJUnit4.class)
public final class PushTrial {
    private static final String DEVICE = "884db67e-6058-45e4-a4bf-223c9739ee1f";

    @Test public void register() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertTrue("not-debug", (context.getApplicationInfo().flags &
            android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        assertTrue("permission-not-granted", MushavoMessagingService.allowed(context));
        SharedPreferences prefs = MushavoMessagingService.state(context);
        assertFalse("unexpected-account", prefs.contains("active"));
        String token = null, reason = "registration-unavailable";
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                token = Tasks.await(FirebaseMessaging.getInstance().getToken(),24,TimeUnit.SECONDS);
                if (token != null && !token.isEmpty()) break;
            } catch (Exception problem) {
                String message = String.valueOf(problem.getMessage());
                for (String safe : new String[]{"SERVICE_NOT_AVAILABLE","FIS_AUTH_ERROR",
                        "MISSING_INSTANCEID_SERVICE","AUTHENTICATION_FAILED","BAD_CONFIG"}) {
                    if (message.contains(safe)) reason = safe;
                }
            }
            SystemClock.sleep(3500);
        }
        assertTrue(reason, token != null && token.length() >= 20 && token.length() <= 446);
        assertTrue("binding-unavailable", prefs.edit().putString("device",DEVICE)
            .putString("active","synthetic-trial-only").commit());
        // Run-as transports these bytes straight into the local OAEP process.
        // No console output, result bundle, app UI, or application API.
        try (FileOutputStream file = context.openFileOutput("trial.registration", Context.MODE_PRIVATE)) {
            file.write(token.getBytes(StandardCharsets.US_ASCII));
        }
    }

    @Test public void revoke() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        if (!DEVICE.equals(MushavoMessagingService.device(context))) return;
        MushavoMessagingService.clearBinding(context);
        context.deleteFile("trial.registration");
        try {
            Tasks.await(FirebaseMessaging.getInstance().deleteToken(),10,TimeUnit.SECONDS);
        } catch (Exception ignored) {}
    }
}
