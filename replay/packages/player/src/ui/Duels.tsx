import { useMemo, useState, type ReactNode } from "react";
import { TEAM_CT, type Replay } from "@cs2v/replay-format";
import { prettyMapName } from "@cs2v/map-data";
import { teamsOf } from "../heatmap";
import { prettyPlace } from "../insights";
import { fmtLive, sinceLive } from "../state";
import { teamAt } from "../stats";
import { DUEL_CONFIG, DUEL_WEAPONS, duelVerdict, duelWeaponLabel, gradeOf, playerTakeaways, type Duel, type DuelReport, type PlayerDuelStats } from "../duels";
import { GradeBadge, HowToRead, ShotPills, ShotQuality } from "./DuelBits";
import { GameIcon } from "./GameIcon";

type Scope = { kind: "all" } | { kind: "player"; player: number };
type SortKey = "time" | "rating" | "sight" | "distance";

interface Props {
  replay: Replay;
  report: DuelReport;
  initialPlayer?: number;
  onWatch: (duel: Duel) => void;
  onClose: () => void;
}

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");

/** Every duel in the match, with filters and a per-player breakdown. */
export function Duels({ replay, report, initialPlayer, onWatch, onClose }: Props) {
  const teams = useMemo(() => teamsOf(replay), [replay]);
  const [scope, setScope] = useState<Scope>(initialPlayer !== undefined && initialPlayer >= 0 ? { kind: "player", player: initialPlayer } : { kind: "all" });
  const [round, setRound] = useState(-1);
  const [weapon, setWeapon] = useState("");
  const [outcome, setOutcome] = useState<"all" | "won" | "lost">("all");
  const [kind, setKind] = useState<"all" | "mutual" | "onesided" | "jumpspray">("all");
  const [sight, setSight] = useState<"all" | "first" | "second">("all");
  const [sort, setSort] = useState<SortKey>("time");
  const me = scope.kind === "player" ? scope.player : -1;
  const stats = me >= 0 ? report.players[me] : null;

  const rows = useMemo(() => {
    const sideOf = (d: Duel) => (me < 0 ? 0 : d.sides[0].player === me ? 0 : 1);
    let ds = report.duels.filter((d) => me < 0 || d.sides[0].player === me || d.sides[1].player === me);
    if (round >= 0) ds = ds.filter((d) => d.roundIndex === round);
    if (weapon) ds = ds.filter((d) => (me < 0 ? d.sides.some((s) => s.weapon === weapon) : d.sides[sideOf(d)].weapon === weapon));
    if (outcome !== "all" && me >= 0) ds = ds.filter((d) => (sideOf(d) === 0) === (outcome === "won"));
    if (kind === "jumpspray") ds = ds.filter((d) => (me < 0 ? d.jumpSpray : d.sides[sideOf(d)].jumpSpray));
    else if (kind !== "all") ds = ds.filter((d) => d.kind === kind);
    if (sight !== "all") {
      // With a player picked: did they see first? Otherwise: did the winner see first?
      ds = ds.filter((d) => (d.seenFirst === 0 || d.seenFirst === 1) && (d.seenFirst === sideOf(d)) === (sight === "first"));
    }
    const key: Record<SortKey, (d: Duel) => number> = {
      time: (d) => d.startTick,
      rating: (d) => -(d.sides[sideOf(d)].rating ?? -1),
      sight: (d) => -(d.seenFirstMs ?? -1),
      distance: (d) => -d.distance,
    };
    return [...ds].sort((a, b) => key[sort](a) - key[sort](b));
  }, [report, me, round, weapon, outcome, kind, sight, sort]);

  const name = (p: number) => replay.players[p]?.name ?? "?";
  const side = (d: Duel, p: number) => (teamAt(replay, replay.rounds[d.roundIndex], p, d.endTick) === TEAM_CT ? "ct" : "t");

  return (
    <div className="cs2v-ins" onClick={onClose}>
      <div className="cs2v-ins-panel" onClick={(e) => e.stopPropagation()}>
        <header className="cs2v-ins-head">
          <div>
            <div className="cs2v-ins-title">Duels</div>
            <div className="cs2v-ins-sub">
              {prettyMapName(replay.meta.map)} · {report.duels.length} rifle duels that ended in a kill
            </div>
          </div>
          <button className="cs2v-ins-close" onClick={onClose} title="Close (Esc)">×</button>
        </header>

        <div className="cs2v-ins-scope">
          {(["a", "b"] as const).map((tm) => (
            <div key={tm} className={`cs2v-ins-team ${tm}`}>
              <button className={scope.kind === "all" ? "on" : ""} onClick={() => setScope({ kind: "all" })}>
                {tm === "a" ? teams.nameA : teams.nameB}
                <small>all duels</small>
              </button>
              {(tm === "a" ? teams.a : teams.b).map((p) => (
                <button key={p} className={`p${me === p ? " on" : ""}`} onClick={() => setScope({ kind: "player", player: p })}>
                  {name(p)}
                </button>
              ))}
            </div>
          ))}
        </div>

        {!report.hasMovement && (
          <div className="cs2v-ins-note">
            This demo was opened before duel accuracy was added, so shots can't be graded yet. Remove it from Recently watched and load the .dem file again.
          </div>
        )}
        {report.hasMovement && !report.hasSpotting && <div className="cs2v-ins-note">This demo has no spotting data, so "seen first" is unknown.</div>}

        {report.hasMovement && <HowToRead />}

        {stats && <PlayerBreakdown replay={replay} stats={stats} report={report} />}

        <Card
          title={me >= 0 ? `${name(me)}'s duels` : "Every duel"}
          extra={
            <div className="cs2v-duel-filters">
              <select value={round} onChange={(e) => setRound(Number(e.target.value))}>
                <option value={-1}>All rounds</option>
                {replay.rounds.map((r, i) => (
                  <option key={r.number} value={i}>Round {r.number}</option>
                ))}
              </select>
              <select value={weapon} onChange={(e) => setWeapon(e.target.value)}>
                <option value="">All rifles</option>
                {Object.entries(DUEL_WEAPONS).map(([k, w]) => (
                  <option key={k} value={k}>{w.label}</option>
                ))}
              </select>
              {me >= 0 && (
                <select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
                  <option value="all">Won and lost</option>
                  <option value="won">Won</option>
                  <option value="lost">Lost</option>
                </select>
              )}
              <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="all">Mutual and one-sided</option>
                <option value="mutual">Mutual only</option>
                <option value="onesided">One-sided only</option>
                <option value="jumpspray">Jump sprays only</option>
              </select>
              {report.hasSpotting && (
                <select value={sight} onChange={(e) => setSight(e.target.value as typeof sight)}>
                  <option value="all">Any first sight</option>
                  <option value="first">{me >= 0 ? "Saw first" : "Winner saw first"}</option>
                  <option value="second">{me >= 0 ? "Seen first" : "Loser saw first"}</option>
                </select>
              )}
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                <option value="time">By time</option>
                <option value="rating">By accuracy grade</option>
                <option value="sight">By sight gap</option>
                <option value="distance">By distance</option>
              </select>
            </div>
          }
        >
          {rows.length === 0 ? (
            <div className="cs2v-ins-empty">No duels match these filters.</div>
          ) : (
            <table className="cs2v-ins-table cs2v-duel-table">
              <thead>
                <tr>
                  <th>Round</th><th>Winner</th><th>Loser</th><th>Saw first</th><th>Tags</th>
                </tr>
              </thead>
              {rows.map((d) => {
                const [w, l] = d.sides;
                const r = replay.rounds[d.roundIndex];
                return (
                  <tbody key={d.id} className="click" onClick={() => onWatch(d)} title="Watch this duel">
                    <tr>
                      <td rowSpan={2} className="cs2v-duel-round">
                        <b>R{d.roundNumber}</b>
                        <small>{fmtLive(sinceLive(replay, r, d.startTick))}</small>
                      </td>
                      <td className="cs2v-duel-who">
                        <GradeBadge side={w} />
                        <span className="cs2v-duel-name">
                          <b className={side(d, w.player)}>{name(w.player)}</b>
                          {d.headshotKill && <em className="hs">HS</em>}
                          <GameIcon name={w.weapon} className="cs2v-duel-gun" />
                        </span>
                        <ShotPills shots={w.shots} />
                      </td>
                      <td className="cs2v-duel-who">
                        <GradeBadge side={l} />
                        <span className="cs2v-duel-name">
                          <span className={side(d, l.player)}>{name(l.player)}</span>
                          <GameIcon name={l.weapon} className="cs2v-duel-gun" />
                        </span>
                        <ShotPills shots={l.shots} />
                      </td>
                      <td>{sightLabel(d, name)}</td>
                      <td className="cs2v-duel-tags">{tags(d, name).map((t) => <span key={t} className={t.startsWith("Jump spray") ? "warn" : undefined}>{t}</span>)}</td>
                    </tr>
                    <tr className="cs2v-duel-verdict">
                      <td colSpan={4}>{duelVerdict(d, name)}</td>
                    </tr>
                  </tbody>
                );
              })}
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

function sightLabel(d: Duel, name: (p: number) => string): string {
  if (d.seenFirst === null) return "—";
  if (d.seenFirst === -1) return "Same time";
  const who = name(d.sides[d.seenFirst].player);
  return d.seenFirstMs !== null ? `${who} +${d.seenFirstMs} ms` : who;
}

function tags(d: Duel, name: (p: number) => string): string[] {
  const t: string[] = [];
  for (const s of d.sides) if (s.jumpSpray) t.push(`Jump spray: ${name(s.player)}`);
  if (d.kind === "onesided") t.push("One-sided");
  if (d.crossfire) t.push("Crossfire");
  if (d.traded) t.push("Traded");
  if (d.smoke) t.push("Smoke");
  if (d.wallbang) t.push("Wallbang");
  if (d.flashed) t.push("Flashed");
  if (d.place) t.push(prettyPlace(d.place));
  t.push(`${Math.round(d.distance / 39.4)} m`);
  return t;
}

function PlayerBreakdown({ replay, stats: s, report }: { replay: Replay; stats: PlayerDuelStats; report: DuelReport }) {
  const g = gradeOf(s.rating);
  const shots = report.duels.flatMap((d) => d.sides.filter((x) => x.player === s.player).flatMap((x) => x.shots));
  const tiles: [string, ReactNode, string, string?][] = [
    ["Duels won", `${s.wins} of ${s.duels}`, pct(s.wins, s.duels), s.duels && s.wins / s.duels >= 0.55 ? "good" : s.duels && s.wins / s.duels < 0.45 ? "bad" : undefined],
    ["Stopped to shoot", pct(s.accurateShots, s.shots), `${s.accurateShots} of ${s.shots} shots`],
    ["Counter-strafed", pct(s.counterStrafes, s.movingStarts), "when moving before a shot"],
    ["Headshot kills", pct(s.headshotKills, s.wins), `${s.headshotKills} of ${s.wins} wins`],
    ["Saw enemy first", pct(s.seenFirst, s.sightKnown), `in ${s.sightKnown} duels`],
    [
      "Reaction (median)",
      s.reactionMedianMs !== null ? `${Math.round(s.reactionMedianMs)} ms` : "—",
      s.reactionMedianMs !== null
        ? `from ${s.reactions} clean sightings${s.prefires ? ` · ${s.prefires} pre-aimed` : ""}`
        : `needs 3+ clean sightings (has ${s.reactions})`,
    ],
  ];
  const takeaways = playerTakeaways(s, (p) => replay.players[p]?.name ?? "?");
  const histMax = Math.max(1, ...s.speedHist);
  return (
    <>
      <div className="cs2v-duel-hero">
        <div className={`cs2v-duel-hero-grade ${g?.tone ?? ""}`}>
          <b>{g?.letter ?? "–"}</b>
          <span>Duel accuracy</span>
          <small>{g ? `${g.label} · ${s.rating}/100` : "Not enough shots yet"}</small>
        </div>
        <div className="cs2v-duel-hero-tiles">
          {tiles.map(([label, value, sub, tone]) => (
            <div key={label} className={tone}>
              <b>{value}</b>
              <span>{label}</span>
              <small>{sub}</small>
            </div>
          ))}
        </div>
      </div>
      {takeaways.length > 0 && (
        <div className="cs2v-ins-findings cs2v-duel-takeaways">
          {takeaways.map((t, i) => (
            <div key={i} className={`cs2v-ins-finding ${t.tone}`}>
              <span>{t.text}</span>
            </div>
          ))}
        </div>
      )}
      <div className="cs2v-ins-grid even">
        <Card title="Every shot, sorted">
          <ShotQuality shots={shots} />
          <div className="cs2v-ins-label">How fast you were moving when you shot</div>
          <div className="cs2v-duel-hist">
            {s.speedHist.map((n, i) => (
              <i key={i} className={i * 5 < DUEL_CONFIG.accurateShare * 100 ? "ok" : i * 5 < DUEL_CONFIG.accurateShare * 100 * DUEL_CONFIG.slightFactor ? "mid" : "bad"} style={{ height: `${(n / histMax) * 100}%` }} title={`${i * 5}${i < 20 ? `–${i * 5 + 5}` : "+"}% of top speed: ${n} shots`} />
            ))}
          </div>
          <div className="cs2v-duel-zones">
            <span className="ok" style={{ width: `${(7 / 21) * 100}%` }}>Stopped (accurate)</span>
            <span className="mid" style={{ width: `${(3 / 21) * 100}%` }}>Slowing</span>
            <span className="bad">Moving (inaccurate)</span>
          </div>
        </Card>
        <Card title="By weapon and opponent">
          <table className="cs2v-ins-table">
            <thead><tr><th>Weapon</th><th>Duels</th><th>Won</th><th>Grade</th><th>Stopped</th></tr></thead>
            <tbody>
              {s.byWeapon.map((w) => {
                const wg = gradeOf(w.rating);
                return (
                  <tr key={w.weapon}>
                    <td>{duelWeaponLabel(w.weapon)}</td><td>{w.duels}</td><td>{pct(w.wins, w.duels)}</td>
                    <td>{wg ? <span className={`cs2v-grade ${wg.tone}`} title={wg.label}>{wg.letter}</span> : "—"}</td><td>{pct(w.accurate, w.shots)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="cs2v-ins-label">Head to head</div>
          <table className="cs2v-ins-table">
            <thead><tr><th>Opponent</th><th>Duels</th><th>Won–lost</th><th>Your grade</th></tr></thead>
            <tbody>
              {s.vs.map((v) => {
                const vg = gradeOf(v.rating);
                return (
                  <tr key={v.opponent}>
                    <td>{replay.players[v.opponent]?.name}</td><td>{v.duels}</td>
                    <td className={v.wins * 2 < v.duels ? "bad" : ""}>{v.wins}–{v.duels - v.wins}</td>
                    <td>{vg ? <span className={`cs2v-grade ${vg.tone}`} title={vg.label}>{vg.letter}</span> : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      </div>
    </>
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
