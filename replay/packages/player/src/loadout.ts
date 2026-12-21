import type { PlayerFrame, Replay } from "@cs2v/replay-format";

export type ItemKind = "primary" | "pistol" | "taser" | "grenade" | "knife" | "c4";

export interface LoadoutItem {
  /** Weapon name as the replay stores it ("AK-47", "Flashbang"). */
  name: string;
  kind: ItemKind;
  /** The weapon in the player's hands. */
  active: boolean;
}

const PISTOLS = new Set([
  "Glock-18", "USP-S", "P2000", "Dual Berettas", "P250", "Five-SeveN", "Tec-9", "CZ75-Auto", "Desert Eagle", "R8 Revolver",
]);
/** Grenades in the order the game's own HUD lists them. */
const GRENADES = ["High Explosive Grenade", "Flashbang", "Smoke Grenade", "Molotov", "Incendiary Grenade", "Decoy Grenade"];
const ORDER: ItemKind[] = ["primary", "pistol", "taser", "grenade", "knife", "c4"];

export function itemKind(name: string): ItemKind {
  if (PISTOLS.has(name)) return "pistol";
  if (GRENADES.includes(name)) return "grenade";
  if (name === "Zeus x27") return "taser";
  if (name === "C4 Explosive") return "c4";
  if (/knife|bayonet|karambit|dagger/i.test(name)) return "knife";
  return "primary";
}

/**
 * What a player carries, main weapon first, then pistol, Zeus and grenades (a second flashbang
 * listed twice). The knife and the bomb are left out unless in hand, since the card shows the bomb
 * on its own. Null when the replay has no inventories (parsed before they were recorded).
 */
export function loadout(replay: Replay, f: PlayerFrame): LoadoutItem[] | null {
  if (!replay.inventories) return null;
  const held = replay.weapons[f.weapon] ?? "";
  let activeTaken = false;
  const items = (replay.inventories[f.inventory] ?? []).map((id) => {
    const name = replay.weapons[id] ?? "";
    const active = !activeTaken && name === held;
    if (active) activeTaken = true;
    return { name, kind: itemKind(name), active };
  });
  return items
    .filter((i) => i.name && ((i.kind !== "knife" && i.kind !== "c4") || i.active))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || grenadeRank(a) - grenadeRank(b));
}

function grenadeRank(i: LoadoutItem): number {
  return i.kind === "grenade" ? GRENADES.indexOf(i.name) : 0;
}
