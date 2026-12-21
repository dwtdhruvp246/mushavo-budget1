package com.mushavobudget.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.util.Base64;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * Optional local screen lock, separate from server authentication. Android
 * checks biometrics. Only the opt-in flag is stored, next to the private vault.
 */
@CapacitorPlugin(name = "MushavoBiometric")
public final class MushavoBiometricPlugin extends Plugin {
    private static final int STRONG = BiometricManager.Authenticators.BIOMETRIC_STRONG;
    private static final String ERROR = "Biometric unlock is unavailable.";
    private static File marker(Context context) {
        return new File(context.getNoBackupFilesDir(), "mushavo.lock.v1");
    }

    static void forget(Context context) throws IOException {
        File flag = marker(context);
        if (flag.exists() && !flag.delete()) throw new IOException();
    }

    private static boolean trusted(WebView view) {
        if (view.getUrl() == null) return false;
        Uri page = Uri.parse(view.getUrl());
        return "https".equals(page.getScheme()) && "localhost".equals(page.getEncodedAuthority())
            && Arrays.asList("/", "/index.html", "/app.html", "/admin.html", "/admin", "/admin/",
                "/workspace", "/workspace/", "/v1", "/v1/").contains(page.getEncodedPath());
    }

    private interface Action { void run(Gate gate); }
    private void local(PluginCall call, Action action) {
        getActivity().runOnUiThread(() -> {
            MainActivity activity = (MainActivity) getActivity();
            if (activity.isDestroyed() || activity.gate == null || !trusted(getBridge().getWebView())) {
                call.reject(ERROR);
                return;
            }
            action.run(activity.gate);
        });
    }

    @PluginMethod public void access(PluginCall call) { local(call, gate -> gate.enter(call)); }
    @PluginMethod public void status(PluginCall call) { local(call, gate -> call.resolve(gate.status())); }
    @PluginMethod public void configure(PluginCall call) {
        local(call, gate -> gate.change(call, call.getBoolean("enabled")));
    }
    @PluginMethod public void screenshots(PluginCall call) {
        local(call, gate -> gate.screenshots(call));
    }

    // Activity-owned, never static. A fresh Activity always starts locked when
    // enabled. Page navigation and warm resumes cannot reset the native gate.
    static final class Gate extends BiometricPrompt.AuthenticationCallback {
        private final MainActivity activity;
        private final WebView web;
        private final BiometricPrompt prompt;
        private final File flag;
        private ScrollView cover;
        private TextView message;
        private Button unlock;
        private PluginCall pending, setting;
        private boolean foreground, authenticating, enable, signingOut, autoPrompt;
        private boolean captureAllowed, resumed, focused;

        Gate(MainActivity activity, WebView web) {
            this.activity = activity;
            this.web = web;
            flag = marker(activity);
            prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), this);
            lock();
        }

        boolean blocked() { return cover != null; }

        // A stored opt-in is never sufficient by itself. Only a freshly verified
        // customer workspace may request it for the current foreground document.
        private boolean workspace() {
            return trusted(web) && Arrays.asList("/workspace", "/workspace/", "/v1", "/v1/")
                .contains(Uri.parse(web.getUrl()).getEncodedPath());
        }

        private void updateWindow() {
            if (captureAllowed && focused && resumed && foreground && !blocked() &&
                    !authenticating && !signingOut && workspace() && MushavoSessionPlugin.hasRecord(activity)) {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        }

        void focus(boolean value) { focused = value; updateWindow(); }
        void pause() { resumed = false; updateWindow(); }
        void protect() { captureAllowed = false; updateWindow(); }

        private void screenshots(PluginCall call) {
            String id = call.getString("userId");
            if (id == null) { protect(); call.resolve(); return; }
            try {
                if (!id.matches("[0-9a-fA-F-]{36}") || !workspace() || blocked() || !foreground ||
                        signingOut || !MushavoSessionPlugin.hasRecord(activity)) throw new IOException();
                byte[] hash = MessageDigest.getInstance("SHA-256").digest(id.getBytes(StandardCharsets.UTF_8));
                File optIn = new File(activity.getNoBackupFilesDir(), "mushavo.capture." +
                    Base64.encodeToString(hash, Base64.NO_WRAP | Base64.URL_SAFE));
                Boolean requested = call.getBoolean("enabled");
                if (requested != null) {
                    if (!resumed || !focused || authenticating) throw new IOException();
                    if (requested) optIn.createNewFile();
                    else if (optIn.exists() && !optIn.delete()) throw new IOException();
                }
                captureAllowed = optIn.isFile();
                updateWindow();
                JSObject state = new JSObject();
                state.put("enabled", captureAllowed);
                call.resolve(state);
            } catch (Exception unavailable) {
                protect();
                call.reject("Screenshot settings unavailable.");
            }
        }

        private boolean available() {
            try {
                return BiometricManager.from(activity).canAuthenticate(STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
            } catch (RuntimeException unavailable) { return false; }
        }

        private JSObject status() {
            JSObject state = new JSObject();
            state.put("enabled", flag.exists());
            state.put("available", available());
            return state;
        }

        private void enter(PluginCall call) {
            if (!blocked()) { call.resolve(); return; }
            // Password fallback must complete the normal sign-out and navigate
            // to a clean document before the private WebView becomes visible.
            if (!flag.exists() && Boolean.FALSE.equals(call.getBoolean("signedIn"))
                    && "/app.html".equals(Uri.parse(web.getUrl()).getEncodedPath())) {
                pending = null;
                reveal();
                call.resolve();
                return;
            }
            pending = call;
            maybePrompt();
        }

        void resume() {
            foreground = true;
            resumed = true;
            updateWindow();
            maybePrompt();
        }

        private void maybePrompt() {
            if (!foreground || !autoPrompt || pending == null || !blocked() || signingOut) return;
            autoPrompt = false;
            authenticate();
        }

        void stop() {
            foreground = false;
            protect();
            if (authenticating) {
                cancelled();
                prompt.cancelAuthentication();
            }
            lock();
        }

        private void change(PluginCall call, Boolean requested) {
            if (blocked() || !foreground || authenticating || requested == null ||
                    !MushavoSessionPlugin.hasRecord(activity)) {
                call.reject(ERROR);
                return;
            }
            if (requested == flag.exists()) { call.resolve(status()); return; }
            setting = call;
            enable = requested;
            authenticate();
        }

        private void authenticate() {
            if (!foreground || authenticating || signingOut) return;
            if (!available()) { cancelled(); return; }
            authenticating = true;
            updateWindow();
            String title = setting == null ? "Unlock Mushavo Budget" :
                enable ? "Turn on biometric unlock" : "Turn off biometric unlock";
            try {
                prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title).setAllowedAuthenticators(STRONG)
                    .setNegativeButtonText("Cancel").build());
            } catch (RuntimeException unavailable) { cancelled(); }
        }

        private void cancelled() {
            authenticating = false;
            updateWindow();
            if (setting != null) {
                setting.reject("Biometric unlock was not changed.");
                setting = null;
            }
            if (blocked() && !signingOut) {
                message.setText(available() ? "Still locked. Try again or sign out to use your password." :
                    "Biometrics are unavailable. Try again later or sign out to use your password.");
            }
        }

        @Override public void onAuthenticationError(int code, CharSequence ignored) {
            if (authenticating) cancelled();
        }

        @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
            if (!authenticating || !foreground || activity.isDestroyed() || signingOut) return;
            authenticating = false;
            if (setting != null) {
                PluginCall call = setting;
                setting = null;
                try {
                    if (blocked() || !trusted(web) || !MushavoSessionPlugin.hasRecord(activity))
                        throw new IOException();
                    if (enable) {
                        if (!flag.createNewFile()) throw new IOException();
                    } else forget(activity);
                    call.resolve(status());
                } catch (IOException failed) { call.reject(ERROR); }
                updateWindow();
            } else if (blocked() && flag.exists() && trusted(web)) {
                reveal();
                if (pending != null) pending.resolve();
                pending = null;
            }
        }

        private void reveal() {
            ((ViewGroup) cover.getParent()).removeView(cover);
            cover = null;
            signingOut = false;
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            web.setVisibility(View.VISIBLE);
        }

        private int dp(int size) {
            return Math.round(size * activity.getResources().getDisplayMetrics().density);
        }

        private void lock() {
            if (blocked() || !flag.exists()) return;
            autoPrompt = true;
            web.clearFocus();
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            web.setVisibility(View.INVISIBLE);
            InputMethodManager keyboard = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (keyboard != null) keyboard.hideSoftInputFromWindow(web.getWindowToken(), 0);
            cover = new ScrollView(activity);
            cover.setFillViewport(true);
            cover.setBackgroundColor(Color.rgb(245, 255, 253));
            cover.setClickable(true);
            LinearLayout panel = new LinearLayout(activity);
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setPadding(dp(28), dp(48), dp(28), dp(48));
            panel.setGravity(Gravity.CENTER);
            TextView title = new TextView(activity);
            title.setText("Mushavo Budget");
            title.setTextSize(25);
            title.setTextColor(Color.rgb(17, 33, 57));
            title.setTypeface(Typeface.DEFAULT_BOLD);
            title.setGravity(Gravity.CENTER);
            panel.addView(title);
            message = new TextView(activity);
            message.setText("Your account is locked");
            message.setTextSize(16);
            message.setTextColor(Color.rgb(50, 74, 88));
            message.setGravity(Gravity.CENTER);
            message.setPadding(0, dp(12), 0, dp(24));
            message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            panel.addView(message);
            unlock = new Button(activity);
            unlock.setText("Unlock");
            unlock.setAllCaps(false);
            unlock.setOnClickListener(v -> authenticate());
            panel.addView(unlock, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            Button password = new Button(activity);
            password.setText("Sign out and use password");
            password.setAllCaps(false);
            password.setOnClickListener(v -> {
                if (!trusted(web) || authenticating) return;
                signingOut = true;
                unlock.setEnabled(false);
                message.setText("Signing out… Tap again to retry if needed.");
                web.evaluateJavascript("window.phoneLock?.password()", null);
            });
            panel.addView(password, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cover.addView(panel);
            activity.addContentView(cover, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
    }
}
