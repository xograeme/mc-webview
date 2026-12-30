package com.mcwebview;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class StorageHealthTest {
    private static final Set<String> RAW_KEYS = Set.of("state", "bytes", "limitBytes", "writable");
    private static final Set<String> PIN_STORE_KEYS = Set.of("pins", "collections", "portals");
    private static final Set<String> COMMUNITY_KEYS = Set.of("community", "progress");
    private static final long PIN_LIMIT = 8L * 1024L * 1024L;
    private static final long COLLECTION_LIMIT = 4L * 1024L * 1024L;
    private static final long PORTAL_LIMIT = 512L * 1024L;
    private static final long COMMUNITY_LIMIT = 1024L * 1024L;
    private static final long EXPERIMENT_LIMIT = 256L * 1024L;

    @TempDir
    Path tempDir;

    @Test
    void pinStoreStorageHealthGroupsRawStoresForMissingCorruptAndValidFiles() throws IOException {
        Path missingPins = tempDir.resolve("pin-missing").resolve("mcwebview-pins.json");
        PinStore missing = new PinStore();
        missing.start(missingPins);
        JsonObject missingHealth = missing.storageHealth();
        assertEquals(PIN_STORE_KEYS, missingHealth.keySet());
        assertRawHealth(missingHealth.getAsJsonObject("pins"), "missing", 0L, PIN_LIMIT);
        assertRawHealth(missingHealth.getAsJsonObject("collections"), "missing", 0L, COLLECTION_LIMIT);
        assertRawHealth(missingHealth.getAsJsonObject("portals"), "missing", 0L, PORTAL_LIMIT);
        assertRedacted(missingHealth, "Synthetic");
        missing.stop();

        Path corruptDir = tempDir.resolve("pin-corrupt");
        String corruptPins = "{not json Synthetic Pins";
        String corruptCollections = "{not json Synthetic Collections";
        String corruptPortals = "{not json Synthetic Portals";
        Path pinsCorrupt = write(corruptDir.resolve("mcwebview-pins.json"), corruptPins);
        write(corruptDir.resolve("mcwebview-collections.json"), corruptCollections);
        write(corruptDir.resolve("mcwebview-portal-pairs.json"), corruptPortals);
        PinStore corrupt = new PinStore();
        corrupt.start(pinsCorrupt);
        JsonObject corruptHealth = corrupt.storageHealth();
        assertEquals(PIN_STORE_KEYS, corruptHealth.keySet());
        assertRawHealth(corruptHealth.getAsJsonObject("pins"), "unreadable",
            utf8Length(corruptPins), PIN_LIMIT);
        assertRawHealth(corruptHealth.getAsJsonObject("collections"), "unreadable",
            utf8Length(corruptCollections), COLLECTION_LIMIT);
        assertRawHealth(corruptHealth.getAsJsonObject("portals"), "unreadable",
            utf8Length(corruptPortals), PORTAL_LIMIT);
        assertRedacted(corruptHealth, "Synthetic");
        corrupt.stop();

        Path validDir = tempDir.resolve("pin-valid");
        String validPins = "[{\"id\":\"synthetic-pin-1\",\"name\":\"Synthetic Pin\","
            + "\"category\":\"base\",\"dimension\":\"minecraft:overworld\","
            + "\"x\":1,\"y\":64,\"z\":2,\"note\":\"Synthetic Note\","
            + "\"color\":\"#22c55e\",\"createdBy\":\"Synthetic\","
            + "\"createdAt\":1,\"updatedAt\":1,\"locked\":false,\"radius\":0}]";
        String validCollections = "[{\"id\":\"00000000-0000-4000-8000-000000000001\","
            + "\"name\":\"Synthetic Route\",\"pinIds\":[\"synthetic-pin-1\"]}]";
        String validPortals = "[{\"id\":\"00000000-0000-4000-8000-000000000002\","
            + "\"overworldId\":\"synthetic-ow\",\"netherId\":\"synthetic-ne\"}]";
        Path pinsValid = write(validDir.resolve("mcwebview-pins.json"), validPins);
        write(validDir.resolve("mcwebview-collections.json"), validCollections);
        write(validDir.resolve("mcwebview-portal-pairs.json"), validPortals);
        PinStore valid = new PinStore();
        valid.start(pinsValid);
        JsonObject validHealth = valid.storageHealth();
        assertEquals(PIN_STORE_KEYS, validHealth.keySet());
        assertRawHealth(validHealth.getAsJsonObject("pins"), "ready",
            utf8Length(validPins), PIN_LIMIT);
        assertRawHealth(validHealth.getAsJsonObject("collections"), "ready",
            utf8Length(validCollections), COLLECTION_LIMIT);
        assertRawHealth(validHealth.getAsJsonObject("portals"), "ready",
            utf8Length(validPortals), PORTAL_LIMIT);
        assertRedacted(validHealth, "Synthetic", "synthetic-pin");
        valid.stop();
    }

    @Test
    void communityAndTourProgressStorageHealthAreGroupedRawAndRedacted() throws IOException {
        Path missingDir = tempDir.resolve("community-missing");
        CommunityHub missing = new CommunityHub();
        missing.start(missingDir.resolve("mcwebview-community.json"),
            missingDir.resolve("mcwebview-tour-progress.json"));
        JsonObject missingHealth = missing.storageHealth();
        assertEquals(COMMUNITY_KEYS, missingHealth.keySet());
        assertRawHealth(missingHealth.getAsJsonObject("community"), "missing", 0L, COMMUNITY_LIMIT);
        assertRawHealth(missingHealth.getAsJsonObject("progress"), "missing", 0L,
            TourProgressStore.MAX_FILE_BYTES);
        assertRedacted(missingHealth, "Synthetic");
        missing.stop();

        Path corruptDir = tempDir.resolve("community-corrupt");
        String corruptCommunity = "{not json Synthetic Community";
        String corruptProgress = "{not json Synthetic Progress";
        Path communityCorrupt = write(corruptDir.resolve("mcwebview-community.json"), corruptCommunity);
        Path progressCorrupt = write(corruptDir.resolve("mcwebview-tour-progress.json"), corruptProgress);
        CommunityHub corrupt = new CommunityHub();
        corrupt.start(communityCorrupt, progressCorrupt);
        JsonObject corruptHealth = corrupt.storageHealth();
        assertEquals(COMMUNITY_KEYS, corruptHealth.keySet());
        assertRawHealth(corruptHealth.getAsJsonObject("community"), "unreadable",
            utf8Length(corruptCommunity), COMMUNITY_LIMIT);
        assertRawHealth(corruptHealth.getAsJsonObject("progress"), "unreadable",
            utf8Length(corruptProgress), TourProgressStore.MAX_FILE_BYTES);
        assertRedacted(corruptHealth, "Synthetic");
        corrupt.stop();

        Path validDir = tempDir.resolve("community-valid");
        String validCommunity = "{\"enabled\":true,\"announcements\":[{\"id\":\"synthetic-announcement\","
            + "\"title\":\"Synthetic Title\",\"body\":\"Synthetic Body\","
            + "\"publishedAt\":1,\"expiresAt\":0}],\"featuredCollectionIds\":[],\"events\":[]}";
        String validProgress = "{\"events\":{\"synthetic-event\":{\"00000000-0000-4000-8000-000000000003\":"
            + "{\"playerUuid\":\"00000000-0000-4000-8000-000000000003\","
            + "\"playerName\":\"SyntheticPlayer\",\"enrolledAt\":1,\"completedAt\":0,"
            + "\"recapConsent\":false,\"checkIns\":{}}}}}";
        Path communityValid = write(validDir.resolve("mcwebview-community.json"), validCommunity);
        Path progressValid = write(validDir.resolve("mcwebview-tour-progress.json"), validProgress);
        CommunityHub valid = new CommunityHub();
        valid.start(communityValid, progressValid);
        JsonObject validHealth = valid.storageHealth();
        assertEquals(COMMUNITY_KEYS, validHealth.keySet());
        assertRawHealth(validHealth.getAsJsonObject("community"), "ready",
            utf8Length(validCommunity), COMMUNITY_LIMIT);
        assertRawHealth(validHealth.getAsJsonObject("progress"), "ready",
            utf8Length(validProgress), TourProgressStore.MAX_FILE_BYTES);
        assertRedacted(validHealth, "Synthetic", "synthetic-announcement");
        valid.stop();
    }

    @Test
    void opsExperimentsStorageHealthIsRawAndRedacted() throws IOException {
        Path base = tempDir.resolve("experiments");
        OpsExperiments missing = new OpsExperiments(base.resolve("missing.json"));
        assertRawHealth(missing.storageHealth(), "missing", 0L, EXPERIMENT_LIMIT);
        assertRedacted(missing.storageHealth(), "tickBudget");

        String validContent = "{\"enabled\":[\"tickBudget\"],\"changes\":[],\"revision\":1}";
        Path validFile = write(base.resolve("valid.json"), validContent);
        OpsExperiments valid = new OpsExperiments(validFile);
        assertRawHealth(valid.storageHealth(), "ready", utf8Length(validContent), EXPERIMENT_LIMIT);
        assertRedacted(valid.storageHealth(), "tickBudget");

        String corruptContent = "{not json SyntheticCorrupt";
        Path corruptFile = write(base.resolve("corrupt.json"), corruptContent);
        assertThrows(IOException.class, () -> new OpsExperiments(corruptFile));
    }

    private Path write(Path file, String content) throws IOException {
        Files.createDirectories(file.getParent());
        Files.writeString(file, content, StandardCharsets.UTF_8);
        return file;
    }

    private void assertRawHealth(JsonObject health, String expectedState, long expectedBytes, long limitBytes) {
        assertNotNull(health);
        assertEquals(RAW_KEYS, health.keySet());
        assertEquals(expectedState, health.get("state").getAsString());
        assertEquals(expectedBytes, health.get("bytes").getAsLong());
        assertEquals(limitBytes, health.get("limitBytes").getAsLong());
        assertTrue(health.get("writable").getAsJsonPrimitive().isBoolean());
    }

    private void assertRedacted(JsonObject health, String... forbiddenTokens) {
        String serialized = health.toString();
        for (String token : forbiddenTokens) {
            assertFalse(serialized.contains(token), "Health leaked synthetic token: " + token);
        }
        assertFalse(serialized.contains(tempDir.getFileName().toString()), "Health leaked temp path");
        assertFalse(serialized.replace("\\\\", "\\").contains(tempDir.toAbsolutePath().toString()),
            "Health leaked host path");
    }

    private static long utf8Length(String content) {
        return content.getBytes(StandardCharsets.UTF_8).length;
    }
}
