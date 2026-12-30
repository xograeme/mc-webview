package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Builds a redacted, one-click World Atlas backup archive containing only the
 * fixed allowlist of world data files plus a manifest. Configuration files,
 * tokens, webhooks, and host paths are never read or written.
 */
final class WorldAtlasBackup {
    private static final int FORMAT_VERSION = 1;
    private static final long KIB = 1024L;
    private static final long MIB = 1024L * KIB;
    private static final long MAX_TOTAL_UNCOMPRESSED_BYTES = 24L * MIB;
    private static final String MANIFEST_NAME = "manifest.json";
    private static final String EXPERIMENTS_NAME = "mcwebview-experiments.json";
    private static final DateTimeFormatter FILENAME_TIMESTAMP =
        DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss'Z'").withZone(ZoneOffset.UTC);
    private static final Gson GSON = new GsonBuilder()
        .setPrettyPrinting()
        .disableHtmlEscaping()
        .serializeNulls()
        .create();

    private record AllowlistedFile(String name, long maxBytes) {}

    private static final List<AllowlistedFile> ALLOWLIST = List.of(
        new AllowlistedFile("mcwebview-pins.json", 8L * MIB),
        new AllowlistedFile("mcwebview-collections.json", 4L * MIB),
        new AllowlistedFile("mcwebview-portal-pairs.json", 512L * KIB),
        new AllowlistedFile("mcwebview-community.json", 1L * MIB),
        new AllowlistedFile("mcwebview-tour-progress.json", 2L * MIB),
        new AllowlistedFile(EXPERIMENTS_NAME, 256L * KIB),
        new AllowlistedFile("mcwebview-lastseen.json", 4L * MIB),
        new AllowlistedFile("mcwebview-activity.jsonl", 1L * MIB)
    );

    private WorldAtlasBackup() {}

    record Bundle(
        byte[] zipBytes,
        String filename,
        int includedCount,
        int missingCount,
        int skippedCount,
        long totalUncompressedBytes
    ) {}

    static Bundle create(Path worldRoot, String modVersion, long exportedAtMillis) throws IOException {
        return create(worldRoot, null, modVersion, exportedAtMillis);
    }

    static Bundle create(Path worldRoot, Path experimentsFile, String modVersion, long exportedAtMillis)
        throws IOException {
        if (worldRoot == null) {
            throw new IOException("World root is unavailable");
        }
        Path externalExperiments = null;
        if (experimentsFile != null) {
            Path fileName = experimentsFile.getFileName();
            if (fileName != null && EXPERIMENTS_NAME.equals(fileName.toString())) {
                externalExperiments = experimentsFile;
            }
        }
        WorldData data = new WorldData(worldRoot, externalExperiments);

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (AllowlistedFile allowed : ALLOWLIST) {
                data.collect(allowed);
            }

            byte[] manifestBytes = buildManifest(modVersion, exportedAtMillis, data.entries())
                .getBytes(StandardCharsets.UTF_8);
            writeEntry(zip, MANIFEST_NAME, manifestBytes, exportedAtMillis);

            for (EntryResult entry : data.entries()) {
                if (entry.bytes != null) {
                    writeEntry(zip, entry.name, entry.bytes, exportedAtMillis);
                }
            }
        }

        return new Bundle(
            out.toByteArray(),
            "mc-webview-atlas-backup-" + FILENAME_TIMESTAMP.format(Instant.ofEpochMilli(exportedAtMillis)) + ".zip",
            data.includedCount,
            data.missingCount,
            data.skippedCount,
            data.totalUncompressedBytes
        );
    }

    static String sha256Hex(byte[] data) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(data));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 is unavailable", ex);
        }
    }

    private static void writeEntry(ZipOutputStream zip, String name, byte[] bytes, long exportedAtMillis)
        throws IOException {
        ZipEntry entry = new ZipEntry(safeEntryName(name));
        entry.setTime(exportedAtMillis);
        zip.putNextEntry(entry);
        try {
            zip.write(bytes);
        } finally {
            zip.closeEntry();
        }
    }

    private static String safeEntryName(String name) {
        Path fileName = Path.of(name).getFileName();
        String base = fileName == null ? "" : fileName.toString();
        if (base.isBlank() || base.equals(".") || base.equals("..") || base.contains("/") || base.contains("\\")
            || base.contains(":")) {
            throw new IllegalArgumentException("Invalid backup entry name");
        }
        return base;
    }

    private static String sanitizeVersion(String modVersion) {
        String raw = modVersion == null ? "" : modVersion.trim();
        StringBuilder sanitized = new StringBuilder();
        for (int i = 0; i < raw.length() && sanitized.length() < 64; i++) {
            char ch = raw.charAt(i);
            if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
                || ch == '.' || ch == '_' || ch == '+' || ch == '-') {
                sanitized.append(ch);
            } else {
                sanitized.append('_');
            }
        }
        String result = sanitized.toString();
        return result.isBlank() ? "dev" : result;
    }

    private static String buildManifest(String modVersion, long exportedAtMillis, List<EntryResult> entries) {
        JsonObject manifest = new JsonObject();
        manifest.addProperty("formatVersion", FORMAT_VERSION);
        manifest.addProperty("exportedAt", exportedAtMillis);
        manifest.addProperty("modVersion", sanitizeVersion(modVersion));
        manifest.addProperty("redacted", true);

        JsonArray excluded = new JsonArray();
        excluded.add("config/mcwebview.json");
        excluded.add("adminToken");
        excluded.add("webhooks");
        excluded.add("botTokens");
        excluded.add("hostPaths");
        manifest.add("excluded", excluded);

        JsonArray files = new JsonArray();
        for (EntryResult result : entries) {
            JsonObject file = new JsonObject();
            file.addProperty("name", Path.of(result.name).getFileName().toString());
            file.addProperty("status", result.status);
            file.addProperty("bytes", result.bytes == null ? 0L : result.bytes.length);
            if (result.bytes == null) {
                file.add("sha256", JsonNull.INSTANCE);
            } else {
                file.addProperty("sha256", sha256Hex(result.bytes));
            }
            files.add(file);
        }
        manifest.add("files", files);
        return GSON.toJson(manifest);
    }

    private static final class EntryResult {
        final String name;
        final String status;
        final byte[] bytes;

        EntryResult(String name, String status, byte[] bytes) {
            this.name = name;
            this.status = status;
            this.bytes = bytes;
        }
    }

    private static final class WorldData {
        private final Path worldRoot;
        private final Path experimentsFile;
        private final java.util.ArrayList<EntryResult> entries = new java.util.ArrayList<>();
        private long totalUncompressedBytes;
        private int includedCount;
        private int missingCount;
        private int skippedCount;

        WorldData(Path worldRoot, Path experimentsFile) {
            this.worldRoot = worldRoot;
            this.experimentsFile = experimentsFile;
        }

        List<EntryResult> entries() {
            return entries;
        }

        void collect(AllowlistedFile allowed) {
            Path file = allowed.name().equals(EXPERIMENTS_NAME) && experimentsFile != null
                ? experimentsFile
                : worldRoot.resolve(allowed.name());
            String status;
            byte[] bytes = null;
            try {
                if (Files.isSymbolicLink(file)) {
                    status = "skipped_symlink";
                    skippedCount++;
                } else if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) {
                    status = "missing";
                    missingCount++;
                } else if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
                    status = "unreadable";
                    skippedCount++;
                } else {
                    try (var stream = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                        byte[] raw = stream.readNBytes(Math.toIntExact(allowed.maxBytes() + 1));
                        if (raw.length > allowed.maxBytes()
                            || totalUncompressedBytes + raw.length > MAX_TOTAL_UNCOMPRESSED_BYTES) {
                            status = "skipped_oversized";
                            skippedCount++;
                        } else {
                            bytes = raw;
                            totalUncompressedBytes += raw.length;
                            includedCount++;
                            status = "included";
                        }
                    }
                }
            } catch (IOException | RuntimeException ex) {
                bytes = null;
                status = "unreadable";
                skippedCount++;
            }
            entries.add(new EntryResult(allowed.name(), status, bytes));
        }
    }
}
