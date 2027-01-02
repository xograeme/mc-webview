package com.mcwebview;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class WebViewConfigTest {
    @TempDir Path dir;

    @Test void firstRunCreatesConfigAndReloadLeavesOperatorFormattingAndUnknownKeysIntact() throws Exception {
        var file = dir.resolve("settings").resolve("mcwebview.json");
        WebViewConfig first = WebViewConfig.load(file);
        assertTrue(Files.isRegularFile(file));
        assertEquals(8080, first.port);
        first.port = 8133;
        first.save(file);
        assertEquals(8133, WebViewConfig.load(file).port);
        String settings = "{ \"port\" : -1, \"futureOption\" : true }\n";
        Files.writeString(file, settings);
        var modified = Files.getLastModifiedTime(file);
        assertEquals(8080, WebViewConfig.load(file).port);
        assertEquals(settings, Files.readString(file));
        assertEquals(modified, Files.getLastModifiedTime(file));
    }

    @Test void unreadableConfigurationIsPreservedWithLoopbackOnlyFallback() throws Exception {
        var file = dir.resolve("mcwebview.json");
        for (String data : List.of("{bad", "null", "", " ".repeat(1024 * 1024 + 1))) {
            Files.writeString(file, data);
            WebViewConfig loaded = WebViewConfig.load(file);
            assertEquals("127.0.0.1", loaded.host);
            assertTrue(loaded.adminToken.isBlank());
            loaded.save(file);
            assertEquals(data, Files.readString(file));
        }
    }
}
