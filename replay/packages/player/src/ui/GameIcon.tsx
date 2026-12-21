// CS2's own weapon, equipment and kill-feed icons (© Valve, see icons/NOTICE.md), drawn as
// CSS masks so they take the text colour around them.
import ratios from "../../icons/icons.json";

const urls = import.meta.glob<string>("../../icons/*.svg", { eager: true, query: "?url", import: "default" });
const R = ratios as Record<string, number>;

export function hasIcon(name: string) {
  return !!urls[`../../icons/${name}.svg`];
}

interface Props {
  name: string;
  /** Height in px; width follows the icon's own shape. */
  size?: number;
  className?: string;
  title?: string;
}

export function GameIcon({ name, size = 16, className, title }: Props) {
  const url = urls[`../../icons/${name}.svg`];
  if (!url) return null;
  const w = size * (R[name] ?? 1);
  return (
    <i
      className={`cs2v-gi${className ? ` ${className}` : ""}`}
      title={title}
      aria-hidden={title ? undefined : true}
      style={{ width: w, height: size, WebkitMaskImage: `url(${JSON.stringify(url)})`, maskImage: `url(${JSON.stringify(url)})` }}
    />
  );
}

/** Weapon names as the player tracks store them ("AK-47") → icon file. */
const BY_NAME: Record<string, string> = {
  "Glock-18": "glock", "USP-S": "usp_silencer", P2000: "hkp2000", "Dual Berettas": "elite", P250: "p250",
  "Five-SeveN": "fiveseven", "Tec-9": "tec9", "CZ75-Auto": "cz75a", "Desert Eagle": "deagle", "R8 Revolver": "revolver",
  Nova: "nova", XM1014: "xm1014", "Sawed-Off": "sawedoff", "MAG-7": "mag7", M249: "m249", Negev: "negev",
  "MAC-10": "mac10", MP9: "mp9", MP7: "mp7", "MP5-SD": "mp5sd", "UMP-45": "ump45", P90: "p90", "PP-Bizon": "bizon",
  "Galil AR": "galilar", FAMAS: "famas", "AK-47": "ak47", M4A4: "m4a1", "M4A1-S": "m4a1_silencer", "SSG 08": "ssg08",
  "SG 553": "sg556", AUG: "aug", AWP: "awp", G3SG1: "g3sg1", "SCAR-20": "scar20",
  "High Explosive Grenade": "hegrenade", Flashbang: "flashbang", "Smoke Grenade": "smokegrenade", Molotov: "molotov",
  "Incendiary Grenade": "incgrenade", "Decoy Grenade": "decoy", "C4 Explosive": "c4", "Zeus x27": "taser",
};

const KNIVES: [RegExp, string][] = [
  [/karambit/i, "knife_karambit"], [/butterfly/i, "knife_butterfly"], [/m9/i, "knife_m9_bayonet"], [/bayonet/i, "bayonet"],
  [/flip/i, "knife_flip"], [/gut/i, "knife_gut"], [/huntsman/i, "knife_tactical"], [/falchion/i, "knife_falchion"],
  [/bowie/i, "knife_survival_bowie"], [/shadow dagger/i, "knife_push"], [/navaja/i, "knife_gypsy_jackknife"],
  [/stiletto/i, "knife_stiletto"], [/talon/i, "knife_widowmaker"], [/ursus/i, "knife_ursus"], [/classic/i, "knife_css"],
  [/paracord/i, "knife_cord"], [/survival/i, "knife_canis"], [/nomad/i, "knife_outdoor"], [/skeleton/i, "knife_skeleton"],
  [/kukri/i, "knife_kukri"],
];

export function iconForWeaponName(name: string): string | null {
  if (BY_NAME[name]) return BY_NAME[name];
  if (/knife|bayonet|karambit|dagger/i.test(name)) {
    if (name === "knife_t") return "knife_t";
    return KNIVES.find(([re]) => re.test(name))?.[1] ?? "knife";
  }
  return null;
}

/** Weapon codes from game events ("weapon_ak47", "hkp2000", "inferno") → icon file. */
export function iconForWeaponCode(code: string): string | null {
  const c = code.replace(/^weapon_/, "");
  if (c === "knife_t" || c === "knife") return c;
  if (hasIcon(c)) return c;
  if (/knife|bayonet/.test(c)) return "knife";
  return null;
}

/** URL of a game icon, for the map renderer. */
export function iconUrl(name: string): string | undefined {
  return urls[`../../icons/${name}.svg`];
}
