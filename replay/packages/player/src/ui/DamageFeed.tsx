import { FLAG_ALIVE, TEAM_CT, type HurtEvent, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";
import { eventWeapon } from "./weapons";
import { WeaponIcon } from "./KillFeed";

const SHOW_SECONDS = 4;
const MAX_ROWS = 7;

const HIT: Record<string, string> = {
  head: "head",
  neck: "neck",
  chest: "chest",
  stomach: "stomach",
  left_arm: "arm",
  right_arm: "arm",
  left_leg: "leg",
  right_leg: "leg",
};

/** Recent damage: who hit whom, with what, real damage dealt (capped at the HP they had) and HP left. */
export function DamageFeed({ replay, state }: { replay: Replay; state: ViewState }) {
  const rate = replay.meta.tickRate;
  const teamOf = new Map(state.frames.map((f) => [f.index, f.team]));
  const cls = (i: number) => (teamOf.get(i) === TEAM_CT ? "ct" : "t");
  const name = (i: number) => replay.players[i]?.name ?? "";

  // Walk the round once to know each victim's HP before every hit.
  const hp = new Map<number, number>();
  const rows: { e: HurtEvent; dealt: number }[] = [];
  for (const e of state.round.events) {
    if (e.tick > state.tick) break;
    if (e.type !== "hurt") continue;
    const before = hp.get(e.victim) ?? 100;
    hp.set(e.victim, e.healthAfter);
    if (state.tick - e.tick < SHOW_SECONDS * rate) rows.push({ e, dealt: Math.max(0, Math.min(e.damage, before - e.healthAfter)) });
  }
  const shown = rows.slice(-MAX_ROWS);
  if (!shown.length) return null;
  const alive = new Map(state.frames.map((f) => [f.index, (f.flags & FLAG_ALIVE) !== 0]));

  return (
    <div className="cs2v-dmgfeed">
      {shown.map(({ e, dealt }, i) => {
        const self = e.attacker === e.victim;
        const world = e.attacker < 0;
        const lethal = e.healthAfter <= 0;
        const age = (state.tick - e.tick) / rate;
        return (
          <div key={`${e.tick}-${e.victim}-${i}`} className={`cs2v-dmg${lethal ? " lethal" : ""}`} style={{ opacity: age > SHOW_SECONDS - 1 ? SHOW_SECONDS - age : 1 }}>
            {world ? <span className="cs2v-dmg-src">{e.weapon === "world" ? "World" : "Fall"}</span> : self ? <span className="cs2v-dmg-src">Self</span> : <span className={cls(e.attacker)}>{name(e.attacker)}</span>}
            <span className="cs2v-dmg-w">
              <WeaponIcon code={eventWeapon(replay, state.round, e.attacker, e.tick, e.weapon)} size={15} />
              {e.hitgroup && HIT[e.hitgroup] ? ` · ${HIT[e.hitgroup]}` : ""}
            </span>
            <span className={cls(e.victim)}>{name(e.victim)}</span>
            <b className={e.hitgroup === "head" ? "hs" : ""}>−{dealt}</b>
            <span className="cs2v-dmg-hp">{lethal ? "dead" : alive.get(e.victim) === false ? "" : `${e.healthAfter} hp`}</span>
          </div>
        );
      })}
    </div>
  );
}
