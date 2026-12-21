import { describe, expect, it } from "vitest";
import type { Replay } from "@cs2v/replay-format";
import { clipAround, clipBetween } from "./clips";

const rate = 64;
const replay = {
  meta: { tickRate: rate },
  rounds: [
    { number: 3, startTick: 1000, lastTick: 1000 + 120 * rate },
    { number: 4, startTick: 20000, lastTick: 20000 + 300 * rate },
  ],
} as unknown as Replay;

describe("clipBetween", () => {
  it("clips between two marks in either order", () => {
    expect(clipBetween(replay, 2000, 3000)).toEqual({ round: 3, startTick: 2000, endTick: 3000 });
    expect(clipBetween(replay, 3000, 2000)).toEqual({ round: 3, startTick: 2000, endTick: 3000 });
  });

  it("stays inside the round of the first mark", () => {
    expect(clipBetween(replay, 2000, 25000)).toEqual({ round: 3, startTick: 2000, endTick: 1000 + 120 * rate });
    expect(clipBetween(replay, 21000, 500)).toEqual({ round: 4, startTick: 20000, endTick: 21000 });
  });

  it("is at least a second long, even at the end of a round", () => {
    expect(clipBetween(replay, 2000, 2000)).toEqual({ round: 3, startTick: 2000, endTick: 2000 + rate });
    const last = 1000 + 120 * rate;
    expect(clipBetween(replay, last, last)).toEqual({ round: 3, startTick: last - rate, endTick: last });
  });

  it("caps a clip at 3 minutes from the first mark", () => {
    expect(clipBetween(replay, 20000, 20000 + 250 * rate)).toEqual({ round: 4, startTick: 20000, endTick: 20000 + 180 * rate });
    expect(clipBetween(replay, 20000 + 250 * rate, 20000)).toEqual({ round: 4, startTick: 20000 + 70 * rate, endTick: 20000 + 250 * rate });
  });

  it("is null between rounds", () => {
    expect(clipBetween(replay, 15000, 16000)).toBeNull();
  });
});

describe("clipAround", () => {
  it("pads the moment and stays inside its round", () => {
    expect(clipAround(replay, 5000, 4, 2)).toEqual({ round: 3, startTick: 5000 - 4 * rate, endTick: 5000 + 2 * rate });
    expect(clipAround(replay, 1100, 4, 2)).toEqual({ round: 3, startTick: 1000, endTick: 1100 + 2 * rate });
    const last = 1000 + 120 * rate;
    expect(clipAround(replay, last, 0, 0)).toEqual({ round: 3, startTick: last - rate, endTick: last });
  });

  it("is null between rounds", () => {
    expect(clipAround(replay, 15000, 4, 2)).toBeNull();
  });
});
