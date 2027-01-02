package com.mcwebview;

/** Outbound user agent and report version supplied by the platform at startup. */
final class ModUserAgent {
    private static volatile String version = "dev";

    private ModUserAgent() {}

    static void setVersion(String value) {
        version = value == null || value.isBlank() ? "dev" : value.trim();
    }

    static String value() {
        return "MC-WebView/" + version;
    }

    static String version() {
        return version;
    }
}
