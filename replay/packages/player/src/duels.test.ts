import { describe, expect, it } from "vitest";
import { FLAG_ALIVE, FORMAT_VERSION, TEAM_CT, TEAM_T, type Replay, type ReplayEvent, type RoundTracks } from "@cs2v/replay-format";
import { analyzeDuels, duelVerdict, gradeOf, gradeShot, speedLimits } from "./duels";

const S = 100; // samples
const P = 2;

/** Player 0 (T) at the origin facing +x, player 1 (CT) 1000 units away facing back. */
function tracks(opts: { aStrafeUntil?: number; weapons?: [number, number]; spotted?: (s: number) => number } = {}): RoundTracks {
  const n = S * P;
  const t: RoundTracks = {
    firstTick: 0,
    sampleCount: S,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), yaw: new Float32Array(n),
    health: new Uint8Array(n).fill(100), armor: new Uint8Array(n), money: new Uint16Array(n),
    weapon: new Uint8Array(n), team: new Uint8Array(n), flags: new Uint8Array(n).fill(FLAG_ALIVE), flash: new Uint8Array(n),
    grenadePath: new Float32Array(0),
    spotted: new Uint32Array(n),
  };
  for (let s = 0; s < S; s++) {
    const tick = s * 4;
    // Strafing sideways at 200 u/s (12.5 units per sample) until aStrafeUntil, then still.
    const until = opts.aStrafeUntil ?? 0;
    t.y[s * P] = Math.min(tick, until) * (200 / 64);
    t.x[s * P + 1] = 1000;
    t.y[s * P + 1] = t.y[s * P];
    t.yaw[s * P] = 0;
    t.yaw[s * P + 1] = 180;
    t.team[s * P] = TEAM_T;
    t.team[s * P + 1] = TEAM_CT;
    t.weapon[s * P] = opts.weapons?.[0] ?? 1;
    t.weapon[s * P + 1] = opts.weapons?.[1] ?? 2;
    if (opts.spotted) {
      t.spotted![s * P] = opts.spotted(s) & 2; // player 1 sees player 0
      t.spotted![s * P + 1] = opts.spotted(s) & 1; // player 0 sees player 1
    }
  }
  return t;
}

function replay(events: ReplayEvent[], t = tracks()): Replay {
  return {
    meta: { formatVersion: FORMAT_VERSION, map: "de_mirage", tickRate: 64, sampleStride: 4, patchVersion: "1", parserRev: "x", source: "", serverName: "", parsedAt: "" },
    players: [{ steamid: "1", name: "a" }, { steamid: "2", name: "b" }],
    weapons: ["", "AK-47", "M4A1-S", "Glock-18"],
    places: ["", "Mid"],
    rounds: [
      {
        number: 1, startTick: 0, freezeEndTick: 0, endTick: 399, lastTick: 399, winner: TEAM_T, reason: "ct_killed",
        scoreT: 1, scoreCT: 0, clanT: "", clanCT: "", tracks: t, events: events.sort((a, b) => a.tick - b.tick), grenades: [],
      },
    ],
  };
}

const shot = (tick: number, player: number, weapon: string, speed: number, extra: object = {}): ReplayEvent => ({
  type: "shot", tick, player, weapon, speed, vz: 0, air: false, yaw: player === 0 ? 0 : 180, pitch: 0, ...extra,
});
const hurt = (tick: number, attacker: number, victim: number, weapon: string, damage: number, hitgroup = "chest"): ReplayEvent => ({
  type: "hurt", tick, attacker, victim, damage, healthAfter: 100 - damage, weapon, hitgroup,
});
const kill = (tick: number, attacker: number, victim: number, weapon: string, headshot = false): ReplayEvent => ({
  type: "kill", tick, attacker, victim, assister: -1, weapon, headshot, wallbang: false, throughSmoke: false, noscope: false,
  attackerBlind: false, flashAssist: false, victimPos: [1000, 0, 0], attackerPos: [0, 0, 0],
});

describe("shot grading", () => {
  it("uses 34% of the weapon's top speed", () => {
    expect(speedLimits("weapon_ak47")!.accurate).toBeCloseTo(73.1);
    expect(speedLimits("m4a1_silencer")!.accurate).toBeCloseTo(76.5);
    expect(speedLimits("awp", true)!.accurate).toBeCloseTo(34);
    expect(speedLimits("glock")).toBeNull();
  });
  it("classes shots by speed", () => {
    const g = (speed: number, recent = 0, extra = {}) => gradeShot({ type: "shot", tick: 0, player: 0, weapon: "ak47", speed, ...extra }, recent, null, 64)!;
    expect(g(10).cls).toBe("standing");
    expect(g(10, 200).cls).toBe("strafe");
    expect(g(90).cls).toBe("slight");
    expect(g(200).cls).toBe("moving");
    expect(g(10, 0, { air: true }).cls).toBe("air");
    expect(g(10).score).toBe(1);
    expect(g(215).score).toBe(0);
    expect(g(90).score).toBeLessThanOrEqual(0.5);
  });
  it("turns ratings into letter grades", () => {
    expect(gradeOf(95)!.letter).toBe("A");
    expect(gradeOf(60)!.letter).toBe("C");
    expect(gradeOf(10)!.letter).toBe("F");
    expect(gradeOf(null)).toBeNull();
  });
});

describe("duel detection", () => {
  it("finds a counter-strafed headshot duel and grades both sides", () => {
    const r = replay(
      [
        shot(110, 0, "weapon_ak47", 5),
        shot(118, 0, "weapon_ak47", 3),
        hurt(118, 0, 1, "ak47", 110, "head"),
        kill(118, 0, 1, "ak47", true),
        shot(112, 1, "weapon_m4a1_silencer", 150),
      ],
      tracks({ aStrafeUntil: 100, spotted: (s) => (s >= 20 ? 1 : 0) | (s >= 24 ? 2 : 0) }),
    );
    const { duels, players, hasMovement, hasSpotting } = analyzeDuels(r);
    expect(hasMovement && hasSpotting).toBe(true);
    expect(duels).toHaveLength(1);
    const d = duels[0];
    expect(d.sides[0].player).toBe(0);
    expect(d.kind).toBe("mutual");
    expect(d.headshotKill).toBe(true);
    expect(d.sides[0].shots.map((s) => s.cls)).toEqual(["strafe", "standing"]);
    expect(d.sides[0].shots[0].stopMs).toBeGreaterThan(0);
    expect(d.sides[0].rating).toBe(100);
    expect(d.sides[0].headHits).toBe(1);
    expect(d.sides[1].shots[0].cls).toBe("moving");
    expect(d.sides[1].rating).toBeNull();
    expect(d.seenFirst).toBe(0);
    expect(d.seenFirstMs).toBe(250);
    expect(d.sides[0].reactionMs).toBe(Math.round(((110 - 80) * 1000) / 64));
    expect(d.startTick).toBe(80); // starts when player 0 first saw player 1
    expect(players[0].wins).toBe(1);
    expect(players[1].duels).toBe(1);
    expect(players[1].wins).toBe(0);
  });

  it("marks hits fired on the move as inaccurate hits", () => {
    const r = replay([shot(100, 0, "weapon_ak47", 200), hurt(100, 0, 1, "ak47", 30), shot(108, 0, "weapon_ak47", 190), hurt(108, 0, 1, "ak47", 80), kill(108, 0, 1, "ak47")]);
    const d = analyzeDuels(r).duels[0];
    expect(d.kind).toBe("onesided");
    expect(d.sides[0].inaccurateHits).toBe(2);
    expect(d.sides[0].accurateShots).toBe(0);
    expect(d.sides[0].rating).toBeLessThan(15);
    expect(duelVerdict(d, (p) => ["a", "b"][p])).toBe("a fired both shots on the move and won, but both hits came while moving. b never fired back.");
  });

  it("skips fights with no kill", () => {
    const r = replay([shot(100, 0, "weapon_ak47", 0), hurt(100, 0, 1, "ak47", 30), shot(110, 1, "weapon_m4a1_silencer", 0), hurt(110, 1, 0, "m4a1_silencer", 30)]);
    expect(analyzeDuels(r).duels).toHaveLength(0);
  });

  it("skips pistol fights", () => {
    const r = replay([shot(100, 0, "weapon_glock", 0), hurt(100, 0, 1, "glock", 30), shot(110, 0, "weapon_glock", 0), kill(110, 0, 1, "glock")], tracks({ weapons: [3, 2] }));
    expect(analyzeDuels(r).duels).toHaveLength(0);
  });

  it("skips a duel when the loser only had a pistol out", () => {
    const r = replay([shot(100, 0, "weapon_ak47", 0), hurt(100, 0, 1, "ak47", 100), kill(100, 0, 1, "ak47")], tracks({ weapons: [1, 3] }));
    expect(analyzeDuels(r).duels).toHaveLength(0);
  });

  it("leaves out shots aimed elsewhere", () => {
    const r = replay([shot(90, 0, "weapon_ak47", 0, { yaw: 90 }), shot(100, 0, "weapon_ak47", 0), hurt(100, 0, 1, "ak47", 100), kill(100, 0, 1, "ak47")]);
    const d = analyzeDuels(r).duels[0];
    expect(d.sides[0].shots).toHaveLength(1);
  });

  it("weights spray bullets less than the first ones", () => {
    const ev: ReplayEvent[] = [];
    for (let i = 0; i < 6; i++) ev.push(shot(100 + i * 6, 0, "weapon_ak47", i < 3 ? 0 : 215));
    ev.push(hurt(130, 0, 1, "ak47", 100), kill(130, 0, 1, "ak47"));
    const d = analyzeDuels(replay(ev)).duels[0];
    expect(d.sides[0].shots.map((s) => s.weight)).toEqual([1, 1, 1, 0.5, 0.5, 0.5]);
    expect(d.sides[0].rating).toBe(67); // (3*1) / (3 + 1.5)
  });

  it("has no grades without per-shot speed (older replays)", () => {
    const r = replay([{ type: "shot", tick: 100, player: 0, weapon: "weapon_ak47" }, hurt(100, 0, 1, "ak47", 100), kill(100, 0, 1, "ak47")]);
    const rep = analyzeDuels(r);
    expect(rep.hasMovement).toBe(false);
    expect(rep.duels).toHaveLength(1);
    expect(rep.duels[0].sides[0].shots).toHaveLength(0);
    expect(rep.duels[0].sides[0].hits).toBe(1);
  });

  it("uses exact-tick sightings for reaction time when they're there", () => {
    const r = replay(
      [shot(110, 0, "weapon_ak47", 0), hurt(118, 0, 1, "ak47", 100), kill(118, 0, 1, "ak47")],
      tracks({ spotted: (s) => (s >= 20 ? 1 : 0) }),
    );
    r.rounds[0].sightWindows = [60, 118];
    r.rounds[0].sight = [0, 1, 79, 80, 0, 1, 93, 118]; // a 2-tick flicker at 79, then seen from 93
    const d = analyzeDuels(r).duels[0];
    expect(d.sides[0].sightTick).toBe(93);
    expect(d.sides[0].sightExact).toBe(true);
    expect(d.sides[0].reaction).toBe("reaction");
    expect(d.sides[0].reactionMs).toBe(Math.round(((110 - 93) * 1000) / 64));
  });

  it("calls a shot right after first sight a pre-aim, not a reaction", () => {
    const r = replay([shot(82, 0, "weapon_ak47", 0), hurt(82, 0, 1, "ak47", 100), kill(82, 0, 1, "ak47")], tracks({ spotted: (s) => (s >= 20 ? 1 : 0) }));
    const d = analyzeDuels(r).duels[0];
    expect(d.sides[0].reaction).toBe("prefire");
    expect(d.sides[0].reactionMs).toBeNull();
  });

  it("doesn't count a reaction when they'd been watching long before the fight", () => {
    const r = replay([shot(380, 0, "weapon_ak47", 0), hurt(380, 0, 1, "ak47", 100), kill(380, 0, 1, "ak47")], tracks({ spotted: () => 1 }));
    const d = analyzeDuels(r).duels[0];
    expect(d.sides[0].reaction).toBe("held");
    expect(d.sides[0].reactionMs).toBeNull();
  });

  it("flags a jump spray", () => {
    const r = replay([
      shot(100, 0, "weapon_ak47", 230, { air: true }),
      shot(106, 0, "weapon_ak47", 230, { air: true }),
      shot(112, 0, "weapon_ak47", 10),
      hurt(112, 0, 1, "ak47", 100),
      kill(112, 0, 1, "ak47"),
    ]);
    const rep = analyzeDuels(r);
    const d = rep.duels[0];
    expect(d.jumpSpray).toBe(true);
    expect(d.sides[0].jumpShots).toBe(2);
    expect(duelVerdict(d, (p) => ["a", "b"][p])).toContain("a jump-sprayed (2 shots in the air).");
    expect(rep.players[0].jumpSprays).toBe(1);
  });

  it("doesn't call a single jump shot a spray", () => {
    const r = replay([shot(100, 0, "weapon_ak47", 230, { air: true }), shot(140, 0, "weapon_ak47", 10), hurt(140, 0, 1, "ak47", 100), kill(140, 0, 1, "ak47")]);
    expect(analyzeDuels(r).duels[0].jumpSpray).toBe(false);
  });
});
