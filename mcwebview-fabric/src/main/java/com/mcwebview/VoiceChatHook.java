package com.mcwebview;

import de.maxhenkel.voicechat.api.Group;
import de.maxhenkel.voicechat.api.VoicechatApi;
import de.maxhenkel.voicechat.api.VoicechatConnection;
import de.maxhenkel.voicechat.api.VoicechatPlugin;
import de.maxhenkel.voicechat.api.events.EventRegistration;
import de.maxhenkel.voicechat.api.events.JoinGroupEvent;
import de.maxhenkel.voicechat.api.events.LeaveGroupEvent;
import de.maxhenkel.voicechat.api.events.MicrophonePacketEvent;
import de.maxhenkel.voicechat.api.events.PlayerConnectedEvent;
import de.maxhenkel.voicechat.api.events.PlayerDisconnectedEvent;
import de.maxhenkel.voicechat.api.events.PlayerStateChangedEvent;

import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 100% soft-dependency hook for Simple Voice Chat.
 * Outer class holds only JDK types so static accessors never load VoicechatApi classes
 * when Simple Voice Chat is not installed. Fabric loads the nested Plugin entrypoint only
 * if Simple Voice Chat requests "voicechat" entrypoints.
 */
public final class VoiceChatHook {
    private static final long SPEAKING_WINDOW_MS = 1_500L;

    public record VoiceState(boolean connected, boolean speaking, boolean muted, String group) {}

    private static final class MutableVoiceState {
        volatile boolean muted;
        volatile String group;
        volatile long lastSpokeMs;
    }

    private static volatile boolean active = false;
    private static final ConcurrentHashMap<UUID, MutableVoiceState> STATES = new ConcurrentHashMap<>();

    private VoiceChatHook() {}

    public static boolean isActive() {
        return active;
    }

    public static VoiceState getVoiceState(UUID uuid) {
        if (!active || uuid == null) {
            return null;
        }
        MutableVoiceState state = STATES.get(uuid);
        if (state == null) {
            return null;
        }
        boolean speaking = (System.currentTimeMillis() - state.lastSpokeMs) < SPEAKING_WINDOW_MS;
        return new VoiceState(true, speaking, state.muted, state.group);
    }

    public static final class Plugin implements VoicechatPlugin {
        public Plugin() {}

        @Override
        public String getPluginId() {
            return McWebViewMod.MOD_ID;
        }

        @Override
        public void initialize(VoicechatApi api) {
            active = true;
        }

        @Override
        public void registerEvents(EventRegistration registration) {
            active = true;
            registration.registerEvent(PlayerConnectedEvent.class, this::onPlayerConnected);
            registration.registerEvent(PlayerDisconnectedEvent.class, this::onPlayerDisconnected);
            registration.registerEvent(MicrophonePacketEvent.class, this::onMicrophonePacket);
            registration.registerEvent(PlayerStateChangedEvent.class, this::onPlayerStateChanged);
            registration.registerEvent(JoinGroupEvent.class, this::onJoinGroup);
            registration.registerEvent(LeaveGroupEvent.class, this::onLeaveGroup);
        }

        private void onPlayerConnected(PlayerConnectedEvent event) {
            VoicechatConnection conn = event.getConnection();
            if (conn == null || conn.getPlayer() == null) {
                return;
            }
            UUID uuid = conn.getPlayer().getUuid();
            MutableVoiceState state = STATES.computeIfAbsent(uuid, k -> new MutableVoiceState());
            state.muted = conn.isDisabled();
            Group group = conn.getGroup();
            state.group = (group != null) ? group.getName() : null;
        }

        private void onPlayerDisconnected(PlayerDisconnectedEvent event) {
            UUID uuid = event.getPlayerUuid();
            if (uuid != null) {
                STATES.remove(uuid);
            }
        }

        private void onMicrophonePacket(MicrophonePacketEvent event) {
            VoicechatConnection conn = event.getSenderConnection();
            if (conn == null || conn.getPlayer() == null) {
                return;
            }
            UUID uuid = conn.getPlayer().getUuid();
            MutableVoiceState state = STATES.computeIfAbsent(uuid, k -> new MutableVoiceState());
            state.lastSpokeMs = System.currentTimeMillis();
        }

        private void onPlayerStateChanged(PlayerStateChangedEvent event) {
            UUID uuid = event.getPlayerUuid();
            if (uuid == null) {
                return;
            }
            if (event.isDisconnected()) {
                STATES.remove(uuid);
                return;
            }
            MutableVoiceState state = STATES.computeIfAbsent(uuid, k -> new MutableVoiceState());
            state.muted = event.isDisabled();
            VoicechatConnection conn = event.getConnection();
            if (conn != null) {
                Group group = conn.getGroup();
                state.group = (group != null) ? group.getName() : null;
            }
        }

        private void onJoinGroup(JoinGroupEvent event) {
            VoicechatConnection conn = event.getConnection();
            if (conn == null || conn.getPlayer() == null) {
                return;
            }
            UUID uuid = conn.getPlayer().getUuid();
            MutableVoiceState state = STATES.computeIfAbsent(uuid, k -> new MutableVoiceState());
            Group group = event.getGroup();
            state.group = (group != null) ? group.getName() : null;
        }

        private void onLeaveGroup(LeaveGroupEvent event) {
            VoicechatConnection conn = event.getConnection();
            if (conn == null || conn.getPlayer() == null) {
                return;
            }
            MutableVoiceState state = STATES.get(conn.getPlayer().getUuid());
            if (state != null) {
                state.group = null;
            }
        }
    }
}
