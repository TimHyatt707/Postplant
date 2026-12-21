import { useState } from "react";
import { GRADE_SCALE, SHOT_CLASS_LABEL, gradeOf, shotQuadrants, type DuelShot, type DuelSide } from "../duels";

/** Letter grade for a side's movement discipline, with its meaning on hover. */
export function GradeBadge({ side, big }: { side: DuelSide; big?: boolean }) {
  const g = gradeOf(side.rating);
  if (!side.shots.length) return <span className="cs2v-grade none" title="No graded shots">–</span>;
  if (!g) {
    // A single shot: no grade, just whether it was stopped.
    const s = side.shots[0];
    return (
      <span className={`cs2v-grade ${s.accurate ? "good" : "bad"}${big ? " big" : ""}`} title={`One shot: ${SHOT_CLASS_LABEL[s.cls].toLowerCase()}`}>
        {s.accurate ? "✓" : "✗"}
      </span>
    );
  }
  return (
    <span className={`cs2v-grade ${g.tone}${big ? " big" : ""}`} title={`Grade ${g.letter} (${side.rating}/100): ${g.label}`}>
      {g.letter}
    </span>
  );
}

function shotTitle(s: DuelShot) {
  const what = s.hit ? (s.head ? `hit the head for ${s.damage}` : `hit for ${s.damage}`) : "missed";
  const how = s.accurate ? "stopped" : `moving at ${Math.round(s.speed)} u/s (accurate under ${Math.round(s.threshold)})`;
  return `Bullet ${s.bullet}: ${SHOT_CLASS_LABEL[s.cls]}, ${how}, ${what}${s.hit && !s.accurate ? " (inaccurate hit)" : ""}`;
}

/** One pill per shot in order: colour = stopped or moving, filled = hit, outline = miss. */
export function ShotPills({ shots }: { shots: DuelShot[] }) {
  if (!shots.length) return null;
  return (
    <span className="cs2v-pills">
      {shots.map((s, i) => (
        <i
          key={i}
          className={`${s.accurate ? "ok" : s.cls === "slight" ? "mid" : "bad"}${s.hit ? " hit" : ""}${s.head ? " head" : ""}`}
          title={shotTitle(s)}
        />
      ))}
    </span>
  );
}

/** Shots split four ways: stopped or moving, hit or miss. */
export function ShotQuality({ shots }: { shots: DuelShot[] }) {
  const q = shotQuadrants(shots);
  const total = shots.length || 1;
  const parts: [string, number, string, string][] = [
    ["Stopped, hit", q.accurateHit, "ok hit", "Good shots: stopped and landed"],
    ["Stopped, missed", q.accurateMiss, "ok", "Right technique, aim was off"],
    ["Moving, hit", q.inaccurateHit, "bad hit", "Inaccurate hits: landed despite moving (luck)"],
    ["Moving, missed", q.inaccurateMiss, "bad", "Moving shots that missed"],
  ];
  return (
    <div className="cs2v-quality">
      <div className="cs2v-quality-bar">
        {parts.map(([label, n, cls]) => (n ? <i key={label} className={cls} style={{ width: `${(n / total) * 100}%` }} title={`${label}: ${n}`} /> : null))}
      </div>
      <div className="cs2v-quality-keys">
        {parts.map(([label, n, cls, help]) => (
          <div key={label} title={help}>
            <span className={`cs2v-pills`}><i className={cls} /></span>
            <b>{n}</b>
            <span>{label}</span>
            <small>{Math.round((n / total) * 100)}%</small>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Short guide to the grades, colours and terms. */
export function HowToRead() {
  const [open, setOpen] = useState(false);
  return (
    <div className={`cs2v-howto${open ? " open" : ""}`}>
      <button onClick={() => setOpen((v) => !v)}>
        {open ? "▾" : "▸"} How accuracy is graded
      </button>
      {open && (
        <div className="cs2v-howto-body">
          <div>
            <h4>Stopped or moving</h4>
            <p>
              In CS2 a rifle is only accurate when you're nearly still: under about a third of the gun's top speed (73 u/s with an AK). Every shot is
              checked against that line.
            </p>
            <div className="cs2v-howto-keys">
              <span><span className="cs2v-pills"><i className="ok hit" /></span> Stopped</span>
              <span><span className="cs2v-pills"><i className="mid hit" /></span> Slightly moving</span>
              <span><span className="cs2v-pills"><i className="bad hit" /></span> Moving or jumping</span>
              <span><span className="cs2v-pills"><i className="ok" /></span> Outline = missed</span>
              <span><span className="cs2v-pills"><i className="ok hit head" /></span> Ring = headshot</span>
            </div>
          </div>
          <div>
            <h4>Grades</h4>
            <ul>
              {GRADE_SCALE.map((g) => (
                <li key={g.letter}>
                  <span className={`cs2v-grade ${g.letter <= "B" ? "good" : g.letter === "C" ? "ok" : "bad"}`}>{g.letter}</span> {g.label} <small>({g.range})</small>
                </li>
              ))}
            </ul>
            <p>The first three bullets of each burst count double, because they decide most fights.</p>
          </div>
          <div>
            <h4>Terms</h4>
            <p><b>Counter-strafed:</b> was moving, tapped the opposite key to stop, then shot. The right way to take a peek.</p>
            <p><b>Jump spray:</b> two or more shots in one burst fired while in the air. Almost never accurate.</p>
            <p><b>Inaccurate hit:</b> a bullet that landed while moving. It counts as damage, but it's luck, not aim.</p>
            <p><b>Saw first:</b> who had the other spotted first (the game's line-of-sight flag). Approximate.</p>
            <p>
              <b>Reaction time:</b> from first having the enemy spotted to the first shot at them. Only counted when the shot came 100 ms to 1.5 s
              later. Faster means pre-aimed or pre-fired; slower, or already in sight before the fight, means holding rather than reacting.
              The median needs at least 3 clean sightings.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
