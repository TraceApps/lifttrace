package com.lifttrace.app;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    /** The app's own links: lifttrace://new/<kind> from the app icon's shortcuts. */
    static final String LINK_SCHEME = "lifttrace";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Reopened from Recents, a shortcut's link that started the app is not
        // a new tap: drop it before the bridge reads the launch URL.
        AppShortcutActivity.dropReplayedLink(this, savedInstanceState);
        // Custom plugins must be registered BEFORE super.onCreate so the
        // bridge picks them up when it builds its plugin handle map.
        registerPlugin(StreamProxyPlugin.class);
        registerPlugin(RadioPlayerPlugin.class);
        registerPlugin(RestTimerCuePlugin.class);
        registerPlugin(WearPairingPlugin.class);
        registerPlugin(FoldPlugin.class);
        registerPlugin(BarThemePlugin.class);
        registerPlugin(ServerMediaPlugin.class);
        ServerMediaPlugin.loadSaved(getApplicationContext());

        super.onCreate(savedInstanceState);

        // Replace the bridge's WebViewClient with one that intercepts
        // requests to /_lt-proxy/<encoded-url> and serves them as
        // same-origin streamed audio. See StreamProxyPlugin for why this
        // matters — short version: cross-origin <audio> + Web Audio API
        // would zero the output, and a separate-port loopback server
        // gets blocked by Chromium's Private Network Access policy.
        // Same-origin interception sidesteps both.
        // A plain-HTTP server's pictures, audio and video come through the
        // same origin as well (ServerMediaPlugin).
        final String ownHost = bridge.getHost();
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse media = ServerMediaPlugin.intercept(request, ownHost);
                if (media != null) return media;
                WebResourceResponse proxied = StreamProxyPlugin.shouldInterceptProxyRequest(request);
                if (proxied != null) return proxied;
                return super.shouldInterceptRequest(view, request);
            }
        });

        // Kick off (or KEEP an existing instance of) the periodic reminder worker.
        // Idempotent — WorkerScheduler uses ExistingPeriodicWorkPolicy.KEEP.
        try { WorkerScheduler.reschedule(getApplicationContext()); } catch (Throwable ignored) {}
    }
}
