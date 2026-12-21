/// <reference lib="webworker" />
// Runs the WASM parser off the main thread. Bundled by Vite (website and Tauri app alike).
import init, * as wasm from "../wasm/cs2v_parser_wasm.js";
import wasmUrl from "../wasm/cs2v_parser_wasm_bg.wasm?url";
import { encodeReplay } from "@cs2v/replay-format";
import { buildReplay, type ParserWasm } from "./build-replay";
import type { WorkerRequest, WorkerResponse } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;
let ready: Promise<unknown> | null = null;

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { id, demo, source, parserRev, compression } = ev.data;
  const post = (msg: WorkerResponse, transfer: Transferable[] = []) => self.postMessage(msg, transfer);
  try {
    ready ??= init({ module_or_path: wasmUrl });
    await ready;
    let bytes: Uint8Array = new Uint8Array(demo);
    if (compression === "bz2") {
      post({ id, kind: "stage", stage: "unpacking" });
      bytes = wasm.decompressBz2(bytes);
    }
    let tainted = false;
    const replay = buildReplay(wasm as unknown as ParserWasm, bytes, {
      source,
      parserRev,
      onStage: (stage) => post({ id, kind: "stage", stage }),
      onOptionalFailure: (pass, e) => {
        // The replay still loads, just without that duel data. A WASM trap can leave this
        // instance in a bad state, so ask the client for a fresh worker next time.
        tainted = true;
        console.warn(`Optional ${pass} pass failed; duel data will be incomplete.`, e);
      },
    });
    const buf = encodeReplay(replay);
    post({ id, kind: "done", replay: buf, tainted }, [buf]);
  } catch (e) {
    post({ id, kind: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
