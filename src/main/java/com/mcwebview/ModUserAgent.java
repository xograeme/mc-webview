package com.mcwebview;

/**
 * Shared outbound User-Agent derived from Fabric mod metadata, with a safe fallback when Fabric is absent (tests).
 */
final class ModUserAgent {
    static final String FALLBACK = "MC-WebView/dev";
    private static final String RESOLVED = resolve();

    private ModUserAgent() {}

    static String value() {
        return RESOLVED;
    }

    private static String resolve() {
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
            return FALLBACK;
        }
        return "MC-WebView/" + version.trim();
    }
}
