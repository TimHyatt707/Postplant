// Parse a demo in Node and print a summary: node --experimental-strip-types scripts/parse-file.ts <demo> [out.cs2r]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import init, * as wasm from "../wasm/cs2v_parser_wasm.js";
import { buildReplay, type ParserWasm } from "../src/build-replay";
import { encodeReplay, decodeReplay, gzip } from "@cs2v/replay-format";

const here = path.dirname(fileURLToPath(import.meta.url));
await init({ module_or_path: fs.readFileSync(path.join(here, "../wasm/cs2v_parser_wasm_bg.wasm")) });
const file = process.argv[2];
const demo = new Uint8Array(fs.readFileSync(file));
const t0 = performance.now();
let last = t0;
const replay = buildReplay(wasm as unknown as ParserWasm, demo, {
  source: path.basename(file),
  onStage: (s) => {
    const now = performance.now();
    console.log(`  ${s} (+${((now - last) / 1000).toFixed(1)}s)`);
    last = now;
  },
});
console.log(`parsed in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
console.log(replay.meta.map, replay.meta.patchVersion, `${replay.players.length} players`, `${replay.rounds.length} rounds`);
console.log(replay.players.map((p) => p.name).join(", "));
for (const r of replay.rounds) {
  const kills = r.events.filter((e) => e.type === "kill").length;
  const bomb = r.events.filter((e) => e.type === "bomb").map((e) => (e as { action: string }).action).join(" ");
  console.log(
    `R${r.number} ticks ${r.startTick}-${r.lastTick} winner ${r.winner} (${r.reason}) T ${r.clanT} ${r.scoreT}:${r.scoreCT} ${r.clanCT} CT  kills ${kills}  bomb: ${bomb}`,
  );
}
const bin = encodeReplay(replay);
const gz = await gzip(bin);
console.log(`replay: ${(bin.byteLength / 1e6).toFixed(1)} MB raw, ${(gz.byteLength / 1e6).toFixed(1)} MB gzipped; demo ${(demo.byteLength / 1e6).toFixed(0)} MB`);
const back = decodeReplay(bin);
console.log("roundtrip ok:", back.rounds.length === replay.rounds.length && back.rounds[3]?.tracks.x[50] === replay.rounds[3]?.tracks.x[50]);
if (process.argv[3]) fs.writeFileSync(process.argv[3], new Uint8Array(bin));
