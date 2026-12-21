package com.adityasinghal.offlinechess;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final Map<String, String> ASSET_HEADERS;
    static {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; "
            + "style-src 'self' 'unsafe-inline'; worker-src 'self'; frame-src 'none'; "
            + "object-src 'none'; form-action 'none'; base-uri 'self'");
        ASSET_HEADERS = Collections.unmodifiableMap(headers);
    }
    private static final String START = "https://" + HOST + "/index.html";
    private static final int IMPORT = 31;
    private static final int EXPORT = 32;
    private WebView board;
    private ValueCallback<Uri[]> fileInput;
    private File pendingExport;
    private boolean exportInProgress;
    private final ExecutorService files = Executors.newSingleThreadExecutor();

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        pendingExport = new File(getCacheDir(), "pending-export");
        exportInProgress = state != null && state.getBoolean("exportInProgress");
        board = new WebView(this);
        setContentView(board);
        boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debug);
        WebSettings settings = board.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(false);
        CookieManager.getInstance().setAcceptCookie(false);
        // Serve only APK resources. Both clients return a denial for all other origins.
        // Cache Storage belongs to the browser edition; APK upgrades read the new bundle.
        final AssetManager assets = getApplicationContext().getAssets();
        ServiceWorkerController workers = ServiceWorkerController.getInstance();
        workers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        workers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        workers.getServiceWorkerWebSettings().setBlockNetworkLoads(true);
        workers.setServiceWorkerClient(new ServiceWorkerClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return bundledResponse(assets, request);
            }
        });
        board.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return bundledResponse(assets, request);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isBundled(request.getUrl());
            }
        });
        board.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileInput != null) fileInput.onReceiveValue(null);
                fileInput = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                // SAF providers often label locally copied JSON and PGN as plain text
                // or octet-stream. The application validates the selected contents.
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, IMPORT);
                } catch (ActivityNotFoundException error) {
                    fileInput.onReceiveValue(null);
                    fileInput = null;
                    Toast.makeText(MainActivity.this, "Android file picker unavailable.", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        board.addJavascriptInterface(new BackupActions(), "PocketChessAndroid");
        board.loadUrl(START);
    }

    private static boolean isBundled(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getEncodedAuthority());
    }

    private static WebResourceResponse bundledResponse(AssetManager assets, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!isBundled(url) || !"GET".equals(request.getMethod())) return missingResource();
        String path = url.getPath();
        if (path == null || !path.startsWith("/") || path.contains("\\") || path.indexOf('\0') >= 0) {
            return missingResource();
        }
        for (String part : path.split("/")) {
            if (part.equals(".") || part.equals("..")) return missingResource();
        }
        String name = path.equals("/") ? "index.html" : path.substring(1);
        try {
            InputStream body = assets.open(name, AssetManager.ACCESS_STREAMING);
            return new WebResourceResponse(mimeType(name), null, 200, "OK",
                ASSET_HEADERS, body);
        } catch (IOException error) {
            return missingResource();
        }
    }

    private static WebResourceResponse missingResource() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeType(String name) {
        int dot = name.lastIndexOf('.');
        switch (name.substring(dot + 1).toLowerCase(Locale.ROOT)) {
            case "html": return "text/html";
            case "css": return "text/css";
            case "js":
            case "mjs": return "text/javascript";
            case "json": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "png": return "image/png";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "svg": return "image/svg+xml";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "wasm": return "application/wasm";
            case "ico": return "image/x-icon";
            case "txt": return "text/plain";
            default: return "application/octet-stream";
        }
    }

    private final class BackupActions {
        @JavascriptInterface
        public void saveFile(String filename, String mimeType, String text) {
            runOnUiThread(() -> {
                if (filename == null || text == null || exportInProgress || !isBundled(Uri.parse(board.getUrl()))) {
                    exportResult("error");
                    return;
                }
                exportInProgress = true;
                files.execute(() -> {
                    try (OutputStream out = new FileOutputStream(pendingExport)) {
                        out.write(text.getBytes(StandardCharsets.UTF_8));
                    } catch (IOException | RuntimeException error) {
                        runOnUiThread(() -> finishExport("error"));
                        return;
                    }
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed()) return;
                        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        String type = ("application/json".equals(mimeType) || "application/x-chess-pgn".equals(mimeType))
                            ? mimeType : "text/plain";
                        intent.setType(type);
                        intent.putExtra(Intent.EXTRA_TITLE, new File(filename).getName());
                        try {
                            startActivityForResult(intent, EXPORT);
                        } catch (ActivityNotFoundException error) {
                            finishExport("error");
                        }
                    });
                });
            });
        }
    }

    private void exportResult(String status) {
        if (board == null || isDestroyed()) return;
        // All status values are fixed native string literals.
        board.evaluateJavascript("window.dispatchEvent(new CustomEvent('pocketchess-export',"
            + "{detail:{status:'" + status + "'}}))", null);
    }

    private void finishExport(String status) {
        pendingExport.delete();
        exportInProgress = false;
        exportResult(status);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("exportInProgress", exportInProgress);
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        Uri uri = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (uri != null && !"content".equals(uri.getScheme())) uri = null;
        if (requestCode == IMPORT) {
            if (fileInput != null) fileInput.onReceiveValue(uri == null ? null : new Uri[]{uri});
            fileInput = null;
        }
        if (requestCode != EXPORT) return;
        if (uri == null) {
            finishExport("cancelled");
            return;
        }
        final Uri destination = uri;
        files.execute(() -> {
            try (InputStream input = new FileInputStream(pendingExport);
                 OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) throw new IOException("Cannot write document");
                byte[] buffer = new byte[16384];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            } catch (IOException | RuntimeException error) {
                runOnUiThread(() -> finishExport("error"));
                return;
            }
            runOnUiThread(() -> finishExport("saved"));
        });
    }

    @Override
    public void onBackPressed() {
        // Android Back dismisses the same modal that Escape dismisses in the browser.
        String dismiss = "(() => { const d = document.querySelector('dialog[open]');"
            + "if (!d) return false;"
            + "if (d.dispatchEvent(new Event('cancel',{cancelable:true}))) d.close();"
            + "return true; })()";
        board.evaluateJavascript(dismiss, handled -> {
            if ("true".equals(handled)) return;
            if (board.canGoBack()) board.goBack();
            else super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        if (fileInput != null) fileInput.onReceiveValue(null);
        files.shutdown();
        if (board != null) board.destroy();
        super.onDestroy();
    }
}
