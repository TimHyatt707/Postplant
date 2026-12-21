import { useMemo, useState, type ReactNode } from "react";
import { RADAR_SIZE, isLowerLevel, worldToRadar, type Replay } from "@cs2v/replay-format";
import { getMap, prettyMapName } from "@cs2v/map-data";
import { GameIcon } from "./GameIcon";
import { EconomyChart } from "./EconomyChart";
import { insightsFor, placeCenters, prettyPlace, teamsForInsights, type Insights as Data, type NadeType, type PlaceStat, type Scope } from "../insights";

type MapMode = "kills" | "deaths" | "util" | "time";
const MODE_LABEL: Record<MapMode, string> = { kills: "Kills", deaths: "Deaths", util: "Utility dmg", time: "Time spent" };
const MODE_COLOR: Record<MapMode, string> = { kills: "#4cd964", deaths: "#ff4d4d", util: "#ff9a2e", time: "#4da3ff" };
const NADE_LABEL: Record<NadeType, string> = { he: "HE", fire: "Fire", flash: "Flash", smoke: "Smoke" };

interface Props {
  replay: Replay;
  initial?: Scope;
  onClose: () => void;
}

/** Whole-match quickview for one player or one team. */
export function Insights({ replay, initial, onClose }: Props) {
  const teams = useMemo(() => teamsForInsights(replay), [replay]);
  const [scope, setScope] = useState<Scope>(initial ?? { kind: "team", team: "a" });
  const [mode, setMode] = useState<MapMode>("kills");
  const ins = useMemo(() => insightsFor(replay, scope), [replay, scope]);
  const isTeam = scope.kind === "team";
  const sel = (s: Scope) => (s.kind === scope.kind && (s.kind === "team" ? scope.kind === "team" && s.team === scope.team : scope.kind === "player" && s.player === scope.player));
  const last = replay.rounds[replay.rounds.length - 1];

  return (
    <div className="cs2v-ins" onClick={onClose}>
      <div className="cs2v-ins-panel" onClick={(e) => e.stopPropagation()}>
        <header className="cs2v-ins-head">
          <div>
            <div className="cs2v-ins-title">Match insights</div>
            <div className="cs2v-ins-sub">
              {prettyMapName(replay.meta.map)} · {replay.rounds.length} rounds{last ? ` · ${last.scoreT}:${last.scoreCT}` : ""}
            </div>
          </div>
          <button className="cs2v-ins-close" onClick={onClose} title="Close (Esc)">×</button>
        </header>

        <div className="cs2v-ins-scope">
          {(["a", "b"] as const).map((tm) => (
            <div key={tm} className={`cs2v-ins-team ${tm}`}>
              <button className={sel({ kind: "team", team: tm }) ? "on" : ""} onClick={() => setScope({ kind: "team", team: tm })}>
                {tm === "a" ? teams.nameA : teams.nameB}
                <small>{tm === "a" ? "started T" : "started CT"}</small>
              </button>
              {(tm === "a" ? teams.a : teams.b).map((p) => (
                <button key={p} className={`p${sel({ kind: "player", player: p }) ? " on" : ""}`} onClick={() => setScope({ kind: "player", player: p })}>
                  {replay.players[p].name}
                </button>
              ))}
            </div>
          ))}
        </div>

        {!ins.hasPlaces && (
          <div className="cs2v-ins-note">This demo was opened before callouts were supported. Remove it from Recently watched and load the file again to see where things happened.</div>
        )}

        <Tiles ins={ins} isTeam={isTeam} />

        {ins.badges.length > 0 && (
          <div className="cs2v-ins-badges">
            {ins.badges.map((b) => (
              <span key={b.name} className="cs2v-ins-badge" title={b.detail}>
                <Star />
                <b>{b.name}</b>
                <em>{isTeam ? `${replay.players[b.player].name} · ` : ""}{b.detail}</em>
              </span>
            ))}
          </div>
        )}

        <Card title="Economy">
          <EconomyChart replay={replay} />
        </Card>

        <div className="cs2v-ins-grid">
          <Card title="Map" extra={
            <div className="cs2v-ins-seg">
              {(Object.keys(MODE_LABEL) as MapMode[]).map((m) => (
                <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>{MODE_LABEL[m]}</button>
              ))}
            </div>
          }>
            <PlaceMap replay={replay} places={ins.places} mode={mode} />
          </Card>
          <Card title="Key insights">
            {ins.findings.length === 0 && <div className="cs2v-ins-empty">Not enough data for this selection yet.</div>}
            <div className="cs2v-ins-findings">
              {ins.findings.map((f, i) => (
                <div key={i} className={`cs2v-ins-finding ${f.tone}`}>
                  <b>{f.title}</b>
                  <span>{f.detail}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="cs2v-ins-grid even">
          <Card title={isTeam ? "Where the team wins fights" : "Where you win fights"}>
            <PlaceTable rows={[...ins.places].filter((p) => p.kills > 0).sort((a, b) => b.kills - a.kills).slice(0, 7)} cols={[
              ["Kills", (p) => p.kills],
              ["Deaths", (p) => p.deaths],
              ["Opening", (p) => p.openingKills],
            ]} bar={(p) => p.kills} color="#4cd964" />
          </Card>
          <Card title={isTeam ? "Where the team dies" : "Where you die"}>
            <PlaceTable rows={[...ins.places].filter((p) => p.deaths > 0).sort((a, b) => b.deaths - a.deaths).slice(0, 7)} cols={[
              ["Deaths", (p) => p.deaths],
              ["Untraded", (p) => p.untradedDeaths],
              ["Kills", (p) => p.kills],
            ]} bar={(p) => p.deaths} color="#ff4d4d" />
          </Card>
        </div>

        <div className="cs2v-ins-grid even">
          <Card title="Utility">
            <div className="cs2v-ins-nades">
              {(["he", "fire", "flash", "smoke"] as NadeType[]).map((t) => (
                <div key={t}>
                  <NadeIcon type={t} size={20} />
                  <b>{ins.thrown[t]}</b>
                  <span>{NADE_LABEL[t]}</span>
                </div>
              ))}
              <div><b>{ins.utilDamage}</b><span>Util dmg</span></div>
              <div><b>{ins.enemiesFlashed}</b><span>Flashed</span></div>
            </div>
            <table className="cs2v-ins-table">
              <thead><tr><th>Grenade</th><th>Landed at</th><th>Thrown</th><th>Result</th><th>Wasted</th></tr></thead>
              <tbody>
                {ins.spots.filter((s) => s.type !== "smoke").slice(0, 8).map((s) => (
                  <tr key={`${s.type}${s.place}`}>
                    <td><span className="cs2v-ins-gren"><NadeIcon type={s.type} />{NADE_LABEL[s.type]}</span></td>
                    <td>{prettyPlace(s.place)}</td>
                    <td>{s.thrown}</td>
                    <td>{s.type === "flash" ? `${s.enemiesBlinded} blinded${s.teamBlinded ? ` · ${s.teamBlinded} team` : ""}` : `${s.damage} dmg`}</td>
                    <td className={s.wasted / s.thrown > 0.5 ? "bad" : ""}>{s.wasted}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Card title="Positioning">
            <div className="cs2v-ins-setups">
              <Setups side="t" label="T side, 20s in" list={ins.setups.t} total={ins.setups.t.reduce((s, [, n]) => s + n, 0)} />
              <Setups side="ct" label="CT side, 20s in" list={ins.setups.ct} total={ins.setups.ct.reduce((s, [, n]) => s + n, 0)} />
            </div>
            <div className="cs2v-ins-label">Most time spent</div>
            <Bars rows={[...ins.places].sort((a, b) => b.time - a.time).slice(0, 6).map((p) => [prettyPlace(p.place), p.time, fmtSec(p.time)])} color="#4da3ff" />
            {ins.deaths > 0 && (
              <div className="cs2v-ins-fact">
                {isTeam ? "Players die" : "You die"} on average <b>{fmtSec(ins.avgDeathTime)}</b> after the round goes live.
              </div>
            )}
          </Card>
        </div>

        {isTeam && (
          <div className="cs2v-ins-grid">
            <Card title="Players">
              <table className="cs2v-ins-table players">
                <thead><tr><th>Player</th><th>Rating</th><th>KAST</th><th>K</th><th>D</th><th>ADR</th><th>Opening</th><th>Traded</th><th>Util dmg</th><th>Flashed</th></tr></thead>
                <tbody>
                  {[...ins.rows].sort((a, b) => b.rating - a.rating).map((r) => (
                    <tr key={r.player} className="click" onClick={() => setScope({ kind: "player", player: r.player })}>
                      <td>{r.name}</td><td className={r.rating >= 1.1 ? "good" : r.rating < 0.9 ? "bad" : ""}><b>{r.rating.toFixed(2)}</b></td><td>{Math.round(r.kast)}%</td><td>{r.kills}</td><td>{r.deaths}</td><td>{r.adr}</td>
                      <td>{r.openingKills}-{r.openingDeaths}</td><td>{r.tradedPct}%</td><td>{r.utilDamage}</td><td>{r.enemiesFlashed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="Rounds">
              <div className="cs2v-ins-sides">
                <div className="t"><b>{ins.sideWins.t[0]}/{ins.sideWins.t[1]}</b><span>T rounds won</span></div>
                <div className="ct"><b>{ins.sideWins.ct[0]}/{ins.sideWins.ct[1]}</b><span>CT rounds won</span></div>
              </div>
              <div className="cs2v-ins-label">Bomb plants</div>
              {ins.plants.length === 0 ? <div className="cs2v-ins-empty">No plants.</div> : (
                <Bars rows={ins.plants.map((p) => [p.site, p.count, `${p.count} · ${p.won} won`])} color="#f5a524" />
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

function Tiles({ ins, isTeam }: { ins: Data; isTeam: boolean }) {
  const tiles: [string, ReactNode, string?][] = [
    [isTeam ? "Rating 2.0 (avg)" : "Rating 2.0", ins.rating.toFixed(2), ins.rating >= 1.1 ? "good" : ins.rating < 0.9 ? "bad" : undefined],
    ["KAST", `${Math.round(ins.kast)}%`],
    ["K / D / A", `${ins.kills}/${ins.deaths}/${ins.assists}`],
    [isTeam ? "ADR (avg)" : "ADR", ins.adr],
    ["Headshot", `${ins.hsPct}%`],
    ["Opening duels", `${ins.openingKills}-${ins.openingDeaths}`, ins.openingKills >= ins.openingDeaths ? "good" : "bad"],
    ["Deaths traded", `${ins.tradedPct}%`, ins.tradedPct >= 50 ? "good" : ins.tradedPct < 35 ? "bad" : undefined],
    ["Clutches", `${ins.clutchesWon}/${ins.clutches}`],
    ["Util dmg / rd", ins.utilPerRound],
    ["Enemies flashed", ins.enemiesFlashed],
  ];
  return (
    <div className="cs2v-ins-tiles">
      {tiles.map(([k, v, tone]) => (
        <div key={k} className={tone ?? ""}>
          <b>{v}</b>
          <span>{k}</span>
        </div>
      ))}
    </div>
  );
}

function Card({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="cs2v-ins-card">
      <div className="cs2v-ins-card-head">
        <h3>{title}</h3>
        {extra}
      </div>
      {children}
    </section>
  );
}

function PlaceTable({ rows, cols, bar, color }: { rows: PlaceStat[]; cols: [string, (p: PlaceStat) => number][]; bar: (p: PlaceStat) => number; color: string }) {
  if (rows.length === 0) return <div className="cs2v-ins-empty">Nothing here yet.</div>;
  const max = Math.max(...rows.map(bar));
  return (
    <table className="cs2v-ins-table">
      <thead><tr><th>Callout</th>{cols.map(([h]) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.place}>
            <td className="place">
              <i style={{ width: `${(bar(p) / max) * 100}%`, background: color }} />
              <span>{prettyPlace(p.place)}</span>
            </td>
            {cols.map(([h, f]) => <td key={h}>{f(p)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Bars({ rows, color }: { rows: [string, number, string][]; color: string }) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return (
    <div className="cs2v-ins-bars">
      {rows.map(([label, v, text]) => (
        <div key={label}>
          <span>{label}</span>
          <i><em style={{ width: `${(v / max) * 100}%`, background: color }} /></i>
          <b>{text}</b>
        </div>
      ))}
    </div>
  );
}

function Setups({ side, label, list, total }: { side: "t" | "ct"; label: string; list: [string, number][]; total: number }) {
  return (
    <div className={`cs2v-ins-setup ${side}`}>
      <div className="cs2v-ins-label">{label}</div>
      {list.length === 0 ? <div className="cs2v-ins-empty">No rounds.</div> : list.map(([p, n]) => (
        <div key={p} className="row">
          <span>{prettyPlace(p)}</span>
          <b>{Math.round((n / Math.max(1, total)) * 100)}%</b>
        </div>
      ))}
    </div>
  );
}

function PlaceMap({ replay, places, mode }: { replay: Replay; places: PlaceStat[]; mode: MapMode }) {
  const map = getMap(replay.meta.map);
  const centers = placeCenters(replay);
  if (!map) return <div className="cs2v-ins-empty">No radar for this map.</div>;
  const levels = map.radarLower ? 2 : 1;
  const value = (p: PlaceStat) => (mode === "kills" ? p.kills : mode === "deaths" ? p.deaths : mode === "util" ? p.utilDamage : p.time);
  const pts = places
    .map((p) => {
      const c = centers.get(p.place);
      if (!c || value(p) <= 0) return null;
      const [x, y] = worldToRadar(map, c[0], c[1]);
      return { p, v: value(p), x: x + (levels > 1 && isLowerLevel(map, c[2]) ? RADAR_SIZE : 0), y };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.v - a.v);
  const max = Math.max(1, ...pts.map((p) => p.v));
  const color = MODE_COLOR[mode];
  const fmt = (v: number) => (mode === "time" ? fmtSec(v) : String(Math.round(v)));
  return (
    <svg className="cs2v-ins-map" viewBox={`0 0 ${RADAR_SIZE * levels} ${RADAR_SIZE}`}>
      <image href={map.radar} width={RADAR_SIZE} height={RADAR_SIZE} />
      {map.radarLower && <image href={map.radarLower} x={RADAR_SIZE} width={RADAR_SIZE} height={RADAR_SIZE} />}
      {[...pts].reverse().map(({ p, v, x, y }) => {
        const r = 14 + 46 * Math.sqrt(v / max);
        return (
          <g key={p.place}>
            <circle cx={x} cy={y} r={r} fill={color} fillOpacity={0.28} stroke={color} strokeWidth={3} />
          </g>
        );
      })}
      {pts.slice(0, 10).map(({ p, v, x, y }) => (
        <g key={`l${p.place}`} className="lbl">
          <text x={x} y={y - 2} textAnchor="middle">{prettyPlace(p.place)}</text>
          <text x={x} y={y + 26} textAnchor="middle" className="v">{fmt(v)}</text>
        </g>
      ))}
    </svg>
  );
}

const NADE_GAME_ICON: Record<NadeType, [string, string]> = { he: ["hegrenade", "#ff3b30"], fire: ["molotov", "#ff8a1f"], flash: ["flashbang", "#ffffff"], smoke: ["smokegrenade", "#dfe5ec"] };

function NadeIcon({ type, size = 15 }: { type: NadeType; size?: number }) {
  const [name, color] = NADE_GAME_ICON[type];
  return (
    <span className="cs2v-ins-nade" style={{ color }}>
      <GameIcon name={name} size={size} />
    </span>
  );
}

function Star() {
  return <svg viewBox="0 0 24 24" aria-hidden><path d="m12 2 3 6.6 7 .8-5.2 4.8 1.4 7L12 17.7 5.8 21.2l1.4-7L2 9.4l7-.8L12 2Z" fill="currentColor" /></svg>;
}

function fmtSec(s: number) {
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m > 0 ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
}
