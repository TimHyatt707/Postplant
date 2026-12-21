import { FLAG_ALIVE, FLAG_DEFUSER, FLAG_HELMET, TEAM_CT, type Replay } from "@cs2v/replay-format";
import type { ViewState } from "../state";
import { Skull } from "./icons";
import { GameIcon, iconForWeaponName } from "./GameIcon";
import { roundFlashStats } from "../stats";
import { playerNumbers } from "../heatmap";
import { loadout } from "../loadout";

interface Props {
  replay: Replay;
  state: ViewState;
  team: number;
  selected: number;
  onSelect: (index: number) => void;
}

export function TeamPanel({ replay, state, team, selected, onSelect }: Props) {
  const side = team === TEAM_CT ? "ct" : "t";
  const players = state.frames.filter((f) => f.team === team).sort((a, b) => (playerNumbers(replay).get(a.index) ?? 0) - (playerNumbers(replay).get(b.index) ?? 0));
  const killsBy = new Map<number, number>();
  for (const k of state.kills) if (k.attacker >= 0 && k.attacker !== k.victim) killsBy.set(k.attacker, (killsBy.get(k.attacker) ?? 0) + 1);
  const flashes = roundFlashStats(replay, state.round, state.tick);
  const nums = playerNumbers(replay);
  const alive = players.filter((f) => f.flags & FLAG_ALIVE).length;
  const teamMoney = players.reduce((s, f) => s + f.money, 0);
  return (
    <div className={`cs2v-team ${side}`}>
      <div className="cs2v-team-meta">
        <span>
          <b>{alive}</b> alive
        </span>
        <span>${teamMoney.toLocaleString("en-US")}</span>
      </div>
      {players.map((f) => {
        const isAlive = (f.flags & FLAG_ALIVE) !== 0;
        const raw = replay.weapons[f.weapon] ?? "";
        const weapon = /knife|bayonet|karambit|dagger/i.test(raw) ? "Knife" : raw.replace(/ Grenade$/, "").replace("C4 Explosive", "C4");
        const hasBomb = state.bomb?.kind === "carried" && state.bomb.player === f.index;
        const rk = killsBy.get(f.index) ?? 0;
        const hp = isAlive ? f.health : 0;
        const fl = flashes.get(f.index);
        const blind = state.blind.get(f.index);
        const items = isAlive ? loadout(replay, f) : null;
        const flashStat = fl && (
          <span className="cs2v-flashstat" title={`Flashed ${fl.flashed} enem${fl.flashed > 1 ? "ies" : "y"} for ${fl.seconds.toFixed(1)} s this round`}>
            ⚡{fl.flashed} · {fl.seconds.toFixed(1)}s
          </span>
        );
        return (
          <button
            key={f.index}
            className={`cs2v-card${isAlive ? "" : " dead"}${blind && isAlive ? " blind" : ""}${selected === f.index ? " selected" : ""}${hp > 0 && hp <= 25 ? " low" : ""}`}
            onClick={() => onSelect(selected === f.index ? -1 : f.index)}
          >
            <span className="cs2v-card-hp">{isAlive ? hp : <Skull />}</span>
            <span className="cs2v-card-body">
              <span className="cs2v-card-top">
                <span className="cs2v-card-num">{nums.get(f.index)}</span>
                <span className="cs2v-card-name">{replay.players[f.index].name}</span>
                {rk > 0 && (
                  <span className="cs2v-card-kills" title={`${rk} kill${rk > 1 ? "s" : ""} this round`}>
                    {Array.from({ length: Math.min(rk, 5) }, (_, i) => (
                      <i key={i} />
                    ))}
                  </span>
                )}
                <span className="cs2v-card-money">${f.money.toLocaleString("en-US")}</span>
              </span>
              <span className="cs2v-card-bottom">
                {isAlive && f.armor > 0 && (
                  <span className="cs2v-ico" title={f.flags & FLAG_HELMET ? "Kevlar + helmet" : "Kevlar"}>
                    <GameIcon name={f.flags & FLAG_HELMET ? "armor_helmet" : "kevlar"} size={15} />
                  </span>
                )}
                {isAlive && f.flags & FLAG_DEFUSER ? (
                  <span className="cs2v-ico kit" title="Defuse kit">
                    <GameIcon name="defuser" size={15} />
                  </span>
                ) : null}
                {hasBomb && (
                  <span className="cs2v-ico c4" title="Carrying the bomb">
                    <GameIcon name="c4" size={15} />
                  </span>
                )}
                {!items && flashStat}
                {items ? (
                  <span className="cs2v-card-items">
                    {items.map((it, i) => {
                      const icon = iconForWeaponName(it.name);
                      return icon ? (
                        <GameIcon
                          key={i}
                          name={icon}
                          size={it.kind === "grenade" ? 14 : 15}
                          className={it.active ? "active" : undefined}
                          title={it.active ? `${it.name} (in hand)` : it.name}
                        />
                      ) : null;
                    })}
                  </span>
                ) : (
                  <span className="cs2v-card-weapon" title={raw}>
                    {isAlive && iconForWeaponName(raw) && <GameIcon name={iconForWeaponName(raw)!} size={17} />}
                    {isAlive ? weapon : ""}
                  </span>
                )}
              </span>
              {items && (
                <span className="cs2v-card-meta">
                  {flashStat}
                  <span className="cs2v-card-weapon-name">{weapon}</span>
                  <span className="cs2v-card-value" title="Equipment value: weapons, grenades, armor and kit">
                    EQ ${f.value.toLocaleString("en-US")}
                  </span>
                </span>
              )}
            </span>
            {blind && isAlive && <span className="cs2v-card-blind" style={{ opacity: Math.min(1, blind.remaining / 1.5) * 0.55 }} />}
            <span className="cs2v-card-bar">
              <i style={{ width: `${hp}%` }} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
