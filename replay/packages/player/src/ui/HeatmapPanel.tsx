import { TEAM_CT, TEAM_T, roundEndLabel, type Replay } from "@cs2v/replay-format";
import type { HeatFilter, HeatPoint } from "../heatmap";
import { teamsOf } from "../heatmap";
import { RoundEndIcon } from "./icons";

interface Props {
  replay: Replay;
  filter: HeatFilter;
  points: HeatPoint[];
  onChange: (f: HeatFilter) => void;
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="cs2v-seg">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? "on" : ""} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function HeatmapFilters({ replay, filter, points, onChange }: Props) {
  const teams = teamsOf(replay);
  const set = (patch: Partial<HeatFilter>) => onChange({ ...filter, ...patch });
  const togglePlayer = (p: number) => {
    const has = filter.players.includes(p);
    const players = has ? filter.players.filter((x) => x !== p) : [...filter.players, p];
    set({ players, who: players.length ? "players" : "all" });
  };
  const counts = new Map<number, number>();
  for (const pt of points) counts.set(pt.subject, (counts.get(pt.subject) ?? 0) + 1);
  const hs = filter.kind === "kills" ? points.filter((p) => p.headshot).length : 0;
  const roster = (ids: number[], name: string, cls: string) => (
    <div className={`cs2v-heat-roster ${cls}`}>
      <div className="cs2v-heat-roster-head">{name}</div>
      {ids.map((p) => (
        <button key={p} className={filter.who === "players" && filter.players.includes(p) ? "on" : ""} onClick={() => togglePlayer(p)}>
          <i />
          <span>{replay.players[p].name}</span>
          <b>{filter.who === "all" || filter.players.includes(p) || (filter.who === "teamA" && teams.a.includes(p)) || (filter.who === "teamB" && teams.b.includes(p)) ? (counts.get(p) ?? 0) : ""}</b>
        </button>
      ))}
    </div>
  );
  return (
    <div className="cs2v-heat-panel">
      <div className="cs2v-heat-title">Heatmap</div>
      <label>Show</label>
      <Seg value={filter.kind} options={[["deaths", "Deaths"], ["kills", "Kills"]]} onChange={(kind) => set({ kind })} />
      <p className="cs2v-heat-hint">{filter.kind === "kills" ? "Where the killer stood." : "Where players died."}</p>

      <label>Who</label>
      <Seg
        value={filter.who === "players" ? ("players" as const) : filter.who}
        options={[["all", "Everyone"], ["teamA", teams.nameA], ["teamB", teams.nameB], ["players", "Pick"]]}
        onChange={(who) => set({ who, players: who === "players" ? filter.players : [] })}
      />
      <label>Side</label>
      <Seg value={filter.side} options={[["any", "Both"], ["t", "T side"], ["ct", "CT side"]]} onChange={(side) => set({ side })} />

      <label className="cs2v-heat-check">
        <input type="checkbox" checked={filter.lines} onChange={(e) => set({ lines: e.target.checked })} />
        Lines between killer and victim
      </label>

      <div className="cs2v-heat-count">
        <b>{points.length}</b> {filter.kind}
        {filter.kind === "kills" && points.length > 0 && <span> · {Math.round((hs / points.length) * 100)}% headshots</span>}
        <span> · {filter.rounds.length ? `${filter.rounds.length} round${filter.rounds.length > 1 ? "s" : ""}` : "all rounds"}</span>
      </div>

      <label>Players {filter.who === "players" ? "" : <em>(click to pick)</em>}</label>
      {roster(teams.a, teams.nameA, "a")}
      {roster(teams.b, teams.nameB, "b")}
      <div className="cs2v-heat-legend">
        <span>fewer</span>
        <i />
        <span>more</span>
      </div>
    </div>
  );
}

export function HeatmapRounds({ replay, filter, onChange }: Omit<Props, "points">) {
  const toggle = (i: number) => {
    const has = filter.rounds.includes(i);
    onChange({ ...filter, rounds: has ? filter.rounds.filter((x) => x !== i) : [...filter.rounds, i] });
  };
  const half = (n: number) => n === 13 || (n > 24 && (n - 25) % 3 === 0);
  return (
    <div className="cs2v-dock cs2v-heat-dock">
      <div className="cs2v-controls">
        <span className="cs2v-heat-dock-title">Rounds</span>
        <button className={`cs2v-dock-btn${filter.rounds.length === 0 ? " on" : ""}`} onClick={() => onChange({ ...filter, rounds: [] })}>
          All rounds
        </button>
        <button className="cs2v-dock-btn" onClick={() => onChange({ ...filter, rounds: replay.rounds.map((_, i) => i).filter((i) => replay.rounds[i].winner === TEAM_T) })}>
          T wins
        </button>
        <button className="cs2v-dock-btn" onClick={() => onChange({ ...filter, rounds: replay.rounds.map((_, i) => i).filter((i) => replay.rounds[i].winner === TEAM_CT) })}>
          CT wins
        </button>
        <span className="cs2v-heat-hint">Click rounds to pick several.</span>
      </div>
      <div className="cs2v-rounds" style={{ marginTop: 10 }}>
        {replay.rounds.map((rd, i) => (
          <button
            key={rd.number}
            className={`cs2v-round ${rd.winner === TEAM_T ? "t" : rd.winner === TEAM_CT ? "ct" : ""}${filter.rounds.includes(i) ? " current" : ""}${half(rd.number) ? " half" : ""}`}
            onClick={() => toggle(i)}
            title={`Round ${rd.number}${rd.winner ? ` · ${roundEndLabel(rd.reason)}` : ""}`}
          >
            <span>{rd.number}</span>
            {rd.winner ? <RoundEndIcon reason={rd.reason} /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
