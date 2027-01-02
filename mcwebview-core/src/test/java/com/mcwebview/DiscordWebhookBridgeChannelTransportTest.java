package com.mcwebview;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.http.HttpTimeoutException;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class DiscordWebhookBridgeChannelTransportTest {
    private static final String PREFIX = "https://discord.com/api/webhooks/";
    private static final String BASE = PREFIX + "base";
    private static final String CHAT = PREFIX + "chat";
    private static final String EVENT = PREFIX + "event";
    private static final String ALERT = PREFIX + "alert";
    private static final String BAD = "https://evil.example/not-discord";

    @Test
    void jsonOverrideOnlyReceivesAlertsAndRespectsMute() throws Exception {
        var transport = new InMemoryHttpTransport()
            .enqueue(InMemoryHttpTransport.response(200, ""))
            .enqueue(InMemoryHttpTransport.response(204, ""));
        var bridge = new DiscordWebhookBridge(false, transport, new RecordingSleeper());
        var cfg = config(BASE, CHAT, EVENT, ALERT);
        cfg.alertJsonUrl = "https://alerts.example.org/message?key=fixture";
        cfg.alertJsonTopic = "test-topic";
        bridge.start(cfg);
        try {
            assertFalse(bridge.sendServerAlert("Muted", "Muted", false, () -> false));
            assertTrue(bridge.sendServerAlert("Low TPS", "20 TPS", true, () -> true));
            assertTrue(transport.awaitRequests(1, 2000));
            var request = transport.requests().getFirst();
            assertEquals(cfg.alertJsonUrl, request.uri().toString());
            assertEquals("application/json", request.header("Content-Type"));
            var body = com.google.gson.JsonParser.parseString(
                new String(request.body(), java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
            assertEquals("MC WebView · Recovered · Low TPS", body.get("title").getAsString());
            assertEquals("20 TPS", body.get("message").getAsString());
            assertEquals("test-topic", body.get("topic").getAsString());
            assertEquals(3, body.size());
            assertTrue(bridge.sendEventNotice("Event", () -> true));
            assertTrue(transport.awaitRequests(2, 2000));
            assertEquals(EVENT, transport.requests().get(1).uri().toString());
            String status = bridge.eventDeliveryStatusJson().toString();
            assertFalse(status.contains("fixture") || status.contains("test-topic") || status.contains("20 TPS"));
        } finally {
            bridge.stop();
        }
    }

    @Test
    void malformedJsonOverrideCannotFallBackToDiscord() {
        var bridge = new DiscordWebhookBridge(false, new InMemoryHttpTransport(), new RecordingSleeper());
        var cfg = config(BASE, CHAT, EVENT, ALERT);
        for (String invalid : List.of("http://alerts.example.org/", "https://invalid host",
                "https://admin@alerts.example.org/", "https://alerts.example.org/#fragment")) {
            cfg.alertJsonUrl = invalid;
            assertNull(bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.ALERT));
        }
        assertFalse(JsonAlertAdapter.payload(cfg, "title", "message").contains("topic"));
    }

    private static final class RecordingSleeper implements Sleeper {
        final List<Long> delays = new ArrayList<>();

        @Override
        public void sleep(long millis) {
            delays.add(millis);
        }
    }

    private static WebViewConfig config(String base, String chat, String event, String alert) {
        WebViewConfig cfg = new WebViewConfig();
        cfg.discordWebhookUrl = base;
        cfg.discordChatWebhookUrl = chat;
        cfg.discordEventWebhookUrl = event;
        cfg.discordAlertWebhookUrl = alert;
        return cfg;
    }

    @Test
    void channelOverridesRoutePerChannelWithBlankFallback() {
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, new InMemoryHttpTransport(), new RecordingSleeper());
        WebViewConfig cfg = config(BASE, "", EVENT, "");
        assertEquals(BASE, bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.CHAT));
        assertEquals(EVENT, bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.EVENT));
        assertEquals(BASE, bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.ALERT));
        assertEquals(CHAT, bridge.resolveWebhookUrl(config("", CHAT, "", ""), DiscordWebhookBridge.Channel.CHAT));
    }

    @Test
    void invalidOverrideFailsClosedInsteadOfFallingBack() {
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, new InMemoryHttpTransport(), new RecordingSleeper());
        WebViewConfig cfg = config(BASE, "   ", BAD, ALERT);
        assertNull(bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.EVENT));
        bridge.updateConfig(cfg);
        assertFalse(bridge.isEventConfigured());
        assertTrue(bridge.isConfigured());
        assertEquals(ALERT, bridge.resolveWebhookUrl(cfg, DiscordWebhookBridge.Channel.ALERT));
    }

    @Test
    void individualChannelAloneConfiguresBridgeAndStartsWorker() throws Exception {
        InMemoryHttpTransport transport = new InMemoryHttpTransport().enqueue(InMemoryHttpTransport.response(204, ""));
        RecordingSleeper sleeper = new RecordingSleeper();
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, transport, sleeper);
        WebViewConfig cfg = config("", "", EVENT, "");
        bridge.updateConfig(cfg);
        assertTrue(bridge.isConfigured());
        assertTrue(bridge.isEventConfigured());
        bridge.start(cfg);
        try {
            assertTrue(bridge.sendEventNotice("publish", "Solo event", "Event notice", () -> true));
            assertTrue(transport.awaitRequests(1, 2000), "worker did not dispatch event channel");
            assertEquals(EVENT, transport.requests().get(0).uri().toString());
            assertEquals(ModUserAgent.value(), transport.requests().get(0).header("User-Agent"));
            assertNotNull(bridge.eventDeliveryStatusJson().getAsJsonArray("recent").get(0));
        } finally {
            bridge.stop();
        }
    }

    @Test
    void invalidEventOverrideBlocksEventNoticesWhenOnlyBaseConfigured() {
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, new InMemoryHttpTransport(), new RecordingSleeper());
        WebViewConfig cfg = config(BASE, "", BAD, "");
        bridge.updateConfig(cfg);
        assertFalse(bridge.isEventConfigured());
        bridge.start(cfg);
        try {
            assertFalse(bridge.sendEventNotice("publish", "Blocked", "Event notice", () -> true));
            assertTrue(bridge.eventDeliveryStatusJson().getAsJsonObject("counts").get("queued").getAsInt() == 0);
        } finally {
            bridge.stop();
        }
    }

    @Test
    void retryAfterOverTenSecondsRejectsWithoutRetryOrSleep() throws Exception {
        InMemoryHttpTransport transport = new InMemoryHttpTransport()
            .enqueue(InMemoryHttpTransport.response(429, "{\"message\":\"raw-secret\"}", "Retry-After", "15"));
        RecordingSleeper sleeper = new RecordingSleeper();
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, transport, sleeper);
        EventDeliveryTracker tracker = new EventDeliveryTracker();
        EventDeliveryTracker.Entry entry = tracker.recordQueued("publish", "Header Cap");

        bridge.postToDiscord(BASE, "{}", null, () -> true, true, entry);

        assertEquals(1, transport.requests().size());
        assertTrue(sleeper.delays.isEmpty());
        assertEquals(1, entry.attempts);
        assertEquals(EventDeliveryTracker.Status.REJECTED, entry.status);
        assertEquals(429, entry.httpStatus);
        assertEquals(15, entry.retryAfterSec);
    }

    @Test
    void serverErrorRetriesOnceAndRecordsAcceptedOrRejected() throws Exception {
        RecordingSleeper sleeper = new RecordingSleeper();
        InMemoryHttpTransport okTransport = new InMemoryHttpTransport()
            .enqueue(InMemoryHttpTransport.response(503, "raw-secret"))
            .enqueue(InMemoryHttpTransport.response(204, ""));
        DiscordWebhookBridge okBridge = new DiscordWebhookBridge(true, okTransport, sleeper);
        EventDeliveryTracker okTracker = new EventDeliveryTracker();
        EventDeliveryTracker.Entry okEntry = okTracker.recordQueued("publish", "Retry OK");

        okBridge.postToDiscord(BASE, "{}", null, () -> true, true, okEntry);

        assertEquals(2, okTransport.requests().size());
        assertEquals(List.of(1200L), sleeper.delays);
        assertEquals(2, okEntry.attempts);
        assertEquals(EventDeliveryTracker.Status.ACCEPTED, okEntry.status);
        assertEquals(204, okEntry.httpStatus);

        RecordingSleeper failSleeper = new RecordingSleeper();
        InMemoryHttpTransport failTransport = new InMemoryHttpTransport()
            .enqueue(InMemoryHttpTransport.response(503, "first"))
            .enqueue(InMemoryHttpTransport.response(503, "second"));
        DiscordWebhookBridge failBridge = new DiscordWebhookBridge(true, failTransport, failSleeper);
        EventDeliveryTracker failTracker = new EventDeliveryTracker();
        EventDeliveryTracker.Entry failEntry = failTracker.recordQueued("publish", "Retry Fail");

        failBridge.postToDiscord(BASE, "{}", null, () -> true, true, failEntry);

        assertEquals(2, failTransport.requests().size());
        assertEquals(List.of(1200L), failSleeper.delays);
        assertEquals(2, failEntry.attempts);
        assertEquals(EventDeliveryTracker.Status.REJECTED, failEntry.status);
        assertEquals(503, failEntry.httpStatus);
    }

    @Test
    void timeoutMarksDeliveryUnknownWithoutSleeping() throws Exception {
        InMemoryHttpTransport transport = new InMemoryHttpTransport()
            .enqueueFailure(new HttpTimeoutException("timed out"));
        RecordingSleeper sleeper = new RecordingSleeper();
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true, transport, sleeper);
        EventDeliveryTracker tracker = new EventDeliveryTracker();
        EventDeliveryTracker.Entry entry = tracker.recordQueued("publish", "Timed Out");

        bridge.postToDiscord(BASE, "{}", null, () -> true, true, entry);

        assertEquals(1, transport.requests().size());
        assertTrue(sleeper.delays.isEmpty());
        assertEquals(1, entry.attempts);
        assertEquals(EventDeliveryTracker.Status.UNKNOWN, entry.status);
        assertTrue(entry.reason.toLowerCase().contains("timed out"));
    }

    @Test
    void sharedUserAgentAlwaysHasPrefix() {
        assertNotNull(ModUserAgent.value());
        assertTrue(ModUserAgent.value().startsWith("MC-WebView/"));
        assertTrue(ModUserAgent.value().length() > "MC-WebView/".length());
    }
}
