package com.mcwebview;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Pure-Java Server-Sent Events hub. Each connected client is served by its own
 * Java 21 virtual thread so slow readers never block the HTTP worker pool or
 * other SSE clients.
 */
final class SseStreamHub {
    static final int MAX_PUBLIC_CLIENTS = 64;
    static final int MAX_ADMIN_CLIENTS = 16;
    static final long PUBLIC_POLL_MILLIS = 500L;
    static final long ADMIN_POLL_MILLIS = 1000L;
    static final long KEEPALIVE_MILLIS = 15_000L;

    enum Channel { PUBLIC, ADMIN }

    interface Sink extends AutoCloseable {
        void send(byte[] frame) throws IOException;

        @Override
        void close();
    }

    @FunctionalInterface
    interface PayloadSupplier {
        String currentPayload();
    }

    static final byte[] KEEPALIVE_FRAME = ": keepalive\n\n".getBytes(StandardCharsets.UTF_8);

    static byte[] formatEvent(String eventName, long id, String jsonData) {
        String name = sanitizeLine(eventName == null || eventName.isBlank() ? "message" : eventName);
        String data = sanitizeLine(jsonData == null ? "{}" : jsonData);
        String frame = "event: " + name + "\nid: " + Math.max(0L, id) + "\ndata: " + data + "\n\n";
        return frame.getBytes(StandardCharsets.UTF_8);
    }

    private static String sanitizeLine(String value) {
        if (value.indexOf('\r') < 0 && value.indexOf('\n') < 0) {
            return value;
        }
        return value.replace('\r', ' ').replace('\n', ' ');
    }

    private final SseDelta.Cache publicDeltas = new SseDelta.Cache();
    private final SseDelta.Cache adminDeltas = new SseDelta.Cache();
    private final long publicPollMillis;
    private final long adminPollMillis;
    private final long keepaliveMillis;
    private final AtomicLong eventIds = new AtomicLong();
    private final Set<Client> publicClients = ConcurrentHashMap.newKeySet();
    private final Set<Client> adminClients = ConcurrentHashMap.newKeySet();
    private final Object lock = new Object();
    private volatile boolean closed;
    private long publicSignal;
    private long adminSignal;

    SseStreamHub() {
        this(PUBLIC_POLL_MILLIS, ADMIN_POLL_MILLIS, KEEPALIVE_MILLIS);
    }

    SseStreamHub(long publicPollMillis, long adminPollMillis, long keepaliveMillis) {
        this.publicPollMillis = Math.max(1L, publicPollMillis);
        this.adminPollMillis = Math.max(1L, adminPollMillis);
        this.keepaliveMillis = Math.max(1L, keepaliveMillis);
    }

    void start() {
        synchronized (lock) {
            closed = false;
        }
    }

    boolean hasCapacity(Channel channel) {
        if (channel == null || closed) {
            return false;
        }
        return clientsFor(channel).size() < capacityFor(channel);
    }

    int activeClients(Channel channel) {
        if (channel == null) {
            return 0;
        }
        return clientsFor(channel).size();
    }

    boolean register(Channel channel, Sink sink, PayloadSupplier supplier) {
        return register(channel, sink, supplier, false);
    }

    boolean register(Channel channel, Sink sink, PayloadSupplier supplier, boolean deltas) {
        if (channel == null || sink == null || supplier == null) {
            return false;
        }
        Client client = new Client(channel, sink, supplier, deltas);
        Set<Client> clients = clientsFor(channel);
        synchronized (lock) {
            if (closed) {
                return false;
            }
            if (clients.size() >= capacityFor(channel)) {
                return false;
            }
            clients.add(client);
            Thread thread = Thread.ofVirtual()
                .name("mc-webview-sse-" + channel.name().toLowerCase(Locale.ROOT) + "-", 0)
                .unstarted(client);
            client.thread = thread;
            thread.start();
        }
        return true;
    }

    void notifyPublicChanged() {
        synchronized (lock) {
            publicSignal++;
            lock.notifyAll();
        }
    }

    void notifyAdminChanged() {
        synchronized (lock) {
            adminSignal++;
            lock.notifyAll();
        }
    }

    void closeAll() {
        List<Client> clients;
        synchronized (lock) {
            closed = true;
            lock.notifyAll();
            clients = new ArrayList<>(publicClients.size() + adminClients.size());
            clients.addAll(publicClients);
            clients.addAll(adminClients);
            publicClients.clear();
            adminClients.clear();
        }
        for (Client client : clients) {
            Thread thread = client.thread;
            if (thread != null) {
                thread.interrupt();
            }
            client.closeSink();
        }
        publicDeltas.clear();
        adminDeltas.clear();
    }

    long nextEventId() {
        return eventIds.incrementAndGet();
    }

    private static int capacityFor(Channel channel) {
        return channel == Channel.PUBLIC ? MAX_PUBLIC_CLIENTS : MAX_ADMIN_CLIENTS;
    }

    private Set<Client> clientsFor(Channel channel) {
        return channel == Channel.PUBLIC ? publicClients : adminClients;
    }

    private long currentSignal(Channel channel) {
        synchronized (lock) {
            return channel == Channel.PUBLIC ? publicSignal : adminSignal;
        }
    }

    private final class Client implements Runnable {
        private final Channel channel;
        private final Sink sink;
        private final PayloadSupplier supplier;
        private final AtomicBoolean sinkClosed = new AtomicBoolean();
        private volatile Thread thread;

        private final boolean deltas;

        private Client(Channel channel, Sink sink, PayloadSupplier supplier, boolean deltas) {
            this.deltas = deltas;
            this.channel = channel;
            this.sink = sink;
            this.supplier = supplier;
        }

        @Override
        public void run() {
            SseDelta.Cache deltaCache = channel == Channel.PUBLIC ? publicDeltas : adminDeltas;
            String eventName = channel == Channel.PUBLIC ? "status" : "admin";
            long pollMillis = channel == Channel.PUBLIC ? publicPollMillis : adminPollMillis;
            long keepaliveNanos = keepaliveMillis * 1_000_000L;
            try {
                if (closed) {
                    return;
                }
                long observedSignal = currentSignal(channel);
                String initial = fetchPayload();
                String sentInitial = initial != null ? initial : "{}";
                sink.send(formatEvent(eventName, eventIds.incrementAndGet(), sentInitial));
                String lastPayload = sentInitial;
                long lastSendNanos = System.nanoTime();

                while (!closed) {
                    observedSignal = awaitSignal(observedSignal, pollMillis, keepaliveNanos, lastSendNanos);
                    if (closed) {
                        break;
                    }
                    String payload = fetchPayload();
                    long now = System.nanoTime();
                    if (payload != null && !payload.equals(lastPayload)) {
                        String patch = deltas ? deltaCache.between(lastPayload, payload) : null;
                        if (patch == null || !patch.isEmpty()) {
                            sink.send(formatEvent(patch == null ? eventName : eventName + "-delta",
                                eventIds.incrementAndGet(), patch == null ? payload : patch));
                            lastPayload = payload;
                            lastSendNanos = System.nanoTime();
                            continue;
                        }
                    }
                    if (now - lastSendNanos >= keepaliveNanos) {
                        sink.send(KEEPALIVE_FRAME);
                        lastSendNanos = System.nanoTime();
                    }
                }
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
            } catch (IOException | RuntimeException ex) {
                // Client disconnected, failed write, or hub is shutting down.
            } finally {
                clientsFor(channel).remove(this);
                closeSink();
            }
        }

        private long awaitSignal(
            long observedSignal,
            long pollMillis,
            long keepaliveNanos,
            long lastSendNanos
        ) throws InterruptedException {
            long pollDeadline = System.nanoTime() + pollMillis * 1_000_000L;
            synchronized (lock) {
                while (!closed) {
                    long current = channel == Channel.PUBLIC ? publicSignal : adminSignal;
                    if (current != observedSignal) {
                        return current;
                    }
                    long now = System.nanoTime();
                    long keepaliveRemaining = keepaliveNanos - (now - lastSendNanos);
                    long pollRemaining = pollDeadline - now;
                    if (keepaliveRemaining <= 0 || pollRemaining <= 0) {
                        return current;
                    }
                    long waitNanos = Math.min(pollRemaining, keepaliveRemaining);
                    long millis = waitNanos / 1_000_000L;
                    int nanos = (int) (waitNanos % 1_000_000L);
                    if (millis == 0L && nanos == 0) {
                        nanos = 1;
                    }
                    lock.wait(millis, nanos);
                }
                return channel == Channel.PUBLIC ? publicSignal : adminSignal;
            }
        }

        private String fetchPayload() {
            try {
                return supplier.currentPayload();
            } catch (RuntimeException ex) {
                return null;
            }
        }

        private void closeSink() {
            if (sinkClosed.compareAndSet(false, true)) {
                try {
                    sink.close();
                } catch (RuntimeException ignored) {
                    // Closing an already-broken sink must never fail shutdown.
                }
            }
        }
    }
}
