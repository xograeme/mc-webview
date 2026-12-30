package com.mcwebview;

/**
 * Shared outbound User-Agent derived from Fabric mod metadata, with a safe fallback when Fabric is absent (tests).
 */
final class ModUserAgent {
    private static final String VERSION = resolveVersion();
    private static final String RESOLVED = "MC-WebView/" + VERSION;

    private ModUserAgent() {}

    static String value() {
        return RESOLVED;
    }

    static String version() {
        return VERSION;
    }

    private static String resolveVersion() {
        String version = null;
        try {
            var container = net.fabricmc.loader.api.FabricLoader.getInstance()
                .getModContainer(McWebViewMod.MOD_ID)
                .orElse(null);
            if (container != null && container.getMetadata() != null && container.getMetadata().getVersion() != null) {
                version = container.getMetadata().getVersion().getFriendlyString();
            }
        } catch (RuntimeException | LinkageError ignored) {
            // Fabric loader is not initialized in plain JVM tests.
        }
        if (version == null || version.isBlank()) {
            return "dev";
        }
        return version.trim();
    }
}
