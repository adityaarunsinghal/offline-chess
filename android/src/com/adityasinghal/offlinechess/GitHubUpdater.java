package com.adityasinghal.offlinechess;

import android.app.Activity;
import android.app.Application;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.IntentSender;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.NoRouteToHostException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.SSLException;

/**
 * Check for updates, for the APK published on GitHub.
 *
 * Nothing here runs until the person taps Check for updates in Settings. Then it asks GitHub for
 * the latest release. If that release is newer and the person taps Download and install, it
 * downloads offline-chess.apk, checks it against the release and against this installation, and
 * hands it to Android, which asks the person to confirm the update. This is the only code in the
 * app that opens a network connection: the WebView that shows the game keeps network loads
 * blocked.
 *
 * Google Play does not allow an app to update itself, so the Play bundle is built without this
 * file and without the two permissions it needs (see scripts/android-build.mjs). MainActivity
 * looks this class up by name and carries on without it, and the page then shows no button. To
 * remove the feature from every build, delete this file, src/updates.js and src/updates.css, the
 * marked lines in AndroidManifest.xml, and the lines that use updates.js in src/about.js.
 */
public final class GitHubUpdater {
    private static final String TAG = "OfflineChessUpdates";
    private static final String REPOSITORY = "adityaarunsinghal/offline-chess";
    private static final String LATEST_RELEASE = "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
    private static final String RELEASES_PAGE = "https://github.com/" + REPOSITORY + "/releases/";
    private static final String DOWNLOADS = "https://github.com/" + REPOSITORY + "/releases/download/";
    private static final String ASSET = "offline-chess.apk";
    // Release tags are vMAJOR.MINOR.PATCH, and the version code is built from them the same way
    // scripts/android-build.mjs builds it.
    private static final Pattern RELEASE_TAG = Pattern.compile("v([0-9]{1,4})\\.([0-9]{1,3})\\.([0-9]{1,3})");
    private static final Pattern DIGEST = Pattern.compile("sha256:([0-9a-f]{64})");
    private static final long LARGEST_APK = 64L * 1024 * 1024;
    private static final int LARGEST_ANSWER = 1024 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;
    // However slowly the bytes arrive, a check or a download gives up after this long.
    private static final long DEADLINE_MS = 10 * 60 * 1000;
    // A debuggable build (npm run android -- --debug) started with this extra asks the given
    // address on the emulator's host or on the device itself instead of GitHub, so the emulator
    // check can serve releases of its own. Release builds ignore it.
    private static final String TEST_SOURCE = "updateSource";
    private static final Set<String> TEST_HOSTS = new HashSet<>(Arrays.asList("10.0.2.2", "127.0.0.1", "localhost"));
    // Downloads and sessions left by an earlier process are cleared once, not by every Activity.
    private static boolean tidied;

    private final Activity activity;
    private final WebView page;
    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final String source;
    private final boolean testing;
    private final File folder;
    private final Application.ActivityLifecycleCallbacks lifecycle;
    // Everything below is read and written on the main thread only.
    private volatile String stateJson;
    private Release found;
    private File verified;
    private boolean busy;
    private boolean awaitingPermission;
    private boolean closed;
    private BroadcastReceiver receiver;
    // The install session waiting for the person's answer, and Android's screen that asks it.
    private int session = -1;
    private Intent confirmation;

    /** Called by MainActivity, by name, before the page loads. */
    public static void attach(Activity activity, WebView page) {
        GitHubUpdater updater = new GitHubUpdater(activity, page);
        page.addJavascriptInterface(updater.new Bridge(), "OfflineChessUpdates");
    }

    private GitHubUpdater(Activity activity, WebView page) {
        this.activity = activity;
        this.page = page;
        app = activity.getApplicationContext();
        boolean debuggable = (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        String override = debuggable ? activity.getIntent().getStringExtra(TEST_SOURCE) : null;
        if (override != null && !TEST_HOSTS.contains(Uri.parse(override).getHost())) override = null;
        testing = override != null;
        source = testing ? override : LATEST_RELEASE;
        folder = new File(app.getCacheDir(), "updates");
        stateJson = state("idle").toString();
        // A download from an earlier process is either installed by now or no longer wanted.
        if (!tidied) {
            tidied = true;
            work.execute(this::clearDownloads);
            abandonEarlierSessions();
        }
        lifecycle = new Lifecycle();
        activity.getApplication().registerActivityLifecycleCallbacks(lifecycle);
    }

    /** What the page can ask, as window.OfflineChessUpdates. Each call is ignored while busy. */
    private final class Bridge {
        @JavascriptInterface
        public String state() {
            return stateJson;
        }

        @JavascriptInterface
        public void check() {
            main.post(GitHubUpdater.this::check);
        }

        @JavascriptInterface
        public void install() {
            main.post(GitHubUpdater.this::install);
        }

        @JavascriptInterface
        public void allowInstalls() {
            main.post(GitHubUpdater.this::openInstallSetting);
        }

        @JavascriptInterface
        public void openReleasePage() {
            main.post(GitHubUpdater.this::openReleasePage);
        }
    }

    /** The newer release the last check found. */
    private static final class Release {
        final String version;
        final long code;
        final String apk;
        final long size;
        final String sha256;
        final String page;

        Release(String version, long code, String apk, long size, String sha256, String page) {
            this.version = version;
            this.code = code;
            this.apk = apk;
            this.size = size;
            this.sha256 = sha256;
            this.page = page;
        }
    }

    // The page's own requests come only from the bundled origin; nothing else may drive this.
    private boolean fromPage() {
        if (closed) return false;
        String url = page.getUrl();
        return url != null && url.startsWith("https://appassets.androidplatform.net/");
    }

    private void check() {
        if (!fromPage() || busy) return;
        busy = true;
        publish(state("checking"));
        work.execute(() -> {
            Release release = null;
            JSONObject next;
            try {
                release = latestRelease();
                long installed = installedVersionCode();
                next = release.code > installed
                    ? state("available", "version", release.version, "size", release.size)
                    : state("current", "version", release.version);
                if (release.code <= installed) release = null;
            } catch (Exception error) {
                next = failure("check", error);
            }
            final Release newer = release;
            final JSONObject result = next;
            main.post(() -> {
                busy = false;
                // A different release replaces the download and the confirmation of the earlier one.
                if (newer == null || found == null || newer.code != found.code) {
                    verified = null;
                    confirmation = null;
                }
                found = newer;
                publish(result);
            });
        });
    }

    private void install() {
        if (!fromPage() || busy) return;
        if (found == null) {
            check();
            return;
        }
        if (confirmation != null) {
            try {
                activity.startActivity(confirmation);
                return;
            } catch (ActivityNotFoundException | SecurityException error) {
                confirmation = null;
            }
        }
        if (verified != null && verified.exists()) {
            requestInstall();
            return;
        }
        busy = true;
        final Release release = found;
        publish(state("downloading", "version", release.version, "size", release.size, "received", 0));
        work.execute(() -> {
            try {
                File apk = download(release);
                main.post(() -> publish(state("verifying", "version", release.version)));
                try {
                    checkPackage(apk);
                } catch (Exception rejected) {
                    apk.delete();
                    throw rejected;
                }
                main.post(() -> {
                    busy = false;
                    verified = apk;
                    requestInstall();
                });
            } catch (Exception error) {
                main.post(() -> {
                    busy = false;
                    publish(failure("install", error));
                });
            }
        });
    }

    // Android lets an app install packages only once the person allows it for that app.
    private void requestInstall() {
        if (closed || found == null) return;
        if (!app.getPackageManager().canRequestPackageInstalls()) {
            publish(state("permission", "version", found.version));
            return;
        }
        commitSession();
    }

    private void openInstallSetting() {
        if (!fromPage() || busy || found == null || verified == null) return;
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + app.getPackageName()));
        try {
            awaitingPermission = true;
            activity.startActivity(intent);
        } catch (ActivityNotFoundException error) {
            awaitingPermission = false;
            publish(state("failed", "during", "install", "reason", "settings"));
        }
    }

    // Back from Android's setting for installing unknown apps.
    private void resumed() {
        if (!awaitingPermission || closed) return;
        awaitingPermission = false;
        if (found == null || verified == null) return;
        if (app.getPackageManager().canRequestPackageInstalls()) commitSession();
        else publish(state("permission", "version", found.version, "denied", true));
    }

    private void commitSession() {
        busy = true;
        final File apk = verified;
        final Release release = found;
        final int previous = session;
        session = -1;
        confirmation = null;
        publish(state("confirming", "version", release.version));
        work.execute(() -> {
            try {
                PackageInstaller installer = app.getPackageManager().getPackageInstaller();
                if (previous != -1) abandon(installer, previous);
                PackageInstaller.SessionParams params =
                    new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(app.getPackageName());
                params.setSize(apk.length());
                if (Build.VERSION.SDK_INT >= 31) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
                }
                int id = installer.createSession(params);
                PackageInstaller.Session opened = installer.openSession(id);
                try {
                    try (InputStream input = new FileInputStream(apk);
                         OutputStream output = opened.openWrite(ASSET, 0, apk.length())) {
                        copy(input, output);
                        opened.fsync(output);
                    }
                    // Posted before the commit, so it runs before any status for this session.
                    main.post(() -> session = id);
                    opened.commit(statusReceiver(id));
                } catch (IOException | RuntimeException error) {
                    opened.abandon();
                    throw error;
                } finally {
                    opened.close();
                }
            } catch (Exception error) {
                main.post(() -> {
                    busy = false;
                    publish(failure("install", error));
                });
            }
        });
    }

    // Android reports the session's progress to this receiver. Its action is new for every
    // session, so no other app can address it, and from Android 13 it is not exported either.
    private IntentSender statusReceiver(int session) {
        final String action = app.getPackageName() + ".UPDATE_STATUS." + UUID.randomUUID();
        final BroadcastReceiver status = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                onStatus(intent);
            }
        };
        main.post(() -> {
            unregisterReceiver();
            receiver = status;
            if (closed) unregisterReceiver();
        });
        IntentFilter filter = new IntentFilter(action);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(status, filter, Context.RECEIVER_NOT_EXPORTED);
        else app.registerReceiver(status, filter);
        Intent intent = new Intent(action).setPackage(app.getPackageName());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(app, session, intent, flags).getIntentSender();
    }

    @SuppressWarnings("deprecation")
    private void onStatus(Intent intent) {
        if (closed || found == null) return;
        // Only the session this updater committed, whose action no other app can know.
        if (session == -1 || intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != session) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String version = found.version;
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // The typed getter misbehaves on Android 13 (b/232589966), so it is used from 14 on.
            Object extra = Build.VERSION.SDK_INT >= 34
                ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                : intent.getParcelableExtra(Intent.EXTRA_INTENT);
            Intent confirm = extra instanceof Intent ? (Intent) extra : null;
            // Only Android's own confirmation screen for this install is started, with no access
            // to this app's files.
            if (confirm == null || confirm.getAction() == null
                || !confirm.getAction().startsWith("android.content.pm.action.CONFIRM_")) {
                finishSession(state("failed", "during", "install", "reason", "install"));
                return;
            }
            confirm.setFlags(confirm.getFlags() & ~(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION));
            confirmation = confirm;
            try {
                activity.startActivity(confirm);
                // The person may leave the confirmation without answering; they can start again.
                busy = false;
                publish(state("confirming", "version", version));
            } catch (ActivityNotFoundException | SecurityException error) {
                finishSession(state("failed", "during", "install", "reason", "install"));
            }
        } else if (status == PackageInstaller.STATUS_SUCCESS) {
            // Android normally stops the app as it replaces it, so this is rarely seen.
            finishSession(state("installed", "version", version));
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            finishSession(state("cancelled", "version", version));
        } else {
            Log.w(TAG, "Install failed: " + status + " " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
            finishSession(state("failed", "during", "install", "reason", "install"));
        }
    }

    private void finishSession(JSONObject next) {
        busy = false;
        session = -1;
        confirmation = null;
        unregisterReceiver();
        publish(next);
    }

    private void openReleasePage() {
        if (!fromPage()) return;
        String address = found != null ? found.page : RELEASES_PAGE + "latest";
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            activity.startActivity(view);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(activity, "No browser is installed to open " + address, Toast.LENGTH_LONG).show();
        }
    }

    // --- GitHub ---

    private Release latestRelease() throws IOException, JSONException, Unexpected {
        HttpURLConnection connection = open(source);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        connection.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
        JSONObject release;
        try {
            int code = connection.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) throw new Unexpected("GitHub answered " + code);
            release = new JSONObject(readText(connection.getInputStream(), System.currentTimeMillis() + DEADLINE_MS));
        } finally {
            connection.disconnect();
        }
        String tag = release.getString("tag_name");
        Matcher parts = RELEASE_TAG.matcher(tag);
        if (!parts.matches()) throw new Unexpected("Unexpected release tag " + tag);
        long code = Long.parseLong(parts.group(1)) * 1000000 + Long.parseLong(parts.group(2)) * 1000
            + Long.parseLong(parts.group(3));
        String version = tag.substring(1);
        JSONArray assets = release.getJSONArray("assets");
        for (int index = 0; index < assets.length(); index++) {
            JSONObject asset = assets.getJSONObject(index);
            if (!ASSET.equals(asset.optString("name"))) continue;
            String apk = asset.getString("browser_download_url");
            if (!testing && !apk.equals(DOWNLOADS + tag + "/" + ASSET)) throw new Unexpected("Unexpected address " + apk);
            long size = asset.getLong("size");
            if (size <= 0 || size > LARGEST_APK) throw new Unexpected("Unexpected size " + size);
            String sha256 = null;
            if (!asset.isNull("digest") && asset.has("digest")) {
                Matcher digest = DIGEST.matcher(asset.getString("digest"));
                if (!digest.matches()) throw new Unexpected("Unexpected digest");
                sha256 = digest.group(1);
            }
            if (sha256 == null) throw new Unexpected("The release gives no SHA-256 for " + ASSET);
            // Built from the tag, which matched RELEASE_TAG, rather than taken from the answer.
            return new Release(version, code, apk, size, sha256, RELEASES_PAGE + "tag/" + tag);
        }
        throw new Unexpected("The release has no " + ASSET);
    }

    private File download(Release release) throws IOException, Unexpected, Mismatch, NoSuchAlgorithmException {
        clearDownloads();
        if (!folder.isDirectory() && !folder.mkdirs()) throw new StorageError(new IOException("Cannot create " + folder));
        File partial = new File(folder, "download.part");
        File target = new File(folder, fileName(release));
        MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
        long deadline = System.currentTimeMillis() + DEADLINE_MS;
        HttpURLConnection connection = open(release.apk);
        connection.setRequestProperty("Accept", "application/octet-stream");
        long received = 0;
        boolean kept = false;
        try {
            int code = connection.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) throw new Unexpected("GitHub answered " + code);
            long announced = connection.getContentLengthLong();
            if (announced > 0 && announced != release.size) throw new Mismatch("Length " + announced);
            OutputStream output;
            try {
                output = new FileOutputStream(partial);
            } catch (IOException error) {
                throw new StorageError(error);
            }
            int reported = -1;
            try (InputStream input = connection.getInputStream(); OutputStream file = output) {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    received += count;
                    if (received > release.size) throw new Mismatch("Longer than " + release.size);
                    if (System.currentTimeMillis() > deadline) throw new InterruptedIOException("Too slow");
                    sha256.update(buffer, 0, count);
                    try {
                        file.write(buffer, 0, count);
                    } catch (IOException error) {
                        throw new StorageError(error);
                    }
                    int percent = (int) (received * 100 / release.size);
                    if (percent / 5 != reported / 5) {
                        reported = percent;
                        final long sofar = received;
                        main.post(() -> publish(state("downloading", "version", release.version,
                            "size", release.size, "received", sofar)));
                    }
                }
            }
            if (received != release.size) throw new Mismatch("Received " + received + " of " + release.size);
            if (!release.sha256.equals(hex(sha256.digest()))) throw new Mismatch("SHA-256");
            if (!partial.renameTo(target)) throw new StorageError(new IOException("Cannot keep " + target));
            kept = true;
            return target;
        } finally {
            connection.disconnect();
            if (!kept) partial.delete();
        }
    }

    // The download must be this app, newer than this installation and signed by the same key.
    // Android checks the key again when it installs.
    private void checkPackage(File apk) throws Mismatch, PackageManager.NameNotFoundException {
        PackageManager manager = app.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        int archiveFlags = flags;
        // Android 9 and 10 collect archive certificates only with GET_SIGNATURES, then return
        // SigningInfo when GET_SIGNING_CERTIFICATES is also set. Installed packages need only flags.
        if (Build.VERSION.SDK_INT == 28 || Build.VERSION.SDK_INT == 29) {
            archiveFlags |= PackageManager.GET_SIGNATURES;
        }
        PackageInfo archive = manager.getPackageArchiveInfo(apk.getPath(), archiveFlags);
        if (archive == null) throw new Mismatch("Not an Android package");
        if (!app.getPackageName().equals(archive.packageName)) throw new Mismatch("Package " + archive.packageName);
        if (versionCode(archive) <= installedVersionCode()) throw new Mismatch("Not newer");
        Set<Signature> theirs = signers(archive);
        Set<Signature> ours = signers(manager.getPackageInfo(app.getPackageName(), flags));
        // Before Android 9 an archive may not report its signers; Android still compares them.
        if (theirs.isEmpty() && Build.VERSION.SDK_INT < 28) return;
        if (ours.isEmpty() || theirs.isEmpty()) throw new Mismatch("No signer to compare");
        // A later release signed with a rotated key carries this installation's key in its lineage.
        if (!theirs.equals(ours) && !lineage(archive).containsAll(ours)) throw new Mismatch("Signed by another key");
    }

    private static Set<Signature> lineage(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28 || info.signingInfo == null || info.signingInfo.hasMultipleSigners()) {
            return new HashSet<>();
        }
        Signature[] history = info.signingInfo.getSigningCertificateHistory();
        return history == null ? new HashSet<>() : new HashSet<>(Arrays.asList(history));
    }

    @SuppressWarnings("deprecation")
    private static Set<Signature> signers(PackageInfo info) {
        Signature[] list = null;
        if (Build.VERSION.SDK_INT >= 28) {
            SigningInfo signing = info.signingInfo;
            if (signing != null) list = signing.getApkContentsSigners();
        } else {
            list = info.signatures;
        }
        return list == null ? new HashSet<>() : new HashSet<>(Arrays.asList(list));
    }

    // --- Helpers ---

    private HttpURLConnection open(String address) throws IOException {
        URL url = new URL(address);
        if (!testing && !"https".equals(url.getProtocol())) throw new IOException("Not HTTPS: " + address);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
        connection.setReadTimeout(READ_TIMEOUT_MS);
        // Redirects stay on HTTPS: HttpURLConnection never follows one to another protocol.
        connection.setInstanceFollowRedirects(true);
        connection.setUseCaches(false);
        connection.setRequestProperty("User-Agent", "OfflineChess/" + installedVersionName());
        return connection;
    }

    private static String readText(InputStream input, long deadline) throws IOException, Unexpected {
        try (InputStream stream = input) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int count;
            while ((count = stream.read(buffer)) != -1) {
                text.write(buffer, 0, count);
                if (text.size() > LARGEST_ANSWER) throw new Unexpected("Answer too long");
                if (System.currentTimeMillis() > deadline) throw new InterruptedIOException("Too slow");
            }
            return new String(text.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static void copy(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[65536];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) text.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return text.toString();
    }

    private static String fileName(Release release) {
        return "offline-chess-" + release.code + ".apk";
    }

    private void clearDownloads() {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) file.delete();
    }

    private static void abandon(PackageInstaller installer, int id) {
        try {
            installer.abandonSession(id);
        } catch (RuntimeException alreadyFinished) {
            // The session ended on its own.
        }
    }

    private void abandonEarlierSessions() {
        try {
            PackageInstaller installer = app.getPackageManager().getPackageInstaller();
            for (PackageInstaller.SessionInfo session : installer.getMySessions()) {
                installer.abandonSession(session.getSessionId());
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "Could not abandon earlier sessions", error);
        }
    }

    @SuppressWarnings("deprecation")
    private long installedVersionCode() throws PackageManager.NameNotFoundException {
        return versionCode(app.getPackageManager().getPackageInfo(app.getPackageName(), 0));
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private String installedVersionName() {
        try {
            return app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException error) {
            return "unknown";
        }
    }

    private static JSONObject state(String name, Object... pairs) {
        JSONObject state = new JSONObject();
        try {
            state.put("state", name);
            for (int index = 0; index + 1 < pairs.length; index += 2) state.put((String) pairs[index], pairs[index + 1]);
        } catch (JSONException error) {
            throw new IllegalArgumentException(error);
        }
        return state;
    }

    private static JSONObject failure(String during, Exception error) {
        String reason;
        if (error instanceof StorageError) reason = "storage";
        else if (error instanceof Mismatch) reason = "mismatch";
        else if (error instanceof UnknownHostException || error instanceof ConnectException
            || error instanceof NoRouteToHostException || error instanceof InterruptedIOException
            || error instanceof SSLException) reason = "offline";
        else if (error instanceof Unexpected || error instanceof JSONException) reason = "server";
        else if (error instanceof IOException) reason = "offline";
        else reason = "install";
        Log.w(TAG, during + " failed (" + reason + ")", error);
        return state("failed", "during", during, "reason", reason);
    }

    // Native state goes to the page as a DOM event; the JSON holds only fixed keys and values
    // this class produced, and the version string matched RELEASE_TAG.
    private void publish(JSONObject state) {
        if (closed) return;
        String json = state.toString();
        stateJson = json;
        page.evaluateJavascript("window.dispatchEvent(new CustomEvent('offlinechess-update',{detail:" + json + "}))", null);
    }

    private void unregisterReceiver() {
        if (receiver == null) return;
        try {
            app.unregisterReceiver(receiver);
        } catch (IllegalArgumentException alreadyGone) {
            // Nothing to do.
        }
        receiver = null;
    }

    private final class Lifecycle implements Application.ActivityLifecycleCallbacks {
        @Override public void onActivityResumed(Activity resumed) {
            if (resumed == activity) resumed();
        }

        @Override public void onActivityDestroyed(Activity destroyed) {
            if (destroyed != activity) return;
            closed = true;
            unregisterReceiver();
            work.shutdownNow();
            activity.getApplication().unregisterActivityLifecycleCallbacks(this);
        }

        @Override public void onActivityCreated(Activity created, Bundle state) { }
        @Override public void onActivityStarted(Activity started) { }
        @Override public void onActivityPaused(Activity paused) { }
        @Override public void onActivityStopped(Activity stopped) { }
        @Override public void onActivitySaveInstanceState(Activity saved, Bundle state) { }
    }

    /** GitHub answered with something other than the release this class expects. */
    private static final class Unexpected extends Exception {
        Unexpected(String message) { super(message); }
    }

    /** The download is not the release GitHub described, or not an update of this app. */
    private static final class Mismatch extends Exception {
        Mismatch(String message) { super(message); }
    }

    /** The device could not store the download. */
    private static final class StorageError extends IOException {
        StorageError(IOException cause) { super(cause.getMessage(), cause); }
    }
}
