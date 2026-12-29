package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.authlib.properties.Property;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.util.WorldSavePath;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.Reader;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Base64;
import java.util.Collection;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public final class PlayerAvatarManager {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);

    public static final int AVATAR_SIZE = 64;
    private static final int FACE_SIZE = 8;
    private static final int MAX_SKIN_DIMENSION = 2048;
    private static final int MAX_MEMORY_ENTRIES = 256;
    private static final int MAX_NEGATIVE_ENTRIES = 512;
    private static final int MAX_SKIN_BYTES = 512 * 1024;
    private static final int MAX_PROFILE_BYTES = 64 * 1024;
    private static final long NEGATIVE_CACHE_MS = 5L * 60L * 1000L;
    private static final String USER_AGENT = ModUserAgent.value();
    private static final String SESSION_PROFILE_URL = "https://sessionserver.mojang.com/session/minecraft/profile/";

    private record AvatarEntry(byte[] png, String skinUrl, String hash) {}

    private final Object cacheLock = new Object();
    private final Object diskWriteLock = new Object();
    private final Map<String, AvatarEntry> memoryCache = new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, AvatarEntry> eldest) {
            return size() > MAX_MEMORY_ENTRIES;
        }
    };

    private final ConcurrentHashMap<String, String> nameToUuid = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> knownSkinUrlByUuid = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> avatarHashByUuid = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Long> negativeCacheUntil = new ConcurrentHashMap<>();
    private final Set<String> inFlight = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, CompletableFuture<byte[]>> inFlightByUuid = new ConcurrentHashMap<>();

    private final HttpClient httpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(4))
        .followRedirects(HttpClient.Redirect.NEVER)
        .build();

    private volatile Path avatarDir;
    private volatile ExecutorService executor;

    public synchronized void start(MinecraftServer server) {
        Path dir = server != null ? server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-avatars") : null;
        Path userCache = server != null ? server.getRunDirectory().resolve("usercache.json") : null;
        start(dir, userCache);
    }

    public synchronized void start(Path avatarDir, Path userCachePath) {
        stop();
        this.avatarDir = avatarDir;
        if (avatarDir != null) {
            try {
                Files.createDirectories(avatarDir);
            } catch (IOException e) {
                LOGGER.warn("Could not create avatar cache directory {}: {}", avatarDir, e.getClass().getSimpleName());
            }
        }
        loadUserCache(userCachePath);

        AtomicInteger threadId = new AtomicInteger(1);
        this.executor = Executors.newFixedThreadPool(2, r -> {
            Thread t = new Thread(r, "mc-webview-avatar-" + threadId.getAndIncrement());
            t.setDaemon(true);
            return t;
        });
    }

    public synchronized void stop() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        synchronized (cacheLock) {
            memoryCache.clear();
        }
        nameToUuid.clear();
        knownSkinUrlByUuid.clear();
        avatarHashByUuid.clear();
        negativeCacheUntil.clear();
        inFlight.clear();
        for (CompletableFuture<byte[]> future : inFlightByUuid.values()) {
            future.complete(null);
        }
        inFlightByUuid.clear();
        avatarDir = null;
    }

    /**
     * Called on the server thread (JOIN and periodic snapshot). Strictly O(1) non-blocking:
     * extracts the player's GameProfile skin URL and schedules async download+render only when new/changed.
     */
    public void observePlayer(ServerPlayerEntity player) {
        if (player == null) {
            return;
        }
        String uuid = normalizeUuid(player.getUuidAsString());
        if (uuid == null) {
            return;
        }
        String name = player.getName().getString();
        if (name != null && !name.isBlank()) {
            nameToUuid.put(name.trim().toLowerCase(Locale.ROOT), uuid);
        }

        String skinUrl = extractSkinUrl(player.getGameProfile());
        if (skinUrl == null || skinUrl.isBlank()) {
            // No textures property on GameProfile (e.g., offline mode): fall back to disk/Mojang async if not cached.
            if (!avatarHashByUuid.containsKey(uuid)) {
                scheduleSessionFetch(uuid);
            }
            return;
        }

        String previousUrl = knownSkinUrlByUuid.get(uuid);
        if (skinUrl.equals(previousUrl) && avatarHashByUuid.containsKey(uuid)) {
            return;
        }

        scheduleSkinFetch(uuid, skinUrl);
    }

    public String resolveUuidByName(String name) {
        if (name == null || name.isBlank()) {
            return null;
        }
        return nameToUuid.get(name.trim().toLowerCase(Locale.ROOT));
    }

    public String getAvatarHash(String uuidOrNull) {
        String uuid = normalizeUuid(uuidOrNull);
        return uuid != null ? avatarHashByUuid.get(uuid) : null;
    }

    /**
     * Non-blocking HTTP endpoint lookup: checks memory -> disk -> triggers async Mojang fetch on miss.
     */
    public byte[] getAvatarPng(String uuidParam, String nameParam) {
        String uuid = resolveUuidParam(uuidParam, nameParam);
        if (uuid == null) {
            return null;
        }
        byte[] cached = getCachedAvatarPng(uuid);
        if (cached != null) {
            return cached;
        }
        scheduleSessionFetch(uuid);
        return null;
    }

    /**
     * Off-thread lookup for background workers (e.g. Discord webhook daemon — never call on the MC server thread):
     * returns cached PNG immediately, or awaits an in-flight/triggered fetch up to timeoutMs.
     */
    public byte[] getOrFetchAvatarPng(String uuidParam, String nameParam, long timeoutMs) {
        String uuid = resolveUuidParam(uuidParam, nameParam);
        if (uuid == null) {
            return null;
        }
        byte[] cached = getCachedAvatarPng(uuid);
        CompletableFuture<byte[]> pending = inFlightByUuid.get(uuid);
        if (cached != null && pending == null) {
            return cached;
        }
        if (pending == null) {
            pending = scheduleSessionFetch(uuid);
        }
        if (pending != null && timeoutMs > 0L) {
            try {
                byte[] fetched = pending.get(timeoutMs, TimeUnit.MILLISECONDS);
                if (fetched != null && fetched.length > 0) {
                    return fetched;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return cached;
            } catch (Exception ignored) {
                // timeout or fetch failure — fall back to cached bytes if available
            }
        }
        return cached != null ? cached : getCachedAvatarPng(uuid);
    }

    private String resolveUuidParam(String uuidParam, String nameParam) {
        String uuid = normalizeUuid(uuidParam);
        if (uuid == null && nameParam != null && !nameParam.isBlank()) {
            uuid = resolveUuidByName(nameParam);
        }
        return uuid;
    }

    private byte[] getCachedAvatarPng(String uuid) {
        synchronized (cacheLock) {
            AvatarEntry entry = memoryCache.get(uuid);
            if (entry != null) {
                return entry.png();
            }
        }
        byte[] fromDisk = readAvatarFromDisk(uuid);
        if (fromDisk != null) {
            String hash = shortSha256(fromDisk);
            putMemoryCache(uuid, fromDisk, knownSkinUrlByUuid.get(uuid), hash);
            return fromDisk;
        }
        return null;
    }

    private CompletableFuture<byte[]> scheduleSkinFetch(String uuid, String skinUrl) {
        ExecutorService exec = this.executor;
        if (exec == null || exec.isShutdown()) {
            return null;
        }
        String taskKey = uuid + "|" + skinUrl;
        if (isNegativelyCached(taskKey)) {
            return null;
        }
        if (!inFlight.add(taskKey)) {
            return inFlightByUuid.get(uuid);
        }
        CompletableFuture<byte[]> future = new CompletableFuture<>();
        inFlightByUuid.put(uuid, future);
        try {
            exec.execute(() -> {
                byte[] rendered = null;
                try {
                    rendered = fetchAndStoreSkin(uuid, skinUrl, taskKey);
                } finally {
                    inFlight.remove(taskKey);
                    inFlightByUuid.remove(uuid, future);
                    future.complete(rendered);
                }
            });
            return future;
        } catch (Exception ignored) {
            inFlight.remove(taskKey);
            inFlightByUuid.remove(uuid, future);
            future.complete(null);
            return null;
        }
    }

    private CompletableFuture<byte[]> scheduleSessionFetch(String uuid) {
        ExecutorService exec = this.executor;
        if (exec == null || exec.isShutdown()) {
            return null;
        }
        String taskKey = "session|" + uuid;
        if (isNegativelyCached(taskKey)) {
            return null;
        }
        if (!inFlight.add(taskKey)) {
            return inFlightByUuid.get(uuid);
        }
        CompletableFuture<byte[]> future = new CompletableFuture<>();
        inFlightByUuid.put(uuid, future);
        try {
            exec.execute(() -> {
                byte[] rendered = null;
                try {
                    String skinUrl = fetchSkinUrlFromMojangSession(uuid);
                    if (skinUrl == null) {
                        markNegative(taskKey);
                    } else {
                        rendered = fetchAndStoreSkin(uuid, skinUrl, taskKey);
                    }
                } finally {
                    inFlight.remove(taskKey);
                    inFlightByUuid.remove(uuid, future);
                    future.complete(rendered);
                }
            });
            return future;
        } catch (Exception ignored) {
            inFlight.remove(taskKey);
            inFlightByUuid.remove(uuid, future);
            future.complete(null);
            return null;
        }
    }

    private byte[] fetchAndStoreSkin(String uuid, String skinUrl, String taskKey) {
        if (!isSafeSkinUrl(skinUrl)) {
            LOGGER.warn("Rejected unsafe skin URL for player {}", uuid);
            markNegative(taskKey);
            return null;
        }
        try {
            byte[] rawSkin = downloadBounded(skinUrl, MAX_SKIN_BYTES);
            if (rawSkin == null) {
                markNegative(taskKey);
                return null;
            }
            byte[] rendered = renderHeadPng(rawSkin);
            if (rendered == null) {
                markNegative(taskKey);
                return null;
            }
            String hash = shortSha256(rendered);
            knownSkinUrlByUuid.put(uuid, skinUrl);
            putMemoryCache(uuid, rendered, skinUrl, hash);
            writeAvatarToDisk(uuid, rendered);
            negativeCacheUntil.remove(taskKey);
            return rendered;
        } catch (Exception e) {
            LOGGER.debug("Failed fetching avatar for {}: {}", uuid, e.getClass().getSimpleName());
            markNegative(taskKey);
            return null;
        }
    }

    private String fetchSkinUrlFromMojangSession(String uuid) {
        String uuid32 = uuid.replace("-", "");
        if (uuid32.length() != 32) {
            return null;
        }
        try {
            byte[] body = downloadBounded(SESSION_PROFILE_URL + uuid32, MAX_PROFILE_BYTES);
            if (body == null) {
                return null;
            }
            JsonElement parsed = JsonParser.parseString(new String(body, StandardCharsets.UTF_8));
            if (parsed == null || !parsed.isJsonObject()) {
                return null;
            }
            JsonArray props = parsed.getAsJsonObject().getAsJsonArray("properties");
            if (props == null) {
                return null;
            }
            for (JsonElement el : props) {
                if (!el.isJsonObject()) {
                    continue;
                }
                JsonObject prop = el.getAsJsonObject();
                JsonElement nameEl = prop.get("name");
                JsonElement valEl = prop.get("value");
                if (nameEl != null && valEl != null
                    && nameEl.isJsonPrimitive() && valEl.isJsonPrimitive()
                    && "textures".equals(nameEl.getAsString())) {
                    String url = extractSkinUrlFromBase64(valEl.getAsString());
                    if (url != null) {
                        return url;
                    }
                }
            }
        } catch (Exception e) {
            LOGGER.debug("Mojang session profile lookup failed for {}: {}", uuid, e.getClass().getSimpleName());
        }
        return null;
    }

    private byte[] downloadBounded(String url, int maxBytes) throws IOException, InterruptedException {
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(url))
            .timeout(Duration.ofSeconds(6))
            .header("User-Agent", USER_AGENT)
            .GET()
            .build();
        HttpResponse<InputStream> res = httpClient.send(req, HttpResponse.BodyHandlers.ofInputStream());
        try (InputStream in = res.body()) {
            if (res.statusCode() != 200) {
                return null;
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    return null;
                }
                baos.write(buf, 0, n);
            }
            return baos.size() > 0 ? baos.toByteArray() : null;
        }
    }

    private void putMemoryCache(String uuid, byte[] png, String skinUrl, String hash) {
        synchronized (cacheLock) {
            memoryCache.put(uuid, new AvatarEntry(png, skinUrl, hash));
        }
        avatarHashByUuid.put(uuid, hash);
    }

    private boolean isNegativelyCached(String key) {
        Long until = negativeCacheUntil.get(key);
        if (until == null) {
            return false;
        }
        if (System.currentTimeMillis() < until) {
            return true;
        }
        negativeCacheUntil.remove(key, until);
        return false;
    }

    private void markNegative(String key) {
        if (negativeCacheUntil.size() >= MAX_NEGATIVE_ENTRIES) {
            negativeCacheUntil.clear();
        }
        negativeCacheUntil.put(key, System.currentTimeMillis() + NEGATIVE_CACHE_MS);
    }

    public byte[] readAvatarFromDisk(String rawUuid) {
        Path file = resolveAvatarFile(rawUuid);
        if (file == null || !Files.isRegularFile(file)) {
            return null;
        }
        try {
            long size = Files.size(file);
            if (size <= 0 || size > MAX_SKIN_BYTES) {
                return null;
            }
            return Files.readAllBytes(file);
        } catch (IOException e) {
            LOGGER.debug("Could not read cached avatar {}: {}", file, e.getClass().getSimpleName());
            return null;
        }
    }

    public boolean writeAvatarToDisk(String rawUuid, byte[] pngBytes) {
        Path file = resolveAvatarFile(rawUuid);
        if (file == null || pngBytes == null || pngBytes.length == 0) {
            return false;
        }
        synchronized (diskWriteLock) {
            Path tmp = null;
            try {
                Path parent = file.getParent();
                if (parent != null) {
                    Files.createDirectories(parent);
                }
                tmp = Files.createTempFile(parent, file.getFileName().toString() + ".", ".tmp");
                Files.write(tmp, pngBytes);
                try {
                    Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                } catch (AtomicMoveNotSupportedException e) {
                    Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
                }
                tmp = null;
                return true;
            } catch (IOException e) {
                LOGGER.warn("Failed writing cached avatar {}: {}", file, e.getClass().getSimpleName());
                return false;
            } finally {
                if (tmp != null) {
                    try {
                        Files.deleteIfExists(tmp);
                    } catch (IOException ignored) {
                        // best-effort cleanup
                    }
                }
            }
        }
    }

    private Path resolveAvatarFile(String rawUuid) {
        Path dir = this.avatarDir;
        String uuid = normalizeUuid(rawUuid);
        if (dir == null || uuid == null) {
            return null;
        }
        Path resolved = dir.resolve(uuid + ".png").normalize();
        return resolved.startsWith(dir.normalize()) ? resolved : null;
    }

    private void loadUserCache(Path userCachePath) {
        if (userCachePath == null || !Files.isRegularFile(userCachePath)) {
            return;
        }
        try (Reader reader = Files.newBufferedReader(userCachePath, StandardCharsets.UTF_8)) {
            JsonElement parsed = JsonParser.parseReader(reader);
            if (parsed == null || !parsed.isJsonArray()) {
                return;
            }
            for (JsonElement el : parsed.getAsJsonArray()) {
                if (!el.isJsonObject()) {
                    continue;
                }
                JsonObject obj = el.getAsJsonObject();
                JsonElement nameEl = obj.get("name");
                JsonElement uuidEl = obj.get("uuid");
                if (nameEl != null && uuidEl != null && nameEl.isJsonPrimitive() && uuidEl.isJsonPrimitive()) {
                    String uuid = normalizeUuid(uuidEl.getAsString());
                    String name = nameEl.getAsString().trim();
                    if (uuid != null && !name.isEmpty()) {
                        nameToUuid.put(name.toLowerCase(Locale.ROOT), uuid);
                    }
                }
            }
        } catch (Exception e) {
            LOGGER.debug("Could not read usercache.json for avatars: {}", e.getClass().getSimpleName());
        }
    }

    // --- Pure static helpers (directly unit-testable) ---

    public static String normalizeUuid(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String s = raw.trim().toLowerCase(Locale.ROOT);
        if (s.length() == 32) {
            for (int i = 0; i < 32; i++) {
                char c = s.charAt(i);
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
                    return null;
                }
            }
            s = s.substring(0, 8) + "-" + s.substring(8, 12) + "-" + s.substring(12, 16) + "-" + s.substring(16, 20) + "-" + s.substring(20);
        }
        if (s.length() != 36) {
            return null;
        }
        try {
            UUID parsed = UUID.fromString(s);
            String canonical = parsed.toString().toLowerCase(Locale.ROOT);
            return canonical.equals(s) ? canonical : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    public static String extractSkinUrl(GameProfile profile) {
        if (profile == null || profile.properties() == null) {
            return null;
        }
        Collection<Property> textures = profile.properties().get("textures");
        if (textures == null || textures.isEmpty()) {
            return null;
        }
        for (Property prop : textures) {
            if (prop != null && prop.value() != null && !prop.value().isBlank()) {
                String url = extractSkinUrlFromBase64(prop.value());
                if (url != null) {
                    return url;
                }
            }
        }
        return null;
    }

    public static String extractSkinUrlFromBase64(String base64Payload) {
        if (base64Payload == null || base64Payload.isBlank()) {
            return null;
        }
        try {
            byte[] decoded = Base64.getMimeDecoder().decode(base64Payload.trim());
            JsonElement parsed = JsonParser.parseString(new String(decoded, StandardCharsets.UTF_8));
            if (parsed == null || !parsed.isJsonObject()) {
                return null;
            }
            JsonObject texturesObj = parsed.getAsJsonObject().getAsJsonObject("textures");
            if (texturesObj == null) {
                return null;
            }
            JsonObject skinObj = texturesObj.getAsJsonObject("SKIN");
            if (skinObj == null) {
                return null;
            }
            JsonElement urlEl = skinObj.get("url");
            if (urlEl == null || !urlEl.isJsonPrimitive()) {
                return null;
            }
            String url = urlEl.getAsString().trim();
            return url.isEmpty() ? null : url;
        } catch (Exception e) {
            return null;
        }
    }

    public static boolean isSafeSkinUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return false;
        }
        URI uri;
        try {
            uri = URI.create(rawUrl.trim());
        } catch (IllegalArgumentException e) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
            return false;
        }
        if (uri.getUserInfo() != null) {
            return false;
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return false;
        }
        String lowerHost = host.toLowerCase(Locale.ROOT);
        if ("localhost".equals(lowerHost)
            || lowerHost.endsWith(".localhost")
            || lowerHost.endsWith(".local")
            || lowerHost.endsWith(".internal")) {
            return false;
        }
        try {
            InetAddress[] addresses = InetAddress.getAllByName(host);
            if (addresses == null || addresses.length == 0) {
                return false;
            }
            for (InetAddress addr : addresses) {
                if (!isPublicAddress(addr)) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static boolean isPublicAddress(InetAddress addr) {
        if (addr == null) {
            return false;
        }
        if (addr.isAnyLocalAddress()
            || addr.isLoopbackAddress()
            || addr.isLinkLocalAddress()
            || addr.isSiteLocalAddress()
            || addr.isMulticastAddress()) {
            return false;
        }
        if (addr instanceof Inet4Address) {
            byte[] b = addr.getAddress();
            int b0 = b[0] & 0xFF;
            int b1 = b[1] & 0xFF;
            int b2 = b[2] & 0xFF;
            if (b0 == 0 || b0 == 10 || b0 == 127 || b0 >= 224) {
                return false;
            }
            if (b0 == 100 && (b1 & 0xC0) == 64) {
                return false; // 100.64.0.0/10 CGNAT
            }
            if (b0 == 169 && b1 == 254) {
                return false;
            }
            if (b0 == 172 && (b1 & 0xF0) == 16) {
                return false;
            }
            if (b0 == 192 && b1 == 168) {
                return false;
            }
            if (b0 == 192 && b1 == 0 && b2 == 0) {
                return false;
            }
            if (b0 == 198 && (b1 == 18 || b1 == 19)) {
                return false;
            }
            return true;
        }
        if (addr instanceof Inet6Address) {
            byte[] b = addr.getAddress();
            int b0 = b[0] & 0xFF;
            int b1 = b[1] & 0xFF;
            if ((b0 & 0xFE) == 0xFC) {
                return false; // fc00::/7 Unique Local Address
            }
            if (b0 == 0xFE && (b1 & 0xC0) == 0x80) {
                return false; // fe80::/10 Link-Local
            }
            if (b0 == 0xFE && (b1 & 0xC0) == 0xC0) {
                return false; // fec0::/10 Site-Local
            }
            return true;
        }
        return false;
    }

    public static byte[] renderHeadPng(byte[] rawSkinPng) {
        if (rawSkinPng == null || rawSkinPng.length == 0) {
            return null;
        }
        try (ImageInputStream iis = ImageIO.createImageInputStream(new ByteArrayInputStream(rawSkinPng))) {
            if (iis == null) {
                return null;
            }
            Iterator<ImageReader> readers = ImageIO.getImageReaders(iis);
            if (!readers.hasNext()) {
                return null;
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(iis, true, true);
                int w = reader.getWidth(0);
                int h = reader.getHeight(0);
                if (w < 64 || h < 32 || w > MAX_SKIN_DIMENSION || h > MAX_SKIN_DIMENSION) {
                    return null;
                }
                BufferedImage skin = reader.read(0);
                return renderHeadPng(skin);
            } finally {
                reader.dispose();
            }
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Composites the face (8*scale,8*scale) and hat overlay (40*scale,8*scale)
     * onto a crisp nearest-neighbor 64x64 ARGB PNG without Graphics2D (headless safe).
     * Supports standard 64x32/64x64 skins as well as HD integer-scaled skins (128x128, 256x256, etc.).
     */
    public static byte[] renderHeadPng(BufferedImage skin) {
        if (skin == null
            || skin.getWidth() < 64
            || skin.getHeight() < 32
            || skin.getWidth() > MAX_SKIN_DIMENSION
            || skin.getHeight() > MAX_SKIN_DIMENSION) {
            return null;
        }
        int scale = Math.max(1, Math.min(skin.getWidth() / 64, skin.getHeight() / 32));
        int faceSize = FACE_SIZE * scale;
        int faceX = 8 * scale;
        int faceY = 8 * scale;
        int hatX = 40 * scale;
        boolean legacySkin = skin.getHeight() < 64 * scale;
        boolean applyHat = !legacySkin || !isSolidBlackHat(skin, hatX, faceY, faceSize);

        BufferedImage out = new BufferedImage(AVATAR_SIZE, AVATAR_SIZE, BufferedImage.TYPE_INT_ARGB);
        for (int oy = 0; oy < AVATAR_SIZE; oy++) {
            int sy = (oy * faceSize) / AVATAR_SIZE;
            for (int ox = 0; ox < AVATAR_SIZE; ox++) {
                int sx = (ox * faceSize) / AVATAR_SIZE;
                int faceRgb = skin.getRGB(faceX + sx, faceY + sy);
                int baseR = (faceRgb >>> 16) & 0xFF;
                int baseG = (faceRgb >>> 8) & 0xFF;
                int baseB = faceRgb & 0xFF;

                int finalArgb;
                if (applyHat) {
                    int hatArgb = skin.getRGB(hatX + sx, faceY + sy);
                    int ha = (hatArgb >>> 24) & 0xFF;
                    if (ha == 0) {
                        finalArgb = 0xFF000000 | (baseR << 16) | (baseG << 8) | baseB;
                    } else if (ha == 255) {
                        finalArgb = 0xFF000000 | (hatArgb & 0x00FFFFFF);
                    } else {
                        int hr = (hatArgb >>> 16) & 0xFF;
                        int hg = (hatArgb >>> 8) & 0xFF;
                        int hb = hatArgb & 0xFF;
                        int inv = 255 - ha;
                        int outR = (hr * ha + baseR * inv + 127) / 255;
                        int outG = (hg * ha + baseG * inv + 127) / 255;
                        int outB = (hb * ha + baseB * inv + 127) / 255;
                        finalArgb = 0xFF000000 | (outR << 16) | (outG << 8) | outB;
                    }
                } else {
                    finalArgb = 0xFF000000 | (baseR << 16) | (baseG << 8) | baseB;
                }

                out.setRGB(ox, oy, finalArgb);
            }
        }

        try {
            ByteArrayOutputStream baos = new ByteArrayOutputStream(2048);
            ImageIO.write(out, "PNG", baos);
            return baos.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static boolean isSolidBlackHat(BufferedImage skin, int hatX, int hatY, int size) {
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                if (skin.getRGB(hatX + x, hatY + y) != 0xFF000000) {
                    return false;
                }
            }
        }
        return true;
    }

    private static String shortSha256(byte[] data) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder sb = new StringBuilder(8);
            for (int i = 0; i < 4; i++) {
                sb.append(String.format(Locale.ROOT, "%02x", digest[i] & 0xFF));
            }
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(java.util.Arrays.hashCode(data));
        }
    }
}
