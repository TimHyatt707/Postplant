import { describe, expect, it } from "vitest";
import { decodeReplay, encodeReplay, gunzip, gzip } from "./codec";
import { worldToRadar } from "./coords";
import { framesAt, lerpAngle, roundIndexAt } from "./sample";
import { FLAG_ALIVE, FORMAT_VERSION, TEAM_CT, TEAM_T, type Replay, type RoundTracks } from "./types";

function tracks(sampleCount: number, P: number, firstTick: number): RoundTracks {
  const n = sampleCount * P;
  const t: RoundTracks = {
    firstTick,
    sampleCount,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), yaw: new Float32Array(n),
    health: new Uint8Array(n).fill(100), armor: new Uint8Array(n), money: new Uint16Array(n).fill(800),
    weapon: new Uint8Array(n), team: new Uint8Array(n), flags: new Uint8Array(n).fill(FLAG_ALIVE), flash: new Uint8Array(n), grenadePath: new Float32Array([1, 2, 3]),
  };
  for (let s = 0; s < sampleCount; s++) {
    t.x[s * P] = s * 10;
    t.yaw[s * P] = s === 0 ? 170 : -170;
    t.team[s * P] = TEAM_T;
    t.team[s * P + 1] = TEAM_CT;
  }
  return t;
}

const replay: Replay = {
  meta: { formatVersion: FORMAT_VERSION, map: "de_mirage", tickRate: 64, sampleStride: 4, patchVersion: "1", parserRev: "x", source: "a.dem", serverName: "", parsedAt: "" },
  players: [{ steamid: "1", name: "a" }, { steamid: "2", name: "b" }],
  weapons: ["", "AK-47"],
  rounds: [0, 1].map((i) => ({
    number: i + 1, startTick: i * 1000, freezeEndTick: i * 1000 + 100, endTick: i * 1000 + 900, lastTick: i * 1000 + 999,
    winner: TEAM_T, reason: "ct_killed", scoreT: i + 1, scoreCT: 0, clanT: "", clanCT: "",
    tracks: tracks(250, 2, i * 1000), events: [{ type: "shot" as const, tick: i * 1000 + 200, player: 0, weapon: "ak47" }], grenades: [],
  })),
};

describe("codec", () => {
  it("round-trips through binary and gzip", async () => {
    const bin = encodeReplay(replay);
    const back = decodeReplay(await gunzip(await gzip(bin)));
    expect(back.players).toEqual(replay.players);
    expect(back.rounds[1].events).toEqual(replay.rounds[1].events);
    expect(Array.from(back.rounds[1].tracks.x)).toEqual(Array.from(replay.rounds[1].tracks.x));
    expect(back.rounds[0].tracks.money).toBeInstanceOf(Uint16Array);
  });
  it("keeps the optional spotted masks and shot details", () => {
    const r = { ...replay, rounds: replay.rounds.map((rd) => ({ ...rd, tracks: { ...rd.tracks, spotted: new Uint32Array(rd.tracks.sampleCount * 2).fill(0x80000001) } })) };
    r.rounds[0].events = [{ type: "shot", tick: 200, player: 0, weapon: "ak47", speed: 12.5, scoped: false, spray: 2 }];
    const back = decodeReplay(encodeReplay(r));
    expect(back.rounds[1].tracks.spotted).toBeInstanceOf(Uint32Array);
    expect(back.rounds[1].tracks.spotted![3]).toBe(0x80000001);
    expect(back.rounds[0].events).toEqual(r.rounds[0].events);
  });
});

describe("sampling", () => {
  it("finds rounds and interpolates", () => {
    expect(roundIndexAt(replay, 1500)).toBe(1);
    const f = framesAt(replay, replay.rounds[0], 6); // halfway between sample 1 and 2
    expect(f[0].x).toBeCloseTo(15);
  });
  it("turns yaw the short way", () => {
    expect(lerpAngle(170, -170, 0.5)).toBeCloseTo(180);
  });
  it("maps world to radar pixels", () => {
    expect(worldToRadar({ posX: -3230, posY: 1713, scale: 5 }, -3230, 1713)).toEqual([0, 0]);
    expect(worldToRadar({ posX: -3230, posY: 1713, scale: 5 }, -3220, 1703)).toEqual([2, 2]);
  });
});
