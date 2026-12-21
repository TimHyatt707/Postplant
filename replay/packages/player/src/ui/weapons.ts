import type { Replay, Round } from "@cs2v/replay-format";
/** Short labels for kill feed weapon names (the event uses the item's code name). */
const NAMES: Record<string, string> = {
  ak47: "AK-47", m4a1: "M4A4", m4a1_silencer: "M4A1-S", m4a1_silencer_off: "M4A1-S", awp: "AWP", ssg08: "SSG 08",
  deagle: "Deagle", glock: "Glock", usp_silencer: "USP-S", usp_silencer_off: "USP-S", hkp2000: "P2000", p250: "P250",
  elite: "Dualies", fiveseven: "Five-SeveN", tec9: "Tec-9", cz75a: "CZ75", revolver: "R8", galilar: "Galil", famas: "FAMAS",
  sg556: "SG 553", aug: "AUG", g3sg1: "G3SG1", scar20: "SCAR-20", mac10: "MAC-10", mp9: "MP9", mp7: "MP7", mp5sd: "MP5",
  ump45: "UMP", p90: "P90", bizon: "Bizon", nova: "Nova", xm1014: "XM1014", sawedoff: "Sawed-Off", mag7: "MAG-7",
  m249: "M249", negev: "Negev", hegrenade: "HE", inferno: "Fire", molotov: "Molotov", incgrenade: "Incendiary",
  flashbang: "Flash", smokegrenade: "Smoke", decoy: "Decoy", taser: "Zeus", world: "World", planted_c4: "Bomb",
};

export function weaponLabel(code: string): string {
  if (/knife|bayonet/.test(code)) return "Knife";
  return NAMES[code] ?? code.replace(/^weapon_/, "");
}

/**
 * CS2 damage and death events sometimes name a weapon by its shared base item, so a USP-S hit
 * shows up as "hkp2000" or an M4A1-S as "m4a1". When the event's weapon shares a slot with
 * what the attacker was actually holding, trust the held weapon instead.
 */
const SHARED_SLOTS = [["hkp2000", "usp_silencer"], ["m4a1", "m4a1_silencer"], ["deagle", "revolver"], ["p250", "cz75a", "fiveseven", "tec9"], ["mp7", "mp5sd"]];
const HELD_CODES: Record<string, string> = {
  "USP-S": "usp_silencer", P2000: "hkp2000", "M4A1-S": "m4a1_silencer", M4A4: "m4a1", "R8 Revolver": "revolver",
  "Desert Eagle": "deagle", P250: "p250", "CZ75-Auto": "cz75a", "Five-SeveN": "fiveseven", "Tec-9": "tec9", MP7: "mp7", "MP5-SD": "mp5sd",
};

export function eventWeapon(replay: Replay, round: Round, player: number, tick: number, code: string): string {
  const base = code.replace(/^weapon_/, "").replace(/_off$/, "");
  const slot = SHARED_SLOTS.find((g) => g.includes(base));
  if (!slot || player < 0) return code;
  const t = round.tracks;
  const P = replay.players.length;
  const s = Math.max(0, Math.min(t.sampleCount - 1, Math.floor((tick - t.firstTick) / replay.meta.sampleStride)));
  const held = HELD_CODES[replay.weapons[t.weapon[s * P + player]] ?? ""];
  return held && slot.includes(held) ? held : code;
}
