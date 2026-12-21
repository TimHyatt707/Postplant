import { decodeReplay, type Replay } from "@cs2v/replay-format";
import type { ParseStage } from "./build-replay";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import parserRev from "../wasm/DEMOPARSER_REV?raw";

export interface ParseProgress {
  stage: ParseStage | "unpacking";
  elapsedMs: number;
}

/**
 * Parses demos in a Web Worker. One worker is reused; each parse gets a fresh WASM call.
 * The demo buffer is transferred to the worker, so the caller's copy becomes unusable.
 */
export class DemoParser {
  private worker: Worker | null = null;
  private nextId = 1;

  private getWorker(): Worker {
    this.worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    return this.worker;
  }

  parse(
    demo: ArrayBuffer,
    source: string,
    onProgress?: (p: ParseProgress) => void,
    compression?: "bz2",
  ): Promise<{ replay: Replay; bytes: ArrayBuffer }> {
    const worker = this.getWorker();
    const id = this.nextId++;
    const start = performance.now();
    return new Promise((resolve, reject) => {
      const onMessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (msg.id !== id) return;
        if (msg.kind === "stage") {
          onProgress?.({ stage: msg.stage, elapsedMs: performance.now() - start });
          return;
        }
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        if (msg.kind === "done") {
          if (msg.tainted) {
            this.worker?.terminate();
            this.worker = null;
          }
          resolve({ replay: decodeReplay(msg.replay), bytes: msg.replay });
        }
        else reject(new Error(friendlyError(msg.message)));
      };
      const onError = (ev: ErrorEvent) => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        // A WASM trap (e.g. out of memory) can leave the worker unusable: start fresh next time.
        this.worker?.terminate();
        this.worker = null;
        reject(new Error(friendlyError(ev.message || "The parser crashed")));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      const req: WorkerRequest = { id, demo, source, parserRev: parserRev.trim(), compression };
      worker.postMessage(req, [demo]);
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}

function friendlyError(msg: string): string {
  if (/unreachable|RuntimeError/i.test(msg)) {
    return `The parser couldn't read this demo. It may be from a newer CS2 build than this viewer supports, or the file is incomplete. (${msg})`;
  }
  if (/memory/i.test(msg)) return `Ran out of memory while parsing. Try a smaller demo or a desktop browser. (${msg})`;
  return msg;
}
