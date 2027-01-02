package io.github.engineemomo.yixu;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The whole app: one window with a web view that shows the web app out of this package. Everything a person sees and does is the
 * web app (apps/mobile). This class does what a browser would do around a page and a bare web view does not:
 * the picker and the camera behind a file input, the back key, links that lead out of the app, light and dark with the phone,
 * a video over the whole screen, and a page whose process the system took away. Saving, sharing and copying is in Bridge, a newer
 * version of the app in Update.
 */
public final class MainActivity extends Activity {
    /**
     * The oldest web view the web app runs on: its code uses parts of the language that came with Chrome 92. On an older one the page
     * would stay empty without a word, so the app says what is wrong instead.
     */
    static final int OLDEST_WEB_VIEW = 92;
    private static final int CHOOSE = 1;
    /** A page that dies again so soon after it was opened would die for ever. */
    private static final long DIED_AT_ONCE = 10_000;

    private FrameLayout frame;
    private WebView web;
    private Assets assets;
    private Bridge bridge;
    /** The page's file input that waits for an answer, and the place the camera writes to when it was asked for a photo. */
    private ValueCallback<Uri[]> waiting;
    private Uri shot;
    /** What the page shows over the whole screen (a video), and the way to tell the page that this is over. */
    private View whole;
    private WebChromeClient.CustomViewCallback wholeOver;
    private long opened;
    private int night;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        frame = new FrameLayout(this);
        setContentView(frame);
        assets = new Assets(getAssets());
        bridge = new Bridge(this);
        night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        Files.tidy(this);
        colours();
        open();
    }

    /** The version of Chrome that the phone's web view is built from, as the web view says it to web sites. 0: there is no web view; -1: it does not say. */
    private int webViewVersion() {
        String agent;
        try { agent = WebSettings.getDefaultUserAgent(this); } catch (RuntimeException none) { return 0; }
        Matcher found = Pattern.compile("Chrome/(\\d+)").matcher(agent == null ? "" : agent);
        return found.find() ? Integer.parseInt(found.group(1)) : -1;
    }

    private void open() {
        int version = webViewVersion();
        if (version == 0) { say(getString(R.string.no_web_view)); return; }
        if (version > 0 && version < OLDEST_WEB_VIEW) { say(getString(R.string.old_web_view, version)); return; }
        try { web = new WebView(this); } catch (RuntimeException none) { say(getString(R.string.no_web_view)); return; }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // The page gets its files from Assets and nowhere else: not from the phone's files, not from other apps.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setGeolocationEnabled(false);
        settings.setSafeBrowsingEnabled(false);
        settings.setSupportZoom(false);
        settings.setSupportMultipleWindows(false);
        pageLook();
        // The web app signs in with a token that it sends itself. Cookies are used for nothing.
        CookieManager.getInstance().setAcceptCookie(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        // Only a package that was built for testing can be looked into from a computer.
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(getColor(R.color.page));
        web.addJavascriptInterface(bridge, "YixuShell");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        frame.removeAllViews();
        frame.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        opened = SystemClock.elapsedRealtime();
        web.loadUrl(Assets.ORIGIN + "/");
    }

    private void close() {
        leaveWholeScreen();
        if (web == null) return;
        frame.removeView(web);
        web.destroy();
        web = null;
    }

    /** A sentence in place of the app, when the app cannot be shown. */
    private void say(String words) {
        close();
        TextView text = new TextView(this);
        text.setText(words);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        text.setLineSpacing(0, 1.4f);
        text.setGravity(Gravity.CENTER);
        int edge = Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, 32, getResources().getDisplayMetrics()));
        text.setPadding(edge, edge, edge, edge);
        frame.removeAllViews();
        frame.addView(text, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    /** The window and the bars of the system in the colour of the page, light or dark. */
    private void colours() {
        boolean dark = night == Configuration.UI_MODE_NIGHT_YES;
        int page = getColor(R.color.page);
        Window window = getWindow();
        window.setStatusBarColor(page);
        window.setNavigationBarColor(page);
        window.setBackgroundDrawable(new ColorDrawable(page));
        // While a video has the whole screen the bars stay away; they come back with a swipe from the edge and leave again.
        window.getDecorView().setSystemUiVisibility(whole != null ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            : dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        if (web != null) web.setBackgroundColor(page);
        pageLook();
    }

    /**
     * Light or dark for the page. From Android 13 on the web view reads it from the window's look by itself. Before that it has to
     * be told. The page has a dark look of its own and says so (color-scheme in index.html), and a web view that is told "dark"
     * then shows that look and leaves the colours alone; it would darken a page that has none by its own rules.
     */
    @SuppressWarnings("deprecation")
    private void pageLook() {
        if (web == null || Build.VERSION.SDK_INT >= 33) return;
        web.getSettings().setForceDark(night == Configuration.UI_MODE_NIGHT_YES ? WebSettings.FORCE_DARK_ON : WebSettings.FORCE_DARK_OFF);
    }

    /**
     * The phone was switched between light and dark while the app is open, or its font size was changed. Android would build the window
     * anew for that, and with it the page; instead the window takes the other look itself, and the web view is told once more, after the
     * look has changed, so that the page follows. How large the letters are the web view asks the phone only once, when it is made.
     */
    @Override public void onConfigurationChanged(Configuration now) {
        super.onConfigurationChanged(now);
        if (web != null) web.getSettings().setTextZoom(Math.round(now.fontScale * 100));
        int mode = now.uiMode & Configuration.UI_MODE_NIGHT_MASK;
        if (mode == night) return;
        night = mode;
        getTheme().applyStyle(R.style.App, true);
        colours();
        if (web != null) web.dispatchConfigurationChanged(now);
    }

    @Override protected void onStart() { super.onStart(); if (web != null) web.onResume(); Update.of(this).entered(this); }
    @Override protected void onStop() { Update.of(this).left(this); if (web != null) web.onPause(); super.onStop(); }
    @Override protected void onDestroy() { close(); super.onDestroy(); }

    /**
     * Back ends a video over the whole screen, closes what is open in the page and goes back through its screens, as in a browser.
     * At the first screen it leaves the app without ending it.
     */
    @Override public void onBackPressed() {
        if (whole != null) leaveWholeScreen();
        else if (web != null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    /** Takes away what the page showed over the whole screen, and tells the page so. */
    private void leaveWholeScreen() {
        if (whole == null) return;
        frame.removeView(whole);
        whole = null;
        WebChromeClient.CustomViewCallback over = wholeOver;
        wholeOver = null;
        colours();
        if (over != null) over.onCustomViewHidden();
    }

    private static boolean ours(Uri address) { return "https".equals(address.getScheme()) && Assets.HOST.equals(address.getHost()) && address.getPort() == -1; }

    private final class Pages extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri address = request.getUrl();
            if (ours(address)) return assets.answer(request.getMethod(), address.getPath());
            // No page of another origin is ever shown in this window, whatever asked for it. What the page asks of a server goes on to the network.
            return request.isForMainFrame() ? Assets.nothing(403, "Forbidden") : null;
        }

        /** A link that leads out of the app opens in the phone's browser. */
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri address = request.getUrl();
            if (ours(address)) return false;
            if (request.isForMainFrame() && ("https".equals(address.getScheme()) || "http".equals(address.getScheme()))) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, address).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (RuntimeException none) { /* A phone without a browser: the link stays closed. */ }
            }
            return true;
        }

        /** The system took the page's process away to free memory, or it broke. Without an answer here Android would end the whole app. */
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web) return true;
            boolean atOnce = SystemClock.elapsedRealtime() - opened < DIED_AT_ONCE;
            if (waiting != null) { waiting = null; shot = null; }
            if (atOnce) say(getString(R.string.broken)); else { close(); open(); }
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> answer, FileChooserParams asked) { return choose(answer, asked); }

        /** The page wants the whole screen for something, a video as a rule: the web view hands over the view that shows it. Without this the button for it in the page does nothing. */
        @Override public void onShowCustomView(View view, CustomViewCallback over) {
            if (whole != null) { over.onCustomViewHidden(); return; }
            whole = view;
            wholeOver = over;
            view.setBackgroundColor(Color.BLACK);
            frame.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            colours();
        }

        /** The page gave the whole screen back by itself: the video ended it, or its own button was pressed. */
        @Override public void onHideCustomView() { leaveWholeScreen(); }
    }

    private static boolean all(String[] types, String start) {
        if (types == null || types.length == 0) return false;
        for (String type : types) if (type == null || !type.startsWith(start)) return false;
        return true;
    }

    /**
     * A file input of the page was tapped. With "capture" on it the page wants a new photo: the phone's camera app takes it and writes
     * it into a file of this app, so the app itself needs no permission for the camera. Otherwise the phone's own picker opens;
     * it shows only pictures or only videos when that is all the page takes.
     */
    private boolean choose(ValueCallback<Uri[]> answer, WebChromeClient.FileChooserParams asked) {
        if (waiting != null) waiting.onReceiveValue(null);
        waiting = answer;
        shot = null;
        String[] types = asked.getAcceptTypes();
        boolean pictures = all(types, "image/"), videos = all(types, "video/");
        Intent ask;
        int missing;
        try {
            if (asked.isCaptureEnabled() && pictures) {
                String name = Files.name();
                File empty = Files.shotFile(this, name);
                if (!empty.createNewFile()) throw new IOException("the place for the photo is taken");
                shot = Files.shotAddress(this, name);
                ask = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, shot).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                ask.setClipData(ClipData.newRawUri("", shot));
                missing = R.string.no_camera;
            } else {
                ask = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE);
                if (pictures || videos) {
                    ask.setType(types.length == 1 ? types[0] : pictures ? "image/*" : "video/*");
                    if (types.length > 1) ask.putExtra(Intent.EXTRA_MIME_TYPES, types);
                } else ask.setType("*/*");
                if (asked.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) ask.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                missing = R.string.no_picker;
            }
            try { startActivityForResult(ask, CHOOSE); } catch (ActivityNotFoundException | SecurityException none) {
                Toast.makeText(this, missing, Toast.LENGTH_SHORT).show();
                throw new IOException(none);
            }
        } catch (IOException failed) {
            waiting = null;
            shot = null;
            answer.onReceiveValue(null);
        }
        return true;
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request != CHOOSE) { super.onActivityResult(request, result, data); return; }
        ValueCallback<Uri[]> answer = waiting;
        Uri taken = shot;
        waiting = null;
        shot = null;
        if (answer == null) return;
        List<Uri> chosen = new ArrayList<>();
        if (result == RESULT_OK && taken != null) chosen.add(taken);
        else if (result == RESULT_OK && data != null) {
            ClipData several = data.getClipData();
            if (several != null) for (int at = 0; at < several.getItemCount(); at++) { Uri one = several.getItemAt(at).getUri(); if (one != null) chosen.add(one); }
            if (chosen.isEmpty() && data.getData() != null) chosen.add(data.getData());
        }
        // Nothing chosen is said with null: the page then knows that the picker was closed.
        answer.onReceiveValue(chosen.isEmpty() ? null : chosen.toArray(new Uri[0]));
    }

    /** Opens the system's share sheet with a file of this app. Called by Bridge. */
    void share(Uri file, String type, String heading) {
        Intent send = new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, file).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        // With the address as a clip the receiving app may read it, and the sheet shows the picture.
        send.setClipData(ClipData.newUri(getContentResolver(), heading, file));
        if (!heading.isEmpty()) send.putExtra(Intent.EXTRA_TITLE, heading);
        try { startActivity(Intent.createChooser(send, null)); } catch (RuntimeException failed) { Toast.makeText(this, R.string.no_share, Toast.LENGTH_SHORT).show(); }
    }

    /**
     * Whether the screen stays on although nobody touches it. A flag of the window, not setKeepScreenOn of a view: when an app is left and
     * comes back, Android writes what its views wish for into the window, and there it stays when they no longer do. Called by Update.
     */
    void stayLit(boolean lit) {
        int flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
        runOnUiThread(() -> { if (lit) getWindow().addFlags(flag); else getWindow().clearFlags(flag); });
    }

    /**
     * Opens the phone's own installer with a newer version of this app. It asks the person, and the first time it leads to the setting that
     * lets this app ask for that. It is a task of its own: this app ends when it is replaced, and the installer has to stay to say so. Called by Update.
     */
    void install(Uri file) {
        Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(file, Files.type(".apk")).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(open); } catch (RuntimeException none) { Toast.makeText(this, R.string.no_installer, Toast.LENGTH_SHORT).show(); }
    }
}
