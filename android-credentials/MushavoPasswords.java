package com.mushavobudget.app;

import android.app.Activity;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import androidx.credentials.*;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.Executor;

/** Request only passwords, through the system provider. No origin override,
 * account enumeration, device storage, custom credential picker or logging. */
@CapacitorPlugin(name = "MushavoPasswords")
public final class MushavoPasswords extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Executor ui = task -> main.post(task);
    private CancellationSignal pending;
    private boolean destroyed;

    private String page(Activity a) {
        if (destroyed || a == null || a.isFinishing() || a.isDestroyed() ||
                !"com.mushavobudget.app".equals(a.getPackageName())) return null;
        String url = getBridge().getWebView().getUrl();
        if (url == null) return null;
        Uri u = Uri.parse(url);
        // The signed bundle uses Capacitor's local secure origin. Do not
        // extend the native bridge to a remote login page or a subdomain.
        if (!"https".equals(u.getScheme()) || !"localhost".equals(u.getEncodedAuthority())) return null;
        return url;
    }

    private void finish(PluginCall call, CancellationSignal id, String origin, PasswordCredential selected) {
        if (id != pending) return;
        pending = null;
        JSObject result = new JSObject();
        if (selected != null && !id.isCanceled() && origin.equals(page(getActivity()))) {
            result.put("email", selected.getId());
            result.put("password", selected.getPassword());
        }
        call.resolve(result);
    }

    @PluginMethod public void choose(PluginCall call) {
        main.post(() -> start(call, false));
    }
    @PluginMethod public void save(PluginCall call) {
        main.post(() -> start(call, true));
    }

    private void start(PluginCall call, boolean saving) {
        Activity host = getActivity();
        String origin = page(host);
        if (pending != null || origin == null) {
            call.resolve(new JSObject());
            return;
        }
        CancellationSignal id = new CancellationSignal();
        pending = id;
        try {
            CredentialManager manager = CredentialManager.create(host);
            if (saving) {
                String email = call.getString("email"), secret = call.getString("password");
                if (email == null || email.indexOf('@') < 1 || secret == null || secret.isEmpty()) {
                    finish(call, id, origin, null);
                    return;
                }
                manager.createCredentialAsync(host, new CreatePasswordRequest(email, secret), id, ui,
                        new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                            @Override public void onResult(CreateCredentialResponse result) { finish(call,id,origin,null); }
                            @Override public void onError(CreateCredentialException ignored) { finish(call,id,origin,null); }
                        });
            } else {
                GetCredentialRequest request = new GetCredentialRequest.Builder()
                        .addCredentialOption(new GetPasswordOption()).build();
                manager.getCredentialAsync(host, request, id, ui,
                        new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                            @Override public void onResult(GetCredentialResponse result) {
                                Credential picked = result.getCredential();
                                finish(call,id,origin,picked instanceof PasswordCredential ? (PasswordCredential)picked : null);
                            }
                            @Override public void onError(GetCredentialException ignored) { finish(call,id,origin,null); }
                        });
            }
        } catch (LinkageError unavailable) {
            // Fixed diagnostic for the offline package test. Never include an
            // exception, provider response or any data from the form.
            android.util.Log.e("MushavoPasswords", "Credential library unavailable");
            finish(call, id, origin, null);
        } catch (RuntimeException unavailable) {
            // A disabled or unavailable provider must not prevent manual login.
            finish(call, id, origin, null);
        }
    }
    @Override protected void handleOnDestroy() {
        destroyed = true;
        if (pending != null) pending.cancel();
        pending = null;
        super.handleOnDestroy();
    }
}
