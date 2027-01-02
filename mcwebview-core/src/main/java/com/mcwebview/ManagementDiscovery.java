package com.mcwebview;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import javax.net.ssl.SSLException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpTimeoutException;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;

/** One read-only request to the local dedicated server. No endpoint or command comes from HTTP. */
final class ManagementDiscovery {
    static final String REQUEST = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"rpc.discover\"}";
    static final int MAX_CHARS = 512 * 1024;
    private static final int MAX_NAMES = 512;
    private static final Pattern NAME = Pattern.compile("rpc[.]discover|[a-z0-9_.-]+:[a-z0-9_.-]+(?:/[a-z0-9_.-]+)*");

    record Result(String state, List<String> methods, List<String> notifications) {
        Result(String state) { this(state, List.of(), List.of()); }
    }

    @FunctionalInterface
    interface Transport {
        Result discover(URI endpoint, String secret) throws InterruptedException, ExecutionException, TimeoutException;
    }

    private ManagementDiscovery() {}

    static Result run() {
        return check(System.getenv("MCWEBVIEW_MANAGEMENT_URL"),
            System.getenv("MCWEBVIEW_MANAGEMENT_SECRET"), ManagementDiscovery::discover);
    }

    static Result check(String url, String secret, Transport transport) {
        if (url == null || url.isBlank()) return new Result("disabled");
        if (secret == null || !secret.matches("[a-zA-Z0-9]{40}")) return new Result("invalid_configuration");
        URI endpoint;
        try {
            endpoint = URI.create(url);
        } catch (IllegalArgumentException e) {
            return new Result("invalid_configuration");
        }
        if (!"wss".equalsIgnoreCase(endpoint.getScheme()) || endpoint.getHost() == null
            || !Set.of("localhost", "127.0.0.1", "[::1]").contains(endpoint.getHost())
            || endpoint.getPort() < 1 || endpoint.getPort() > 65535
            || endpoint.getRawUserInfo() != null || endpoint.getRawQuery() != null || endpoint.getRawFragment() != null
            || !Set.of("", "/").contains(endpoint.getRawPath())) {
            return new Result("invalid_configuration");
        }
        try {
            return transport.discover(endpoint, secret);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return new Result("unreachable");
        } catch (TimeoutException ex) {
            return new Result("timeout");
        } catch (ExecutionException | RuntimeException ex) {
            for (Throwable cause = ex; cause != null; cause = cause.getCause()) {
                if (cause instanceof SSLException) return new Result("tls_error");
                if (cause instanceof HttpTimeoutException) return new Result("timeout");
                if (cause instanceof WebSocketHandshakeException handshake) {
                    int status = handshake.getResponse().statusCode();
                    return new Result(status == 401 || status == 403 ? "unauthorized" : "unsupported");
                }
            }
            return new Result("unreachable");
        }
    }

    // Avoid initialising TLS or starting an HTTP client when the optional integration is off.
    private static final class LocalClient {
        static final HttpClient INSTANCE = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(2))
            .followRedirects(HttpClient.Redirect.NEVER)
            .proxy(HttpClient.Builder.NO_PROXY)
            .build();
    }

    private static Result discover(URI endpoint, String secret)
            throws InterruptedException, ExecutionException, TimeoutException {
        var listener = new Reply(secret);
        var opening = LocalClient.INSTANCE.newWebSocketBuilder()
            .connectTimeout(Duration.ofSeconds(2))
            .header("Authorization", "Bearer " + secret)
            .buildAsync(endpoint, listener);
        try {
            WebSocket socket = opening.get(2500, TimeUnit.MILLISECONDS);
            return socket.sendText(REQUEST, true).thenCompose(sent -> listener.result)
                .get(2, TimeUnit.SECONDS);
        } finally {
            opening.thenAccept(WebSocket::abort);
        }
    }

    static final class Reply implements WebSocket.Listener {
        final CompletableFuture<Result> result = new CompletableFuture<>();
        private final StringBuilder text = new StringBuilder();
        private final String secret;

        Reply(String secret) { this.secret = secret; }

        @Override public CompletionStage<?> onText(WebSocket socket, CharSequence data, boolean last) {
            if (data.length() > MAX_CHARS - text.length()) {
                result.complete(new Result("unsupported"));
            } else {
                text.append(data);
                if (last) {
                    try {
                        JsonObject reply = JsonParser.parseString(text.toString()).getAsJsonObject();
                        // Servers can broadcast notifications before replying to rpc.discover.
                        if (reply.has("id") || !reply.has("method")) result.complete(parse(reply, secret));
                    } catch (RuntimeException malformed) {
                        result.complete(new Result("unsupported"));
                    }
                    text.setLength(0);
                }
            }
            if (!result.isDone()) socket.request(1);
            return null;
        }

        @Override public CompletionStage<?> onBinary(WebSocket socket, ByteBuffer data, boolean last) {
            result.complete(new Result("unsupported"));
            return null;
        }

        @Override public CompletionStage<?> onClose(WebSocket socket, int statusCode, String reason) {
            result.complete(new Result("unsupported"));
            return null;
        }

        @Override public void onError(WebSocket socket, Throwable error) {
            result.completeExceptionally(error);
        }
    }

    private static Result parse(JsonObject reply, String secret) {
        JsonElement id = reply.get("id");
        if (id == null || !id.isJsonPrimitive() || !id.getAsJsonPrimitive().isNumber()
                || !"1".equals(id.getAsString()) || reply.has("error")
                || !reply.has("result") || !reply.get("result").isJsonObject()) return new Result("unsupported");
        var schema = reply.getAsJsonObject("result");
        var methods = new TreeSet<String>();
        var notifications = new TreeSet<String>();
        collect(schema.get("methods"), methods, notifications, false, secret);
        collect(schema.get("notifications"), methods, notifications, true, secret);
        if (methods.isEmpty()) return new Result("unsupported");
        return new Result("ready", List.copyOf(methods), List.copyOf(notifications));
    }

    private static void collect(JsonElement entries, Set<String> methods, Set<String> notifications,
                                boolean notification, String secret) {
        if (entries == null || !entries.isJsonArray()) return;
        for (JsonElement entry : entries.getAsJsonArray()) {
            if (methods.size() + notifications.size() >= MAX_NAMES) return;
            JsonElement raw = entry.isJsonObject() ? entry.getAsJsonObject().get("name") : entry;
            if (raw == null || !raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) continue;
            String name = raw.getAsString();
            if (name.length() > 128 || name.contains(secret) || !NAME.matcher(name).matches()) continue;
            if (notification || name.contains(":notification/")) notifications.add(name);
            else methods.add(name);
        }
    }
}
