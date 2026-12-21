import type { MapCalibration } from "@cs2v/replay-format";
import data from "./maps.json";

export interface MapInfo extends MapCalibration {
  name: string;
  /** Radar image URLs. `lower` exists for multi-level maps. */
  radar: string;
  radarLower?: string;
}

// Radar images © Valve Corporation, from the game files via github.com/MurkyYT/cs2-map-icons.
const radars = import.meta.glob<string>("../radars/*.png", { eager: true, query: "?url", import: "default" });

type Entry = MapCalibration & { hasLower?: boolean };
const maps = data.maps as Record<string, Entry>;

export const SUPPORTED_MAPS = Object.keys(maps);

export function getMap(name: string): MapInfo | null {
  // Workshop and versioned names, e.g. "workshop/123/de_mirage" or "de_dust2_v2".
  const key = SUPPORTED_MAPS.find((m) => name === m || name.endsWith(`/${m}`)) ?? SUPPORTED_MAPS.find((m) => name.startsWith(m));
  if (!key) return null;
  const e = maps[key];
  return {
    name: key,
    posX: e.posX,
    posY: e.posY,
    scale: e.scale,
    lowerBelowZ: e.hasLower ? e.lowerBelowZ : undefined,
    radar: radars[`../radars/${key}.png`],
    radarLower: e.hasLower ? radars[`../radars/${key}_lower.png`] : undefined,
  };
}

export function prettyMapName(name: string): string {
  const base = name.split("/").pop() ?? name;
  const n = base.replace(/^(de|cs|ar)_/, "");
  return n.charAt(0).toUpperCase() + n.slice(1);
}
