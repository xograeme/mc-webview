package com.mcwebview;

import com.google.gson.JsonObject;

import java.net.URI;

/** Opt-in alternative to Discord for Server Ops alerts only. */
final class JsonAlertAdapter {
    private JsonAlertAdapter() {}

    static boolean selected(WebViewConfig cfg) {
        return cfg != null && cfg.alertJsonUrl != null && !cfg.alertJsonUrl.isBlank();
    }

    static String endpoint(WebViewConfig cfg) {
        if (!selected(cfg)) return null;
        String url = cfg.alertJsonUrl.trim();
        try {
            URI uri = URI.create(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getRawFragment() != null
                || uri.getPort() == 0 || uri.getPort() > 65535) return null;
            return url;
        } catch (IllegalArgumentException invalid) {
            // The exception may contain the entire endpoint, including query credentials.
            return null;
        }
    }

    static String payload(WebViewConfig cfg, String title, String detail) {
        JsonObject body = new JsonObject();
        body.addProperty("title", title);
        body.addProperty("message", detail);
        if (cfg.alertJsonTopic != null && !cfg.alertJsonTopic.isBlank()) {
            body.addProperty("topic", cfg.alertJsonTopic.trim());
        }
        return body.toString();
    }
}
