import { describe, expect, it } from "vitest";
import { TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import { playerRounds } from "./rounds";

const kill = (attacker: number, victim: number) => ({ type: "kill", attacker, victim });
// Players 0-4 are T and 5-9 CT in round 1; in round 2 the sides are swapped.
const sides = (first: number, second: number) => new Uint8Array([...Array(5).fill(first), ...Array(5).fill(second)]);

const replay = {
  players: Array.from({ length: 10 }, (_, i) => ({ steamid: String(i), name: `p${i}` })),
  rounds: [
    { tracks: { team: sides(TEAM_T, TEAM_CT) }, events: [kill(0, 5), kill(0, 1), { type: "hurt" }, kill(6, 0)] },
    { tracks: { team: sides(TEAM_CT, TEAM_T) }, events: [5, 6, 7, 8, 9].map((v) => kill(0, v)) },
    { tracks: { team: new Uint8Array([0, ...sides(TEAM_T, TEAM_CT).slice(1), TEAM_T, ...Array(9).fill(0)]) }, events: [] },
  ],
} as unknown as Replay;

describe("playerRounds", () => {
  it("counts enemy kills only, and the death", () => {
    expect(playerRounds(replay, 0)[0]).toEqual({ kills: 1, died: true, ace: false, team: TEAM_T });
  });

  it("marks an ace with the side played that round", () => {
    expect(playerRounds(replay, 0)[1]).toEqual({ kills: 5, died: false, ace: true, team: TEAM_CT });
  });

  it("finds the side in a later sample when the first has none", () => {
    expect(playerRounds(replay, 0)[2]!.team).toBe(TEAM_T);
  });

  it("is quiet for a player with no kills", () => {
    expect(playerRounds(replay, 3)[0]).toEqual({ kills: 0, died: false, ace: false, team: TEAM_T });
  });
});
