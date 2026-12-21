import { TEAM_CT, type Replay } from "@cs2v/replay-format";
import type { ReplayClip } from "../clips";

interface Props {
  replay: Replay;
  clips: ReplayClip[];
  /** The tick the clip being marked starts at, if one is. */
  marking: number | null;
  onSeek: (clip: ReplayClip) => void;
  onRemove: (clip: ReplayClip) => void;
  onClear: () => void;
  onRecord: () => void;
  onHighlights: () => void;
}

const len = (ticks: number, rate: number) => {
  const s = Math.round(ticks / rate);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The clips marked on the timeline, waiting to be recorded. */
export function ClipTray({ replay, clips, marking, onSeek, onRemove, onClear, onRecord, onHighlights }: Props) {
  const rate = replay.meta.tickRate;
  const total = clips.reduce((t, c) => t + c.endTick - c.startTick, 0);
  return (
    <div className="cs2v-clip-tray" role="region" aria-label="Clips to record">
      <div className="cs2v-clip-head">
        <strong>Clips</strong>
        <span>{clips.length ? `${clips.length} · ${len(total, rate)}` : "none yet"}</span>
        {clips.length > 0 && (
          <button className="cs2v-clip-clear" onClick={onClear} title="Remove every clip">
            Clear
          </button>
        )}
      </div>
      {marking !== null && <p className="cs2v-clip-hint">Marking a clip: move to where it should end and press C again. Esc cancels.</p>}
      {clips.length > 0 && (
        <ol className="cs2v-clip-list">
          {clips.map((c) => {
            const p = replay.players[c.player];
            return (
              <li key={c.id}>
                <button className="cs2v-clip-row" onClick={() => onSeek(c)} title="Go to this clip">
                  <span className="cs2v-clip-round">R{c.round}</span>
                  <span className={`cs2v-clip-who ${c.team === TEAM_CT ? "ct" : "t"}`}>{p?.name ?? "?"}</span>
                  <span className="cs2v-clip-len">{len(c.endTick - c.startTick, rate)}</span>
                </button>
                <button className="cs2v-clip-x" onClick={() => onRemove(c)} title="Remove this clip" aria-label={`Remove round ${c.round} clip`}>
                  ×
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {clips.length > 0 && (
        <div className="cs2v-clip-actions">
          <button className="cs2v-dock-btn accent" onClick={onRecord} title="Record these clips, with recording settings for this job only">
            Record…
          </button>
          <button className="cs2v-dock-btn" onClick={onHighlights} title="Add these clips to the Highlights editor for this demo">
            Open in Highlights
          </button>
        </div>
      )}
    </div>
  );
}
