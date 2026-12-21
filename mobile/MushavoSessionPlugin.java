package com.mushavobudget.app;

import android.content.Context;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONException;
import org.json.JSONObject;

/** One refresh credential per installation. Never persist passwords, access tokens or roles. */
@CapacitorPlugin(name = "MushavoSession")
public class MushavoSessionPlugin extends Plugin {
    private static final String ALIAS = "mushavo.session.v1";
    private static final String STORE = "AndroidKeyStore";
    private static final String ERROR = "Secure sign-in storage is unavailable.";
    private static final int IV_SIZE = 12;
    // AtomicFile requires external locking. Keep saves, rotation and sign-out ordered
    // even if Android recreates the activity while a write is in progress.
    private static final ExecutorService QUEUE = Executors.newSingleThreadExecutor();

    private boolean localPage() {
        String url = getBridge().getWebView().getUrl();
        if (url == null) return false;
        Uri page = Uri.parse(url);
        return "https".equals(page.getScheme()) && "localhost".equals(page.getEncodedAuthority())
            && Arrays.asList("/", "/index.html", "/app.html", "/admin.html", "/admin", "/admin/",
                "/workspace", "/workspace/", "/v1", "/v1/").contains(page.getEncodedPath());
    }

    static boolean hasRecord(Context context) {
        return new File(context.getNoBackupFilesDir(), ALIAS).isFile();
    }

    private boolean allowed(boolean reading) {
        if (getActivity().isDestroyed() || !localPage()) return false;
        if (!reading) return true;
        MushavoBiometricPlugin.Gate gate = ((MainActivity) getActivity()).gate;
        return gate != null && !gate.blocked();
    }

    private void run(PluginCall call, boolean reading, Callable<JSObject> action) {
        getActivity().runOnUiThread(() -> {
            if (!allowed(reading)) { call.reject(ERROR); return; }
            QUEUE.execute(() -> {
                try {
                    JSObject result = action.call();
                    getActivity().runOnUiThread(() -> {
                        if (allowed(reading)) call.resolve(result);
                        else call.reject(ERROR);
                    });
                } catch (Exception unavailable) {
                    // Never include credentials, file contents or native exception details.
                    call.reject(ERROR);
                }
            });
        });
    }

    private AtomicFile record() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), ALIAS));
    }

    private static KeyStore store() throws Exception {
        KeyStore keys = KeyStore.getInstance(STORE);
        keys.load(null);
        return keys;
    }

    private static SecretKey newKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private void erase(boolean keepLock) throws Exception {
        record().delete();
        KeyStore keys = store();
        if (keys.containsAlias(ALIAS)) keys.deleteEntry(ALIAS);
        if (!keepLock) MushavoBiometricPlugin.forget(getContext());
    }

    @PluginMethod
    public void clear(PluginCall call) {
        run(call, false, () -> { erase(Boolean.TRUE.equals(call.getBoolean("keepLock"))); return new JSObject(); });
    }

    @PluginMethod
    public void save(PluginCall call) {
        run(call, false, () -> {
            String user = call.getString("userId");
            String token = call.getString("refreshToken");
            if (user == null || user.trim().isEmpty() || user.length() > 128
                    || token == null || token.trim().isEmpty() || token.length() > 8192) {
                throw new IllegalArgumentException();
            }
            SecretKey key = (SecretKey) store().getKey(ALIAS, null);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // Let Android Keystore generate a fresh random IV on each write.
            cipher.init(Cipher.ENCRYPT_MODE, key != null ? key : newKey());
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != IV_SIZE) throw new IOException();
            JSONObject payload = new JSONObject().put("userId", user).put("refreshToken", token);
            byte[] sealed = cipher.doFinal(payload.toString().getBytes(StandardCharsets.UTF_8));
            byte[] encoded = ByteBuffer.allocate(IV_SIZE + sealed.length).put(iv).put(sealed).array();
            AtomicFile file = record();
            FileOutputStream output = file.startWrite();
            try {
                output.write(encoded);
                output.getFD().sync();
                file.finishWrite(output);
            } catch (IOException | RuntimeException failed) {
                file.failWrite(output);
                throw failed;
            }
            // Some platform implementations log rename failures instead of throwing.
            if (!Arrays.equals(encoded, file.readFully())) throw new IOException();
            return new JSObject();
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        run(call, true, () -> {
            AtomicFile file = record();
            byte[] encoded;
            try {
                encoded = file.readFully();
            } catch (FileNotFoundException missing) {
                if (file.getBaseFile().exists()) throw missing;
                MushavoBiometricPlugin.forget(getContext());
                return new JSObject();
            }
            SecretKey key = (SecretKey) store().getKey(ALIAS, null);
            if (key == null || encoded.length <= IV_SIZE + 16) {
                erase(false);
                return new JSObject();
            }
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, encoded, 0, IV_SIZE));
                byte[] clear = cipher.doFinal(encoded, IV_SIZE, encoded.length - IV_SIZE);
                JSONObject payload = new JSONObject(new String(clear, StandardCharsets.UTF_8));
                JSObject result = new JSObject();
                result.put("userId", payload.getString("userId"));
                result.put("refreshToken", payload.getString("refreshToken"));
                return result;
            } catch (BadPaddingException | KeyPermanentlyInvalidatedException | JSONException invalid) {
                // Corrupt or irrecoverable data must lead to fresh sign-in. Temporary
                // I/O and Keystore errors propagate to the retry screen without erasure.
                erase(false);
                return new JSObject();
            }
        });
    }
}
