package com.mcwebview;

@FunctionalInterface
interface Sleeper {
    void sleep(long millis) throws InterruptedException;

    Sleeper SYSTEM = millis -> {
        if (millis > 0L) {
            Thread.sleep(millis);
        }
    };
}
