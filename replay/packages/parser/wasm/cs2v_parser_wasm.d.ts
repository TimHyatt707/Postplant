/* tslint:disable */
/* eslint-disable */
/**
 * Reads only the demo header (map name, build). Fast: stops after the first messages.
 */
export function parseHeader(file: Uint8Array): any;
/**
 * Player props at the given ticks, as columns: { tick: [...], steamid: [...], X: [...], ... }.
 */
export function parseTicks(file: Uint8Array, props?: any[] | null, ticks?: Int32Array | null): any;
/**
 * Game events, each with the listed player props for every player named in it
 * (e.g. user_X, attacker_X) and the listed game-rules props.
 */
export function parseEvents(file: Uint8Array, events?: any[] | null, player_props?: any[] | null, other_props?: any[] | null): any;
/**
 * Grenade projectiles in flight, one row per projectile per tick:
 * { tick, grenade_type, grenade_entity_id, x, y, z, thrower_steamid, ... } as columns.
 */
export function parseGrenades(file: Uint8Array): any;
/**
 * Unpacks a .dem.bz2 (Valve's match download format) inside the worker.
 */
export function decompressBz2(file: Uint8Array): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly decompressBz2: (a: number, b: number) => [number, number, number, number];
  readonly parseEvents: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
  readonly parseGrenades: (a: number, b: number) => [number, number, number];
  readonly parseHeader: (a: number, b: number) => [number, number, number];
  readonly parseTicks: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_exn_store: (a: number) => void;
  readonly __externref_table_alloc: () => number;
  readonly __wbindgen_export_4: WebAssembly.Table;
  readonly __externref_table_dealloc: (a: number) => void;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
