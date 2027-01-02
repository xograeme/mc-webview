package com.mcwebview;

import org.junit.jupiter.api.Test;

import javax.net.ssl.SSLHandshakeException;
import java.lang.reflect.Proxy;
import java.net.http.WebSocket;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeoutException;

import static org.junit.jupiter.api.Assertions.*;

class ManagementDiscoveryTest {
    private static final String LOCAL = "wss://localhost:25585";
    private static final String FIXTURE = "a".repeat(40);

    @Test void onlyExplicitLocalTlsEndpointWithSecretMayConnect() {
        ManagementDiscovery.Transport reject = (uri, secret) -> fail("Unexpected outbound connection");
        assertEquals("disabled", ManagementDiscovery.check(null, null, reject).state());
        for (String url : List.of("ws://localhost:25585", "wss://remote.example:25585",
                "wss://localhost@remote.example:443", LOCAL + "/rpc", LOCAL + "?foo", LOCAL + "#bar",
                "wss://localhost", "wss://127.0.0.1:0", "wss://[::1]:70000", "bad uri")) {
            assertEquals("invalid_configuration", ManagementDiscovery.check(url, FIXTURE, reject).state());
        }
        assertEquals("invalid_configuration", ManagementDiscovery.check(LOCAL, "short", reject).state());
        for (String host : List.of("localhost", "127.0.0.1", "[::1]")) {
            assertEquals("ready", ManagementDiscovery.check("wss://" + host + ":1234/", FIXTURE,
                (uri, secret) -> new ManagementDiscovery.Result("ready")).state());
        }
    }

    @Test void reportsOnlyKnownFailureCodes() {
        var timeout = ManagementDiscovery.check(LOCAL, FIXTURE, (u, s) -> { throw new TimeoutException(s); });
        var tls = ManagementDiscovery.check(LOCAL, FIXTURE, (u, s) -> {
            throw new ExecutionException(new SSLHandshakeException(s));
        });
        var other = ManagementDiscovery.check(LOCAL, FIXTURE, (u, s) -> { throw new IllegalStateException(s); });
        assertEquals("tls_error", tls.state());
        assertEquals("timeout", timeout.state());
        assertEquals("unreachable", other.state());
        assertFalse(HttpRouter.GSON.toJson(List.of(timeout, tls, other)).contains(FIXTURE));
    }

    @Test void segmentedDiscoveryIgnoresBroadcastAndDropsUntrustedFields() {
        WebSocket stub = (WebSocket) Proxy.newProxyInstance(WebSocket.class.getClassLoader(),
            new Class<?>[]{WebSocket.class}, (proxy, method, args) -> {
                assertEquals("request", method.getName());
                return null;
            });
        var reply = new ManagementDiscovery.Reply(FIXTURE);
        reply.onText(stub, "{\"method\":\"minecraft:notification/test\",\"params\":[\"ignored\"]}", true);
        reply.onText(stub, "{\"id\":1,\"jsonrpc\":\"2.0\",\"result\":", false);
        assertFalse(reply.result.isDone());
        reply.onText(stub, """
            {"methods":[{"name":"minecraft:players","description":"private detail"},
            {"name":"custom:weather"},"minecraft:players","https://not-a-method.example",
            "minecraft:notification/join","minecraft:%s"],
            "notifications":[{"name":"minecraft:notification/leave"}]}}
            """.formatted(FIXTURE), true);
        var result = reply.result.join();
        assertEquals("ready", result.state());
        assertEquals(List.of("custom:weather", "minecraft:players"), result.methods());
        assertEquals(List.of("minecraft:notification/join", "minecraft:notification/leave"), result.notifications());
        assertFalse(result.toString().contains("private detail"));
    }

    @Test void wrongIdMalformedOrOversizedDataCannotReportSuccess() {
        for (String input : List.of("{}", "bad-data", "[]", "X".repeat(ManagementDiscovery.MAX_CHARS + 1),
                "{\"id\":1,\"error\":{\"message\":\"internal\"}}",
                "{\"id\":2,\"result\":{\"methods\":[\"minecraft:players\"]}}")) {
            var reply = new ManagementDiscovery.Reply(FIXTURE);
            reply.onText(null, input, true);
            assertEquals("unsupported", reply.result.join().state());
        }
    }
}
