import { describe, expect, it } from "vitest";
import { buildReplay, type ParserWasm } from "./build-replay";

/** A fake parser with one round, two players and one shot. */
function fakeWasm(opts: { shotsFail?: boolean; spotsFail?: boolean } = {}): ParserWasm {
  const ticks: number[] = [], sids: string[] = [], teams: number[] = [];
  for (let t = 0; t <= 2000; t += 4) for (const [sid, team] of [["1", 2], ["2", 3]] as const) {
    ticks.push(t); sids.push(sid); teams.push(team);
  }
  const n = ticks.length;
  const fill = <T,>(v: T) => new Array<T>(n).fill(v);
  return {
    parseHeader: () => ({ map_name: "de_mirage" }),
    parseTicks: (_d, props, wanted): Record<string, unknown[]> => {
      if (props.includes("approximate_spotted_by")) {
        if (opts.spotsFail) throw new Error("RuntimeError: unreachable");
        // Player 1 is spotted by player 2 from tick 590 on.
        const tk: number[] = [], sd: string[] = [], sp: string[][] = [];
        for (const t of Array.from(wanted)) {
          if (t > 2000) break;
          for (const sid of ["1", "2"]) {
            tk.push(t);
            sd.push(sid);
            sp.push(sid === "1" && t >= 590 ? ["2"] : []);
          }
        }
        return { tick: tk, steamid: sd, approximate_spotted_by: sp };
      }
      return {
        tick: ticks, steamid: sids, team_num: teams, name: sids.map((s) => `p${s}`), X: fill(0), Y: fill(0), Z: fill(0), yaw: fill(0),
        health: fill(100), armor_value: fill(0), has_helmet: fill(false), has_defuser: fill(false), balance: fill(800),
        active_weapon_name: fill("AK-47"), is_alive: fill(true), flash_duration: fill(0), team_clan_name: fill(""), last_place_name: fill(""), current_equip_value: fill(0),
      };
    },
    parseEvents: (_d, events) => {
      if (events.length === 1 && events[0] === "weapon_fire") {
        if (opts.shotsFail) throw new Error("RuntimeError: unreachable");
        return [{ tick: 500, event_name: "weapon_fire", user_steamid: "1", weapon: "weapon_ak47", user_velocity_X: 30, user_velocity_Y: 40, user_is_scoped: false }];
      }
      return [
        { tick: 0, event_name: "round_start" },
        { tick: 100, event_name: "round_freeze_end", total_rounds_played: 0 },
        { tick: 500, event_name: "weapon_fire", user_steamid: "1", weapon: "weapon_ak47" },
        { tick: 600, event_name: "player_hurt", attacker_steamid: "2", user_steamid: "1", weapon: "m4a1", dmg_health: 20, health: 80 },
        { tick: 1900, event_name: "round_end", winner: 2, reason: "ct_killed" },
      ];
    },
    parseGrenades: () => ({}),
  };
}

describe("buildReplay", () => {
  it("adds shot movement and spotting from the optional passes", () => {
    const r = buildReplay(fakeWasm(), new Uint8Array(0));
    const shot = r.rounds[0].events.find((e) => e.type === "shot");
    expect(shot).toMatchObject({ speed: 50, scoped: false });
    const P = r.players.length;
    expect(r.rounds[0].tracks.spotted![(600 / 4) * P + 0]).toBe(1 << 1);
    // Exact-tick sighting before the hit: player index 1 saw player 0 from tick 590.
    const w = r.rounds[0].sightWindows!;
    expect(w[0]).toBeLessThanOrEqual(600 - 256);
    expect(w[1]).toBeGreaterThanOrEqual(600);
    expect(r.rounds[0].sight).toEqual([1, 0, 590, w[1]]);
  });

  it("still builds the replay when the optional passes fail", () => {
    const failed: string[] = [];
    const r = buildReplay(fakeWasm({ shotsFail: true, spotsFail: true }), new Uint8Array(0), { onOptionalFailure: (p) => failed.push(p) });
    expect(failed).toEqual(["shots", "spotting"]);
    expect(r.rounds).toHaveLength(1);
    const shot = r.rounds[0].events.find((e) => e.type === "shot");
    expect(shot).toEqual({ type: "shot", tick: 500, player: 0, weapon: "weapon_ak47" });
    expect(r.rounds[0].tracks.spotted).toBeUndefined();
  });
});
