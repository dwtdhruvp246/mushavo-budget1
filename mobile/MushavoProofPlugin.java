package com.mushavobudget.app;

import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/** Show the signed-in purchaser's own payment proof without invoking a browser or another app. */
@CapacitorPlugin(name = "MushavoProof")
public final class MushavoProofPlugin extends Plugin {
    private static final Pattern NAME = Pattern.compile(
        "mushavo-proof-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[.]pdf");
    private static final String ERROR = "Could not display this proof. Reopen the invoice and try again.";
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Preview active;

    @Override public void load() {
        MainActivity activity = (MainActivity)getActivity();
        activity.proof = this;
        // Sweep only our reserved filenames after an interrupted preview.
        File cache = activity.getCacheDir();
        WORK.execute(() -> {
            File[] files = cache.listFiles((dir,name) -> NAME.matcher(name).matches());
            if (files != null) for (File file : files) file.delete();
        });
    }

    private boolean allowed(String url) {
        MainActivity activity = (MainActivity)getActivity();
        if (url == null || activity.isDestroyed() || activity.isFinishing() || activity.gate == null ||
            activity.gate.blocked() || !MushavoSessionPlugin.hasRecord(activity) ||
            !url.equals(getBridge().getWebView().getUrl())) return false;
        Uri page = Uri.parse(url);
        if (!"https".equals(page.getScheme()) || !"localhost".equals(page.getEncodedAuthority()) ||
            !("/workspace".equals(page.getEncodedPath()) || "/workspace/".equals(page.getEncodedPath())) ||
            page.getQueryParameters("tab").size() != 1) return false;
        String tab = page.getQueryParameter("tab");
        return "Subscription".equals(tab) || "Subscription & Billing".equals(tab);
    }

    @PluginMethod public void showPdf(PluginCall call) {
        ui.post(() -> {
            String name = call.getString("path");
            if (name == null || !NAME.matcher(name).matches() || active != null) {
                call.reject(ERROR);
                return;
            }
            File file = new File(getActivity().getCacheDir(), name);
            String url = getBridge().getWebView().getUrl();
            if (!getActivity().hasWindowFocus() || !allowed(url)) {
                file.delete();
                call.reject(ERROR);
                return;
            }
            try {
                active = new Preview(call, file, url);
                active.show();
            } catch (RuntimeException failed) {
                if (active != null) active.finish(false);
                else { file.delete(); call.reject(ERROR); }
            }
        });
    }

    @PluginMethod public void closePdf(PluginCall call) {
        ui.post(() -> { closePreview(); call.resolve(); });
    }

    // Called on the UI thread for pause, navigation and incoming intents.
    void closePreview() {
        if (active != null) active.finish(true);
    }

    private final class Preview {
        final PluginCall call;
        final File file;
        final String url;
        final Dialog dialog = new Dialog(getActivity());
        final ImageView image = new ImageView(getActivity());
        final TextView status = new TextView(getActivity());
        final Button previous = new Button(getActivity());
        final Button next = new Button(getActivity());
        int pageNumber;
        PdfRenderer renderer; // Used and closed exclusively on WORK.

        Preview(PluginCall call, File file, String url) {
            this.call = call;
            this.file = file;
            this.url = url;
        }

        final Runnable guard = new Runnable() {
            @Override public void run() {
                if (active != Preview.this) return;
                if (!allowed(url)) finish(true);
                else ui.postDelayed(this, 300);
            }
        };

        void show() {
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            Window window = dialog.getWindow();
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            LinearLayout body = new LinearLayout(getActivity());
            body.setOrientation(LinearLayout.VERTICAL);
            int gap = Math.round(12 * getContext().getResources().getDisplayMetrics().density);
            body.setPadding(gap, gap, gap, gap);
            status.setTextSize(17);
            status.setGravity(Gravity.CENTER);
            status.setAccessibilityLiveRegion(android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE);
            body.addView(status, -1, -2);
            image.setScaleType(ImageView.ScaleType.FIT_CENTER);
            body.addView(image, new LinearLayout.LayoutParams(-1, 0, 1f));
            LinearLayout actions = new LinearLayout(getActivity());
            Button close = new Button(getActivity());
            previous.setText("Previous");
            next.setText("Next");
            close.setText("Close");
            for (Button control : new Button[]{previous, next, close}) {
                control.setAllCaps(false);
                control.setMinWidth(0);
                actions.addView(control, new LinearLayout.LayoutParams(0, -2, 1f));
            }
            body.addView(actions, -1, -2);
            previous.setOnClickListener(v -> render(pageNumber - 1));
            next.setOnClickListener(v -> render(pageNumber + 1));
            close.setOnClickListener(v -> finish(true));
            dialog.setContentView(body);
            dialog.setOnDismissListener(d -> finish(true));
            dialog.show();
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            guard.run();
            render(0);
        }

        void render(int index) {
            if (active != this || !allowed(url)) { finish(true); return; }
            previous.setEnabled(false);
            next.setEnabled(false);
            status.setText("Loading payment proof…");
            image.setImageDrawable(null);
            WORK.execute(() -> {
                try {
                    if (renderer == null) {
                        // Android may alias the cache root. The final component must still be a regular local file.
                        File expected = new File(file.getParentFile().getCanonicalFile(), file.getName());
                        if (!expected.equals(file.getCanonicalFile()) || !file.isFile() ||
                            file.length() <= 0 || file.length() > 10485760) throw new IOException();
                        ParcelFileDescriptor fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
                        file.delete(); // The renderer owns the open descriptor until close.
                        try { renderer = new PdfRenderer(fd); }
                        catch (Exception failure) { fd.close(); throw failure; }
                    }
                    int count = renderer.getPageCount();
                    final Bitmap bitmap;
                    try (PdfRenderer.Page page = renderer.openPage(index)) {
                        int w = page.getWidth(), h = page.getHeight();
                        if (w < 1 || h < 1) throw new IOException();
                        // Bound each rendered page to at most 1600 x 1600, even for unusual paper sizes.
                        double scale = 1600.0 / Math.max(w, h);
                        bitmap = Bitmap.createBitmap(Math.max(1, (int)(w * scale)),
                            Math.max(1, (int)(h * scale)), Bitmap.Config.ARGB_8888);
                        bitmap.eraseColor(Color.WHITE);
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    }
                    ui.post(() -> {
                        if (active != this || !allowed(url)) { bitmap.recycle(); finish(true); return; }
                        pageNumber = index;
                        String label = "Payment proof · " + (index + 1) + " of " + count;
                        status.setText(label);
                        image.setContentDescription(label);
                        image.setImageBitmap(bitmap);
                        previous.setEnabled(index > 0);
                        next.setEnabled(index + 1 < count);
                    });
                } catch (Exception | OutOfMemoryError unavailable) {
                    ui.post(() -> finish(false));
                }
            });
        }

        void finish(boolean success) {
            if (active != this) return;
            active = null;
            ui.removeCallbacks(guard);
            image.setImageDrawable(null);
            dialog.setOnDismissListener(null);
            if (dialog.isShowing()) dialog.dismiss();
            file.delete();
            WORK.execute(() -> { if (renderer != null) renderer.close(); });
            if (success) call.resolve();
            else call.reject(ERROR);
        }
    }
}
