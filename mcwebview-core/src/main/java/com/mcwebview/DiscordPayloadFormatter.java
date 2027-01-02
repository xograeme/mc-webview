package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;

final class DiscordPayloadFormatter {
    private static final Gson GSON = new GsonBuilder().create();

    private DiscordPayloadFormatter() {
    }

    static String buildEmbedPayload(String title, String description, int color, String thumbnailUrl, String url) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, null, null, null, null);
    }

    static String buildEmbedPayload(String title, String description, int color, String thumbnailUrl, String url, String footerText) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, footerText, null, null, null);
    }

    static String buildEmbedPayload(
        String title,
        String description,
        int color,
        String thumbnailUrl,
        String url,
        String footerText,
        String authorName,
        String authorIconUrl
    ) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, footerText, authorName, authorIconUrl, null);
    }

    static String buildEmbedPayload(
        String title,
        String description,
        int color,
        String thumbnailUrl,
        String url,
        String footerText,
        String authorName,
        String authorIconUrl,
        String topAvatarUrl
    ) {
        JsonObject root = basePayload();
        if (topAvatarUrl != null && !topAvatarUrl.isBlank()) {
            root.addProperty("avatar_url", topAvatarUrl);
        }
        JsonObject embed = new JsonObject();
        if (authorName != null && !authorName.isBlank()) {
            JsonObject author = new JsonObject();
            author.addProperty("name", authorName);
            if (authorIconUrl != null && !authorIconUrl.isBlank()) {
                author.addProperty("icon_url", authorIconUrl);
            }
            embed.add("author", author);
        }
        if (title != null && !title.isBlank()) {
            embed.addProperty("title", title);
        }
        if (description != null && !description.isBlank()) {
            embed.addProperty("description", description);
        }
        if (url != null && !url.isBlank()) {
            embed.addProperty("url", url);
        }
        embed.addProperty("color", color);
        embed.addProperty("timestamp", Instant.now().toString());
        if (thumbnailUrl != null && !thumbnailUrl.isBlank()) {
            JsonObject thumb = new JsonObject();
            thumb.addProperty("url", thumbnailUrl);
            embed.add("thumbnail", thumb);
        }
        if (footerText != null && !footerText.isBlank()) {
            JsonObject footer = new JsonObject();
            footer.addProperty("text", footerText);
            embed.add("footer", footer);
        }
        JsonArray embeds = new JsonArray();
        embeds.add(embed);
        root.add("embeds", embeds);
        return GSON.toJson(root);
    }

    static JsonObject basePayload() {
        JsonObject root = new JsonObject();
        JsonObject allowedMentions = new JsonObject();
        allowedMentions.add("parse", new JsonArray());
        root.add("allowed_mentions", allowedMentions);
        return root;
    }

    static byte[] buildMultipartBody(String boundary, String payloadJson, String filename, byte[] pngBytes) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(payloadJson.length() + pngBytes.length + 256);
        String part1Header = "--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"payload_json\"\r\n"
            + "Content-Type: application/json; charset=UTF-8\r\n\r\n";
        String part2Header = "\r\n--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"files[0]\"; filename=\"" + filename + "\"\r\n"
            + "Content-Type: image/png\r\n\r\n";
        String closing = "\r\n--" + boundary + "--\r\n";
        out.writeBytes(part1Header.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(payloadJson.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(part2Header.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(pngBytes);
        out.writeBytes(closing.getBytes(StandardCharsets.UTF_8));
        return out.toByteArray();
    }
}
