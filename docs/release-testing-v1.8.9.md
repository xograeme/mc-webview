# v1.8.9 release testing

## Results

| Check | Result |
| --- | --- |
| Gradle build and browser demo | Passed |
| Report preview and download | Verified the downloaded JSON matched the preview and that changing sections invalidated the preview |
| Privacy and access | Tested with a planted admin token, webhook, bot token, local path, player name and UUID, chat text, and exact coordinates. The authenticated report contained none of those values, and unauthenticated requests returned 401 |
| Upgrade | Loaded a v1.8.0-style configuration with no experiment file. The new features started disabled |
| Restart and disable all | Saved switches persisted across a restart. Disable all cleared active state and prevented diagnostic access through another restart |
| Server Ops regression | Replayed experiment settings, historical storage, lag incidents, chunk activity, adaptive rendering, alerts, and player sessions |

## Synthetic Server Ops comparison

These figures measure a Java component replay. The v1.8.0 column used the tagged Server Ops tracker. Each profile warmed up for 6,500 iterations and then ran 12,000 measured iterations with a rolling 120-sample history and metrics JSON generation every other iteration. The enabled run additionally replayed chunk activity, player session samples, alert and incident decisions, adaptive rendering decisions, and an occasional export. Its separate storage check filled the extended-history ring. No external webhook was contacted.

| Profile | Mean time per replay iteration | Thread allocation per iteration | JVM heap after GC | Experiment files |
| --- | ---: | ---: | ---: | ---: |
| v1.8.0 | 7.80 µs | 44,384 B | 10,295,328 B | 0 B |
| v1.8.9, experiments off | 9.62 µs | 48,258 B | 10,277,408 B | 0 B |
| v1.8.9, experiments on | 12.84 µs | 50,660 B | 10,472,136 B | 65,848 B |

This run measures component overhead and storage bounds. A dedicated Minecraft server comparison still needs to measure MSPT, heap, and disk use during the same player activity and render workload with v1.8.0, v1.8.9 with experiments off, and v1.8.9 with experiments on.
