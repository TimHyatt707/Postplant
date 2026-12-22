import { createRoot } from "react-dom/client";
import { DemoParser, type ParseProgress } from "@cs2v/parser";
import { getMap } from "@cs2v/map-data";
import { ReplayViewer } from "@cs2v/player";
import "./style.css";

const root = createRoot(document.getElementById("root")!);
const origin = location.origin;
const stages: Record<ParseProgress["stage"], string> = {
  unpacking: "Unpacking demo",
  header: "Reading the match header",
  positions: "Reading player positions",
  events: "Reading kills, rounds and bomb events",
  grenades: "Tracing grenades",
  duels: "Reading shots for duel analysis",
  building: "Building the replay",
};

type OpenDemo = {
  kind: "postplant:open-demo";
  file: string;
  name: string;
  tick?: number;
  steamid?: string;
  /** Postplant's padding around a moment, in seconds. */
  padBefore?: number;
  padAfter?: number;
};

function status(message: string, error = false) {
  root.render(
    <main className="replay-status" role={error ? "alert" : "status"}>
      <div>
        <strong>{error ? "Couldn't open the replay" : "Loading 2D replay"}</strong>
        <p>{message}</p>
      </div>
    </main>
  );
}

async function openDemo({ file, name, tick, steamid, padBefore, padAfter }: OpenDemo) {
  status("Reading the demo from this PC…");
  const parser = new DemoParser();
  try {
    const response = await fetch("/api/replay/demo", {
      method: "POST",
      headers: { "content-type": "application/json", "x-democlip": "1" },
      body: JSON.stringify({ file }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error ?? `Couldn't read the demo (HTTP ${response.status}).`);
    }
    const bytes = await response.arrayBuffer();
    const { replay } = await parser.parse(bytes, name, ({ stage }) => status(`${stages[stage]}…`));
    if (!replay.rounds.length) throw new Error("This demo has no complete rounds to show.");
    if (!getMap(replay.meta.map)) throw new Error(`No radar is available for ${replay.meta.map}.`);
    root.render(
      <ReplayViewer
        replay={replay}
        title={name}
        initialTick={tick}
        initialSteamId={steamid}
        clipPadding={{ before: typeof padBefore === "number" ? padBefore : 4, after: typeof padAfter === "number" ? padAfter : 2 }}
        onOpenInGame={async (tick, player) => {
          const res = await fetch("/api/cs2/open", {
            method: "POST",
            headers: { "content-type": "application/json", "x-democlip": "1" },
            body: JSON.stringify({ file, tick, steamid: player }),
          });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Couldn't open CS2 (HTTP ${res.status}).`);
        }}
        onClips={(clips, action) =>
          parent.postMessage(
            { kind: "postplant:clips", action, clips: clips.map(({ steamid, startTick, endTick }) => ({ steamid, startTick, endTick })) },
            origin,
          )
        }
      />
    );
  } catch (error) {
    status(error instanceof Error ? error.message : String(error), true);
  } finally {
    parser.dispose();
  }
}

function receiveDemo(event: MessageEvent<OpenDemo>) {
  if (event.origin !== origin || event.source !== parent || event.data?.kind !== "postplant:open-demo") return;
  window.removeEventListener("message", receiveDemo);
  void openDemo(event.data);
}

if (parent === window) {
  status("Open a demo from Postplant’s Demos tab.", true);
} else {
  status("Opening demo…");
  window.addEventListener("message", receiveDemo);
  parent.postMessage({ kind: "postplant:replay-ready" }, origin);
}
