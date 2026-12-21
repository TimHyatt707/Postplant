import { useEffect, useState } from "react";
import type { PlaybackClock } from "../clock";

/** Current clock tick for React, updated at most every `intervalMs` (the map itself renders every frame). */
export function useClockTick(clock: PlaybackClock, intervalMs = 100): number {
  const [tick, setTick] = useState(clock.tick);
  useEffect(() => {
    let last = 0;
    let lastTick = clock.tick;
    return clock.subscribe((t) => {
      const now = performance.now();
      if (t !== lastTick && (now - last >= intervalMs || !clock.playing)) {
        last = now;
        lastTick = t;
        setTick(t);
      }
    });
  }, [clock, intervalMs]);
  return tick;
}
