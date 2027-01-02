package com.mcwebview;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;

final class InMemoryHttpTransport implements HttpTransport {
    private final Deque<Object> scripted = new ArrayDeque<>();
    private final List<Request> requests = new ArrayList<>();

    synchronized InMemoryHttpTransport enqueue(Response response) {
        scripted.addLast(response);
        return this;
    }

    synchronized InMemoryHttpTransport enqueueFailure(Exception failure) {
        scripted.addLast(failure);
        return this;
    }

    synchronized List<Request> requests() {
        return List.copyOf(requests);
    }

    synchronized boolean awaitRequests(int count, long timeoutMs) throws InterruptedException {
        long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
        while (requests.size() < count) {
            long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
            if (remainingMs <= 0L) {
                return false;
            }
            wait(remainingMs);
        }
        return true;
    }

    @Override
    public synchronized Response send(Request request) throws IOException, InterruptedException {
        requests.add(request);
        notifyAll();
        Object next = scripted.pollFirst();
        if (next == null) {
            throw new IOException("No scripted response");
        }
        if (next instanceof IOException io) {
            throw io;
        }
        if (next instanceof RuntimeException runtime) {
            throw runtime;
        }
        if (next instanceof InterruptedException interrupted) {
            throw interrupted;
        }
        return (Response) next;
    }

    static Response response(int status, String body, String... headerPairs) {
        Map<String, List<String>> headers = new java.util.LinkedHashMap<>();
        for (int i = 0; i + 1 < headerPairs.length; i += 2) {
            headers.computeIfAbsent(headerPairs[i], key -> new ArrayList<>()).add(headerPairs[i + 1]);
        }
        return new Response(status, headers, body == null ? new byte[0] : body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }
}
