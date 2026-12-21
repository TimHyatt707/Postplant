import { useMemo, useState } from "react";
import { TEAM_CT, roundEndLabel, type Replay } from "@cs2v/replay-format";
import { economyOf, type TeamEco } from "../economy";

interface Props {
  replay: Replay;
  /** Highlights this round. */
  current?: number;
  onPick?: (roundIndex: number) => void;
  compact?: boolean;
}

const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const short = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `$${n}`);

/**
 * Mirrored per-round bars: the team that started T above the line, the other below.
 * Bar height is equipment value; colour is the side played that round; lost rounds are faded.
 */
export function EconomyChart({ replay, current, onPick, compact }: Props) {
  const eco = useMemo(() => economyOf(replay), [replay]);
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(25000, ...eco.rounds.flatMap((r) => [r.a.equip, r.b.equip]));
  const h = hover !== null ? eco.rounds[hover] : null;

  const bar = (t: TeamEco, up: boolean) => (
    <div className={`cs2v-eco-bar ${up ? "up" : "down"} ${t.side === TEAM_CT ? "ct" : "t"}${t.won ? " won" : ""}`} style={{ height: `${(t.equip / max) * 100}%` }}>
      {!compact && t.equip >= max * 0.28 && <span>{short(t.equip)}</span>}
    </div>
  );

  return (
    <div className={`cs2v-eco${compact ? " compact" : ""}`}>
      <div className="cs2v-eco-names">
        <span>{eco.nameA}</span>
        <span>{eco.nameB}</span>
      </div>
      <div className="cs2v-eco-plot" onMouseLeave={() => setHover(null)}>
        {eco.rounds.map((r) => (
          <button
            key={r.index}
            className={`cs2v-eco-col${r.index === current ? " current" : ""}${r.number === 13 ? " half" : ""}${hover === r.index ? " hover" : ""}`}
            onMouseEnter={() => setHover(r.index)}
            onFocus={() => setHover(r.index)}
            onClick={() => onPick?.(r.index)}
            aria-label={`Round ${r.number}: ${eco.nameA} ${money(r.a.equip)} ${r.a.buy}, ${eco.nameB} ${money(r.b.equip)} ${r.b.buy}`}
          >
            <div className="cs2v-eco-half top">{bar(r.a, true)}</div>
            <div className="cs2v-eco-half bottom">{bar(r.b, false)}</div>
            <i className="cs2v-eco-num">{r.number}</i>
          </button>
        ))}
        {h && (
          <div className="cs2v-eco-tip" style={{ left: `${((h.index + 0.5) / eco.rounds.length) * 100}%` }}>
            <b>Round {h.number}</b>
            <em>{roundEndLabel(h.reason)}</em>
            {([["a", eco.nameA], ["b", eco.nameB]] as const).map(([k, name]) => {
              const t = h[k];
              return (
                <div key={k} className={`row ${t.side === TEAM_CT ? "ct" : "t"}`}>
                  <span className="who">{name}{t.won ? " · won" : ""}</span>
                  <span className="buy">{t.buy}</span>
                  <span>{eco.exact ? "Equipment" : "Spent"} <strong>{money(t.equip)}</strong></span>
                  <span>Start {money(t.startMoney)} · left {money(t.bank)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="cs2v-eco-legend">
        <span><i className="t" /> T side</span>
        <span><i className="ct" /> CT side</span>
        <span><i className="lost" /> Faded = round lost</span>
        {!eco.exact && <span className="note">Showing money spent. Load the demo again for full equipment values.</span>}
      </div>
    </div>
  );
}
