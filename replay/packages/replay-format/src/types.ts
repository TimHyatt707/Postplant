/** Team numbers as the game uses them. */
export const TEAM_T = 2;
export const TEAM_CT = 3;
export type Team = typeof TEAM_T | typeof TEAM_CT;

/** Bit flags packed into `RoundTracks.flags`. */
export const FLAG_ALIVE = 1;
export const FLAG_HELMET = 2;
export const FLAG_DEFUSER = 4;

export interface PlayerInfo {
  steamid: string;
  name: string;
}

/**
 * Per-round player state sampled every `sampleStride` ticks. Each array is laid out
 * sample-major: the value for player `p` at sample `s` is at `s * playerCount + p`,
 * where `p` indexes `Replay.players`.
 */
export interface RoundTracks {
  /** Tick of sample 0. Sample s is at firstTick + s * sampleStride. */
  firstTick: number;
  sampleCount: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Degrees, game convention (0 = +x, counter-clockwise). */
  yaw: Float32Array;
  health: Uint8Array;
  armor: Uint8Array;
  money: Uint16Array;
  /** Index into `Replay.weapons`; 0 means none. */
  weapon: Uint8Array;
  /** TEAM_T, TEAM_CT, or 0 when the player is not on a playing team. */
  team: Uint8Array;
  /** FLAG_* bits. */
  flags: Uint8Array;
  /** Flash duration in tenths of a second, as reported by the game (0 = not flashed). */
  flash: Uint8Array;
  /** Grenade flight paths for the round, packed x,y,z triples. See Grenade.pathOffset. */
  grenadePath: Float32Array;
  /** Callout the player was in (index into `Replay.places`). Missing in replays parsed before callouts were added. */
  place?: Uint8Array;
  /**
   * Who had this player spotted (the game's radar flag, i.e. line of sight): bit `q` set means
   * player `q` saw player `p`. Only players with index < 32. Missing in replays parsed before duels.
   */
  spotted?: Uint32Array;
  /** Everything the player carries (index into `Replay.inventories`). Missing in replays parsed before inventories. */
  inventory?: Uint16Array;
  /** The game's equipment value: weapons, grenades, armor and kit, in dollars. Missing in replays parsed before inventories. */
  value?: Uint16Array;
}

export type GrenadeKind = "smoke" | "flash" | "he" | "molotov" | "incendiary" | "decoy";

export interface Grenade {
  kind: GrenadeKind;
  /** Player index of the thrower, -1 if unknown. */
  thrower: number;
  /** Flight path: `pathCount` points in `RoundTracks.grenadePath` from point `pathOffset`, one every `pathStride` ticks from `pathStartTick`. */
  pathOffset: number;
  pathCount: number;
  pathStartTick: number;
  pathStride: number;
  /** When and where it went off (smoke popped, fire started...). -1 / null if it never did. */
  detonateTick: number;
  detonatePos: [number, number, number] | null;
  /** When the effect ended (smoke faded, fire out). Equals detonateTick for instant ones. */
  endTick: number;
}

export interface KillEvent {
  type: "kill";
  tick: number;
  /** Player indexes; -1 for world / unknown. */
  attacker: number;
  victim: number;
  assister: number;
  weapon: string;
  headshot: boolean;
  wallbang: boolean;
  throughSmoke: boolean;
  noscope: boolean;
  attackerBlind: boolean;
  flashAssist: boolean;
  victimPos: [number, number, number];
  attackerPos: [number, number, number] | null;
}

export interface HurtEvent {
  type: "hurt";
  tick: number;
  attacker: number;
  victim: number;
  damage: number;
  healthAfter: number;
  weapon: string;
  /** "head", "chest", "stomach", "left_arm"... (absent in replays made before this was added). */
  hitgroup?: string;
}

export interface ShotEvent {
  type: "shot";
  tick: number;
  player: number;
  weapon: string;
  /**
   * The shooter's state at the shot (missing in replays parsed before duels were added).
   * speed: horizontal speed in units/s; vz: vertical speed; pitch/yaw: view angles in degrees;
   * air: in the air; duck: crouched; walk: shift-walking; scoped; spray: shots fired in the
   * current spray (the game's counter); pen: the weapon's accuracy penalty.
   */
  speed?: number;
  vz?: number;
  pitch?: number;
  yaw?: number;
  air?: boolean;
  duck?: boolean;
  walk?: boolean;
  scoped?: boolean;
  spray?: number;
  pen?: number;
}

export type BombAction = "pickup" | "drop" | "plant" | "defuse" | "explode";

export interface BombEvent {
  type: "bomb";
  tick: number;
  action: BombAction;
  player: number;
  /** Where it happened (the player's position at that tick). */
  pos: [number, number, number] | null;
  site?: number;
}

export interface BlindEvent {
  type: "blind";
  tick: number;
  victim: number;
  attacker: number;
  /** Seconds. */
  duration: number;
}

export type ReplayEvent = KillEvent | HurtEvent | ShotEvent | BombEvent | BlindEvent;

export interface RoundInfo {
  /** 1-based round number in the match. */
  number: number;
  startTick: number;
  freezeEndTick: number;
  /** Tick of the round_end event, or -1 if the demo stops before it. */
  endTick: number;
  /** Last tick that belongs to this round (the next round's start, or the end of the demo). */
  lastTick: number;
  winner: Team | 0;
  /** The game's round end reason, e.g. "ct_killed", "bomb_exploded" (see roundEndLabel). */
  reason: string;
  /** Score after this round, by team number at the time. */
  scoreT: number;
  scoreCT: number;
  /** Team names shown in the game (empty in matchmaking). */
  clanT: string;
  clanCT: string;
  /** Each player's equipment value once buying is done (by player index; 0 = not playing). Missing in older replays. */
  equip?: number[];
  /**
   * Exact-tick sightings around each fight, for reaction times. `sightWindows` is a flat list of
   * [firstTick, lastTick] ranges read at every tick; `sight` is a flat list of
   * [viewer, target, fromTick, toTick] intervals in which `viewer` had `target` spotted, clipped
   * to those ranges (an interval that starts at its window's first tick may have started earlier).
   * Missing in replays parsed before reaction times were refined.
   */
  sightWindows?: number[];
  sight?: number[];
}

export interface Round extends RoundInfo {
  tracks: RoundTracks;
  /** Sorted by tick. */
  events: ReplayEvent[];
  /** Sorted by path start tick. */
  grenades: Grenade[];
}

export interface ReplayMeta {
  formatVersion: number;
  map: string;
  tickRate: number;
  sampleStride: number;
  /** The game's build number from the demo header. */
  patchVersion: string;
  /** demoparser2 commit used to parse. */
  parserRev: string;
  /** File name of the source demo, if known. */
  source: string;
  serverName: string;
  parsedAt: string;
}

export interface Replay {
  meta: ReplayMeta;
  players: PlayerInfo[];
  /** Weapon names; index 0 is "" (none). */
  weapons: string[];
  /** Callout names from the map's nav mesh (e.g. "Banana"); index 0 is "" (unknown). */
  places?: string[];
  /**
   * Distinct inventories, each a list of indexes into `weapons` in the game's order (duplicates for
   * a second flashbang). Index 0 is the empty inventory. Missing in replays parsed before inventories.
   */
  inventories?: number[][];
  rounds: Round[];
}

export const FORMAT_VERSION = 2;

const ROUND_END_LABELS: Record<string, string> = {
  bomb_exploded: "Bomb exploded",
  bomb_defused: "Bomb defused",
  ct_killed: "Terrorists eliminated the CTs",
  t_killed: "CTs eliminated the Terrorists",
  time_ran_out: "Time ran out",
  target_saved: "Target saved",
  ct_surrender: "CTs surrendered",
  t_surrender: "Terrorists surrendered",
  draw: "Draw",
};

export function roundEndLabel(reason: string): string {
  return ROUND_END_LABELS[reason] ?? reason.replace(/_/g, " ");
}
