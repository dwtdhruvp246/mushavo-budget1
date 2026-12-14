package com.mushavobudget.pilot;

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
    private static final String JOB = "Mushavo Budget report";
    private static final String ERROR = "Printing is unavailable on this device.";

    @PluginMethod
    public void print(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                // Only print this WebView's local report. Accept no document or URL from JS.
                WebView view = getBridge().getWebView();
                Uri page = Uri.parse(view.getUrl());
                if (!"https".equals(page.getScheme()) || !"localhost".equals(page.getAuthority())
                        || !("/workspace".equals(page.getPath()) || "/workspace/".equals(page.getPath()))
                        || !"Reports".equals(page.getQueryParameter("tab"))) {
                    call.reject("Open the report first.");
                    return;
                }
                PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                if (manager == null) {
                    call.reject(ERROR);
                    return;
                }
                // Keep the filtered report in the DOM until Android has finished reading it.
                PrintDocumentAdapter report = view.createPrintDocumentAdapter(JOB);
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
                if (manager.print(JOB, adapter, new PrintAttributes.Builder().build()) == null) {
                    call.reject(ERROR);
                }
            } catch (RuntimeException failed) {
                call.reject(ERROR);
            }
        });
    }
}
