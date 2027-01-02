package com.mcwebview;

import com.mojang.authlib.GameProfile;
import com.mojang.authlib.properties.Property;
import net.minecraft.server.network.ServerPlayerEntity;

import java.util.Collection;

final class FabricPlayerAvatars {
    private FabricPlayerAvatars() {}

    static void observe(PlayerAvatarManager manager, ServerPlayerEntity player) {
        manager.observePlayer(player.getUuidAsString(), player.getName().getString(), extractSkinUrl(player.getGameProfile()));
    }
    private static String extractSkinUrl(GameProfile profile) {
        if (profile == null || profile.properties() == null) {
            return null;
        }
        Collection<Property> textures = profile.properties().get("textures");
        if (textures == null || textures.isEmpty()) {
            return null;
        }
        for (Property prop : textures) {
            if (prop != null && prop.value() != null && !prop.value().isBlank()) {
                String url = PlayerAvatarManager.extractSkinUrlFromBase64(prop.value());
                if (url != null) {
                    return url;
                }
            }
        }
        return null;
    }
}
