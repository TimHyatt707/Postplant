import { describe, expect, it } from "vitest";
import type { PlayerFrame, Replay } from "@cs2v/replay-format";
import { itemKind, loadout } from "./loadout";

const weapons = ["", "Karambit", "Glock-18", "C4 Explosive", "AK-47", "Flashbang", "Smoke Grenade", "Zeus x27", "High Explosive Grenade"];
const frame = (inventory: number, weapon: number) => ({ inventory, weapon }) as PlayerFrame;

describe("loadout", () => {
  const replay = { weapons, inventories: [[], [1, 2, 3, 4, 5, 5, 6, 7, 8]] } as unknown as Replay;

  it("lists main weapon, pistol, Zeus, then grenades in HUD order; knife and bomb only in hand", () => {
    const items = loadout(replay, frame(1, 4))!;
    expect(items.map((i) => i.name)).toEqual(["AK-47", "Glock-18", "Zeus x27", "High Explosive Grenade", "Flashbang", "Flashbang", "Smoke Grenade"]);
    expect(items.filter((i) => i.active).map((i) => i.name)).toEqual(["AK-47"]);
  });

  it("shows the knife or the bomb when in hand, and marks only one of two flashbangs", () => {
    expect(loadout(replay, frame(1, 1))!.some((i) => i.name === "Karambit" && i.active)).toBe(true);
    expect(loadout(replay, frame(1, 3))!.some((i) => i.kind === "c4" && i.active)).toBe(true);
    expect(loadout(replay, frame(1, 5))!.filter((i) => i.active)).toHaveLength(1);
  });

  it("is null for replays parsed before inventories", () => {
    expect(loadout({ weapons } as unknown as Replay, frame(0, 4))).toBeNull();
  });

  it("sorts items by kind", () => {
    expect(["USP-S", "Molotov", "Zeus x27", "knife_t", "M4A1-S", "C4 Explosive"].map(itemKind)).toEqual([
      "pistol", "grenade", "taser", "knife", "primary", "c4",
    ]);
  });
});
