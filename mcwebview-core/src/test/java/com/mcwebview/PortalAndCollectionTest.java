package com.mcwebview;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class PortalAndCollectionTest {

    @TempDir
    Path tempDir;

    @Test
    void portalPairsLifecycleRejectsDuplicatesRetainsBrokenAndReloads() throws IOException {
        Path file = tempDir.resolve("mcwebview-portal-pairs.json");
        PortalPairs pairs = new PortalPairs();
        pairs.start(file);

        PortalPairs.Pair first = pairs.add("ow-1", "ne-1");
        assertEquals("ow-1", first.overworldId());
        assertEquals("ne-1", first.netherId());
        assertEquals(1, pairs.list().size());

        // Duplicate or reused endpoints must be rejected.
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ow-1", "ne-2"));
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ow-2", "ne-1"));
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ne-1", "ow-2"));
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ow-2", "ow-1"));
        assertThrows(IllegalArgumentException.class, () -> pairs.add("  ", "ne-2"));
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ow-2", "x".repeat(121)));

        // Reload from disk retains pair even if referenced pin IDs do not exist in any PinStore.
        pairs.stop();
        assertTrue(pairs.list().isEmpty());

        PortalPairs reloaded = new PortalPairs();
        reloaded.start(file);
        assertEquals(List.of(first), reloaded.list());

        // Remove existing and missing pair IDs.
        assertFalse(reloaded.remove("missing-id"));
        assertTrue(reloaded.remove(first.id()));
        assertTrue(reloaded.list().isEmpty());

        PortalPairs afterRemove = new PortalPairs();
        afterRemove.start(file);
        assertTrue(afterRemove.list().isEmpty());
    }

    @Test
    void portalPairsEligibilityAndMaxLimit() throws IOException {
        PinStore.Pin validOw = new PinStore.Pin(
            "p1", "Portal", "portal", PortalPairs.OVERWORLD, 0, 64, 0, "", "#a855f7", "Web", 1, 1, false, 0);
        PinStore.Pin areaPortal = new PinStore.Pin(
            "p2", "Area Portal", "portal", PortalPairs.OVERWORLD, 0, 64, 0, "", "#a855f7", "Web", 1, 1, false, 16);
        PinStore.Pin townPin = new PinStore.Pin(
            "p3", "Town", "town", PortalPairs.OVERWORLD, 0, 64, 0, "", "#38bdf8", "Web", 1, 1, false, 0);
        PinStore.Pin netherPortal = new PinStore.Pin(
            "p4", "Nether Portal", "portal", PortalPairs.NETHER, 0, 64, 0, "", "#a855f7", "Web", 1, 1, false, 0);

        assertTrue(PortalPairs.eligible(validOw, PortalPairs.OVERWORLD));
        assertFalse(PortalPairs.eligible(validOw, PortalPairs.NETHER));
        assertFalse(PortalPairs.eligible(areaPortal, PortalPairs.OVERWORLD));
        assertFalse(PortalPairs.eligible(townPin, PortalPairs.OVERWORLD));
        assertTrue(PortalPairs.eligible(netherPortal, PortalPairs.NETHER));
        assertFalse(PortalPairs.eligible(null, PortalPairs.OVERWORLD));

        Path file = tempDir.resolve("limit-portals.json");
        PortalPairs pairs = new PortalPairs();
        pairs.start(file);
        for (int i = 0; i < 128; i++) {
            pairs.add("ow-" + i, "ne-" + i);
        }
        assertEquals(128, pairs.list().size());
        assertThrows(IllegalArgumentException.class, () -> pairs.add("ow-extra", "ne-extra"));
    }

    @Test
    void portalPairsRejectsCorruptDiskData() throws IOException {
        Path file = tempDir.resolve("bad-portals.json");
        Files.writeString(file, "[{\"id\":\"not-a-uuid\",\"overworldId\":\"a\",\"netherId\":\"b\"}]", StandardCharsets.UTF_8);
        PortalPairs pairs = new PortalPairs();
        assertThrows(IOException.class, () -> pairs.start(file));
    }

    @Test
    void waypointCollectionsLifecycleFilteringAndReload() throws IOException {
        Path file = tempDir.resolve("mcwebview-collections.json");
        WaypointCollections collections = new WaypointCollections();
        collections.start(file);

        Set<String> allPins = Set.of("p1", "p2", "p3");
        WaypointCollections.Collection created = collections.save(
            null, "  Starter Route  ", List.of("p1", "p2", "p1"), allPins
        );
        assertEquals("Starter Route", created.name());
        assertEquals(List.of("p1", "p2"), created.pinIds());

        // Rename and update members.
        WaypointCollections.Collection renamed = collections.save(
            created.id(), "Renamed Route", List.of("p2", "p3"), allPins
        );
        assertEquals(created.id(), renamed.id());
        assertEquals("Renamed Route", renamed.name());
        assertEquals(List.of("p2", "p3"), renamed.pinIds());

        // Updating an unknown ID returns null.
        assertNull(collections.save("00000000-0000-0000-0000-000000000000", "Ghost", List.of(), allPins));

        // Saving with a missing pin ID is rejected.
        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "Invalid", List.of("p1", "deleted"), allPins));

        // Reload and filter against live pin IDs.
        collections.stop();
        WaypointCollections reloaded = new WaypointCollections();
        reloaded.start(file);
        assertEquals(List.of("p2", "p3"), reloaded.list().get(0).pinIds());
        assertEquals(List.of("p2"), reloaded.list(Set.of("p2")).get(0).pinIds());
        assertTrue(reloaded.list(Set.of()).get(0).pinIds().isEmpty());

        assertFalse(reloaded.delete("missing"));
        assertTrue(reloaded.delete(created.id()));
        assertTrue(reloaded.list().isEmpty());
    }

    @Test
    void waypointCollectionsEnforcesLimitsAndNameValidation() throws IOException {
        Path file = tempDir.resolve("limit-collections.json");
        WaypointCollections collections = new WaypointCollections();
        collections.start(file);

        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "   ", List.of(), Set.of()));
        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "a".repeat(65), List.of(), Set.of()));
        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "Bad\nName", List.of(), Set.of()));

        List<String> tooManyMembers = new ArrayList<>();
        for (int i = 0; i <= WaypointCollections.MAX_MEMBERS; i++) {
            tooManyMembers.add("pin-" + i);
        }
        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "Too Big", tooManyMembers, Set.copyOf(tooManyMembers)));

        for (int i = 0; i < WaypointCollections.MAX_COLLECTIONS; i++) {
            collections.save(null, "Collection " + i, List.of(), Set.of());
        }
        assertEquals(WaypointCollections.MAX_COLLECTIONS, collections.list().size());
        assertThrows(IllegalArgumentException.class,
            () -> collections.save(null, "One Too Many", List.of(), Set.of()));
    }
}
