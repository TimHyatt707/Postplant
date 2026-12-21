import { TEAM_CT, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";
import { eventWeapon, weaponLabel } from "./weapons";
import { GameIcon, iconForWeaponCode } from "./GameIcon";
import { fmtLive, sinceLive } from "../state";

const SHOW_SECONDS = 7;

export function KillFeed({ replay, state }: { replay: Replay; state: ViewState }) {
  const rate = replay.meta.tickRate;
  const teamOf = new Map(state.frames.map((f) => [f.index, f.team]));
  const recent = state.kills.filter((k) => state.tick - k.tick < SHOW_SECONDS * rate).slice(-6);
  const name = (i: number) => (i >= 0 ? replay.players[i].name : "");
  const cls = (i: number) => (teamOf.get(i) === TEAM_CT ? "ct" : "t");
  return (
    <div className="cs2v-killfeed">
      {recent.map((k, i) => {
        const fresh = state.tick - k.tick < rate * 0.6;
        return (
          <div key={`${k.tick}-${k.victim}-${i}`} className={`cs2v-kill${fresh ? " fresh" : ""}${k.headshot ? " hs" : ""}`}>
            <span className="cs2v-kt" title="Time since the round went live">{fmtLive(sinceLive(replay, state.round, k.tick))}</span>
            {k.attacker >= 0 && k.attacker !== k.victim && <span className={cls(k.attacker)}>{name(k.attacker)}</span>}
            {k.assister >= 0 && (
              <span className={`${cls(k.assister)} cs2v-assist`}>
                + {k.flashAssist ? "⚡" : ""}
                {name(k.assister)}
              </span>
            )}
            <span className="cs2v-kw">
              {k.attackerBlind && <GameIcon name="dn_blind_kill" size={16} title="Attacker was blind" />}
              <WeaponIcon code={eventWeapon(replay, state.round, k.attacker, k.tick, k.weapon)} />
              {k.noscope && <GameIcon name="dn_noscope" size={16} title="No-scope" />}
              {k.throughSmoke && <GameIcon name="dn_smoke_kill" size={16} title="Through smoke" />}
              {k.wallbang && <GameIcon name="dn_penetrate" size={16} title="Wallbang" />}
              {k.headshot && <GameIcon name="dn_icon_headshot" size={16} className="cs2v-hs" title="Headshot" />}
            </span>
            <span className={cls(k.victim)}>{name(k.victim)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The game's icon for a weapon, falling back to its name. */
export function WeaponIcon({ code, size = 18 }: { code: string; size?: number }) {
  const icon = iconForWeaponCode(code);
  return icon ? <GameIcon name={icon} size={size} title={weaponLabel(code)} className="wep" /> : <span>{weaponLabel(code)}</span>;
}
