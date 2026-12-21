// Key for the utility drawn on the map, using the same game icons as the renderer.
import { GameIcon } from "./GameIcon";

const items: { label: string; icon: string; color: string }[] = [
  { label: "HE", icon: "hegrenade", color: "#ff3b30" },
  { label: "Flash", icon: "flashbang", color: "#ffffff" },
  { label: "Smoke", icon: "smokegrenade", color: "#dfe5ec" },
  { label: "Fire", icon: "molotov", color: "#ff8a1f" },
  { label: "Decoy", icon: "decoy", color: "#9aa4b5" },
  { label: "Bomb", icon: "c4", color: "#ff4040" },
];

export function Legend() {
  return (
    <div className="cs2v-legend">
      {items.map((it) => (
        <span key={it.label}>
          <i className="cs2v-legend-badge" style={{ borderColor: it.color, color: it.color }}>
            <GameIcon name={it.icon} size={11} />
          </i>
          {it.label}
        </span>
      ))}
    </div>
  );
}
