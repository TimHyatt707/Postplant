import { TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import { teamsOf } from "./heatmap";

export type BuyType = "Pistol" | "Eco" | "Semi-eco" | "Force" | "Full buy";

export interface TeamEco {
  side: number;
  /** Team equipment value after buying (or money spent, for replays without equipment values). */
  equip: number;
  /** Money the team had at the start of the round, and left after buying. */
  startMoney: number;
  bank: number;
  buy: BuyType;
  won: boolean;
}

export interface EcoRound {
  index: number;
  number: number;
  reason: string;
  a: TeamEco;
  b: TeamEco;
}

export interface Economy {
  rounds: EcoRound[];
  nameA: string;
  nameB: string;
  /** False for replays parsed before equipment values were stored; equip is then money spent. */
  exact: boolean;
}

/** Common community thresholds on team equipment value. */
export function buyType(equip: number, roundNumber: number): BuyType {
  if (roundNumber === 1 || roundNumber === 13) return "Pistol";
  if (equip < 5000) return "Eco";
  if (equip < 10000) return "Semi-eco";
  if (equip < 20000) return "Force";
  return "Full buy";
}

const cache = new WeakMap<Replay, Economy>();

export function economyOf(replay: Replay): Economy {
  const hit = cache.get(replay);
  if (hit) return hit;
  const P = replay.players.length;
  const stride = replay.meta.sampleStride;
  const rate = replay.meta.tickRate;
  const teams = teamsOf(replay);
  const exact = replay.rounds.some((r) => r.equip);
  const rounds: EcoRound[] = replay.rounds.map((r, index) => {
    const t = r.tracks;
    const at = (tick: number) => Math.max(0, Math.min(t.sampleCount - 1, Math.floor((tick - t.firstTick) / stride)));
    const s0 = at(r.startTick + rate);
    const sF = at(r.freezeEndTick);
    const sB = at(r.freezeEndTick + 15 * rate);
    const team = (players: number[]): TeamEco => {
      let side = 0, equip = 0, startMoney = 0, bank = 0;
      for (const p of players) {
        const sd = t.team[sF * P + p];
        if (sd !== TEAM_T && sd !== TEAM_CT) continue;
        side = sd;
        const m0 = t.money[s0 * P + p];
        const mB = t.money[sB * P + p];
        startMoney += m0;
        bank += mB;
        equip += r.equip ? r.equip[p] : Math.max(0, m0 - mB);
      }
      return { side, equip, startMoney, bank, buy: buyType(equip, r.number), won: !!side && side === r.winner };
    };
    return { index, number: r.number, reason: r.reason, a: team(teams.a), b: team(teams.b) };
  });
  const eco = { rounds, nameA: teams.nameA, nameB: teams.nameB, exact };
  cache.set(replay, eco);
  return eco;
}
