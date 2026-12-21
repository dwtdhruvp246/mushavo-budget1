package com.mushavobudget.app;

import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MushavoPrint")
public class MushavoPrintPlugin extends Plugin {
    private static final String ERROR = "Printing is unavailable on this device.";

    @PluginMethod public void print(PluginCall call) { start(call, false); }
    @PluginMethod public void printReceipt(PluginCall call) { start(call, true); }

    // The JS caller cannot choose a URL, printer or arbitrary document. Only
    // the local report or a prepared receipt on the billing screen may print.
    private boolean matches(WebView view, boolean receipt) {
        if (view.getUrl() == null) return false;
        Uri page = Uri.parse(view.getUrl());
        if (!"https".equals(page.getScheme()) || !"localhost".equals(page.getEncodedAuthority())
                || !("/workspace".equals(page.getEncodedPath()) || "/workspace/".equals(page.getEncodedPath()))
                || page.getQueryParameters("tab").size() != 1) return false;
        String tab = page.getQueryParameter("tab");
        if (!receipt) return "Reports".equals(tab);
        MainActivity activity = (MainActivity)getActivity();
        return ("Subscription".equals(tab) || "Subscription & Billing".equals(tab))
            && activity.hasWindowFocus() && activity.gate != null && !activity.gate.blocked()
            && MushavoSessionPlugin.hasRecord(activity);
    }

    private void start(PluginCall call, boolean receipt) {
        getActivity().runOnUiThread(() -> {
            try {
                WebView view = getBridge().getWebView();
                if (!matches(view, receipt)) { call.reject(ERROR); return; }
                if (!receipt) { preview(call, view, "Mushavo Budget report"); return; }
                String route = view.getUrl();
                view.evaluateJavascript(
                    "document.body.classList.contains('phone-print-receipt') && "
                    + "document.querySelectorAll('body > .phone-receipt.bl-print > main').length===1",
                    ready -> {
                        if (!"true".equals(ready) || !route.equals(view.getUrl()) || !matches(view, true)) {
                            call.reject(ERROR);
                            return;
                        }
                        preview(call, view, "Mushavo Budget receipt");
                    });
            } catch (RuntimeException failed) {
                call.reject(ERROR);
            }
        });
    }

    private void preview(PluginCall call, WebView view, String job) {
        try {
            PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
            if (manager == null) {
                call.reject(ERROR);
                return;
            }
            // Keep the filtered document in the DOM until Android has finished reading it.
            PrintDocumentAdapter report = view.createPrintDocumentAdapter(job);
            PrintDocumentAdapter adapter = new PrintDocumentAdapter() {
                @Override public void onStart() { report.onStart(); }
                @Override public void onLayout(PrintAttributes previous, PrintAttributes next,
                        CancellationSignal signal, LayoutResultCallback callback, Bundle extras) {
                    report.onLayout(previous, next, signal, callback, extras);
                }
                @Override public void onWrite(PageRange[] ranges, ParcelFileDescriptor output,
                        CancellationSignal signal, WriteResultCallback callback) {
                    report.onWrite(ranges, output, signal, callback);
                }
                @Override public void onFinish() {
                    try { report.onFinish(); } finally { call.resolve(); }
                }
            };
            if (manager.print(job, adapter, new PrintAttributes.Builder().build()) == null) call.reject(ERROR);
        } catch (RuntimeException failed) {
            call.reject(ERROR);
        }
    }
}
