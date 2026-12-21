package com.mushavobudget.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.google.android.gms.tasks.Tasks;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.FirebaseApp;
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
        assertFalse("firebase-not-initialized",FirebaseApp.getApps(context).isEmpty());
        assertEquals("project-error","mushavo-budget",FirebaseApp.getInstance().getOptions().getProjectId());
        String token = null, reason = "registration-unavailable";
        for (int attempt = 0; attempt < 4; attempt++) {
            try {
                token = Tasks.await(FirebaseMessaging.getInstance().getToken(),24,TimeUnit.SECONDS);
                if (token != null && !token.isEmpty()) break;
            } catch (Exception problem) {
                reason = problem.getClass().getSimpleName();
                String message = "";
                for (Throwable q = problem; q!=null; q=q.getCause()) {
                    reason += "-"+q.getClass().getSimpleName();
                    message += String.valueOf(q.getMessage());
                }
                if(message.contains("not initialized"))reason="not-initialized";
                if(message.contains("component")) reason="component-missing";
                if(message.contains("API key")) reason="client-key-missing";
                if(message.contains("not been initialized")) reason="not-initialized";
                for (String safe : new String[]{"SERVICE_NOT_AVAILABLE","FIS_AUTH_ERROR",
                        "MISSING_INSTANCEID_SERVICE","AUTHENTICATION_FAILED","BAD_CONFIG"}) {
                    if (message.contains(safe)) reason = safe;
                }
            }
            SystemClock.sleep(3500);
        }
        assertTrue("trialerror-"+reason,token!=null);
        assertTrue("trialerror-badsize",token.length()>=20&&token.length()<=446);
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
