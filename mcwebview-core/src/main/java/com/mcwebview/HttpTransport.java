package com.mcwebview;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Minimal HTTP transport seam so outbound requests can be tested without a network or real delays.
 */
public interface HttpTransport {
    Response send(Request request) throws IOException, InterruptedException;

    record Request(String method, URI uri, Map<String, String> headers, byte[] body, Duration timeout) {
        public Request {
            headers = headers == null ? Map.of() : Map.copyOf(headers);
            body = body == null ? new byte[0] : body.clone();
        }

        public String header(String name) {
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (entry.getKey().equalsIgnoreCase(name)) {
                    return entry.getValue();
                }
            }
            return null;
        }
    }

    record Response(int statusCode, Map<String, List<String>> headers, byte[] body) {
        public Response {
            Map<String, List<String>> copy = new LinkedHashMap<>();
            if (headers != null) {
                for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                    copy.put(entry.getKey(), entry.getValue() == null ? List.of() : List.copyOf(entry.getValue()));
                }
            }
            headers = Map.copyOf(copy);
            body = body == null ? new byte[0] : body.clone();
        }

        public String header(String name) {
            for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                if (entry.getKey().equalsIgnoreCase(name)) {
                    List<String> values = entry.getValue();
                    return values.isEmpty() ? null : values.get(0);
                }
            }
            return null;
        }

        public String bodyText() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    static HttpTransport jdk() {
        return new HttpTransport() {
            private final HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();

            @Override
            public Response send(Request request) throws IOException, InterruptedException {
                Duration timeout = request.timeout() != null ? request.timeout() : Duration.ofSeconds(8);
                HttpRequest.Builder builder = HttpRequest.newBuilder(request.uri()).timeout(timeout);
                for (Map.Entry<String, String> header : request.headers().entrySet()) {
                    builder.header(header.getKey(), header.getValue());
                }
                String method = request.method() == null ? "GET" : request.method().toUpperCase(Locale.ROOT);
                if ("GET".equals(method)) {
                    builder.GET();
                } else {
                    builder.method(method, HttpRequest.BodyPublishers.ofByteArray(request.body()));
                }
                HttpResponse<byte[]> response = client.send(builder.build(), HttpResponse.BodyHandlers.ofByteArray());
                return new Response(response.statusCode(), response.headers().map(), response.body());
            }
        };
    }
}
