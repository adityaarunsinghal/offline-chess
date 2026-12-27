package com.adityasinghal.offlinechess;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Insets;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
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
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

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
    private static final Map<String, String> STOCKFISH_HEADERS;
    static {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; "
            + "style-src 'self' 'unsafe-inline'; worker-src 'self'; frame-src 'none'; "
            + "object-src 'none'; form-action 'none'; base-uri 'self'");
        ASSET_HEADERS = Collections.unmodifiableMap(headers);
        Map<String, String> stockfish = new HashMap<>(headers);
        // Only this local worker compiles WebAssembly and fetches its bundled binary.
        stockfish.put("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
        STOCKFISH_HEADERS = Collections.unmodifiableMap(stockfish);
    }
    private static final String START = "https://" + HOST + "/index.html";
    private static final int IMPORT = 31;
    private static final int EXPORT = 32;
    private static final int SHARE_HISTORY = 33;
    // The page's own colours in its light and its dark theme: the header band, which sits under
    // the status bar, and the page background. Keep them in step with the page's style sheet.
    private static final int LIGHT_HEADER_COLOR = 0xFF152438;
    private static final int LIGHT_PAGE_COLOR = 0xFFF3F5F6;
    private static final int DARK_HEADER_COLOR = 0xFF1B2F4B;
    private static final int DARK_PAGE_COLOR = 0xFF0B121C;
    // Where the theme the page last reported is kept between launches.
    private static final String APPEARANCE = "appearance";
    private static final String THEME = "theme";
    // Android Back dismisses the same modal that Escape dismisses in the browser.
    private static final String DISMISS_DIALOG = "(() => { const d = document.querySelector('dialog[open]');"
        + "if (!d) return false;"
        + "if (d.dispatchEvent(new Event('cancel',{cancelable:true}))) d.close();"
        + "return true; })()";
    // Report open dialogs to the Activity before a predictive Back gesture starts.
    private static final String WATCH_DIALOGS = "(() => { if (window.__offlineChessBack) return;"
        + "window.__offlineChessBack = true; let last;"
        + "const report = () => { const open = Boolean(document.querySelector('dialog[open]'));"
        + "if (open !== last) { last = open; PocketChessAndroid.setDialogOpen(open); } };"
        + "new MutationObserver(report).observe(document.documentElement,"
        + "{subtree:true,attributes:true,attributeFilter:['open']});"
        + "report(); })()";
    private final SystemBarBackdrop backdrop = new SystemBarBackdrop();
    private boolean darkPage;
    private boolean dialogOpen;
    private boolean immersiveBoard;
    private volatile boolean foreground;
    private BackCallback backCallback;
    private WebView board;
    private ValueCallback<Uri[]> fileInput;
    private File pendingExport;
    private boolean exportInProgress;
    private boolean preparingShare;
    private boolean shareChooserOpen;
    private final ExecutorService files = Executors.newSingleThreadExecutor();

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        pendingExport = new File(getCacheDir(), "pending-export");
        exportInProgress = state != null && state.getBoolean("exportInProgress");
        shareChooserOpen = state != null && state.getBoolean("shareChooserOpen");
        files.execute(() -> HistoryProvider.clearExpired(getApplicationContext()));
        board = new WebView(this);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackground(backdrop);
        frame.addView(board);
        if (Build.VERSION.SDK_INT >= 30) frame.setOnApplyWindowInsetsListener(this::fitSystemBars);
        setContentView(frame);
        // The page reports its theme once it has loaded. Until then, show the one it last reported.
        darkPage = "dark".equals(getSharedPreferences(APPEARANCE, MODE_PRIVATE).getString(THEME, null));
        colorSystemBars();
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
        // The page has its own dark theme, so WebView must never darken it by algorithm.
        if (Build.VERSION.SDK_INT >= 33) settings.setAlgorithmicDarkeningAllowed(false);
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
            @Override
            public void onPageStarted(WebView view, String url, Bitmap icon) {
                dialogOpen = false;
                if (immersiveBoard) setBoardImmersive(false);
                interceptBackWhenNeeded();
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(WATCH_DIALOGS, null);
            }
            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                interceptBackWhenNeeded();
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
        board.addJavascriptInterface(new PageBridge(), "PocketChessAndroid");
        attachUpdater();
        if (Build.VERSION.SDK_INT >= 33) backCallback = new BackCallback(this, this::dismissOrLeave);
        board.loadUrl(START);
    }

    // The APK published on GitHub carries GitHubUpdater, behind Check for updates in Settings. The
    // Google Play bundle is built without that class; the app then has no such button and no
    // network access. A failure here must never stop the game from opening.
    private void attachUpdater() {
        try {
            Class.forName("com.adityasinghal.offlinechess.GitHubUpdater")
                .getMethod("attach", Activity.class, WebView.class).invoke(null, this, board);
        } catch (ClassNotFoundException builtWithout) {
            // The Play bundle, or an APK built with --without-updater.
        } catch (ReflectiveOperationException | RuntimeException error) {
            Log.w("OfflineChess", "Check for updates is unavailable", error);
        }
    }

    // From Android 15 the window reaches behind the status bar, the navigation bar and any display
    // cutout. Padding the frame keeps the page clear of them whatever the WebView version. The
    // insets go on to the WebView as zero, so one that maps them to CSS safe areas adds nothing.
    private WindowInsets fitSystemBars(View frame, WindowInsets insets) {
        int bars = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
        // Transient bars overlay the fullscreen board. A cutout or desktop caption still takes space.
        Insets edge = insets.getInsets(immersiveBoard
            ? WindowInsets.Type.displayCutout() | WindowInsets.Type.captionBar() : bars);
        Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
        frame.setPadding(edge.left, edge.top, edge.right, Math.max(edge.bottom, keyboard.bottom));
        backdrop.setStatusBarHeight(immersiveBoard ? 0 : edge.top);
        return new WindowInsets.Builder(insets)
            .setInsets(bars | WindowInsets.Type.ime(), Insets.NONE)
            .setDisplayCutout(null)
            .build();
    }

    private void setBoardImmersive(boolean enabled) {
        if (board == null || isDestroyed()) return;
        immersiveBoard = enabled;
        Window window = getWindow();
        View decor = window.getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int bars = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
                if (enabled) {
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    controller.hide(bars);
                } else {
                    controller.show(bars);
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_DEFAULT);
                }
            }
        } else {
            int hide = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(enabled ? flags | hide : flags & ~hide);
        }
        decor.requestApplyInsets();
        interceptBackWhenNeeded();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersiveBoard) setBoardImmersive(true);
    }

    // The status bar area takes the header colour with light icons. The navigation bar area takes
    // the page colour, with dark icons on the light theme and light icons on the dark one. The
    // WebView shows the same colour until the page has painted.
    private void colorSystemBars() {
        Window window = getWindow();
        int headerColor = darkPage ? DARK_HEADER_COLOR : LIGHT_HEADER_COLOR;
        int pageColor = darkPage ? DARK_PAGE_COLOR : LIGHT_PAGE_COLOR;
        backdrop.setColors(headerColor, pageColor);
        board.setBackgroundColor(pageColor);
        if (Build.VERSION.SDK_INT >= 35) {
            // The bars are transparent and the backdrop shows through, without the system's scrim.
            window.setNavigationBarColor(Color.TRANSPARENT);
            window.setNavigationBarContrastEnforced(false);
        } else {
            window.setStatusBarColor(headerColor);
            window.setNavigationBarColor(pageColor);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController icons = window.getInsetsController();
            if (icons != null) {
                icons.setSystemBarsAppearance(darkPage ? 0 : WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } else {
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility()
                & ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            decor.setSystemUiVisibility(darkPage ? flags : flags | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }

    /** What shows behind the system bars: the header colour at the top, the page colour elsewhere. */
    private static final class SystemBarBackdrop extends Drawable {
        private final Paint paint = new Paint();
        private int statusBarHeight;
        private int headerColor = LIGHT_HEADER_COLOR;
        private int pageColor = LIGHT_PAGE_COLOR;

        void setStatusBarHeight(int height) {
            if (height == statusBarHeight) return;
            statusBarHeight = height;
            invalidateSelf();
        }

        void setColors(int header, int page) {
            if (header == headerColor && page == pageColor) return;
            headerColor = header;
            pageColor = page;
            invalidateSelf();
        }

        @Override
        public void draw(Canvas canvas) {
            Rect bounds = getBounds();
            paint.setColor(pageColor);
            canvas.drawRect(bounds, paint);
            paint.setColor(headerColor);
            canvas.drawRect(bounds.left, bounds.top, bounds.right, bounds.top + statusBarHeight, paint);
        }

        @Override
        public void setAlpha(int alpha) { }

        @Override
        public void setColorFilter(ColorFilter filter) { }

        @Override
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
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
                name.equals("engine/stockfish/stockfish-19-lite-single.js") ? STOCKFISH_HEADERS : ASSET_HEADERS, body);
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

    /** What the page can ask of the Activity, as window.PocketChessAndroid. */
    private final class PageBridge {
        @JavascriptInterface
        public void setImmersive(boolean enabled) {
            runOnUiThread(() -> setBoardImmersive(enabled));
        }

        @JavascriptInterface
        public boolean isForeground() {
            return foreground;
        }

        // The page calls this with the theme it shows, 'light' or 'dark', at startup and on every
        // change. Any other value is ignored.
        @JavascriptInterface
        public void setTheme(String theme) {
            final boolean dark = "dark".equals(theme);
            if (!dark && !"light".equals(theme)) return;
            runOnUiThread(() -> {
                if (dark == darkPage || isDestroyed()) return;
                darkPage = dark;
                getSharedPreferences(APPEARANCE, MODE_PRIVATE).edit()
                    .putString(THEME, dark ? "dark" : "light").apply();
                colorSystemBars();
            });
        }

        // Called by the dialog watcher the Activity adds to the page, not by the page's own code.
        @JavascriptInterface
        public void setDialogOpen(boolean open) {
            runOnUiThread(() -> {
                dialogOpen = open;
                interceptBackWhenNeeded();
            });
        }

        @JavascriptInterface
        public void saveFile(String filename, String mimeType, String text) {
            runOnUiThread(() -> {
                if (filename == null || text == null || !readyForExport()) {
                    fileResult("pocketchess-export", "error");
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

        @JavascriptInterface
        public void shareHistory(String filename, String text) {
            runOnUiThread(() -> {
                if (!readyForExport()) {
                    fileResult("pocketchess-share", "error");
                    return;
                }
                preparingShare = true;
                files.execute(() -> {
                    try {
                        Uri uri = HistoryProvider.createSnapshot(getApplicationContext(), filename, text);
                        runOnUiThread(() -> openShareChooser(uri));
                    } catch (IOException | RuntimeException error) {
                        runOnUiThread(() -> {
                            preparingShare = false;
                            fileResult("pocketchess-share", "error");
                        });
                    }
                });
            });
        }
    }

    private boolean readyForExport() {
        return foreground && !isFinishing() && !isDestroyed() && !exportInProgress && !preparingShare
            && !shareChooserOpen && board.getUrl() != null && isBundled(Uri.parse(board.getUrl()));
    }

    private void openShareChooser(Uri uri) {
        preparingShare = false;
        if (readyForExport()) {
            Intent send = new Intent(Intent.ACTION_SEND).setType(HistoryProvider.JSON);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri(uri.getLastPathSegment(), uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                startActivityForResult(Intent.createChooser(send, "Share game history"), SHARE_HISTORY);
                shareChooserOpen = true;
                fileResult("pocketchess-share", "opened");
                return;
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                // No receiver has been given this snapshot.
            }
        }
        HistoryProvider.discard(getApplicationContext(), uri);
        fileResult("pocketchess-share", "error");
    }

    private void fileResult(String event, String status) {
        if (board == null || isDestroyed()) return;
        // Both event and status are fixed native string literals.
        board.evaluateJavascript("window.dispatchEvent(new CustomEvent('" + event + "',"
            + "{detail:{status:'" + status + "'}}))", null);
    }

    private void finishExport(String status) {
        pendingExport.delete();
        exportInProgress = false;
        fileResult("pocketchess-export", status);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("exportInProgress", exportInProgress);
        state.putBoolean("shareChooserOpen", shareChooserOpen);
        super.onSaveInstanceState(state);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode == SHARE_HISTORY) {
            shareChooserOpen = false;
            // Receivers can still be copying the snapshot. Android owns the temporary URI grant.
            return;
        }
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

    // Android 12 and earlier deliver Back here. Later releases use the callback below instead.
    @Override
    public void onBackPressed() {
        dismissOrLeave();
    }

    // Back closes a dialog, then leaves board-only mode, then follows the ordinary page history.
    private void dismissOrLeave() {
        if (board == null || isDestroyed()) return;
        board.evaluateJavascript(DISMISS_DIALOG, handled -> {
            if ("true".equals(handled) || isDestroyed()) return;
            if (immersiveBoard) {
                setBoardImmersive(false);
                board.evaluateJavascript("window.dispatchEvent(new Event('pocketchess-exit-immersive'))", null);
            } else if (board.canGoBack()) board.goBack();
            else super.onBackPressed();
        });
    }

    // From Android 13 a Back handler has to be registered before the gesture starts. It is only
    // registered while the page has something to go back from, so the rest of the time the
    // system handles Back itself and can preview leaving the app.
    private void interceptBackWhenNeeded() {
        if (backCallback != null && !isDestroyed()) backCallback.intercept(dialogOpen || immersiveBoard || board.canGoBack());
    }

    /** Android 13 and later. Kept in its own class so earlier releases never load these types. */
    private static final class BackCallback {
        private final OnBackInvokedDispatcher dispatcher;
        private final OnBackInvokedCallback callback;
        private boolean registered;

        BackCallback(Activity activity, Runnable onBack) {
            dispatcher = activity.getOnBackInvokedDispatcher();
            callback = onBack::run;
        }

        void intercept(boolean wanted) {
            if (wanted == registered) return;
            if (wanted) dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            else dispatcher.unregisterOnBackInvokedCallback(callback);
            registered = wanted;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        setForeground(true);
    }

    @Override
    protected void onPause() {
        setForeground(false);
        super.onPause();
    }

    private void setForeground(boolean active) {
        foreground = active;
        if (board != null) {
            board.evaluateJavascript("window.dispatchEvent(new CustomEvent('pocketchess-foreground',"
                + "{detail:" + active + "}))", null);
        }
    }

    @Override
    protected void onDestroy() {
        if (backCallback != null) backCallback.intercept(false);
        if (fileInput != null) fileInput.onReceiveValue(null);
        files.shutdown();
        if (board != null) board.destroy();
        super.onDestroy();
    }
}
