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

export async function parseDemo(demoPath: string, viewerDir: string, log: (s: string) => void = () => {}): Promise<Replay> {
  const rev = fs.readFileSync(path.join(viewerDir, "packages/parser/wasm/DEMOPARSER_REV"), "utf8").trim();
  const cacheFile = path.join(ROOT, "cache", `${cacheKey(demoPath, rev)}.cs2r`);
  const viewer = await loadViewer(viewerDir);
  if (fs.existsSync(cacheFile)) {
    log(`cached replay ${path.basename(cacheFile)}`);
    return viewer.decodeReplay(new Uint8Array(fs.readFileSync(cacheFile)).buffer);
  }
  let demo: Uint8Array = new Uint8Array(fs.readFileSync(demoPath));
  if (demoPath.endsWith(".bz2")) demo = (viewer.wasm as { decompressBz2(b: Uint8Array): Uint8Array }).decompressBz2(demo);
  const t0 = performance.now();
  const replay = viewer.buildReplay(viewer.wasm, demo, { source: path.basename(demoPath), onStage: (s) => log(`  ${s}`) });
  log(`parsed in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, new Uint8Array(viewer.encodeReplay(replay)));
  return replay;
}
