import type { Replay, Round } from "@cs2v/replay-format";

/** One player's round, as the round strip marks it. */
export interface PlayerRound {
  /** Enemies they killed. */
  kills: number;
  died: boolean;
  /** Killed the whole enemy team (5 or more). */
  ace: boolean;
  /** Their side that round (TEAM_T / TEAM_CT), 0 if they didn't play it. */
  team: number;
}

/** A player's side in a round: the first sample that has one. */
function teamIn(replay: Replay, round: Round, player: number): number {
  const n = replay.players.length;
  const team = round.tracks.team;
  for (let i = player; i < team.length; i += n) if (team[i]) return team[i]!;
  return 0;
}

/** Kills, death and ace per round for `player` (an index into replay.players), in round order. */
export function playerRounds(replay: Replay, player: number): PlayerRound[] {
  return replay.rounds.map((round) => {
    const team = teamIn(replay, round, player);
    let kills = 0;
    let died = false;
    for (const e of round.events) {
      if (e.type !== "kill") continue;
      if (e.victim === player) died = true;
      else if (e.attacker === player && team && teamIn(replay, round, e.victim) !== team) kills++;
    }
    return { kills, died, ace: kills >= 5, team };
  });
}
