// Demo -> Replay, using the 2D viewer's parser (its WASM build of demoparser2) and replay format.
// Parsed replays are cached next to the project so planning again is instant.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { ROOT } from "./config.ts";
import type { Replay } from "./replay-types.ts";

interface ViewerModules {
  init: (opts: { module_or_path: Uint8Array }) => Promise<unknown>;
  wasm: unknown;
  buildReplay: (wasm: unknown, demo: Uint8Array, opts: { source?: string; onStage?: (s: string) => void }) => Replay;
  encodeReplay: (r: Replay) => ArrayBuffer | Uint8Array;
  decodeReplay: (b: ArrayBuffer) => Replay;
}

async function loadViewer(viewerDir: string): Promise<ViewerModules> {
  const p = (rel: string) => pathToFileURL(path.join(viewerDir, rel)).href;
  const wasmJs = await import(p("packages/parser/wasm/cs2v_parser_wasm.js"));
  const build = await import(p("packages/parser/src/build-replay.ts"));
  const format = await import(p("packages/replay-format/src/index.ts"));
  await wasmJs.default({ module_or_path: fs.readFileSync(path.join(viewerDir, "packages/parser/wasm/cs2v_parser_wasm_bg.wasm")) });
  return { init: wasmJs.default, wasm: wasmJs, buildReplay: build.buildReplay, encodeReplay: format.encodeReplay, decodeReplay: format.decodeReplay };
}

function cacheKey(demoPath: string, parserRev: string): string {
  const st = fs.statSync(demoPath);
  return createHash("sha1").update(`${path.basename(demoPath)}|${st.size}|${st.mtimeMs}|${parserRev}`).digest("hex").slice(0, 16);
}

/** Per round (by number): steamid -> the game's player slot at that round's start. */
export type SlotTable = Record<number, Record<string, number>>;

export interface ParsedDemo {
  replay: Replay;
  slots: SlotTable;
}

type Wasm = {
  decompressBz2(b: Uint8Array): Uint8Array;
  parseTicks(b: Uint8Array, props: string[], ticks: Int32Array): { steamid: string[]; user_id: number[]; tick: number[] };
};

/** Player slots ("user_id", what spec_player takes minus one) at each round's start. */
function readSlots(wasm: Wasm, demo: Uint8Array, replay: Replay): SlotTable {
  const ticks = replay.rounds.map((r) => Math.max(r.freezeEndTick, r.startTick));
  const cols = wasm.parseTicks(demo, ["user_id"], new Int32Array(ticks));
  const out: SlotTable = {};
  for (let i = 0; i < cols.tick.length; i++) {
    const round = replay.rounds[ticks.indexOf(cols.tick[i]!)];
    if (!round) continue;
    (out[round.number] ??= {})[cols.steamid[i]!] = cols.user_id[i]!;
  }
  return out;
}

export async function parseDemo(demoPath: string, viewerDir: string, log: (s: string) => void = () => {}): Promise<ParsedDemo> {
  const rev = fs.readFileSync(path.join(viewerDir, "packages/parser/wasm/DEMOPARSER_REV"), "utf8").trim();
  const base = path.join(ROOT, "cache", cacheKey(demoPath, rev));
  const cacheFile = `${base}.cs2r`;
  const slotsFile = `${base}.slots.json`;
  const viewer = await loadViewer(viewerDir);
  const wasm = viewer.wasm as Wasm;
  let demo: Uint8Array | null = null;
  const readDemo = () => {
    if (!demo) {
      demo = new Uint8Array(fs.readFileSync(demoPath));
      if (demoPath.endsWith(".bz2")) demo = wasm.decompressBz2(demo);
    }
    return demo;
  };
  let replay: Replay;
  if (fs.existsSync(cacheFile)) {
    log(`cached replay ${path.basename(cacheFile)}`);
    replay = viewer.decodeReplay(new Uint8Array(fs.readFileSync(cacheFile)).buffer);
  } else {
    const t0 = performance.now();
    replay = viewer.buildReplay(viewer.wasm, readDemo(), { source: path.basename(demoPath), onStage: (s) => log(`  ${s}`) });
    log(`parsed in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, new Uint8Array(viewer.encodeReplay(replay)));
  }
  let slots: SlotTable;
  if (fs.existsSync(slotsFile)) slots = JSON.parse(fs.readFileSync(slotsFile, "utf8")) as SlotTable;
  else {
    slots = readSlots(wasm, readDemo(), replay);
    fs.writeFileSync(slotsFile, JSON.stringify(slots));
  }
  return { replay, slots };
}
