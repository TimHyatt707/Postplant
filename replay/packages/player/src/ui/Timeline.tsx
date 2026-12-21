import { useMemo, useRef, type ReactNode } from "react";
import { TEAM_CT, TEAM_T, roundEndLabel, type Replay } from "@cs2v/replay-format";
import { SPEEDS, type PlaybackClock } from "../clock";
import type { ViewState } from "../state";
import { fmtLive, sinceLive } from "../state";
import { Back5, Fwd5, Next, Pause, Play, Prev, RoundEndIcon } from "./icons";
import { playerRounds } from "../rounds";


interface Props {
  replay: Replay;
  clock: PlaybackClock;
  state: ViewState;
  playing: boolean;
  speed: number;
  onChange: () => void;
  /** Extra buttons shown in the control row. */
  children?: ReactNode;
  /** Stretches to highlight on the track, e.g. clips marked for recording. */
  ranges?: { startTick: number; endTick: number; team?: number; marking?: boolean }[];
  /** The selected player (index into replay.players), whose kills and deaths are marked per round; -1 for none. */
  player?: number;
}

export function Timeline({ replay, clock, state, playing, speed, onChange, children, ranges = [], player = -1 }: Props) {
  const marks = useMemo(() => (player >= 0 ? playerRounds(replay, player) : null), [replay, player]);
  const r = state.round;
  const span = Math.max(1, r.lastTick - r.startTick);
  const frac = (t: number) => Math.max(0, Math.min(1, (t - r.startTick) / span));
  const pct = (t: number) => `${frac(t) * 100}%`;
  const rate = replay.meta.tickRate;
  const track = useRef<HTMLDivElement>(null);
  const goRound = (i: number) => {
    const target = replay.rounds[Math.max(0, Math.min(replay.rounds.length - 1, i))];
    clock.seek(target.freezeEndTick - 3 * rate);
    onChange();
  };
  const seekFromPointer = (clientX: number) => {
    const el = track.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    clock.seek(r.startTick + k * span);
    onChange();
  };
  const half = (n: number) => n === 13 || (n > 24 && (n - 25) % 3 === 0);

  return (
    <div className="cs2v-dock">
      <div className="cs2v-controls">
        <div className="cs2v-transport">
          <button onClick={() => goRound(state.roundIndex - 1)} title="Previous round ( [ )">
            <Prev />
          </button>
          <button onClick={() => (clock.skip(-5), onChange())} title="Back 5 s (←)">
            <Back5 />
          </button>
          <button className="cs2v-play" onClick={() => (clock.toggle(), onChange())} title="Play / pause (space)">
            {playing ? <Pause /> : <Play />}
          </button>
          <button onClick={() => (clock.skip(5), onChange())} title="Forward 5 s (→)">
            <Fwd5 />
          </button>
          <button onClick={() => goRound(state.roundIndex + 1)} title="Next round ( ] )">
            <Next />
          </button>
        </div>
        <div className="cs2v-speeds" title="Speed (↑ ↓)">
          {SPEEDS.map((s) => (
            <button key={s} className={s === speed ? "on" : ""} onClick={() => (clock.setSpeed(s), onChange())}>
              {s}×
            </button>
          ))}
        </div>
        <span className="cs2v-time" title="Time since the round went live (freeze time ended)">
          <small>{state.tick < r.freezeEndTick ? "Freeze" : "Live"}</small>
          <b>{fmtLive(sinceLive(replay, r, state.tick))}</b>
          <span className="cs2v-time-total">/ {fmtLive(sinceLive(replay, r, r.endTick >= 0 ? r.endTick : r.lastTick))}</span>
        </span>
        {children}
        {r.winner ? (
          <span className={`cs2v-result ${r.winner === TEAM_CT ? "ct" : "t"}`}>
            <RoundEndIcon reason={r.reason} />
            {r.winner === TEAM_CT ? "CT" : "T"} win · {roundEndLabel(r.reason)}
          </span>
        ) : null}
      </div>

      <div
        className="cs2v-track"
        ref={track}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          seekFromPointer(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) seekFromPointer(e.clientX);
        }}
      >
        <div className="cs2v-track-freeze" style={{ width: pct(r.freezeEndTick) }} />
        {ranges
          .filter((x) => x.endTick > r.startTick && x.startTick < r.lastTick)
          .map((x, i) => (
            <div
              key={`range-${i}`}
              className={`cs2v-track-range${x.marking ? " marking" : x.team === TEAM_CT ? " ct" : " t"}`}
              style={{ left: pct(x.startTick), width: `${(frac(x.endTick) - frac(x.startTick)) * 100}%` }}
            />
          ))}
        <div className="cs2v-track-fill" style={{ width: pct(state.tick) }} />
        {r.events.map((e, i) =>
          e.type === "kill" ? (
            <i key={i} className={`cs2v-pip kill ${victimSide(state, e.victim)}`} style={{ left: pct(e.tick) }} title={`${replay.players[e.victim]?.name ?? ""} died`} />
          ) : e.type === "bomb" && (e.action === "plant" || e.action === "defuse" || e.action === "explode") ? (
            <i key={i} className={`cs2v-pip bomb ${e.action}`} style={{ left: pct(e.tick) }} title={`Bomb ${e.action === "plant" ? "planted" : e.action === "defuse" ? "defused" : "exploded"}`} />
          ) : null,
        )}
        {liveMarks(r.freezeEndTick, r.lastTick, rate).map((m) => (
          <span key={m.tick} className={`cs2v-tmark${m.major ? " major" : ""}`} style={{ left: pct(m.tick) }}>
            {m.major && <em>{m.label}</em>}
          </span>
        ))}
        <div className="cs2v-thumb" style={{ left: pct(state.tick) }} />
      </div>

      <div className={`cs2v-rounds${marks ? " marked" : ""}`}>
        {replay.rounds.map((rd, i) => {
          const m = marks?.[i];
          const who = player >= 0 ? replay.players[player]?.name ?? "" : "";
          const markTitle = m ? ` · ${who}: ${m.ace ? "ace" : `${m.kills} kill${m.kills === 1 ? "" : "s"}`}${m.died ? ", died" : ""}` : "";
          return (
          <button
            key={rd.number}
            className={`cs2v-round ${rd.winner === TEAM_T ? "t" : rd.winner === TEAM_CT ? "ct" : ""}${i === state.roundIndex ? " current" : ""}${half(rd.number) ? " half" : ""}`}
            onClick={() => goRound(i)}
            title={`Round ${rd.number}${rd.winner ? ` · ${rd.winner === TEAM_CT ? "CT" : "T"} win · ${roundEndLabel(rd.reason)}` : ""}${markTitle}`}
          >
            <span>{rd.number}</span>
            {rd.winner ? <RoundEndIcon reason={rd.reason} /> : null}
            {m?.ace && <i className={`cs2v-round-ace ${m.team === TEAM_CT ? "ct" : "t"}`} aria-hidden>♠</i>}
            {m && (m.kills > 0 || m.died) && (
              <i className="cs2v-round-dots" aria-hidden>
                {Array.from({ length: Math.min(m.kills, 5) }, (_, k) => (
                  <b key={k} className="kill" />
                ))}
                {m.died && <b className="death" />}
              </i>
            )}
          </button>
          );
        })}
      </div>
    </div>
  );
}

/** Grid marks every 10 s from when the round went live; labelled every 30 s ("0:00" = live). */
function liveMarks(liveTick: number, lastTick: number, rate: number) {
  const out: { tick: number; label: string; major: boolean }[] = [];
  for (let s = 0; liveTick + s * rate <= lastTick; s += 10) {
    out.push({ tick: liveTick + s * rate, label: fmtLive(s), major: s % 30 === 0 });
  }
  return out;
}

function victimSide(state: ViewState, victim: number) {
  return state.frames.find((f) => f.index === victim)?.team === TEAM_CT ? "ct" : "t";
}
