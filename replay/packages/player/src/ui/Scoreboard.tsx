import { FLAG_ALIVE, TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";
import { statsUpTo } from "../stats";

export function Scoreboard({ replay, state, scoreT, scoreCT, onClose }: { replay: Replay; state: ViewState; scoreT: number; scoreCT: number; onClose: () => void }) {
  const stats = statsUpTo(replay, state.roundIndex, state.tick);
  const r = state.round;
  const section = (team: number) => {
    const rows = state.frames.filter((f) => f.team === team).sort((a, b) => stats[b.index].kills - stats[a.index].kills || stats[b.index].damage - stats[a.index].damage);
    const side = team === TEAM_CT ? "ct" : "t";
    return (
      <tbody className={side}>
        <tr className="cs2v-sbd-head">
          <th colSpan={2}>
            <span className="cs2v-sbd-side">{team === TEAM_CT ? "CT" : "T"}</span>
            {(team === TEAM_CT ? r.clanCT : r.clanT) || (team === TEAM_CT ? "Counter-Terrorists" : "Terrorists")}
            <b>{team === TEAM_CT ? scoreCT : scoreT}</b>
          </th>
          <th title="Kills">K</th>
          <th title="Deaths">D</th>
          <th title="Assists">A</th>
          <th title="Kills minus deaths">+/−</th>
          <th title="Average damage per round">ADR</th>
          <th title="Headshot kill percentage">HS%</th>
          <th title="Utility damage">UD</th>
          <th title="Enemies flashed (blind over 0.7 s)">EF</th>
          <th title="Flash assists">FA</th>
          <th title="Money now">$</th>
        </tr>
        {rows.map((f) => {
          const s = stats[f.index];
          const diff = s.kills - s.deaths;
          return (
            <tr key={f.index} className={f.flags & FLAG_ALIVE ? "" : "dead"}>
              <td className="cs2v-sbd-hp">{f.flags & FLAG_ALIVE ? f.health : "†"}</td>
              <td className="cs2v-sbd-name">{replay.players[f.index].name}</td>
              <td>{s.kills}</td>
              <td>{s.deaths}</td>
              <td>{s.assists}</td>
              <td className={diff > 0 ? "pos" : diff < 0 ? "neg" : ""}>{diff > 0 ? `+${diff}` : diff}</td>
              <td>{s.rounds ? Math.round(s.damage / s.rounds) : Math.round(s.damage)}</td>
              <td>{s.kills ? Math.round((s.headshots / s.kills) * 100) : 0}%</td>
              <td>{s.utilityDamage}</td>
              <td>{s.enemiesFlashed}</td>
              <td>{s.flashAssists}</td>
              <td className="cs2v-sbd-money">${f.money.toLocaleString("en-US")}</td>
            </tr>
          );
        })}
      </tbody>
    );
  };
  return (
    <div className="cs2v-sbd" onClick={onClose}>
      <div className="cs2v-sbd-card" onClick={(e) => e.stopPropagation()}>
        <div className="cs2v-sbd-title">
          Player stats <span>after {Math.max(0, state.roundIndex + (r.endTick >= 0 && state.tick >= r.endTick ? 1 : 0))} rounds · click anywhere to close</span>
        </div>
        <table>
          {section(TEAM_T)}
          {section(TEAM_CT)}
        </table>
      </div>
    </div>
  );
}
