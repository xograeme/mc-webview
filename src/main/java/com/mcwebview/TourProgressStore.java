package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonIOException;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;
import net.minecraft.util.WorldSavePath;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.LinkedHashSet;

/**
 * Per-world Tour progress storage. Enrollments and check-ins are persisted
 * atomically to mcwebview-tour-progress.json. Any corrupt or oversized file
 * fails closed: writes stay disabled until the server is restarted after the
 * file is repaired.
 */
public final class TourProgressStore {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    public static final long MAX_FILE_BYTES = 2L * 1024L * 1024L;
    private static final int MAX_ID_LENGTH = 128;
    private static final int MAX_NAME_LENGTH = 128;

    public static final class TourStorageException extends IllegalStateException {
        public TourStorageException(String message) {
            super(message);
        }
    }

    public record PlayerProgress(
        String eventId,
        String playerUuid,
        String playerName,
        long enrolledAt,
        long completedAt,
        Map<String, Long> checkIns
    ) {}

    public record OrphanGroup(String eventId, int playerCount, long estimatedBytes) {}

    private static final class PlayerRecord {
        final String playerUuid;
        String playerName;
        final long enrolledAt;
        long completedAt;
        final Map<String, Long> checkIns;
        boolean recapConsent;

        PlayerRecord(String playerUuid, String playerName, long enrolledAt, long completedAt, Map<String, Long> checkIns, boolean recapConsent) {
            this.playerUuid = playerUuid;
            this.playerName = playerName;
            this.enrolledAt = enrolledAt;
            this.completedAt = completedAt;
            this.checkIns = checkIns;
            this.recapConsent = recapConsent;
        }

        PlayerRecord copy() {
            return new PlayerRecord(playerUuid, playerName, enrolledAt, completedAt, new LinkedHashMap<>(checkIns), recapConsent);
        }
    }

    private record Stop(CommunityHub.PinInfo pin, int radius) {}

    private final Object lock = new Object();
    private Map<String, Map<String, PlayerRecord>> events = new LinkedHashMap<>();
    private Path storageFile;
    private boolean storageReady;
    private final CommunityStorageHealth health = new CommunityStorageHealth(MAX_FILE_BYTES);

    public void start(MinecraftServer server) {
        Path file = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-tour-progress.json");
        start(file);
    }

    public void start(Path filePath) {
        synchronized (lock) {
            this.storageFile = filePath.toAbsolutePath();
            this.storageReady = false;
            this.events = new LinkedHashMap<>();
            this.storageReady = loadFromDiskLocked();
            int enrolled = 0;
            for (Map<String, PlayerRecord> event : events.values()) {
                enrolled += event.size();
            }
            LOGGER.info(
                "MC WebView tour progress ready (storage: {}, events: {}, enrollments: {}, writable: {})",
                filePath,
                events.size(),
                enrolled,
                storageReady
            );
        }
    }

    public void stop() {
        synchronized (lock) {
            health.reset();
            this.storageFile = null;
            this.storageReady = false;
            this.events = new LinkedHashMap<>();
        }
    }

    public PlayerProgress join(String eventId, String playerUuid, String playerName) {
        String cleanEventId = validateEventId(eventId);
        String cleanUuid = validatePlayerUuid(playerUuid);
        String cleanName = sanitizeName(playerName);
        synchronized (lock) {
            requireWritableStorage();
            Map<String, Map<String, PlayerRecord>> next = deepCopy(events);
            Map<String, PlayerRecord> eventMap = next.computeIfAbsent(cleanEventId, k -> new LinkedHashMap<>());
            PlayerRecord existing = eventMap.get(cleanUuid);
            if (existing != null) {
                if (!cleanName.equals(existing.playerName) && !cleanName.isEmpty()) {
                    existing.playerName = cleanName;
                    persist(next);
                    events = next;
                }
                return snapshot(cleanEventId, existing);
            }
            PlayerRecord created = new PlayerRecord(
                cleanUuid,
                cleanName,
                System.currentTimeMillis(),
                0,
                new LinkedHashMap<>(),
                false
            );
            eventMap.put(cleanUuid, created);
            persist(next);
            events = next;
            return snapshot(cleanEventId, created);
        }
    }

    public boolean leave(String eventId, String playerUuid) {
        String cleanEventId = validateEventId(eventId);
        String cleanUuid = validatePlayerUuid(playerUuid);
        synchronized (lock) {
            requireWritableStorage();
            Map<String, PlayerRecord> eventMap = events.get(cleanEventId);
            if (eventMap == null || !eventMap.containsKey(cleanUuid)) {
                return false;
            }
            Map<String, Map<String, PlayerRecord>> next = deepCopy(events);
            Map<String, PlayerRecord> nextEvent = next.get(cleanEventId);
            if (nextEvent != null) {
                nextEvent.remove(cleanUuid);
                if (nextEvent.isEmpty()) {
                    next.remove(cleanEventId);
                }
            }
            persist(next);
            events = next;
            return true;
        }
    }

    public PlayerProgress status(String eventId, String playerUuid) {
        if (eventId == null || eventId.isBlank() || playerUuid == null || playerUuid.isBlank()) {
            return null;
        }
        String cleanEventId = eventId.trim();
        String cleanUuid = playerUuid.trim();
        synchronized (lock) {
            Map<String, PlayerRecord> eventMap = events.get(cleanEventId);
            if (eventMap == null) {
                return null;
            }
            PlayerRecord record = eventMap.get(cleanUuid);
            if (record == null) {
                return null;
            }
            return snapshot(cleanEventId, record.copy());
        }
    }

    public boolean setRecapConsent(String eventId, String playerUuid, boolean consent) {
        String cleanEventId = validateEventId(eventId);
        String cleanUuid = validatePlayerUuid(playerUuid);
        synchronized (lock) {
            requireWritableStorage();
            Map<String, PlayerRecord> eventMap = events.get(cleanEventId);
            if (eventMap == null) {
                return false;
            }
            PlayerRecord existing = eventMap.get(cleanUuid);
            if (existing == null) {
                return false;
            }
            if (existing.recapConsent == consent) {
                return true;
            }
            Map<String, Map<String, PlayerRecord>> next = deepCopy(events);
            next.get(cleanEventId).get(cleanUuid).recapConsent = consent;
            persist(next);
            events = next;
            return true;
        }
    }

    public JsonArray recapResults(String eventId) {
        JsonArray results = new JsonArray();
        if (eventId == null || eventId.isBlank()) {
            return results;
        }
        String cleanEventId = eventId.trim();
        List<PlayerRecord> participants = new ArrayList<>();
        synchronized (lock) {
            Map<String, PlayerRecord> eventMap = events.get(cleanEventId);
            if (eventMap != null) {
                for (PlayerRecord record : eventMap.values()) {
                    if (record.recapConsent) {
                        participants.add(record.copy());
                    }
                }
            }
        }
        participants.sort(Comparator.comparingLong((PlayerRecord r) -> r.enrolledAt)
            .thenComparing(r -> r.playerUuid));
        for (PlayerRecord record : participants) {
            JsonObject entry = new JsonObject();
            entry.addProperty("name", record.playerName);
            entry.addProperty("completed", record.completedAt > 0);
            results.add(entry);
        }
        return results;
    }

    public void tickCheckIns(MinecraftServer server, CommunityHub community, PinStore pinStore) {
        List<CommunityHub.PinInfo> pins = new ArrayList<>();
        if (pinStore != null) {
            for (PinStore.Pin pin : pinStore.listPins(null)) {
                pins.add(new CommunityHub.PinInfo(
                    pin.id(),
                    pin.name(),
                    pin.category(),
                    pin.dimension(),
                    pin.x(),
                    pin.y(),
                    pin.z(),
                    pin.radius()
                ));
            }
        }
        tickCheckIns(server, community, pins);
    }

    public void tickCheckIns(MinecraftServer server, CommunityHub community, List<CommunityHub.PinInfo> pins) {
        if (server == null || community == null || server.getPlayerManager() == null) {
            return;
        }
        synchronized (lock) {
            if (!storageReady || storageFile == null) {
                return;
            }
        }
        List<CommunityHub.MapEvent> activeEvents = community.getActiveEvents();
        if (activeEvents.isEmpty()) {
            return;
        }
        Map<String, CommunityHub.PinInfo> pinIndex = indexPins(pins);
        List<ServerPlayerEntity> feedbackPlayers = new ArrayList<>();
        List<String> feedbackMessages = new ArrayList<>();
        boolean changed = false;
        long now = System.currentTimeMillis();
        Map<String, Map<String, PlayerRecord>> next;
        synchronized (lock) {
            if (!storageReady || storageFile == null) {
                return;
            }
            next = deepCopy(events);
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                if (player == null) {
                    continue;
                }
                String playerUuid = player.getUuidAsString();
                String playerName = player.getName().getString();
                String dimension = player.getEntityWorld().getRegistryKey().getValue().toString();
                double px = player.getX();
                double pz = player.getZ();
                for (CommunityHub.MapEvent event : activeEvents) {
                    // Scheduled events allow early enrollment, but check-ins start at the advertised time.
                    if (now < event.startsAt() || (event.endsAt() > 0 && now >= event.endsAt())) continue;
                    Map<String, PlayerRecord> eventMap = next.get(event.id());
                    if (eventMap == null) {
                        continue;
                    }
                    PlayerRecord record = eventMap.get(playerUuid);
                    if (record == null || record.completedAt > 0) {
                        continue;
                    }
                    List<Stop> stops = resolveStops(event, pinIndex);
                    if (stops.isEmpty()) {
                        continue;
                    }
                    boolean playerChanged = false;
                    if (isSequentialHunt(event)) {
                        int nextIndex = nextUncheckedStageIndex(record, stops);
                        if (nextIndex < 0) {
                            continue;
                        }
                        Stop stop = stops.get(nextIndex);
                        CommunityHub.PinInfo pin = stop.pin();
                        if (!dimension.equals(pin.dimension())) {
                            continue;
                        }
                        double dx = px - pin.x();
                        double dz = pz - pin.z();
                        double radius = stop.radius();
                        if (dx * dx + dz * dz > radius * radius) {
                            continue;
                        }
                        record.checkIns.put(pin.id(), now);
                        playerChanged = true;
                        feedbackPlayers.add(player);
                        feedbackMessages.add(
                            "Check-in recorded: " + pin.name() + " (" + event.title() + ") ["
                                + countValidCheckIns(record, stops) + "/" + stops.size() + "]"
                        );
                        if (allStopsCheckedIn(record, stops)) {
                            record.completedAt = now;
                            feedbackPlayers.add(player);
                            feedbackMessages.add("Tour completed: " + event.title());
                        } else {
                            int nextActive = nextUncheckedStageIndex(record, stops);
                            if (nextActive >= 0) {
                                String clue = clueAt(event, nextActive);
                                if (!clue.isEmpty()) {
                                    feedbackPlayers.add(player);
                                    feedbackMessages.add(
                                        "Stage " + (nextActive + 1) + " clue: " + clue
                                    );
                                }
                            }
                        }
                    } else {
                        for (Stop stop : stops) {
                            CommunityHub.PinInfo pin = stop.pin();
                            if (record.checkIns.containsKey(pin.id())) {
                                continue;
                            }
                            if (!dimension.equals(pin.dimension())) {
                                continue;
                            }
                            double dx = px - pin.x();
                            double dz = pz - pin.z();
                            double radius = stop.radius();
                            if (dx * dx + dz * dz > radius * radius) {
                                continue;
                            }
                            record.checkIns.put(pin.id(), now);
                            playerChanged = true;
                            feedbackPlayers.add(player);
                            feedbackMessages.add(
                                "Check-in recorded: " + pin.name() + " (" + event.title() + ") ["
                                    + countValidCheckIns(record, stops) + "/" + stops.size() + "]"
                            );
                        }
                        if (playerChanged && record.completedAt == 0 && allStopsCheckedIn(record, stops)) {
                            record.completedAt = now;
                            feedbackPlayers.add(player);
                            feedbackMessages.add("Tour completed: " + event.title());
                        }
                    }
                    if (playerChanged) {
                        if (!playerName.isEmpty()) {
                            record.playerName = playerName;
                        }
                        changed = true;
                    }
                }
            }
            if (!changed) {
                return;
            }
            try {
                persist(next);
            } catch (TourStorageException e) {
                LOGGER.warn("Could not persist tour check-ins; progress unchanged: {}", e.getMessage());
                return;
            }
            events = next;
        }
        for (int i = 0; i < feedbackPlayers.size(); i++) {
            // Feedback is delivered in-order after the persisted commit.
            ServerPlayerEntity player = feedbackPlayers.get(i);
            if (player != null) {
                player.sendMessage(Text.literal(feedbackMessages.get(i)), false);
            }
        }
    }

    public List<OrphanGroup> orphanedGroups(List<CommunityHub.MapEvent> knownEvents) {
        if (knownEvents == null) {
            return List.of();
        }
        Set<String> knownIds = new LinkedHashSet<>();
        for (CommunityHub.MapEvent event : knownEvents) {
            if (event != null && event.id() != null) {
                knownIds.add(event.id());
            }
        }
        List<OrphanGroup> result = new ArrayList<>();
        synchronized (lock) {
            for (Map.Entry<String, Map<String, PlayerRecord>> entry : events.entrySet()) {
                if (knownIds.contains(entry.getKey())) {
                    continue;
                }
                Map<String, PlayerRecord> group = entry.getValue();
                int playerCount = group == null ? 0 : group.size();
                result.add(new OrphanGroup(entry.getKey(), playerCount, estimateGroupBytes(entry.getKey(), group)));
            }
        }
        result.sort(Comparator.comparing(OrphanGroup::eventId));
        return List.copyOf(result);
    }

    public int clearOrphans(List<String> eventIds, List<CommunityHub.MapEvent> knownEvents) {
        Set<String> requested = new LinkedHashSet<>();
        if (eventIds != null) {
            for (String eventId : eventIds) {
                if (eventId != null) {
                    requested.add(eventId);
                }
            }
        }
        Set<String> knownIds = new LinkedHashSet<>();
        if (knownEvents != null) {
            for (CommunityHub.MapEvent event : knownEvents) {
                if (event != null && event.id() != null) {
                    knownIds.add(event.id());
                }
            }
        }
        synchronized (lock) {
            requireWritableStorage();
            if (requested.isEmpty()) {
                return 0;
            }
            Map<String, Map<String, PlayerRecord>> next = deepCopy(events);
            int removed = 0;
            for (String eventId : requested) {
                if (knownIds.contains(eventId) || !events.containsKey(eventId)) {
                    continue;
                }
                next.remove(eventId);
                removed++;
            }
            if (removed == 0) {
                return 0;
            }
            persist(next);
            events = next;
            return removed;
        }
    }

    private static long estimateGroupBytes(String eventId, Map<String, PlayerRecord> group) {
        Map<String, PlayerRecord> safe = group == null ? Map.of() : group;
        Map<String, Map<String, PlayerRecord>> oneEntryMap = Map.of(eventId, safe);
        return GSON.toJson(toStorageJson(oneEntryMap)).getBytes(StandardCharsets.UTF_8).length;
    }

    void addStorageHealth(JsonObject summary, List<CommunityHub.MapEvent> knownEvents) {
        synchronized (lock) {
            summary.add("progress", health.json());
            Integer orphaned = null;
            if (storageReady && knownEvents != null) {
                // Only visit the bounded list of events, never the player records.
                orphaned = events.size();
                for (var event : knownEvents) {
                    if (events.containsKey(event.id())) orphaned--;
                }
            }
            summary.addProperty("orphanedGroups", orphaned);
        }
    }

    public int[] aggregateCounts(String eventId) {
        int enrolled = 0;
        int completed = 0;
        if (eventId == null) {
            return new int[] {0, 0};
        }
        String cleanEventId = eventId.trim();
        synchronized (lock) {
            Map<String, PlayerRecord> eventMap = events.get(cleanEventId);
            if (eventMap != null) {
                enrolled = eventMap.size();
                for (PlayerRecord record : eventMap.values()) {
                    if (record.completedAt > 0) {
                        completed++;
                    }
                }
            }
        }
        return new int[] {enrolled, completed};
    }

    public JsonObject adminProgressJson(CommunityHub.MapEvent event, PinStore pinStore) {
        List<CommunityHub.PinInfo> pins = new ArrayList<>();
        if (pinStore != null) {
            for (PinStore.Pin pin : pinStore.listPins(null)) {
                pins.add(new CommunityHub.PinInfo(
                    pin.id(),
                    pin.name(),
                    pin.category(),
                    pin.dimension(),
                    pin.x(),
                    pin.y(),
                    pin.z(),
                    pin.radius()
                ));
            }
        }
        return adminProgressJson(event, pins);
    }

    public JsonObject adminProgressJson(CommunityHub.MapEvent event, List<CommunityHub.PinInfo> pins) {
        Map<String, CommunityHub.PinInfo> pinIndex = indexPins(pins);
        List<Stop> stops = resolveStops(event, pinIndex);
        int totalStops = stops.size();
        Set<String> validStopIds = new LinkedHashSet<>();
        for (Stop stop : stops) {
            validStopIds.add(stop.pin().id());
        }

        JsonObject result = new JsonObject();
        result.addProperty("eventId", event.id());

        List<PlayerRecord> participants = new ArrayList<>();
        int completedCount = 0;
        synchronized (lock) {
            Map<String, PlayerRecord> eventMap = events.get(event.id());
            if (eventMap != null) {
                for (PlayerRecord record : eventMap.values()) {
                    PlayerRecord copy = record.copy();
                    participants.add(copy);
                    if (copy.completedAt > 0) {
                        completedCount++;
                    }
                }
            }
        }
        participants.sort(Comparator.comparingLong((PlayerRecord r) -> r.enrolledAt)
            .thenComparing(r -> r.playerUuid));

        result.addProperty("enrolledCount", participants.size());
        result.addProperty("completedCount", completedCount);
        result.addProperty("totalStops", totalStops);
        JsonArray participantArray = new JsonArray();
        for (PlayerRecord record : participants) {
            JsonObject entry = new JsonObject();
            entry.addProperty("playerUuid", record.playerUuid);
            entry.addProperty("playerName", record.playerName);
            entry.addProperty("enrolledAt", record.enrolledAt);
            entry.addProperty("completedAt", record.completedAt);

            JsonArray checkIns = new JsonArray();
            int checkedInCount = 0;
            for (Stop stop : stops) {
                CommunityHub.PinInfo pin = stop.pin();
                Long checkedInAt = record.checkIns.get(pin.id());
                if (checkedInAt == null) {
                    continue;
                }
                checkedInCount++;
                JsonObject checkIn = new JsonObject();
                checkIn.addProperty("pinId", pin.id());
                checkIn.addProperty("pinName", pin.name());
                checkIn.addProperty("checkedInAt", checkedInAt);
                checkIns.add(checkIn);
            }
            // Ignore stale check-ins that no longer reference a valid stop.
            entry.addProperty("checkedInCount", checkedInCount);
            entry.addProperty("totalStops", totalStops);
            entry.add("checkIns", checkIns);
            participantArray.add(entry);
        }
        result.add("participants", participantArray);
        return result;
    }

    private void requireWritableStorage() {
        if (!storageReady || storageFile == null) {
            throw new TourStorageException(
                "Tour progress storage is unavailable. Check the server log and restart after recovering the tour progress file."
            );
        }
    }

    private boolean loadFromDiskLocked() {
        events = new LinkedHashMap<>();
        try {
            byte[] raw = health.read(storageFile);
            if (raw == null) return true;
            String text = new String(raw, StandardCharsets.UTF_8);
            JsonElement parsed = JsonParser.parseString(text);
            if (parsed == null || !parsed.isJsonObject()) {
                throw new IOException("Expected a tour progress JSON object");
            }
            JsonObject root = parsed.getAsJsonObject();
            Map<String, Map<String, PlayerRecord>> loaded = new LinkedHashMap<>();
            JsonElement eventsEl = root.get("events");
            if (eventsEl != null && !eventsEl.isJsonNull()) {
                if (!eventsEl.isJsonObject()) {
                    throw new IOException("Field 'events' must be an object");
                }
                for (Map.Entry<String, JsonElement> eventEntry : eventsEl.getAsJsonObject().entrySet()) {
                    String eventId = eventEntry.getKey();
                    if (eventId == null || eventId.isBlank() || eventId.length() > MAX_ID_LENGTH) {
                        throw new IOException("Invalid event ID in tour progress file");
                    }
                    JsonElement playersEl = eventEntry.getValue();
                    if (playersEl == null || !playersEl.isJsonObject()) {
                        throw new IOException("Tour event progress must be an object keyed by player UUID");
                    }
                    Map<String, PlayerRecord> players = new LinkedHashMap<>();
                    for (Map.Entry<String, JsonElement> playerEntry : playersEl.getAsJsonObject().entrySet()) {
                        String uuidKey = playerEntry.getKey();
                        if (uuidKey == null || uuidKey.isBlank() || uuidKey.length() > MAX_NAME_LENGTH) {
                            throw new IOException("Invalid player UUID key in tour progress file");
                        }
                        JsonElement recordEl = playerEntry.getValue();
                        if (recordEl == null || !recordEl.isJsonObject()) {
                            throw new IOException("Player tour progress must be an object");
                        }
                        JsonObject recordObj = recordEl.getAsJsonObject();
                        String playerUuid = optionalString(recordObj, "playerUuid");
                        if (playerUuid == null) {
                            playerUuid = uuidKey;
                        }
                        playerUuid = playerUuid.trim();
                        if (playerUuid.isEmpty() || playerUuid.length() > MAX_NAME_LENGTH) {
                            throw new IOException("Invalid playerUuid in tour progress file");
                        }
                        if (!playerUuid.equals(uuidKey)) {
                            throw new IOException("playerUuid does not match its key in tour progress file");
                        }
                        String playerName = optionalString(recordObj, "playerName");
                        if (playerName == null) {
                            playerName = "";
                        }
                        if (playerName.length() > MAX_NAME_LENGTH) {
                            throw new IOException("Invalid playerName in tour progress file");
                        }
                        long enrolledAt = requireLong(recordObj, "enrolledAt");
                        long completedAt = requireLong(recordObj, "completedAt");
                        boolean recapConsent = false;
                        if (recordObj.has("recapConsent")) {
                            JsonElement consentEl = recordObj.get("recapConsent");
                            if (consentEl == null || !consentEl.isJsonPrimitive()
                                || !consentEl.getAsJsonPrimitive().isBoolean()) {
                                throw new IOException("Field 'recapConsent' must be a boolean");
                            }
                            recapConsent = consentEl.getAsBoolean();
                        }
                        Map<String, Long> checkIns = new LinkedHashMap<>();
                        JsonElement checkInsEl = recordObj.get("checkIns");
                        if (checkInsEl != null && !checkInsEl.isJsonNull()) {
                            if (!checkInsEl.isJsonObject()) {
                                throw new IOException("Field 'checkIns' must be an object");
                            }
                            for (Map.Entry<String, JsonElement> checkInEntry : checkInsEl.getAsJsonObject().entrySet()) {
                                String pinId = checkInEntry.getKey();
                                if (pinId == null || pinId.isBlank() || pinId.length() > MAX_ID_LENGTH) {
                                    throw new IOException("Invalid pin ID in tour progress file");
                                }
                                JsonElement timeEl = checkInEntry.getValue();
                                if (timeEl == null || !timeEl.isJsonPrimitive()
                                    || !timeEl.getAsJsonPrimitive().isNumber()) {
                                    throw new IOException("Check-in timestamp must be a number");
                                }
                                long checkedInAt;
                                try {
                                    checkedInAt = timeEl.getAsBigDecimal().longValueExact();
                                } catch (ArithmeticException | NumberFormatException e) {
                                    throw new IOException("Invalid check-in timestamp in tour progress file", e);
                                }
                                if (checkedInAt < 0) {
                                    throw new IOException("Negative check-in timestamp in tour progress file");
                                }
                                checkIns.put(pinId, checkedInAt);
                            }
                        }
                        players.put(playerUuid, new PlayerRecord(
                            playerUuid,
                            playerName,
                            enrolledAt,
                            completedAt,
                            checkIns,
                            recapConsent
                        ));
                    }
                    loaded.put(eventId, players);
                }
            }
            events = loaded;
            health.loaded(storageFile);
            return true;
        } catch (IOException | RuntimeException e) {
            events = new LinkedHashMap<>();
            LOGGER.error(
                "Failed to load tour progress from {}. Tour writes disabled until it is repaired",
                storageFile,
                e
            );
            return false;
        }
    }

    private void persist(Map<String, Map<String, PlayerRecord>> next) {
        if (storageFile == null) {
            throw new TourStorageException("Tour progress storage is unavailable");
        }
        try {
            Path parent = storageFile.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            Path tempFile = Files.createTempFile(parent, "mcwebview-tour-progress", ".tmp");
            try {
                try (Writer writer = Files.newBufferedWriter(tempFile, StandardCharsets.UTF_8)) {
                    GSON.toJson(toStorageJson(next), writer);
                }
                long size = Files.size(tempFile);
                if (size > MAX_FILE_BYTES) {
                    throw new TourStorageException(
                        "Tour progress exceeds the " + MAX_FILE_BYTES + " byte storage limit"
                    );
                }
                try {
                    Files.move(
                        tempFile,
                        storageFile,
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE
                    );
                } catch (AtomicMoveNotSupportedException e) {
                    Files.move(tempFile, storageFile, StandardCopyOption.REPLACE_EXISTING);
                }
                health.saved(size);
            } finally {
                Files.deleteIfExists(tempFile);
            }
        } catch (IOException | JsonIOException e) {
            health.writeFailed();
            LOGGER.error("Failed to save tour progress to {}", storageFile, e);
            throw new TourStorageException("Could not save tour progress. Check the server log.");
        }
    }

    private static JsonObject toStorageJson(Map<String, Map<String, PlayerRecord>> events) {
        JsonObject root = new JsonObject();
        JsonObject eventsObj = new JsonObject();
        for (Map.Entry<String, Map<String, PlayerRecord>> eventEntry : events.entrySet()) {
            JsonObject players = new JsonObject();
            for (Map.Entry<String, PlayerRecord> playerEntry : eventEntry.getValue().entrySet()) {
                PlayerRecord record = playerEntry.getValue();
                JsonObject obj = new JsonObject();
                obj.addProperty("playerUuid", record.playerUuid);
                obj.addProperty("playerName", record.playerName);
                obj.addProperty("enrolledAt", record.enrolledAt);
                obj.addProperty("completedAt", record.completedAt);
                obj.addProperty("recapConsent", record.recapConsent);
                JsonObject checkIns = new JsonObject();
                for (Map.Entry<String, Long> checkIn : record.checkIns.entrySet()) {
                    checkIns.addProperty(checkIn.getKey(), checkIn.getValue());
                }
                obj.add("checkIns", checkIns);
                players.add(playerEntry.getKey(), obj);
            }
            eventsObj.add(eventEntry.getKey(), players);
        }
        root.add("events", eventsObj);
        return root;
    }

    private static Map<String, Map<String, PlayerRecord>> deepCopy(Map<String, Map<String, PlayerRecord>> source) {
        Map<String, Map<String, PlayerRecord>> copy = new LinkedHashMap<>();
        for (Map.Entry<String, Map<String, PlayerRecord>> eventEntry : source.entrySet()) {
            Map<String, PlayerRecord> players = new LinkedHashMap<>();
            for (Map.Entry<String, PlayerRecord> playerEntry : eventEntry.getValue().entrySet()) {
                players.put(playerEntry.getKey(), playerEntry.getValue().copy());
            }
            copy.put(eventEntry.getKey(), players);
        }
        return copy;
    }

    private static PlayerProgress snapshot(String eventId, PlayerRecord record) {
        return new PlayerProgress(
            eventId,
            record.playerUuid,
            record.playerName,
            record.enrolledAt,
            record.completedAt,
            Map.copyOf(record.checkIns)
        );
    }

    private static Map<String, CommunityHub.PinInfo> indexPins(List<CommunityHub.PinInfo> pins) {
        Map<String, CommunityHub.PinInfo> index = new LinkedHashMap<>();
        if (pins != null) {
            for (CommunityHub.PinInfo pin : pins) {
                if (pin != null && pin.id() != null) {
                    index.putIfAbsent(pin.id(), pin);
                }
            }
        }
        return index;
    }

    private static List<Stop> resolveStops(CommunityHub.MapEvent event, Map<String, CommunityHub.PinInfo> pinIndex) {
        List<Stop> stops = new ArrayList<>();
        if (event == null) {
            return stops;
        }
        Set<String> seen = new LinkedHashSet<>();
        if ("route".equals(event.targetType())) {
            if (event.routePinIds() != null) {
                for (String id : event.routePinIds()) {
                    if (id == null || !seen.add(id)) {
                        continue;
                    }
                    CommunityHub.PinInfo pin = pinIndex.get(id);
                    if (pin == null) {
                        continue;
                    }
                    int radius = pin.radius() > 0 ? pin.radius() : 16;
                    stops.add(new Stop(pin, radius));
                }
            }
        } else if ("area".equals(event.targetType())) {
            String id = event.areaPinId();
            if (id != null && !id.isBlank() && seen.add(id)) {
                CommunityHub.PinInfo pin = pinIndex.get(id);
                if (pin != null) {
                    stops.add(new Stop(pin, Math.max(16, pin.radius())));
                }
            }
        }
        return stops;
    }

    private static boolean allStopsCheckedIn(PlayerRecord record, List<Stop> stops) {
        return !stops.isEmpty() && countValidCheckIns(record, stops) == stops.size();
    }

    private static boolean isSequentialHunt(CommunityHub.MapEvent event) {
        return event != null && event.huntMode() && event.sequentialClues();
    }

    private static int nextUncheckedStageIndex(PlayerRecord record, List<Stop> stops) {
        for (int i = 0; i < stops.size(); i++) {
            if (!record.checkIns.containsKey(stops.get(i).pin().id())) {
                return i;
            }
        }
        return -1;
    }

    private static String clueAt(CommunityHub.MapEvent event, int index) {
        if (event == null || event.clues() == null || index < 0 || index >= event.clues().size()) {
            return "";
        }
        String clue = event.clues().get(index);
        return clue == null ? "" : clue;
    }

    private static int countValidCheckIns(PlayerRecord record, List<Stop> stops) {
        int count = 0;
        for (Stop stop : stops) {
            if (record.checkIns.containsKey(stop.pin().id())) {
                count++;
            }
        }
        return count;
    }

    private static String validateEventId(String eventId) {
        if (eventId == null || eventId.isBlank()) {
            throw new IllegalArgumentException("Event ID is required");
        }
        String trimmed = eventId.trim();
        if (trimmed.length() > MAX_ID_LENGTH || trimmed.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            throw new IllegalArgumentException("Invalid event ID");
        }
        return trimmed;
    }

    private static String validatePlayerUuid(String playerUuid) {
        if (playerUuid == null || playerUuid.isBlank()) {
            throw new IllegalArgumentException("Player UUID is required");
        }
        String trimmed = playerUuid.trim();
        if (trimmed.length() > MAX_NAME_LENGTH) {
            throw new IllegalArgumentException("Invalid player UUID");
        }
        return trimmed;
    }

    private static String sanitizeName(String playerName) {
        if (playerName == null) {
            return "";
        }
        String trimmed = playerName.trim();
        if (trimmed.length() > MAX_NAME_LENGTH) {
            return trimmed.substring(0, MAX_NAME_LENGTH);
        }
        return trimmed;
    }

    private static String optionalString(JsonObject obj, String key) throws IOException {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IOException("Field '" + key + "' must be a string");
        }
        return el.getAsString();
    }

    private static long requireLong(JsonObject obj, String key) throws IOException {
        JsonElement el = obj.get(key);
        if (el == null || !el.isJsonPrimitive() || !el.getAsJsonPrimitive().isNumber()) {
            throw new IOException("Field '" + key + "' must be a number");
        }
        try {
            long value = el.getAsBigDecimal().longValueExact();
            if (value < 0) {
                throw new IOException("Field '" + key + "' must be non-negative");
            }
            return value;
        } catch (ArithmeticException | NumberFormatException e) {
            throw new IOException("Field '" + key + "' must be an integer", e);
        }
    }
}
