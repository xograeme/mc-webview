package com.mcwebview;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Pure-Java, spoiler-free projection of a tour or scavenger hunt for one player.
 * This module is the single authority for clue visibility, checklist lines,
 * hints and ActionBar compass text.
 */
final class TourChecklist {
    private TourChecklist() {}

    public record Stage(
        int number,
        String pinId,
        boolean checkedIn,
        boolean locked,
        boolean revealLocation,
        String pinName,
        String dimension,
        Integer x,
        Integer y,
        Integer z,
        String clue,
        boolean missingWaypoint
    ) {}

    public record Projection(
        String eventId,
        String title,
        boolean huntMode,
        boolean sequentialClues,
        boolean enrolled,
        boolean completed,
        int checkedCount,
        int totalStops,
        List<Stage> visibleStages,
        Stage activeStage,
        String nextClue
    ) {
        public Projection {
            visibleStages = visibleStages == null ? List.of() : List.copyOf(visibleStages);
            nextClue = nextClue == null ? "" : nextClue;
        }
    }

    static Projection build(
        CommunityHub.MapEvent event,
        TourProgressStore.PlayerProgress progress,
        Map<String, CommunityHub.PinInfo> pinIndex
    ) {
        if (event == null) {
            return null;
        }
        Map<String, CommunityHub.PinInfo> pins = pinIndex == null ? Map.of() : pinIndex;
        List<String> stops = stopIds(event);
        Map<String, Long> checkIns = progress == null || progress.checkIns() == null
            ? Map.of()
            : progress.checkIns();
        boolean enrolled = progress != null;
        boolean completed = progress != null && progress.completedAt() > 0;
        boolean huntMode = event.huntMode();
        boolean sequentialClues = event.sequentialClues();
        boolean sequentialHunt = huntMode && sequentialClues;

        List<Stage> visibleStages = new ArrayList<>();
        Stage activeStage = null;
        int checkedCount = 0;
        boolean lockedAfterFirstUnchecked = false;

        for (int i = 0; i < stops.size(); i++) {
            String pinId = stops.get(i);
            CommunityHub.PinInfo pin = pins.get(pinId);
            boolean checkedIn = checkIns.containsKey(pinId);
            if (checkedIn) {
                checkedCount++;
            }
            int number = i + 1;

            if (sequentialHunt) {
                if (lockedAfterFirstUnchecked) {
                    // Locked stops are never included in the projection.
                    continue;
                }
                if (checkedIn) {
                    visibleStages.add(revealedStage(number, pinId, pin, true, ""));
                } else {
                    Stage stage = hiddenStage(number, pinId, pin, clueAt(event, i));
                    activeStage = stage;
                    visibleStages.add(stage);
                    lockedAfterFirstUnchecked = true;
                }
            } else if (huntMode) {
                if (checkedIn) {
                    visibleStages.add(revealedStage(number, pinId, pin, true, ""));
                } else {
                    Stage stage = hiddenStage(number, pinId, pin, clueAt(event, i));
                    visibleStages.add(stage);
                    if (activeStage == null) {
                        activeStage = stage;
                    }
                }
            } else {
                Stage stage = revealedStage(number, pinId, pin, checkedIn, "");
                visibleStages.add(stage);
                if (!checkedIn && activeStage == null) {
                    activeStage = stage;
                }
            }
        }

        String nextClue = activeStage == null || !huntMode
            ? ""
            : (activeStage.clue() == null ? "" : activeStage.clue());

        return new Projection(
            event.id() == null ? "" : event.id(),
            event.title() == null ? "" : event.title(),
            huntMode,
            sequentialClues,
            enrolled,
            completed,
            checkedCount,
            stops.size(),
            visibleStages,
            activeStage,
            nextClue
        );
    }

    private static Stage revealedStage(
        int number,
        String pinId,
        CommunityHub.PinInfo pin,
        boolean checkedIn,
        String clue
    ) {
        if (pin == null) {
            return new Stage(
                number,
                pinId,
                checkedIn,
                false,
                true,
                "",
                null,
                null,
                null,
                null,
                clue,
                true
            );
        }
        return new Stage(
            number,
            pinId,
            checkedIn,
            false,
            true,
            pin.name() == null ? "" : pin.name(),
            pin.dimension(),
            pin.x(),
            pin.y(),
            pin.z(),
            clue,
            false
        );
    }

    private static Stage hiddenStage(
        int number,
        String pinId,
        CommunityHub.PinInfo pin,
        String clue
    ) {
        return new Stage(
            number,
            pinId,
            false,
            false,
            false,
            "",
            null,
            null,
            null,
            null,
            clue == null ? "" : clue,
            pin == null
        );
    }

    static List<String> stopIds(CommunityHub.MapEvent event) {
        if (event == null) {
            return List.of();
        }
        List<String> ids = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        if ("route".equals(event.targetType())) {
            if (event.routePinIds() != null) {
                for (String id : event.routePinIds()) {
                    if (id != null && seen.add(id)) {
                        ids.add(id);
                    }
                }
            }
        } else if ("area".equals(event.targetType())) {
            String id = event.areaPinId();
            if (id != null && !id.isBlank()) {
                ids.add(id);
            }
        }
        return List.copyOf(ids);
    }

    static boolean isSequentialHunt(CommunityHub.MapEvent event) {
        return event != null && event.huntMode() && event.sequentialClues();
    }

    static String clueAt(CommunityHub.MapEvent event, int index) {
        if (event == null || event.clues() == null || index < 0 || index >= event.clues().size()) {
            return "";
        }
        String clue = event.clues().get(index);
        return clue == null ? "" : clue;
    }

    static List<String> publicVisibleClues(CommunityHub.MapEvent event) {
        if (event == null || event.clues() == null) {
            return List.of();
        }
        if (isSequentialHunt(event)) {
            return List.of();
        }
        List<String> clues = new ArrayList<>(event.clues().size());
        for (String clue : event.clues()) {
            clues.add(clue == null ? "" : clue);
        }
        return List.copyOf(clues);
    }

    static String firstClue(CommunityHub.MapEvent event) {
        return clueAt(event, 0);
    }

    static List<String> formatChatChecklist(Projection projection) {
        if (projection == null) {
            return List.of();
        }
        List<String> lines = new ArrayList<>();
        String completedTag = projection.completed() ? " [completed]" : "";
        lines.add("Tour: " + nullToEmpty(projection.title()) + " (" + nullToEmpty(projection.eventId()) + ")" + completedTag);
        if (projection.totalStops() <= 0) {
            lines.add(" - No stops configured.");
            return List.copyOf(lines);
        }
        for (Stage stage : projection.visibleStages()) {
            if (stage.checkedIn()) {
                lines.add(" - [x] " + stageDescription(stage));
            } else if (projection.huntMode()) {
                lines.add(" - [ ] Stage " + stage.number() + ": " + nullToEmpty(stage.clue()));
            } else {
                lines.add(" - [ ] " + stageDescription(stage));
            }
        }
        return List.copyOf(lines);
    }

    private static String stageDescription(Stage stage) {
        if (stage.missingWaypoint() || stage.pinName() == null || stage.dimension() == null
            || stage.x() == null || stage.y() == null || stage.z() == null) {
            return nullToEmpty(stage.pinId()) + " (missing waypoint)";
        }
        return nullToEmpty(stage.pinName())
            + " (" + stage.dimension() + ") at ("
            + stage.x() + ", " + stage.y() + ", " + stage.z() + ")";
    }

    static String formatHint(Projection projection) {
        if (projection == null) {
            return "";
        }
        if (projection.completed()) {
            return "Tour complete: " + nullToEmpty(projection.title());
        }
        if (projection.totalStops() <= 0) {
            return "No stops configured for " + nullToEmpty(projection.title()) + ".";
        }
        Stage active = projection.activeStage();
        if (active == null) {
            return projection.huntMode()
                ? "Hunt: " + nullToEmpty(projection.title()) + " · No active stage"
                : "No next stop for " + nullToEmpty(projection.title()) + ".";
        }
        if (projection.huntMode()) {
            String clue = nullToEmpty(active.clue());
            if (clue.isBlank()) {
                clue = "(no clue configured)";
            }
            return "Stage " + active.number() + "/" + projection.totalStops() + " clue: " + clue;
        }
        if (active.missingWaypoint()) {
            return "Next stop (" + active.number() + "/" + projection.totalStops() + "): "
                + nullToEmpty(active.pinId()) + " (missing waypoint)";
        }
        return "Next stop (" + active.number() + "/" + projection.totalStops() + "): "
            + nullToEmpty(active.pinName()) + " in " + nullToEmpty(active.dimension())
            + " at (" + active.x() + ", " + active.y() + ", " + active.z() + ")";
    }

    static String formatCompassActionBar(
        Projection projection,
        String playerDimension,
        double px,
        double pz
    ) {
        if (projection == null) {
            return "";
        }
        String title = nullToEmpty(projection.title());
        if (projection.completed()) {
            return "Tour complete: " + title;
        }
        if (projection.huntMode()) {
            Stage active = projection.activeStage();
            if (active == null) {
                return "Hunt: " + title;
            }
            String clue = nullToEmpty(active.clue());
            if (clue.isBlank()) {
                clue = "(no clue configured)";
            }
            return "Hunt: " + title + " · Stage " + active.number() + "/"
                + projection.totalStops() + " · " + clue;
        }
        Stage active = projection.activeStage();
        if (active == null) {
            if (projection.totalStops() <= 0) {
                return title + " · No stops configured";
            }
            return title;
        }
        if (!active.revealLocation() || active.missingWaypoint()) {
            return title + " · Next stop unavailable";
        }
        if (!sameDimension(playerDimension, active.dimension())) {
            return title + " · Next: " + nullToEmpty(active.pinName())
                + " (" + dimensionLabel(active.dimension()) + ")";
        }
        if (active.x() == null || active.z() == null) {
            return title + " · Next stop unavailable";
        }
        double dx = active.x() - px;
        double dz = active.z() - pz;
        long distance = Math.round(Math.hypot(dx, dz));
        String direction = cardinalDirection(dx, dz);
        String bearing = direction.isEmpty()
            ? distance + "m"
            : distance + "m " + direction;
        return title + " · " + nullToEmpty(active.pinName()) + " · " + bearing
            + " (" + projection.checkedCount() + "/" + projection.totalStops() + ")";
    }

    static float progressFraction(Projection projection) {
        if (projection == null || projection.totalStops() <= 0) {
            return 0f;
        }
        float fraction = (float) projection.checkedCount() / (float) projection.totalStops();
        return Math.max(0f, Math.min(1f, fraction));
    }

    static String cardinalDirection(double dx, double dz) {
        double ax = Math.abs(dx);
        double az = Math.abs(dz);
        if (ax == 0.0 && az == 0.0) {
            return "";
        }
        double diagonalBoundary = Math.sqrt(2.0) - 1.0;
        if (ax <= az * diagonalBoundary) {
            return dz < 0 ? "N" : "S";
        }
        if (az <= ax * diagonalBoundary) {
            return dx > 0 ? "E" : "W";
        }
        if (dx > 0) {
            return dz < 0 ? "NE" : "SE";
        }
        return dz < 0 ? "NW" : "SW";
    }

    private static boolean sameDimension(String playerDimension, String targetDimension) {
        return playerDimension != null && playerDimension.equals(targetDimension);
    }

    static String dimensionLabel(String dimension) {
        if (dimension == null || dimension.isBlank()) {
            return "Unknown dimension";
        }
        return switch (dimension) {
            case "minecraft:overworld" -> "Overworld";
            case "minecraft:the_nether" -> "The Nether";
            case "minecraft:the_end" -> "The End";
            default -> dimension;
        };
    }

    private static String nullToEmpty(String value) {
        return value == null ? "" : value;
    }
}
