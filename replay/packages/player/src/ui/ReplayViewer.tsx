import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { TEAM_CT, TEAM_T, type Replay } from "@cs2v/replay-format";
import { getMap, prettyMapName } from "@cs2v/map-data";
import { PlaybackClock, SPEEDS } from "../clock";
import { MapRenderer } from "../renderer";
import { fmtLive, roundClock, sinceLive, viewStateAt } from "../state";
import { useClockTick } from "./useClock";
import { TeamPanel } from "./TeamPanel";
import { KillFeed } from "./KillFeed";
import { DamageFeed } from "./DamageFeed";
import { Legend } from "./Legend";
import { Insights } from "./Insights";
import { Duels } from "./Duels";
import { DuelStrip } from "./DuelStrip";
import { analyzeDuels, type Duel } from "../duels";
import { EconomyChart } from "./EconomyChart";
import { Timeline } from "./Timeline";
import { Scoreboard } from "./Scoreboard";
import { HeatmapFilters, HeatmapRounds } from "./HeatmapPanel";
import { defaultHeatFilter, heatPoints, type HeatFilter } from "../heatmap";
import { ArrowLeft, Insight, Keyboard, Stats } from "./icons";
import { ClipTray } from "./ClipTray";
import { clipAround, clipBetween, type ReplayClip } from "../clips";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource-variable/inter";
import "./viewer.css";


export interface ReplayViewerProps {
  replay: Replay;
  /** Shown in the header, e.g. the demo's file name. */
  title?: string;
  onClose?: () => void;
  /** Extra controls for the dock, e.g. the website's "save replay" button. */
  actions?: ReactNode;
  initialTick?: number;
  initialSteamId?: string;
  onClipMoment?: (tick: number, steamid: string) => void;
  /**
   * Turns on clipping on the timeline: C marks where a clip starts and ends for the selected player.
   * Called with the marked clips when the user records them or takes them to the highlights editor.
   */
  onClips?: (clips: ReplayClip[], action: "record" | "highlights") => void;
  /** Seconds before and after the moment for "Clip this moment" (default 4 and 2). */
  clipPadding?: { before: number; after: number };
  /** Shows "Open in CS2": plays the demo in the game from here, following the selected player. Rejects with a readable error. */
  onOpenInGame?: (tick: number, steamid?: string) => Promise<void>;
}

export function ReplayViewer({ replay, title, onClose, actions, initialTick, initialSteamId, onClipMoment, onClips, clipPadding, onOpenInGame }: ReplayViewerProps) {
  const map = useMemo(() => getMap(replay.meta.map), [replay]);
  const clock = useMemo(() => {
    const first = replay.rounds[0];
    const last = replay.rounds[replay.rounds.length - 1];
    const c = new PlaybackClock(first?.startTick ?? 0, last?.lastTick ?? 0, replay.meta.tickRate);
    if (first) c.seek(initialTick ?? first.freezeEndTick - 3 * replay.meta.tickRate);
    return c;
  }, [replay, initialTick]);
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<MapRenderer | null>(null);
  const [selected, setSelected] = useState(() => replay.players.findIndex((player) => player.steamid === initialSteamId));
  const [board, setBoard] = useState(false);
  const [heatOn, setHeatOn] = useState(false);
  const [insOn, setInsOn] = useState(false);
  const [ecoOn, setEcoOn] = useState(false);
  const [duelsOn, setDuelsOn] = useState(false);
  const [duel, setDuel] = useState<Duel | null>(null);
  const duelReport = useMemo(() => analyzeDuels(replay), [replay]);
  const [heatFilter, setHeatFilter] = useState<HeatFilter>(defaultHeatFilter);
  const points = useMemo(() => (heatOn ? heatPoints(replay, heatFilter) : []), [heatOn, heatFilter, replay]);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const tick = useClockTick(clock);
  const [clips, setClips] = useState<ReplayClip[]>([]);
  /** Where the clip being marked starts. */
  const [markIn, setMarkIn] = useState<number | null>(null);
  const nextClip = useRef(1);
  const [clipNote, setClipNote] = useState("");

  const [opening, setOpening] = useState(false);
  const [gameError, setGameError] = useState("");
  const openInGame = async () => {
    if (!onOpenInGame) return;
    clock.pause();
    refresh();
    setGameError("");
    setOpening(true);
    try {
      await onOpenInGame(Math.round(clock.tick), replay.players[selected]?.steamid);
    } catch (e) {
      setGameError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpening(false);
    }
  };

  /** C: start a clip here, or end the one being marked here. */
  const markClip = () => {
    if (!onClips) return;
    if (selected < 0) {
      setClipNote("Select a player first: clips are recorded from their point of view.");
      return;
    }
    const now = Math.round(clock.tick);
    if (markIn === null) {
      if (!clipBetween(replay, now, now)) {
        setClipNote("Clips can only be marked during a round.");
        return;
      }
      setClipNote("");
      setMarkIn(now);
      return;
    }
    const range = clipBetween(replay, markIn, now);
    setMarkIn(null);
    if (range) addClip(range);
  };

  /** "Clip this moment": a padded clip around now, straight to the tray. */
  const clipMoment = () => {
    if (selected < 0) return;
    const range = clipAround(replay, Math.round(clock.tick), clipPadding?.before ?? 4, clipPadding?.after ?? 2);
    if (!range) {
      setClipNote("Clips can only be made during a round.");
      return;
    }
    setClipNote("");
    addClip(range);
  };

  const addClip = (range: { round: number; startTick: number; endTick: number }) => {
    const team = viewStateAt(replay, range.startTick).frames.find((f) => f.index === selected)?.team ?? 0;
    const steamid = replay.players[selected].steamid;
    setClips((list) =>
      // The same stretch for the same player twice would record the same clip twice.
      list.some((c) => c.steamid === steamid && c.startTick === range.startTick && c.endTick === range.endTick)
        ? list
        : [...list, { id: nextClip.current++, steamid, player: selected, team, ...range }].sort(
        (a, b) => a.startTick - b.startTick,
      ),
    );
  };
  const keys = useRef({ markClip, cancelMark: () => setMarkIn(null) });
  keys.current = { markClip, cancelMark: () => setMarkIn(null) };

  useEffect(() => {
    if (!hostRef.current || !map) return;
    const renderer = new MapRenderer(hostRef.current, { left: 300, right: 300, top: 96, bottom: 150 });
    rendererRef.current = renderer;
    renderer.setMap(map, replay);
    clock.start();
    const unsub = clock.subscribe((t) => {
      if (replay.rounds.length) renderer.render(replay, viewStateAt(replay, t));
    });
    return () => {
      unsub();
      clock.stop();
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [clock, map, replay]);

  useEffect(() => {
    if (rendererRef.current) rendererRef.current.selected = selected;
  }, [selected]);

  useEffect(() => {
    rendererRef.current?.showDuel(duel);
  }, [duel]);

  /** Speed for watching duels: starts slow, then whatever was last used during a duel. */
  const duelSpeed = useRef(0.1);
  /** Speed before the first duel, restored when the duel strip is closed. */
  const speedBeforeDuel = useRef<number | null>(null);

  const watchDuel = (d: Duel) => {
    if (duel) duelSpeed.current = clock.speed;
    else speedBeforeDuel.current = clock.speed;
    setDuelsOn(false);
    setDuel(d);
    // Duels start at first sight or the first aimed shot, so half a second of lead-in is plenty.
    clock.seek(d.startTick - replay.meta.tickRate / 2);
    clock.setSpeed(duelSpeed.current);
    clock.play();
    refresh();
  };

  const closeDuel = () => {
    duelSpeed.current = clock.speed;
    if (speedBeforeDuel.current !== null) clock.setSpeed(speedBeforeDuel.current);
    speedBeforeDuel.current = null;
    setDuel(null);
    refresh();
  };

  useEffect(() => {
    if (heatOn) clock.pause();
    rendererRef.current?.setHeatmap(heatOn ? { points, kind: heatFilter.kind, lines: heatFilter.lines } : null);
  }, [heatOn, points, heatFilter.kind, heatFilter.lines, clock]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement ||
          (e.target instanceof HTMLButtonElement && e.key === " ")) return;
      const s = viewStateAt(replay, clock.tick);
      const rate = replay.meta.tickRate;
      const goRound = (i: number) => {
        const r = replay.rounds[Math.max(0, Math.min(replay.rounds.length - 1, i))];
        clock.seek(r.freezeEndTick - 3 * rate);
      };
      switch (e.key) {
        case "h":
        case "H":
          setHeatOn((v) => !v);
          break;
        case "Tab":
          setBoard(true);
          break;
        case "i":
        case "I":
          clock.pause();
          setInsOn((v) => !v);
          break;
        case "e":
        case "E":
          setEcoOn((v) => !v);
          break;
        case "d":
        case "D":
          clock.pause();
          setDuelsOn((v) => !v);
          break;
        case "c":
        case "C":
          keys.current.markClip();
          break;
        case "Escape":
          keys.current.cancelMark();
          setDuelsOn(false);
          setEcoOn(false);
          setInsOn(false);
          setBoard(false);
          break;
        case " ":
          clock.toggle();
          break;
        case "ArrowLeft":
          clock.skip(e.shiftKey ? -1 : -5);
          break;
        case "ArrowRight":
          clock.skip(e.shiftKey ? 1 : 5);
          break;
        case "ArrowUp":
          clock.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(clock.speed) + 1)]);
          break;
        case "ArrowDown":
          clock.setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(clock.speed) - 1)]);
          break;
        case ",":
          clock.pause();
          clock.seek(Math.round(clock.tick) - replay.meta.sampleStride);
          break;
        case ".":
          clock.pause();
          clock.seek(Math.round(clock.tick) + replay.meta.sampleStride);
          break;
        case "[":
          goRound(s.roundIndex - 1);
          break;
        case "]":
          goRound(s.roundIndex + 1);
          break;
        default:
          return;
      }
      e.preventDefault();
      refresh();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Tab") setBoard(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [clock, replay]);

  if (!replay.rounds.length) {
    return <div className="cs2v-error">This demo has no complete rounds to show.</div>;
  }
  const state = viewStateAt(replay, tick);
  const rc = roundClock(replay, state);
  const live = sinceLive(replay, state.round, state.tick);
  const r = state.round;

  return (
    <div className="cs2v-viewer">
      <div className="cs2v-stage">
        {map ? <div className="cs2v-canvas" ref={hostRef} /> : <div className="cs2v-error">No radar for {replay.meta.map} yet.</div>}
        <div className="cs2v-vignette" />
      </div>

      <div className="cs2v-brand">
        {onClose && (
          <button className="cs2v-back" onClick={onClose} title="Open another demo">
            <ArrowLeft />
          </button>
        )}
        <div>
          <div className="cs2v-map">{prettyMapName(replay.meta.map)}</div>
          {title && <div className="cs2v-file">{title}</div>}
        </div>
      </div>

      <div className="cs2v-scorebug">
        <div className="cs2v-sb-team t">
          <span className="cs2v-sb-name">{r.clanT || "Terrorists"}</span>
          <span className="cs2v-sb-side">T</span>
        </div>
        <div className="cs2v-sb-score t">{scoreNow(state, TEAM_T)}</div>
        <div className={`cs2v-sb-clock${rc.urgent ? " urgent" : ""}`}>
          <b>{rc.text || "—"}</b>
          <small>{rc.label || `Round ${r.number}`}</small>
        </div>
        <div className="cs2v-sb-live" title="Time since the round went live (freeze time ended)">
          {live >= 0 ? (
            <>
              <i className="cs2v-live-dot" /> Live <b>{fmtLive(live)}</b>
            </>
          ) : (
            <>
              Goes live in <b>{fmtLive(-live).replace("−", "")}</b>
            </>
          )}
        </div>
        <div className="cs2v-sb-score ct">{scoreNow(state, TEAM_CT)}</div>
        <div className="cs2v-sb-team ct">
          <span className="cs2v-sb-side">CT</span>
          <span className="cs2v-sb-name">{r.clanCT || "Counter-Terrorists"}</span>
        </div>
        <div className="cs2v-sb-round">Round {r.number} of {replay.rounds[replay.rounds.length - 1].number}</div>
      </div>

      <div className="cs2v-help" tabIndex={0}>
        <Keyboard />
        <div className="cs2v-help-pop">
          <div><kbd>Space</kbd> play / pause</div>
          <div><kbd>←</kbd><kbd>→</kbd> 5 s, with <kbd>Shift</kbd> 1 s</div>
          <div><kbd>↑</kbd><kbd>↓</kbd> speed</div>
          <div><kbd>,</kbd><kbd>.</kbd> step</div>
          <div><kbd>[</kbd><kbd>]</kbd> previous / next round</div>
          {onClips && <div><kbd>C</kbd> start / end a clip for the selected player</div>}
          <div><kbd>I</kbd> match insights</div>
          <div><kbd>E</kbd> economy</div>
          <div><kbd>D</kbd> duels</div>
          <div><kbd>Tab</kbd> player stats · <kbd>H</kbd> heatmap</div>
          <div>Scroll to zoom, drag to pan, double-click to reset</div>
        </div>
      </div>

      {heatOn ? (
        <>
          <aside className="cs2v-side left cs2v-heat-side">
            <HeatmapFilters replay={replay} filter={heatFilter} points={points} onChange={setHeatFilter} />
          </aside>
          <button className="cs2v-heat-exit" onClick={() => setHeatOn(false)}>
            ← Back to replay
          </button>
          <HeatmapRounds replay={replay} filter={heatFilter} onChange={setHeatFilter} />
        </>
      ) : (
        <>
          <aside className="cs2v-side left">
            <TeamPanel replay={replay} state={state} team={TEAM_T} selected={selected} onSelect={setSelected} />
          </aside>
          <aside className="cs2v-side right">
            <TeamPanel replay={replay} state={state} team={TEAM_CT} selected={selected} onSelect={setSelected} />
          </aside>
          <button className={`cs2v-stats-btn${board ? " on" : ""}`} onClick={() => setBoard((b) => !b)} title="Player stats (hold Tab)">
            <Stats /> Player stats
          </button>
          <KillFeed replay={replay} state={state} />
          <DamageFeed replay={replay} state={state} />
          <Legend />
          {ecoOn && (
            <div className="cs2v-eco-pop">
              <EconomyChart
                replay={replay}
                current={state.roundIndex}
                compact
                onPick={(i) => {
                  clock.seek(replay.rounds[i].freezeEndTick - 3 * replay.meta.tickRate);
                  refresh();
                }}
              />
            </div>
          )}
          {duel && (
            <DuelStrip
              replay={replay}
              duel={duel}
              tick={tick}
              onSeek={(t) => (clock.seek(t), refresh())}
              onPrev={duel.id > 0 ? () => watchDuel(duelReport.duels[duel.id - 1]) : undefined}
              onNext={duel.id + 1 < duelReport.duels.length ? () => watchDuel(duelReport.duels[duel.id + 1]) : undefined}
              onClose={closeDuel}
            />
          )}
          {onClips && (clips.length > 0 || markIn !== null) && (
            <ClipTray
              replay={replay}
              clips={clips}
              marking={markIn}
              onSeek={(c) => {
                clock.seek(c.startTick);
                setSelected(c.player);
                refresh();
              }}
              onRemove={(c) => setClips((list) => list.filter((x) => x.id !== c.id))}
              onClear={() => setClips([])}
              onRecord={() => (clock.pause(), refresh(), onClips(clips, "record"))}
              onHighlights={() => (clock.pause(), refresh(), onClips(clips, "highlights"))}
            />
          )}
          <Timeline
            replay={replay}
            clock={clock}
            state={state}
            playing={clock.playing}
            speed={clock.speed}
            onChange={refresh}
            player={selected}
            ranges={[
              ...clips.map((c) => ({ startTick: c.startTick, endTick: c.endTick, team: c.team })),
              ...(markIn !== null ? [{ startTick: Math.min(markIn, tick), endTick: Math.max(markIn, tick), marking: true }] : []),
            ]}
          >
            <button className={`cs2v-dock-btn primary${board ? " on" : ""}`} onClick={() => setBoard((b) => !b)} title="Player stats (hold Tab)">
              <Stats /> Player stats <kbd>Tab</kbd>
            </button>
            <button className="cs2v-dock-btn accent" onClick={() => (clock.pause(), setInsOn(true))} title="Match insights (I)">
              <Insight /> Insights <kbd>I</kbd>
            </button>
            <button className={`cs2v-dock-btn${duelsOn || duel ? " on" : ""}`} onClick={() => (clock.pause(), setDuelsOn(true))} title="Every rifle duel, with shot accuracy (D)">
              Duels <kbd>D</kbd>
            </button>
            <button className={`cs2v-dock-btn${ecoOn ? " on" : ""}`} onClick={() => setEcoOn((v) => !v)} title="Economy per round (E)">
              Economy
            </button>
            <button className="cs2v-dock-btn" onClick={() => setHeatOn(true)} title="Kill and death heatmaps (H)">
              Heatmap
            </button>
            {onClips && (
              <button
                className={`cs2v-dock-btn accent${markIn !== null ? " on" : ""}`}
                onClick={markClip}
                title={selected < 0 ? "Select a player to clip from their point of view" : "Mark where a clip starts, then where it ends (C)"}
              >
                {markIn === null ? "Start clip" : "End clip"} <kbd>C</kbd>
              </button>
            )}
            {onClips && clipNote && <span className="cs2v-clip-note" role="status">{clipNote}</span>}
            {(onClips || onClipMoment) && (
              <button
                className="cs2v-dock-btn accent"
                disabled={selected < 0}
                title={onClips ? "Add a clip around this moment to the clip tray" : undefined}
                onClick={() => {
                  if (onClips) return clipMoment();
                  clock.pause();
                  refresh();
                  onClipMoment?.(Math.round(clock.tick), replay.players[selected].steamid);
                }}
              >
                {selected < 0 ? "Select a player to clip" : "Clip this moment"}
              </button>
            )}
            {onOpenInGame && (
              <button
                className="cs2v-dock-btn"
                disabled={opening}
                onClick={() => void openInGame()}
                title={`Play this moment in the game${selected >= 0 ? ` from ${replay.players[selected].name}'s view` : ""}. CS2 closes when you leave the demo.`}
              >
                {opening ? "Opening CS2…" : "Open in CS2"}
              </button>
            )}
            {gameError && <span className="cs2v-clip-note" role="alert">{gameError}</span>}
            {actions}
          </Timeline>
        </>
      )}
      {insOn && <Insights replay={replay} initial={selected >= 0 ? { kind: "player", player: selected } : undefined} onClose={() => setInsOn(false)} />}
      {duelsOn && (
        <Duels replay={replay} report={duelReport} initialPlayer={selected} onWatch={watchDuel} onClose={() => setDuelsOn(false)} />
      )}
      {board && <Scoreboard replay={replay} state={state} scoreT={scoreNow(state, TEAM_T)} scoreCT={scoreNow(state, TEAM_CT)} onClose={() => setBoard(false)} />}
      <div className="cs2v-credit">Radar © Valve</div>
    </div>
  );
}

/** Score shown for the team on `side`: before the round, then updated once it ends. */
function scoreNow(state: ReturnType<typeof viewStateAt>, side: number): number {
  const r = state.round;
  const after = side === TEAM_T ? r.scoreT : r.scoreCT;
  const ended = r.endTick >= 0 && state.tick >= r.endTick;
  return ended || r.winner !== side ? after : after - 1;
}
