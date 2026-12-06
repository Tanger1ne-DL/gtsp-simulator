package com.xiaoyanzi.stronghold;

import android.annotation.TargetApi;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.ConsoleMessage;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;

/**
 * Single-WebView app hosting the virtual origin https://gts.local. No network
 * content is loaded into the WebView; external HTTPS links leave to the system
 * browser after confirmation.
 */
public final class MainActivity extends Activity {

    private static final String LOCAL_HOST = LocalContentClient.HOST;
    private static final String BAIDU_NETDISK_PACKAGE = "com.baidu.netdisk";
    private static final String BAIDU_DOWNLOAD_URL = "https://pan.baidu.com/download#android";

    private WebView webView;
    private PackStore packStore;
    private GTSPNative nativeBridge;
    private LocalContentClient contentClient;

    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private File pendingInstallFile;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        GLog.init(this);
        enableCleartextTestModeIfMarked();
        packStore = new PackStore(this);
        // Watchdog: three launches without a successfully loaded main page roll
        // back one layer (or deactivate a single unusable base layer).
        packStore.beginBoot();
        contentClient = new LocalContentClient(this, packStore);
        createWebView();
        nativeBridge = new GTSPNative(this, webView, packStore);
        webView.addJavascriptInterface(nativeBridge, GTSPNative.JS_NAME);
        loadInitialPage();
        hideSystemBars();
    }

    private void enableCleartextTestModeIfMarked() {
        InputStream in = null;
        try {
            in = getAssets().open("web/allow-cleartext.flag");
            Downloader.setAllowPrivateCleartext(true);
            GLog.w("test build: private LAN HTTP downloads enabled (-AllowCleartext)");
        } catch (IOException ignored) {
            Downloader.setAllowPrivateCleartext(false);
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private void createWebView() {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(6, 9, 12));
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setGeolocationEnabled(false);
        settings.setSaveFormData(false);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view,
                                                              WebResourceRequest request) {
                return contentClient.handle(request.getUrl(), request.getMethod());
            }

            @SuppressWarnings("deprecation")
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                return contentClient.handle(Uri.parse(url), "GET");
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavigation(Uri.parse(url));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                GLog.i("page finished: " + url);
                if (url != null && url.startsWith("https://" + LOCAL_HOST + "/")) {
                    packStore.bootSucceeded();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                if (request.isForMainFrame()) {
                    GLog.w("main frame error " + request.getUrl() + ": "
                            + (error == null ? "?" : error.getDescription()));
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler,
                                           android.net.http.SslError error) {
                GLog.w("SSL error rejected for " + (error == null ? "?" : error.getUrl()));
                handler.cancel();
            }

            @TargetApi(26)
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                GLog.e("WebView renderer gone (crashed="
                        + (detail != null && detail.didCrash()) + ")", null);
                recreateWebView();
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
                hideSystemBars();
            }

            @Override
            public void onHideCustomView() {
                hideCustomView();
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                if (consoleMessage != null) {
                    GLog.i("console: " + consoleMessage.message()
                            + " @" + consoleMessage.sourceId() + ":"
                            + consoleMessage.lineNumber());
                }
                return true;
            }
        });

        applyImeInsets();
        setContentView(webView);
    }

    private void recreateWebView() {
        ViewGroup parent = (ViewGroup) webView.getParent();
        if (parent != null) {
            parent.removeView(webView);
        }
        webView.removeJavascriptInterface(GTSPNative.JS_NAME);
        webView.destroy();
        createWebView();
        if (nativeBridge != null) {
            webView.addJavascriptInterface(nativeBridge, GTSPNative.JS_NAME);
        }
        loadInitialPage();
    }

    private void loadInitialPage() {
        String url = packStore.hasValidPack()
                ? LocalContentClient.URL_INDEX : LocalContentClient.URL_SETUP;
        GLog.i("loading " + url + " (hasPack=" + packStore.hasValidPack() + ")");
        webView.loadUrl(url);
    }

    private void hideCustomView() {
        if (customView == null) {
            return;
        }
        FrameLayout decor = (FrameLayout) getWindow().getDecorView();
        decor.removeView(customView);
        customView = null;
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }
        showSystemBars();
    }

    private boolean handleNavigation(Uri uri) {
        if (uri == null) {
            return true;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        String host = uri.getHost() == null ? "" : uri.getHost();
        if ("https".equals(scheme) && LOCAL_HOST.equalsIgnoreCase(host)) {
            return false; // handled by shouldInterceptRequest
        }
        if ("https".equals(scheme)) {
            confirmOpenExternal(uri);
            return true;
        }
        if ("http".equals(scheme)) {
            toast("仅允许打开 HTTPS 外部链接");
            return true;
        }
        toast("已拦截不受支持的链接");
        return true;
    }

    private void confirmOpenExternal(final Uri uri) {
        new AlertDialog.Builder(this)
                .setTitle("打开外部链接")
                .setMessage(uri.toString())
                .setPositiveButton("用浏览器打开", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        openInBrowser(uri);
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void openInBrowser(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            toast("没有可用的浏览器");
        } catch (Exception e) {
            GLog.e("cannot open browser", e);
            toast("无法打开浏览器");
        }
    }

    /**
     * Baidu's mobile share page redirects to bdnetdisk:// on its own. Without
     * the Baidu Netdisk app that lands on ERR_UNKNOWN_URL_SCHEME, so explain
     * the requirement instead of dropping the user into a broken page.
     */
    String openBaiduShare(final String url) {
        final boolean installed = isPackageInstalled(BAIDU_NETDISK_PACKAGE);
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (installed) {
                    copyToClipboard(url);
                    toast("正在打开百度网盘；若无反应，可在 App 中粘贴已复制的链接");
                    openInBrowser(Uri.parse(url));
                    return;
                }
                copyToClipboard(url);
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("需要百度网盘 App")
                        .setMessage("安卓端从百度网盘下载资源包需要先安装百度网盘 App。\n\n"
                                + "链接和提取码已复制到剪贴板。安装后可把链接粘贴到百度网盘 App 中打开；"
                                + "也可以从 QQ 群或电脑获取资源包，再回到本页点「从下载文件夹导入资源包」。")
                        .setPositiveButton("去下载百度网盘", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                openInBrowser(Uri.parse(BAIDU_DOWNLOAD_URL));
                            }
                        })
                        .setNeutralButton("仍用浏览器打开", new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface dialog, int which) {
                                openInBrowser(Uri.parse(url));
                            }
                        })
                        .setNegativeButton("取消", null)
                        .show();
            }
        });
        return installed
                ? "{\"ok\":true,\"mode\":\"baidu-installed\"}"
                : "{\"ok\":true,\"mode\":\"baidu-missing\"}";
    }

    private boolean isPackageInstalled(String packageName) {
        try {
            getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        } catch (Exception e) {
            GLog.w("cannot query package " + packageName + ": " + e.getMessage());
            return false;
        }
    }

    private void copyToClipboard(String text) {
        try {
            ClipboardManager manager = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (manager != null) {
                manager.setPrimaryClip(ClipData.newPlainText("GTSP 百度网盘链接", text));
            }
        } catch (Exception e) {
            GLog.w("cannot copy link to clipboard: " + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Native bridge callbacks
    // ------------------------------------------------------------------

    boolean startImportPicker() {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/zip", "application/x-zip-compressed", "application/octet-stream"});
            if (Build.VERSION.SDK_INT >= 29) {
                // Start in Downloads where users usually put the pack zip.
                intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, MediaStore.Downloads.EXTERNAL_CONTENT_URI);
            }
            startActivityForResult(intent, GTSPNative.REQ_IMPORT);
            return true;
        } catch (ActivityNotFoundException e) {
            GLog.e("no document picker", e);
            return false;
        }
    }

    void launchInstaller(File apk) {
        if (apk == null || !apk.isFile()) {
            if (nativeBridge != null) {
                nativeBridge.onInstallError("安装包不存在，请重新下载");
            }
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            boolean allowed;
            try {
                allowed = getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                allowed = false;
            }
            if (!allowed) {
                pendingInstallFile = apk;
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName()));
                    startActivityForResult(intent, GTSPNative.REQ_INSTALL_PERMISSION);
                    if (nativeBridge != null) {
                        nativeBridge.onInstallPermissionNeeded();
                    }
                } catch (ActivityNotFoundException e) {
                    try {
                        startActivityForResult(new Intent(Settings.ACTION_SECURITY_SETTINGS),
                                GTSPNative.REQ_INSTALL_PERMISSION);
                        if (nativeBridge != null) {
                            nativeBridge.onInstallPermissionNeeded();
                        }
                    } catch (Exception fallback) {
                        if (nativeBridge != null) {
                            nativeBridge.onInstallError("无法打开未知来源设置");
                        }
                    }
                }
                return;
            }
        } else {
            int enabled;
            try {
                enabled = Settings.Secure.getInt(getContentResolver(),
                        Settings.Secure.INSTALL_NON_MARKET_APPS, 0);
            } catch (Exception e) {
                enabled = 0;
            }
            if (enabled != 1) {
                pendingInstallFile = apk;
                try {
                    startActivityForResult(new Intent(Settings.ACTION_SECURITY_SETTINGS),
                            GTSPNative.REQ_INSTALL_PERMISSION);
                    if (nativeBridge != null) {
                        nativeBridge.onInstallPermissionNeeded();
                    }
                } catch (Exception e) {
                    if (nativeBridge != null) {
                        nativeBridge.onInstallError("无法打开未知来源设置");
                    }
                }
                return;
            }
        }

        Uri uri = UpdateFileProvider.uriFor(apk.getName());
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.setClipData(ClipData.newRawUri(apk.getName(), uri));
        try {
            startActivity(intent);
            pendingInstallFile = null;
            if (nativeBridge != null) {
                nativeBridge.onInstallStarted();
            }
        } catch (Exception e) {
            GLog.e("cannot launch package installer", e);
            if (nativeBridge != null) {
                nativeBridge.onInstallError("无法打开系统安装程序: " + e.getMessage());
            }
        }
    }

    void reloadMain(boolean clearCache) {
        if (webView == null) {
            return;
        }
        if (clearCache) {
            webView.clearCache(true);
        }
        loadInitialPage();
    }

    void showLogsDialog(String text) {
        new AlertDialog.Builder(this)
                .setTitle("运行日志")
                .setMessage(text == null || text.isEmpty() ? "(empty)" : text)
                .setPositiveButton("关闭", null)
                .setNeutralButton("复制", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        android.content.ClipboardManager clipboard =
                                (android.content.ClipboardManager)
                                        getSystemService(CLIPBOARD_SERVICE);
                        if (clipboard != null) {
                            clipboard.setPrimaryClip(ClipData.newPlainText("GTSP log",
                                    GLog.tail(400)));
                            toast("日志已复制");
                        }
                    }
                })
                .show();
    }

    // ------------------------------------------------------------------
    // Activity results / lifecycle
    // ------------------------------------------------------------------

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (nativeBridge == null) {
            return;
        }
        if (requestCode == GTSPNative.REQ_IMPORT) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                nativeBridge.onImportPicked(data.getData());
            } else {
                nativeBridge.onImportCancelled();
            }
            return;
        }
        if (requestCode == GTSPNative.REQ_INSTALL_PERMISSION) {
            boolean granted;
            if (Build.VERSION.SDK_INT >= 26) {
                try {
                    granted = getPackageManager().canRequestPackageInstalls();
                } catch (Exception e) {
                    granted = false;
                }
            } else {
                try {
                    granted = Settings.Secure.getInt(getContentResolver(),
                            Settings.Secure.INSTALL_NON_MARKET_APPS, 0) == 1;
                } catch (Exception e) {
                    granted = false;
                }
            }
            if (granted && pendingInstallFile != null) {
                nativeBridge.onInstallPermissionReturned(true);
                File file = pendingInstallFile;
                launchInstaller(file);
            } else {
                nativeBridge.onInstallPermissionReturned(false);
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            hideCustomView();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.resumeTimers();
            webView.onResume();
        }
        hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    @Override
    protected void onDestroy() {
        if (nativeBridge != null) {
            nativeBridge.dispose();
        }
        if (webView != null) {
            webView.removeJavascriptInterface(GTSPNative.JS_NAME);
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------------------------
    // Immersive mode / insets
    // ------------------------------------------------------------------

    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            hideSystemBars30();
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @TargetApi(30)
    private void hideSystemBars30() {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            controller.hide(WindowInsets.Type.systemBars());
            controller.setSystemBarsBehavior(
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        }
    }

    private void showSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            showSystemBars30();
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
    }

    @TargetApi(30)
    private void showSystemBars30() {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            controller.show(WindowInsets.Type.systemBars());
        }
    }

    /** Keeps the page above the on-screen keyboard on edge-to-edge Android 15. */
    private void applyImeInsets() {
        if (Build.VERSION.SDK_INT < 30) {
            return;
        }
        webView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            @TargetApi(30)
            public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                if (customView == null) {
                    int bottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
                    view.setPadding(0, 0, 0, bottom);
                }
                return insets;
            }
        });
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }
}
