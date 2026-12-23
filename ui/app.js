// Postplant UI: plain JS, talks to the local service (src/server.ts).

// ---------- helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "checked" || k === "value" || k === "disabled" || k === "selected") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

/** Replaces an element's children; skips null/false and flattens lists (replaceChildren would print them). */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

// The app's window can't open new windows, so links to other sites go to the user's browser.
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[target="_blank"]');
  if (!a || !["installed", "portable"].includes(state.status?.app?.kind)) return;
  e.preventDefault();
  api("POST", "/api/open-link", { url: a.href }).catch((err) => toast(err.message));
});

async function api(method, url, data) {
  const res = await fetch(url, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json", "x-democlip": "1" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
}

const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");
const fmtLen = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const mapName = (m) => (m || "").replace(/^de_/, "").replace(/^\w/, (c) => c.toUpperCase());
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const KIND_LABEL = { multikill: "Multi-kill", clutch: "Clutch", special: "Special", kill: "Kill", lowlight: "Lowlight", custom: "Custom" };

function toast(msg) {
  appendLog([`${new Date().toLocaleTimeString()} ${msg}`]);
}

// ---------- state ----------
/** The Clips page with nothing filtered out. */
function noClipFilter() {
  return { mineOnly: false, kind: "all", q: "", map: "", player: "", days: 0, demo: "" };
}
const state = {
  view: "demos",
  status: null,
  settings: null,
  library: [],
  demos: [],
  filter: noClipFilter(),
  demoFilter: { q: "", map: "", status: "", days: 0, source: "" },
};

// ---------- status bar ----------
/** Why the last "Open in CS2" failed, until the next one. */
let cs2Error = null;

function phaseText(s) {
  if (!s) return ["", "connecting…"];
  const demo = s.demo ? s.demo.split(/[\\/]/).pop() : "";
  switch (s.phase) {
    case "recording":
      return ["busy", s.clip ? `Recording ${s.clip.index + 1} of ${s.clip.count}` : "Starting CS2…", s.clip?.title ?? demo];
    case "planning":
      return ["busy", "Finding highlights", demo];
    case "checking":
      return ["busy", "Checking folders"];
    case "waiting-cs2":
      return ["wait", "Waiting for CS2 to close", `${s.queue.length} queued`];
    case "stopping":
      return ["busy", "Stopping after this clip"];
    case "hlae":
      return ["busy", s.hlae?.version && s.hlae?.ffmpeg ? "Updating HLAE" : "Setting up HLAE", s.hlae?.busy ?? ""];
    default:
      if (s.viewer) {
        const text = { starting: "Starting CS2 for the demo…", loading: "CS2 is loading the demo…", open: "Demo open in CS2", closing: "Closing CS2…" }[s.viewer.state];
        return ["busy", text, s.viewer.demo.split(/[\\/]/).pop()];
      }
      if (cs2Error) return ["wait", "Couldn't open CS2", cs2Error];
      return [s.watching ? "on" : "", s.watching ? "Watching for new demos" : "Not watching", s.queue.length ? `${s.queue.length} queued` : ""];
  }
}

function renderStatus() {
  const s = state.status;
  const [dot, main, detail] = phaseText(s);
  document.querySelectorAll("button.open-cs2").forEach((b) => (b.disabled = !!s?.viewer && s.viewer.state !== "open"));
  const busy = s && ["recording", "planning", "stopping"].includes(s.phase);
  renderBanner();
  const el = document.getElementById("status");
  fill(el, 
    h("div", { class: "phase", title: detail || "" }, h("span", { class: `dot ${dot}` }), h("strong", {}, main), detail ? h("span", {}, detail) : null),
    busy || s?.queue?.length ? h("button", { class: "danger", onclick: () => api("POST", "/api/stop"), disabled: s?.phase === "stopping" }, "Stop") : null,
    h(
      "label",
      { class: "switch", title: "Clip new demos as they show up in your folders" },
      h("input", {
        type: "checkbox",
        checked: !!s?.watching,
        onchange: (e) => api("POST", "/api/watch", { on: e.target.checked }).catch((err) => toast(err.message)),
      }),
      "Watch",
    ),
  );
}

function updateApp(e) {
  if (e?.target) e.target.disabled = true;
  api("POST", "/api/update/install").catch((err) => {
    toast(err.message);
    if (e?.target) e.target.disabled = false;
  });
}

/** The newer Postplant release, if one is out and this copy can install it. */
function appUpdate() {
  const a = state.status?.app;
  return a && a.latest && newerVersion(a.latest, a.version) ? a : null;
}

function renderBanner() {
  const b = document.getElementById("banner");
  const x = state.status?.hlae;
  const a = state.status?.app;
  const up = appUpdate();
  const appBanner =
    a?.busy || (up && !sessionStorage.getItem(`skip-${up.latest}`))
      ? h(
          "div",
          { class: "banner" },
          a.busy
            ? `${a.busy}…`
            : [
                `Postplant ${up.latest} is out (you have ${up.version}). `,
                up.canInstall ? h("button", { class: "primary", onclick: updateApp }, "Update now") : h("span", { class: "note" }, "Update with git pull. "),
                h("a", { href: up.page, target: "_blank" }, "What's new"),
                h("button", { onclick: () => (sessionStorage.setItem(`skip-${up.latest}`, "1"), renderBanner()) }, "Later"),
                a.error ? h("span", { class: "bad" }, ` ${a.error}`) : null,
              ],
        )
      : null;
  if (!x || (x.version && x.ffmpeg && !x.busy)) return appBanner ? fill(b, appBanner) : b.replaceChildren();
  const missing = !x.version ? "HLAE" : !x.ffmpeg ? "ffmpeg for HLAE" : null;
  fill(
    b,
    appBanner,
    h(
      "div",
      { class: "banner" },
      x.busy
        ? `${x.busy}…`
        : [
            `${missing} isn't installed yet, so clips can't be recorded. `,
            h("button", { class: "primary", onclick: () => api("POST", "/api/hlae/install").catch((e) => toast(e.message)) }, `Install ${missing}`),
            x.error ? h("span", { class: "bad" }, ` ${x.error}`) : null,
          ],
    ),
  );
}

function ago(t) {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

function appSection() {
  const a = state.status?.app;
  if (!a) return null;
  const up = appUpdate();
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "App"),
    h(
      "div",
      { class: "row" },
      h("span", { class: "ok" }, `Postplant ${a.version}`),
      h("span", { class: "note" }, a.kind === "portable" ? "portable" : a.kind === "installed" ? "installed" : "running from source"),
    ),
    h(
      "div",
      { class: "row" },
      a.busy
        ? h("span", { class: "note" }, `${a.busy}…`)
        : [
            up && a.canInstall ? h("button", { class: "primary", onclick: updateApp }, `Update to ${a.latest}`) : null,
            h(
              "button",
              {
                onclick: (e) => {
                  e.target.disabled = true;
                  api("POST", "/api/update/check").catch((err) => toast(err.message));
                },
              },
              "Check for updates",
            ),
            h(
              "span",
              { class: "note" },
              a.latest
                ? [up ? `${a.latest} is out` : "Up to date", a.checkedAt ? ` (checked ${ago(a.checkedAt)})` : "", " · ", h("a", { href: a.page, target: "_blank" }, "release notes")]
                : a.checkedAt
                  ? `checked ${ago(a.checkedAt)}`
                  : "checks GitHub once a day",
            ),
          ],
    ),
    up && !a.canInstall ? h("div", { class: "row" }, h("span", { class: "note" }, "This copy runs from source: update it with git pull.")) : null,
    up && a.canInstall ? h("div", { class: "row" }, h("span", { class: "note" }, "Updating closes Postplant, installs the new version and starts it again. Settings and clips stay.")) : null,
    a.error ? h("div", { class: "row" }, h("span", { class: "bad" }, a.error)) : null,
    a.kind !== "source"
      ? h(
          "div",
          { class: "row" },
          check("closeToTray", "Closing the window keeps Postplant running in the tray"),
          h("span", { class: "note" }, draft.closeToTray ? "so Watch keeps clipping; quit from the tray icon" : "the close button quits Postplant; Watch stops until you open it again"),
        )
      : null,
  );
}

function hlaeSection() {
  const x = state.status?.hlae;
  if (!x) return null;
  const update = x.version && x.latest && x.version !== "unknown" && newerVersion(x.latest, x.version);
  const install = () => api("POST", "/api/hlae/install").catch((e) => toast(e.message));
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "HLAE"),
    h("p", { class: "hint" }, "HLAE records CS2 frame by frame, and ffmpeg encodes the video. Postplant can install both and keep HLAE up to date."),
    h(
      "div",
      { class: "row" },
      x.version ? h("span", { class: "ok" }, `HLAE ${x.version}`) : h("span", { class: "missing" }, "HLAE isn't installed"),
      h("span", { class: "note" }, x.dir),
    ),
    h("div", { class: "row" }, x.ffmpeg ? h("span", { class: "ok" }, "ffmpeg found") : h("span", { class: "missing" }, "ffmpeg isn't installed")),
    h(
      "div",
      { class: "row" },
      x.busy
        ? h("span", { class: "note" }, `${x.busy}…`)
        : [
            !x.version || !x.ffmpeg ? h("button", { class: "primary", onclick: install }, !x.version ? "Install HLAE and ffmpeg" : "Install ffmpeg") : null,
            update ? h("button", { class: "primary", onclick: install }, `Update to ${x.latest}`) : null,
            h(
              "button",
              {
                onclick: (e) => {
                  e.target.disabled = true;
                  api("POST", "/api/hlae/check").catch((err) => toast(err.message));
                },
              },
              "Check for updates",
            ),
            h(
              "span",
              { class: "note" },
              x.latest
                ? [update ? `${x.latest} is out` : x.version ? "Up to date" : `Latest is ${x.latest}`, x.checkedAt ? ` (checked ${ago(x.checkedAt)})` : "", " · ", h("a", { href: x.page, target: "_blank" }, "release notes")]
                : x.checkedAt
                  ? `checked ${ago(x.checkedAt)}`
                  : "",
            ),
          ],
    ),
    x.error ? h("div", { class: "row" }, h("span", { class: "bad" }, x.error)) : null,
    h("div", { class: "row" }, check("record.hlaeAutoUpdate", "Keep HLAE installed and up to date"), h("span", { class: "note" }, "checks once a day; installs only while CS2 is closed and nothing is recording")),
    !x.managed || draft.record.hlaeDir
      ? null
      : h("div", { class: "row" }, h("span", { class: "note" }, "Already have HLAE? Put its folder below, or unpack it to %USERPROFILE%\\Tools\\HLAE.")),
    h("div", { class: "row" }, h("label", { class: "l" }, "HLAE folder")),
    h("div", { class: "row" }, text("record.hlaeDir", { class: "wide", placeholder: `automatic: ${x.dir}` })),
  );
}

function newerVersion(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

// ---------- log ----------
const logLines = [];
function appendLog(lines) {
  logLines.push(...lines);
  if (logLines.length > 500) logLines.splice(0, logLines.length - 500);
  const pre = document.getElementById("logLines");
  const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4;
  pre.textContent = logLines.join("\n");
  if (atEnd) pre.scrollTop = pre.scrollHeight;
}
document.getElementById("logToggle").onclick = () => {
  const log = document.getElementById("log");
  log.classList.toggle("open");
  const pre = document.getElementById("logLines");
  pre.scrollTop = pre.scrollHeight;
};

// ---------- modal ----------
const modal = document.getElementById("modal");
function openModal(content) {
  fill(modal, content);
  modal.classList.remove("hidden");
}
function closeModal() {
  modal.querySelectorAll("video").forEach((v) => v.pause());
  modal.classList.add("hidden");
  modal.replaceChildren();
}
modal.addEventListener("click", (e) => e.target === modal && closeModal());
const replayDialog = document.getElementById("replay");
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !replayDialog.open && !modal.classList.contains("hidden")) closeModal();
});

function openReplay(file, { tick, steamid = state.settings?.effective.linkedSteamId, onClip, onClips, back = onClip || onClips ? "Back to highlights" : "Back to demos" } = {}) {
  if (replayDialog.open) return;
  const name = file.split(/[\\/]/).pop();
  const frame = h("iframe", { title: "2D replay", src: "/replay/index.html" });
  const close = h("button", { autofocus: true, onclick: () => replayDialog.close() }, back);
  fill(replayDialog, h("div", { class: "dialog-head" }, h("h3", { id: "replay-title" }, "2D Replay"), close), frame);

  const receive = (event) => {
    if (!replayDialog.open || event.origin !== location.origin || event.source !== frame.contentWindow) return;
    if (event.data?.kind === "postplant:replay-ready") {
      const pad = state.settings?.settings;
      frame.contentWindow.postMessage({ kind: "postplant:open-demo", file, name, tick, steamid, padBefore: pad?.padBeforeSec, padAfter: pad?.padAfterSec }, location.origin);
    }
    if (event.data?.kind === "postplant:clip-moment" && Number.isSafeInteger(event.data.tick) &&
        typeof event.data.steamid === "string") {
      const moment = { tick: event.data.tick, steamid: event.data.steamid };
      replayDialog.close();
      if (onClip) onClip(moment);
      else void openPicker(file, moment);
    }
    if (event.data?.kind === "postplant:clips" && Array.isArray(event.data.clips)) {
      const clips = event.data.clips.filter((c) => typeof c?.steamid === "string" && Number.isSafeInteger(c.startTick) && Number.isSafeInteger(c.endTick));
      if (!clips.length) return;
      if (event.data.action === "record") {
        void openReplayRecord(file, clips, () => replayDialog.close());
        return;
      }
      replayDialog.close();
      if (onClips) onClips(clips);
      else void openPicker(file, { clips });
    }
  };
  window.addEventListener("message", receive);
  replayDialog.addEventListener("close", () => {
    window.removeEventListener("message", receive);
    if (replayDialog.contains(frame)) replayDialog.replaceChildren();
  }, { once: true });
  replayDialog.showModal();
}

/**
 * Records clips marked on the 2D replay, with recording settings for this job only. Opens over the
 * replay; "Back to replay" keeps the marked clips there. `done` closes the replay once they're queued.
 */
async function openReplayRecord(file, clips, done) {
  const dlg = h("dialog", { class: "job-dialog", "aria-labelledby": "job-dialog-title" });
  document.body.append(dlg);
  const back = () => dlg.close();
  dlg.addEventListener("close", () => {
    if (pickerRefresh === rerender) pickerRefresh = null;
    dlg.remove();
  }, { once: true });
  const head = (...extra) => h("div", { class: "dialog-head" }, h("h3", { id: "job-dialog-title" }, `Record ${plural(clips.length, "clip")}`), ...extra, h("button", { onclick: back }, "Back to replay"));
  fill(dlg, h("div", { class: "dialog" }, head(), h("div", { class: "dialog-body", role: "status" }, "Reading the demo…")));
  dlg.showModal();

  let plan;
  try {
    loadEncoders();
    if (!state.settings) await loadSettings();
    plan = await api("POST", "/api/plan", { file });
  } catch (e) {
    if (dlg.open) fill(dlg, h("div", { class: "dialog" }, head(), h("div", { class: "dialog-body", role: "alert" }, e.message)));
    return;
  }
  if (!dlg.open) return;
  const tr = plan.tickRate || 64;
  const nameOf = new Map(plan.players.map((p) => [p.steamid, p.name]));
  // The replay parser can leave out warm-up and restarted rounds, so find each clip's round by tick.
  const rows = clips.map((c) => {
    const round = plan.rounds.find((r) => c.startTick >= r.startTick && c.startTick <= r.lastTick);
    const ok = !!round && nameOf.has(c.steamid) && !!round.teams[c.steamid];
    return { ...c, round, ok };
  });
  const usable = rows.filter((r) => r.ok);
  const secs = usable.reduce((t, r) => t + (r.endTick - r.startTick) / tr, 0);
  let error = "";
  let busy = false;

  function rerender() {
    if (!dlg.open) return;
    const scroll = dlg.querySelector(".dialog-body")?.scrollTop ?? 0;
    const n = jobRec.count();
    fill(
      dlg,
      h(
        "div",
        { class: "dialog" },
        head(),
        h(
          "div",
          { class: "dialog-body" },
          h("p", { class: "sub" }, "These clips are recorded exactly as marked on the replay, from each player's point of view. The settings below apply to this recording only; your saved settings stay as they are."),
          h(
            "div",
            { class: "pick-list" },
            rows.map((r) =>
              h(
                "div",
                { class: `pick ${r.ok ? "" : "done"}` },
                h("span", { class: "meta" }, r.round ? `Round ${r.round.number}` : "—"),
                h("div", {}, h("div", { class: "who" }, nameOf.get(r.steamid) ?? "?", r.steamid === plan.linkedSteamId ? " (you)" : "")),
                h("span", { class: "meta" }, r.ok ? "" : "no recordable POV, left out"),
                h("span", { class: "meta" }, fmtLen((r.endTick - r.startTick) / tr)),
              ),
            ),
          ),
          jobRec.panel("Clip settings for this recording"),
        ),
        h(
          "div",
          { class: "dialog-foot" },
          h(
            "div",
            { class: `grow${error ? " bad" : ""}` },
            error || `${plural(usable.length, "clip")}, about ${fmtLen(secs)} of video${n ? ` · ${plural(n, "setting")} changed for this recording` : ""}`,
          ),
          h("button", { onclick: back }, "Back to replay"),
          h(
            "button",
            {
              class: "primary",
              disabled: busy || !usable.length,
              onclick: async () => {
                busy = true;
                error = "";
                rerender();
                const edits = usable.map((r) => ({ steamid: r.steamid, round: r.round.number, parts: [{ startTick: r.startTick, endTick: r.endTick }], tags: [] }));
                const changes = jobRec.changes();
                try {
                  await api("POST", "/api/record", { file, clipIds: [], edits, record: Object.keys(changes).length ? changes : undefined });
                } catch (e) {
                  busy = false;
                  error = `Couldn't queue the clips: ${e.message}`;
                  rerender();
                  return;
                }
                dlg.close();
                done();
                toast(`Queued ${plural(usable.length, "clip")} from the replay`);
                await loadDemos();
              },
            },
            busy ? "Queuing…" : `Record ${plural(usable.length, "clip")}`,
          ),
        ),
      ),
    );
    const body = dlg.querySelector(".dialog-body");
    if (body) body.scrollTop = scroll;
  }
  const jobRec = jobRecording(state.settings.settings.record, rerender);
  pickerRefresh = rerender;
  rerender();
}

// ---------- clips view ----------
function mediaUrl(rel) {
  return "/media/" + rel.split(/[\\/]/).map(encodeURIComponent).join("/");
}

const WEAPONS = {
  ak47: "AK-47", m4a1: "M4A4", m4a1_silencer: "M4A1-S", usp_silencer: "USP-S", hkp2000: "P2000", glock: "Glock-18", p250: "P250",
  deagle: "Desert Eagle", revolver: "R8", fiveseven: "Five-SeveN", tec9: "Tec-9", cz75a: "CZ75", elite: "Dual Berettas",
  awp: "AWP", ssg08: "SSG 08", scar20: "SCAR-20", g3sg1: "G3SG1", aug: "AUG", sg556: "SG 553", famas: "FAMAS", galilar: "Galil AR",
  mac10: "MAC-10", mp9: "MP9", mp7: "MP7", mp5sd: "MP5-SD", ump45: "UMP-45", p90: "P90", bizon: "PP-Bizon",
  nova: "Nova", xm1014: "XM1014", mag7: "MAG-7", sawedoff: "Sawed-Off", m249: "M249", negev: "Negev",
  hegrenade: "HE grenade", inferno: "Molotov", taser: "Zeus", hs: "headshot",
};
const isWeaponTag = (t) => t in WEAPONS || /^knife|^bayonet/.test(t);
const tagLabel = (t) => WEAPONS[t] ?? (/^knife|^bayonet/.test(t) ? "Knife" : t);

function kindChips(kinds, tags) {
  return h(
    "div",
    { class: "chips" },
    kinds.map((k) => h("span", { class: `chip ${k}` }, KIND_LABEL[k] ?? k)),
    // Descriptive tags first, then the weapon.
    [...tags.filter((t) => !isWeaponTag(t)), ...tags.filter(isWeaponTag)].map((t) => h("span", { class: "chip" }, tagLabel(t))),
  );
}

/** The clip's round in the 2D replay, just before its moment, with its player selected. */
function openClipReplay(c) {
  document.querySelector("#modal video")?.pause();
  // Clip ids end in the moment's tick, or in the first and last tick for clips with their own times.
  const own = /-t(\d+)-\d+$/.exec(c.id);
  const moment = /-(\d+)$/.exec(c.id);
  const before = (state.settings?.settings.padBeforeSec ?? 4) * 64;
  const tick = own ? Number(own[1]) : moment ? Math.max(0, Math.round(Number(moment[1]) - before)) : undefined;
  openReplay(c.demoFile, { tick, steamid: c.steamid, back: "Back to clips" });
}

function openPlayer(c) {
  openModal(
    h(
      "div",
      { class: "dialog" },
      h("div", { class: "dialog-head" }, h("h3", {}, c.title), h("button", { onclick: closeModal }, "Close")),
      h("div", { class: "dialog-body player" }, h("video", { src: mediaUrl(c.file), controls: true, autoplay: state.settings?.settings.autoplayClips !== false })),
      h(
        "div",
        { class: "dialog-foot" },
        h("div", { class: "grow" }, kindChips(c.kinds, c.tags)),
        h("button", { disabled: !c.demoFile, title: c.demoFile ? `Watch round ${c.round} in the 2D replay with ${c.player} selected` : "This clip's demo was deleted or moved", onclick: () => openClipReplay(c) }, "2D Replay"),
        h("button", { onclick: () => api("POST", "/api/reveal", { clip: c.file }) }, "Show in folder"),
        h(
          "button",
          {
            class: "danger",
            onclick: async () => {
              if (!confirm(`Delete "${c.title}"? The video file is removed.`)) return;
              await api("DELETE", `/api/clips?file=${encodeURIComponent(c.file)}`);
              closeModal();
              await loadLibrary();
            },
          },
          "Delete",
        ),
      ),
    ),
  );
}

function clipCard(c) {
  return h(
    "div",
    { class: "card", onclick: () => openPlayer(c), tabindex: 0, onkeydown: (e) => e.key === "Enter" && e.target === e.currentTarget && openPlayer(c) },
    h(
      "div",
      { class: "thumb" },
      h("video", { src: mediaUrl(c.file) + "#t=1.5", preload: "metadata", muted: true }),
      c.linked ? h("span", { class: "mine" }, "YOU") : null,
      h("span", { class: "len" }, fmtLen(c.seconds)),
    ),
    h("div", { class: "card-body" }, h("div", { class: "card-title" }, h("span", { class: "round" }, `R${c.round}`), h("span", { class: "card-player" }, c.player), c.demoFile ? h("button", { class: "link to-replay", title: `Watch round ${c.round} in the 2D replay with ${c.player} selected`, onclick: (e) => (e.stopPropagation(), openClipReplay(c)) }, "2D Replay") : null), kindChips(c.kinds, c.tags), variantNote(c)),
  );
}

/** What sets versions of the same clip apart: "(2) 2560 × 1440, AV1". Nothing when there's just one. */
function variantNote(c) {
  if (!state.library.some((o) => o !== c && o.id === c.id && demoName(o.demo) === demoName(c.demo))) return null;
  const n = / \((\d+)\)\.mp4$/i.exec(c.file)?.[1];
  const codec = c.enc && (c.enc.customArgs?.trim() ? "custom encoding" : { h264: "H.264", hevc: "H.265", av1: "AV1" }[c.enc.codec]);
  const what = [c.enc && `${c.enc.width} × ${c.enc.height}`, c.enc && `${c.enc.fps} fps`, codec, `recorded ${fmtDate(c.recordedAt)}`].filter(Boolean).join(", ");
  return h("div", { class: "variant" }, `${n ? `(${n}) ` : ""}${what}`);
}

// ---------- search and filters (Demos and Clips) ----------
const PLAYED = [[0, "Played any time"], [1, "Last 24 hours"], [7, "Last 7 days"], [30, "Last 30 days"]];
const playedSince = (days) => (days ? Date.now() - days * 86_400_000 : 0);
/** Every word has to be somewhere in the text. */
const hasWords = (q, text) => q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.toLowerCase().includes(w));

function filterSelect(f, key, label, options, render) {
  return h(
    "select",
    { "aria-label": label, class: f[key] ? "on" : "", onchange: (e) => ((f[key] = key === "days" ? Number(e.target.value) : e.target.value), render()) },
    options.map(([value, text]) => h("option", { value, selected: f[key] === value }, text)),
  );
}

/** Redrawing replaces the search box: call this before, and what it returns after, to keep the cursor there. */
function keepTyping(id) {
  const box = document.activeElement;
  if (box?.id !== id) return () => {};
  const at = [box.selectionStart, box.selectionEnd];
  return () => {
    const next = document.getElementById(id);
    next?.focus();
    next?.setSelectionRange(...at);
  };
}

/** Demos are matched by file name, so clips are still found after the demo has moved. */
const demoName = (file) => (file || "").split(/[\\/]/).pop().toLowerCase();

function shownClips() {
  const f = state.filter;
  const since = playedSince(f.days);
  return state.library.filter(
    (c) =>
      (!f.mineOnly || c.linked) &&
      (f.kind === "all" || c.kinds.includes(f.kind)) &&
      (!f.map || mapName(c.map) === f.map) &&
      (!f.player || c.player === f.player) &&
      (!f.demo || demoName(c.demo) === demoName(f.demo)) &&
      c.demoTime >= since &&
      hasWords(f.q, `${c.title} ${c.player} R${c.round} ${mapName(c.map)} ${fmtDate(c.demoTime)} ${c.kinds.map((k) => KIND_LABEL[k] ?? k).join(" ")} ${c.tags.map(tagLabel).join(" ")} ${demoName(c.demo)}`),
  );
}

function clipFilters(shown) {
  const f = state.filter;
  const names = (key, of) => [...new Set([...state.library.map(of), f[key]])].filter(Boolean).sort((a, b) => a.localeCompare(b));
  const active = f.q || f.map || f.player || f.days || f.demo || f.mineOnly || f.kind !== "all";
  const total = plural(state.library.length, "clip");
  return h(
    "div",
    { class: "toolbar filters" },
    h("input", { type: "text", id: "clip-search", placeholder: "Search player, map, tag, date…", "aria-label": "Search clips", value: f.q, oninput: (e) => ((f.q = e.target.value), renderClipsDebounced()) }),
    filterSelect(f, "map", "Map", [["", "All maps"], ...names("map", (c) => mapName(c.map)).map((m) => [m, m])], renderClips),
    filterSelect(f, "player", "Player", [["", "All players"], ...names("player", (c) => c.player).map((p) => [p, p])], renderClips),
    filterSelect(f, "days", "Played", PLAYED, renderClips),
    active ? h("button", { class: "link", onclick: () => ((state.filter = noClipFilter()), renderClips()) }, "Clear") : null,
    h("span", { class: "sub count", role: "status" }, active ? `${shown.length} of ${total}` : total),
  );
}

/** Opens Clips with only this demo's. */
function showDemoClips(d) {
  state.filter = { ...noClipFilter(), demo: d.file };
  go("clips");
  window.scrollTo(0, 0);
}

function renderClips() {
  const f = state.filter;
  const kinds = ["all", "multikill", "clutch", "special", "kill", "lowlight", "custom"].filter((k) => k === "all" || state.library.some((c) => c.kinds.includes(k)));
  const shown = shownClips();
  const restoreTyping = keepTyping("clip-search");
  // Group by demo (one group per match).
  const groups = new Map();
  for (const c of shown) {
    if (!groups.has(c.demo)) groups.set(c.demo, []);
    groups.get(c.demo).push(c);
  }
  const view = document.getElementById("view");
  fill(view, 
    h("h2", {}, "Clips"),
    h("p", { class: "sub" }, `${plural(state.library.length, "clip")} from ${plural(new Set(state.library.map((c) => c.demo)).size, "match", "matches")}`),
    h(
      "div",
      { class: "toolbar" },
      h("div", { class: "chips" }, kinds.map((k) => h("button", { class: `chip ${f.kind === k ? "active" : ""}`, onclick: () => ((f.kind = k), renderClips()) }, k === "all" ? "All" : KIND_LABEL[k]))),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: f.mineOnly, onchange: (e) => ((f.mineOnly = e.target.checked), renderClips()) }), "Only mine"),
      h("div", { class: "grow" }),
      h("button", { onclick: () => api("POST", "/api/reveal", {}) }, "Open clips folder"),
    ),
    state.library.length ? clipFilters(shown) : null,
    f.demo
      ? h(
          "div",
          { class: "row only-demo" },
          h("span", {}, "Only clips from ", h("b", {}, f.demo.split(/[\\/]/).pop())),
          h("button", { class: "link", onclick: () => ((f.demo = ""), renderClips()) }, "Show all demos"),
          h("button", { class: "link", onclick: () => go("demos") }, "Back to Demos"),
        )
      : null,
    shown.length
      ? [...groups].map(([demo, list]) =>
          h(
            "section",
            { class: "match" },
            h("div", { class: "match-head" }, h("h3", {}, mapName(list[0].map)), h("span", {}, fmtDate(list[0].demoTime)), h("span", {}, demo.split(/[\\/]/).pop()),
              h("button", { disabled: !list[0].demoFile, title: list[0].demoFile ? "Watch the whole match in the 2D replay" : "This match's demo was deleted or moved", onclick: () => openReplay(list[0].demoFile, { back: "Back to clips" }) }, "2D Replay")),
            h("div", { class: "grid" }, list.map(clipCard)),
          ),
        )
      : h(
          "div",
          { class: "empty" },
          state.library.length
            ? h("p", {}, f.demo && !state.library.some((c) => demoName(c.demo) === demoName(f.demo)) ? "This demo's clips aren't in the clips folder anymore: they were deleted or moved." : "No clips match the search and filters.")
            : [
                h("p", {}, h("strong", {}, "No clips yet.")),
                h("p", {}, "Turn on Watch to clip new demos as they arrive, or pick highlights from a demo under Demos."),
                h("p", {}, h("button", { class: "primary", onclick: () => go("demos") }, "Go to Demos")),
              ],
        ),
  );
  restoreTyping();
}
let clipsTimer = 0;
function renderClipsDebounced() {
  clearTimeout(clipsTimer);
  clipsTimer = setTimeout(() => state.view === "clips" && renderClips(), 200);
}

/** Like loadLibrary, but only redraws when something changed (redrawing reloads every thumbnail). */
async function refreshLibrary() {
  const now = await api("GET", "/api/library");
  if (JSON.stringify(now) === JSON.stringify(state.library)) return;
  state.library = now;
  if (state.view === "clips") renderClips();
}

async function loadLibrary() {
  state.library = await api("GET", "/api/library");
  if (state.view === "clips") renderClips();
}

// ---------- demos view ----------
function demoBadge(d) {
  if (d.queued) return h("span", { class: "badge queued" }, "Queued");
  const j = d.job;
  if (!j) return h("span", { class: "badge new" }, "New");
  const label = { done: plural(d.clips, "clip"), "no-clips": "No highlights", skipped: "Not clipped", failed: `Failed (${j.attempts}/3)` }[j.status];
  if (j.status === "done" && !d.clips) return h("span", { class: "badge skipped", title: "Its clips were deleted or moved out of the clips folder" }, label);
  if (j.status === "done") return h("button", { class: "badge done", title: "Show this demo's clips", onclick: () => showDemoClips(d) }, label);
  return h("span", { class: `badge ${j.status}`, title: j.error ?? "" }, label);
}

const DEMO_STATUS = { new: "New", queued: "Queued", done: "Clipped", "no-clips": "No highlights", skipped: "Not clipped", failed: "Failed" };
const demoStatus = (d) => (d.queued ? "queued" : (d.job?.status ?? "new"));
const demoMapName = (d) => mapName(d.map || d.job?.map);

/** The demos that match the search and filters. Every word has to be in the name, map, date or status. */
function shownDemos() {
  const f = state.demoFilter;
  const since = playedSince(f.days);
  return state.demos.filter((d) => {
    if (f.map && demoMapName(d) !== f.map) return false;
    if (f.status && demoStatus(d) !== f.status) return false;
    if (f.source && (f.source === "bot") !== d.fromBot) return false;
    if (d.playedAt < since) return false;
    return hasWords(f.q, `${d.name} ${demoMapName(d)} ${fmtDate(d.playedAt)} ${DEMO_STATUS[demoStatus(d)]}`);
  });
}

function demoFilters(shown) {
  const f = state.demoFilter;
  const pick = (key, label, options) => filterSelect(f, key, label, options, renderDemos);
  // Only what's in the list, plus what's picked, so a filter can't vanish while it's on.
  const maps = [...new Set([...state.demos.map(demoMapName), f.map])].filter(Boolean).sort();
  const statuses = Object.keys(DEMO_STATUS).filter((s) => s === f.status || state.demos.some((d) => demoStatus(d) === s));
  const mixed = f.source || (state.demos.some((d) => d.fromBot) && state.demos.some((d) => !d.fromBot));
  const active = f.q || f.map || f.status || f.days || f.source;
  return h(
    "div",
    { class: "toolbar filters" },
    h("input", { type: "text", id: "demo-search", placeholder: "Search name, map, date…", "aria-label": "Search demos", value: f.q, oninput: (e) => ((f.q = e.target.value), renderDemos()) }),
    pick("map", "Map", [["", "All maps"], ...maps.map((m) => [m, m])]),
    pick("status", "Status", [["", "Any status"], ...statuses.map((s) => [s, DEMO_STATUS[s]])]),
    pick("days", "Played", PLAYED),
    mixed ? pick("source", "Source", [["", "All sources"], ["bot", "From the match bot"], ["other", "Other folders"]]) : null,
    active ? h("button", { class: "link", onclick: () => ((state.demoFilter = { q: "", map: "", status: "", days: 0, source: "" }), renderDemos()) }, "Clear") : null,
    h("span", { class: "sub count", role: "status" }, active ? `${shown.length} of ${plural(state.demos.length, "demo")}` : plural(state.demos.length, "demo")),
  );
}

async function deleteDemo(d) {
  const bot = d.fromBot ? "\n\nThe match bot won't download it again." : "";
  if (!confirm(`Delete this demo?\n\n${[demoMapName(d), fmtDate(d.playedAt)].filter(Boolean).join(", ")}\n${d.name}\n\nIt goes to the Recycle Bin (network drives delete it for good). Clips you made from it stay.${bot}`)) return;
  try {
    await api("POST", "/api/demos/delete", { file: d.file });
  } catch (e) {
    alert(e.message);
  }
  await loadDemos();
}

function renderDemos() {
  const view = document.getElementById("view");
  const shown = shownDemos();
  const restoreTyping = keepTyping("demo-search");
  const folders = state.settings?.effective.folders ?? [];
  fill(view, 
    h("h2", {}, "Demos"),
    h("p", { class: "sub" }, `In ${folders.length === 1 ? "your demo folder" : `your ${folders.length} demo folders`} and their replays folders. Newest first.`),
    h(
      "div",
      { class: "toolbar" },
      h("button", { onclick: () => loadDemos() }, "Refresh"),
      h(
        "button",
        {
          onclick: async () => {
            const { path } = await api("POST", "/api/pick", { kind: "demo" });
            if (path) openPicker(path);
          },
        },
        "Open another demo…",
      ),
      h("div", { class: "grow" }),
      h("button", { class: "link", onclick: () => go("settings") }, "Change folders"),
    ),
    state.demos.length ? demoFilters(shown) : null,
    state.demos.length && !shown.length
      ? h("div", { class: "empty" }, h("p", {}, "No demos match the search and filters."))
      : state.demos.length
      ? h(
          "table",
          {},
          h("thead", {}, h("tr", {}, h("th", {}, "Demo"), h("th", {}, "Map"), h("th", {}, "Played"), h("th", {}, "Size"), h("th", {}, "Status"), h("th", {}))),
          h(
            "tbody",
            {},
            shown.map((d) =>
              h(
                "tr",
                {},
                h("td", { class: "name" }, d.name),
                h("td", {}, mapName(d.map || d.job?.map) || "—"),
                h("td", { title: d.playedAt !== d.mtime ? `Played ${new Date(d.playedAt).toLocaleString()}\nDownloaded ${new Date(d.mtime).toLocaleString()}` : "" }, fmtDate(d.playedAt)),
                h("td", {}, fmtSize(d.size)),
                h("td", {}, demoBadge(d)),
                h(
                  "td",
                  { class: "actions" },
                  h("button", { onclick: () => openReplay(d.file) }, "2D Replay"),
                  cs2Button(() => ({ file: d.file, steamid: state.settings?.effective.linkedSteamId })),
                  h("button", { class: "primary", onclick: () => openPicker(d.file) }, "Highlights…"),
                  h(
                    "button",
                    {
                      disabled: d.queued,
                      title: "Record the best highlights automatically, like the watcher does",
                      onclick: async () => {
                        await api("POST", "/api/record", { file: d.file, clipIds: null });
                        await loadDemos();
                      },
                    },
                    "Auto-clip",
                  ),
                  h("button", { class: "danger", disabled: d.queued, title: "Delete this demo; its clips stay", onclick: () => deleteDemo(d) }, "Delete"),
                ),
              ),
            ),
          ),
        )
      : h("div", { class: "empty" }, h("p", {}, "No demos found in your folders."), h("p", {}, h("button", { class: "primary", onclick: () => go("settings") }, "Add a demo folder"))),
  );
  restoreTyping();
}

/** "Open in CS2": `target` gives { file, tick, steamid } when it's clicked. */
function cs2Button(target) {
  const v = state.status?.viewer;
  const wait = !!v && v.state !== "open";
  return h(
    "button",
    {
      class: "open-cs2",
      disabled: wait,
      title: "Play the demo in the game from the player's view. CS2 starts in offline (-insecure) mode and closes when you leave the demo.",
      onclick: async () => {
        cs2Error = null;
        try {
          await api("POST", "/api/cs2/open", target());
        } catch (e) {
          cs2Error = e.message;
          toast(`Open in CS2: ${e.message}`);
          renderStatus();
        }
      },
    },
    "Open in CS2",
  );
}

async function refreshDemos() {
  const now = await api("GET", "/api/demos");
  if (JSON.stringify(now) === JSON.stringify(state.demos)) return;
  state.demos = now;
  if (state.view === "demos") renderDemos();
}

async function loadDemos() {
  state.demos = await api("GET", "/api/demos");
  if (state.view === "demos") renderDemos();
}

async function openPicker(file, replayMoment) {
  loadEncoders();
  const name = file.split(/[\\/]/).pop();
  const loading = h("div", { class: "dialog" },
    h("div", { class: "dialog-head" }, h("h3", {}, name), h("button", { onclick: closeModal }, "Close")),
    h("div", { class: "dialog-body", role: "status" }, "Reading the demo…"));
  openModal(loading);
  let plan;
  try {
    plan = await api("POST", "/api/plan", { file });
  } catch (e) {
    if (!modal.contains(loading)) return;
    openModal(h("div", { class: "dialog" },
      h("div", { class: "dialog-head" }, h("h3", {}, name),
        h("button", { onclick: () => openReplay(file) }, "2D Replay"),
        h("button", { onclick: closeModal }, "Close")),
      h("div", { class: "dialog-body", role: "alert" }, e.message)));
    return;
  }
  const tr = plan.tickRate || 64;

  // This job's recording settings: a copy of the saved ones that can be changed for this job only.
  if (!state.settings) await loadSettings();
  if (!modal.contains(loading)) return;
  const jobRec = jobRecording(state.settings.settings.record, () => render());
  let jobOpen = false;
  pickerRefresh = () => !modal.classList.contains("hidden") && modal.querySelector(".job-rec") && render();
  const { changes: jobChanges, count: changedCount, panel: jobPanel } = jobRec;
  const nameOf = new Map(plan.players.map((p) => [p.steamid, p.name]));
  const linkedIn = plan.players.some((p) => p.steamid === plan.linkedSteamId);
  const recordedIds = new Set(plan.recordedIds ?? plan.clips.filter((c) => c.recorded).map((c) => c.id));
  const roundOf = (n) => plan.rounds.find((r) => r.number === n);
  const zeroOf = (r) => (r.freezeEndTick > 0 ? r.freezeEndTick : r.startTick);
  const clock = (r, tick) => {
    const s = Math.round((tick - zeroOf(r)) / tr);
    return `${s < 0 ? "-" : ""}${fmtLen(Math.abs(s))}`;
  };
  const lengthOf = (it) => it.parts.reduce((t, p) => t + (p.endTick - p.startTick) / tr, 0);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Every clip the dialog knows: the automatic highlights (times can be changed) and ones made on the timeline.
  const items = new Map();
  for (const c of plan.clips) items.set(c.id, { ...c, parts: c.parts.map((p) => ({ ...p })), custom: false, edited: false });
  const picked = new Set(plan.clips.filter((c) => c.linked && !c.recorded).map((c) => c.id));
  let who = linkedIn ? plan.linkedSteamId : "all";
  let selected = null;
  let nextCustom = 1;
  const mine = (it) => who === "all" || it.steamid === who;
  const firstRound = () => {
    const it = [...items.values()].find((i) => mine(i) && picked.has(i.id)) ?? [...items.values()].find(mine);
    if (it) return it.round;
    const r = plan.rounds.find((x) => x.kills.some((k) => who === "all" || k.attacker === who || k.victim === who));
    return (r ?? plan.rounds[0])?.number ?? 1;
  };
  let focus = firstRound();
  let replayNote = "";

  const addReplayMoment = ({ tick, steamid }) => {
    // The replay parser can omit warm-up and restarted rounds. Match on the demo tick.
    const round = plan.rounds.find((r) => tick >= r.startTick && tick <= r.lastTick);
    if (!round || round.lastTick - round.startTick < tr || !nameOf.has(steamid) || !round.teams[steamid]) {
      replayNote = "This player has no recordable POV at that point. Try another player or moment.";
      render();
      return;
    }
    replayNote = "";
    focus = round.number;
    who = steamid;
    addAround(round, steamid, tick, []);
  };

  /** Clips marked on the 2D replay's timeline, kept exactly as marked. */
  const addReplayClips = (clips) => {
    const skipped = [];
    let last = null;
    for (const c of clips) {
      const round = plan.rounds.find((r) => c.startTick >= r.startTick && c.startTick <= r.lastTick);
      if (!round || !nameOf.has(c.steamid) || !round.teams[c.steamid]) {
        skipped.push(c);
        continue;
      }
      const startTick = clamp(c.startTick, round.startTick, round.lastTick - tr);
      const endTick = clamp(c.endTick, startTick + tr, round.lastTick);
      const id = `custom-${nextCustom++}`;
      items.set(id, { id, steamid: c.steamid, player: nameOf.get(c.steamid) ?? "?", linked: c.steamid === plan.linkedSteamId, round: round.number, kinds: ["custom"], tags: [], parts: [{ startTick, endTick }], custom: true, edited: true });
      picked.add(id);
      last = items.get(id);
    }
    replayNote = skipped.length ? `${plural(skipped.length, "clip")} from the replay had no recordable POV and ${skipped.length === 1 ? "was" : "were"} left out.` : "";
    if (last) {
      selected = last.id;
      focus = last.round;
      if (who !== "all" && clips.some((c) => c.steamid !== who)) who = "all";
      else if (who !== "all") who = last.steamid;
    }
    render();
  };

  const markEdited = (it) => {
    if (it.custom) return;
    const orig = plan.clips.find((c) => c.id === it.id).parts;
    it.edited = it.parts.length !== orig.length || it.parts.some((p, i) => p.startTick !== orig[i].startTick || p.endTick !== orig[i].endTick);
  };

  /** A new clip around a kill or death, padded like the automatic ones. */
  const addAround = (r, steamid, tick, tags) => {
    const before = Math.round(plan.padBeforeSec * tr);
    const after = Math.round(plan.padAfterSec * tr);
    let startTick = clamp(tick - before, r.startTick, r.lastTick - tr);
    let endTick = clamp(tick + after, startTick + tr, r.lastTick);
    const id = `custom-${nextCustom++}`;
    items.set(id, { id, steamid, player: nameOf.get(steamid) ?? "?", linked: steamid === plan.linkedSteamId, round: r.number, kinds: ["custom"], tags, parts: [{ startTick, endTick }], custom: true, edited: true });
    picked.add(id);
    selected = id;
    render();
  };

  /** One clip out of several by the same player in a round: every part, joined where they touch. */
  const combine = (r, clips) => {
    const parts = [];
    for (const p of clips.flatMap((c) => c.parts).sort((a, b) => a.startTick - b.startTick)) {
      const last = parts.at(-1);
      if (last && p.startTick <= last.endTick) last.endTick = Math.max(last.endTick, p.endTick);
      else parts.push({ ...p });
    }
    if (parts.length > 8 || lengthOf({ parts }) > 180) {
      replayNote = "Those clips are too long together: a clip can have up to 8 parts and 3 minutes.";
      return render();
    }
    replayNote = "";
    const { steamid, player, linked } = clips[0];
    const kills = r.kills.filter((k) => k.attacker === steamid && k.victim !== steamid && r.teams[k.victim] !== r.teams[steamid] && parts.some((p) => k.tick >= p.startTick && k.tick <= p.endTick)).length;
    const tags = new Set(clips.flatMap((c) => c.tags).filter((t) => !/^(\dk|ace|kill)$/.test(t) && (t !== "all headshots" || clips.every((c) => c.tags.includes(t)))));
    const id = `custom-${nextCustom++}`;
    const kinds = [...new Set(clips.flatMap((c) => c.kinds))];
    items.set(id, { id, steamid, player, linked, round: r.number, kinds, tags: [...(kills > 1 ? [kills >= 5 ? "ace" : `${kills}k`] : []), ...tags].slice(0, 8), parts, custom: true, edited: true, from: clips });
    for (const c of clips) items.delete(c.id), picked.delete(c.id);
    picked.add(id);
    selected = id;
    render();
  };

  const separate = (it) => {
    items.delete(it.id);
    picked.delete(it.id);
    for (const c of it.from) items.set(c.id, c), picked.add(c.id);
    selected = null;
    render();
  };

  /** Combine buttons for the round on screen, one for each player with several clips in it. */
  const combineRow = (r) => {
    const by = new Map();
    for (const it of items.values()) if (it.round === r.number && mine(it)) by.set(it.steamid, [...(by.get(it.steamid) ?? []), it]);
    const buttons = [...by.values()].map((all) => {
      const ticked = all.filter((it) => picked.has(it.id));
      if (all.length < 2 || (who === "all" && ticked.length < 2)) return null;
      return h("button", { disabled: ticked.length < 2, title: ticked.length < 2 ? "Tick two or more clips from this round first" : "Record them as one clip", onclick: () => combine(r, ticked) },
        ticked.length < 2 ? "Combine clips" : `Combine ${ticked.length} clips${who === "all" ? ` of ${all[0].player}` : ""}`);
    }).filter(Boolean);
    return buttons.length ? h("div", { class: "tl-combine" }, buttons) : null;
  };

  const killText = (r, k) => `${clock(r, k.tick)}  ${k.attacker ? nameOf.get(k.attacker) ?? "?" : "World"} killed ${nameOf.get(k.victim) ?? "?"} (${tagLabel(k.weapon)}${k.headshot ? ", headshot" : ""})`;

  const roundStrip = () =>
    h(
      "div",
      { class: "tl-rounds" },
      plan.rounds.map((r) => {
        const kills = who === "all" ? 0 : r.kills.filter((k) => k.attacker === who && k.victim !== who && r.teams[k.victim] !== r.teams[who]).length;
        const died = who !== "all" && r.kills.some((k) => k.victim === who);
        const clips = [...items.values()].filter((i) => i.round === r.number && mine(i));
        const chosen = clips.some((i) => picked.has(i.id));
        return h(
          "button",
          {
            class: `tl-r ${r.number === focus ? "active" : ""} ${r.winner === 2 ? "w-t" : r.winner === 3 ? "w-ct" : ""} ${chosen ? "chosen" : clips.length ? "has" : ""}`,
            title: `Round ${r.number}${who !== "all" ? `: ${plural(kills, "kill")}${died ? ", died" : ""}` : ""}${clips.length ? `, ${plural(clips.length, "highlight")}` : ""}`,
            onclick: () => ((focus = r.number), render()),
          },
          h("span", { class: "n" }, r.number),
          h("span", { class: "pips" }, Array.from({ length: Math.min(kills, 5) }, () => h("i", { class: "k" })), died ? h("i", { class: "d" }) : null),
        );
      }),
    );

  /** Where a round's timeline starts: a few seconds of freeze time, not all of it. */
  const viewStart = (r) => Math.max(r.startTick, Math.min(r.freezeEndTick > 0 ? r.freezeEndTick : r.startTick, ...[...items.values()].filter((i) => i.round === r.number && mine(i)).map((i) => i.parts[0].startTick)) - 5 * tr);

  const roundView = (r) => {
    const lo = viewStart(r);
    const hi = r.lastTick;
    const span = Math.max(1, hi - lo);
    const pct = (t) => `${((t - lo) / span) * 100}%`;
    const width = (a, b) => `${((b - a) / span) * 100}%`;
    const marks = h("div", { class: "tl-track marks" });
    const clipTrack = h("div", { class: "tl-track clips" });

    if (r.freezeEndTick > lo) marks.append(h("div", { class: "tl-freeze", style: `left:0;width:${width(lo, r.freezeEndTick)}`, title: "Freeze time" }));
    if (r.endTick > 0 && r.endTick < hi) marks.append(h("div", { class: "tl-end", style: `left:${pct(r.endTick)}`, title: `Round over at ${clock(r, r.endTick)}` }));
    for (const k of r.kills) {
      let cls = "other";
      if (who === "all") cls = r.teams[k.attacker] === 2 ? "t" : "ct";
      else if (k.victim === who) cls = "death";
      else if (k.attacker === who) cls = r.teams[k.victim] === r.teams[who] ? "tk" : "kill";
      // Clicking makes a clip seen by the chosen player; with all players, by the killer (or the victim of a fall).
      const follow = who !== "all" ? who : k.attacker && nameOf.has(k.attacker) ? k.attacker : k.victim;
      const tags = cls === "death" ? ["death", k.weapon] : follow === k.attacker ? ["kill", k.weapon, ...(k.headshot ? ["hs"] : [])] : [k.weapon];
      marks.append(
        h("button", {
          class: `tl-mark ${cls}`,
          style: `left:${pct(k.tick)}`,
          title: `${killText(r, k)}\nClick to clip it${who === "all" ? ` from ${nameOf.get(follow) ?? "?"}'s view` : ""}`,
          onclick: () => addAround(r, follow, k.tick, tags.filter(Boolean)),
        }),
      );
    }

    // Clips in lanes so overlapping ones don't cover each other.
    const here = [...items.values()].filter((i) => i.round === r.number && mine(i)).sort((a, b) => a.parts[0].startTick - b.parts[0].startTick);
    const laneEnds = [];
    for (const it of here) {
      const start = it.parts[0].startTick;
      const end = it.parts.at(-1).endTick;
      let lane = laneEnds.findIndex((e) => e <= start);
      if (lane < 0) lane = laneEnds.push(0) - 1;
      laneEnds[lane] = end;
      it.parts.forEach((p, pi) => {
        const box = h(
          "div",
          {
            class: `tl-clip ${picked.has(it.id) ? "picked" : ""} ${selected === it.id ? "sel" : ""} ${it.custom ? "custom" : ""}`,
            style: `left:${pct(p.startTick)};width:${width(p.startTick, p.endTick)};top:${lane * 26 + 3}px`,
            title: `${it.player}: ${it.title ?? it.tags.join(", ")}\n${clock(r, p.startTick)} – ${clock(r, p.endTick)}\nDrag to move, drag the edges to trim`,
          },
          h("span", { class: "hd l" }),
          h("span", { class: "lbl" }, it.from ? "Combined" : it.custom ? "Custom" : KIND_LABEL[it.kinds[0]] ?? ""),
          h("span", { class: "hd r" }),
        );
        box.addEventListener("pointerdown", (ev) => {
          ev.preventDefault();
          const edge = ev.target.classList.contains("l") ? "l" : ev.target.classList.contains("r") ? "r" : "m";
          const rect = clipTrack.getBoundingClientRect();
          const x0 = ev.clientX;
          const s0 = p.startTick;
          const e0 = p.endTick;
          const before = pi > 0 ? it.parts[pi - 1].endTick : lo;
          const after = pi < it.parts.length - 1 ? it.parts[pi + 1].startTick : r.lastTick;
          let moved = false;
          box.setPointerCapture(ev.pointerId);
          const move = (e) => {
            if (!moved && Math.abs(e.clientX - x0) < 3) return;
            moved = true;
            const d = Math.round(((e.clientX - x0) / rect.width) * span);
            if (edge === "l") p.startTick = clamp(s0 + d, before, e0 - tr);
            else if (edge === "r") p.endTick = clamp(e0 + d, s0 + tr, after);
            else {
              const shift = clamp(d, before - s0, after - e0);
              p.startTick = s0 + shift;
              p.endTick = e0 + shift;
            }
            box.style.left = pct(p.startTick);
            box.style.width = width(p.startTick, p.endTick);
          };
          const up = () => {
            box.removeEventListener("pointermove", move);
            box.removeEventListener("pointerup", up);
            box.removeEventListener("pointercancel", up);
            markEdited(it);
            if (moved) picked.add(it.id);
            selected = it.id;
            render();
          };
          box.addEventListener("pointermove", move);
          box.addEventListener("pointerup", up);
          box.addEventListener("pointercancel", up);
        });
        clipTrack.append(box);
      });
    }
    clipTrack.style.height = `${Math.max(1, laneEnds.length) * 26 + 6}px`;

    const axis = h("div", { class: "tl-axis" });
    const zero = zeroOf(r);
    for (let t = zero; t <= hi; t += 10 * tr) axis.append(h("span", { style: `left:${pct(t)}` }, clock(r, t)));

    return h(
      "div",
      { class: "tl-round" },
      h(
        "div",
        { class: "tl-head" },
        h("strong", {}, `Round ${r.number}`),
        h("span", { class: `win ${r.winner === 2 ? "t" : r.winner === 3 ? "ct" : ""}` }, r.winner === 2 ? "T win" : r.winner === 3 ? "CT win" : ""),
        h("div", { class: "grow" }),
        h(
          "span",
          { class: "legend" },
          who === "all"
            ? [h("i", { class: "tl-dot t" }), "T kill ", h("i", { class: "tl-dot ct" }), "CT kill"]
            : [h("i", { class: "tl-dot kill" }), "kill ", h("i", { class: "tl-dot death" }), "death ", h("i", { class: "tl-dot other" }), "other kills"],
          " · click one to clip it",
        ),
        h("button", { disabled: r.number <= plan.rounds[0].number, onclick: () => ((focus = r.number - 1), render()) }, "‹"),
        h("button", { disabled: r.number >= plan.rounds.at(-1).number, onclick: () => ((focus = r.number + 1), render()) }, "›"),
      ),
      marks,
      clipTrack,
      axis,
    );
  };

  const editor = () => {
    const it = selected && items.get(selected);
    if (!it || it.round !== focus) return null;
    const r = roundOf(it.round);
    const zero = zeroOf(r);
    const secInput = (p, pi, key) =>
      h("input", {
        type: "number",
        step: 0.5,
        value: ((p[key] - zero) / tr).toFixed(1),
        onchange: (e) => {
          const t = Math.round(zero + Number(e.target.value) * tr);
          if (!Number.isFinite(t)) return render();
          const before = pi > 0 ? it.parts[pi - 1].endTick : r.startTick;
          const after = pi < it.parts.length - 1 ? it.parts[pi + 1].startTick : r.lastTick;
          if (key === "startTick") p.startTick = clamp(t, before, p.endTick - tr);
          else p.endTick = clamp(t, p.startTick + tr, after);
          markEdited(it);
          picked.add(it.id);
          render();
        },
      });
    return h(
      "div",
      { class: "tl-edit" },
      h("strong", {}, it.player, " "),
      kindChips(it.kinds, it.tags),
      it.parts.map((p, pi) => h("span", { class: "part" }, it.parts.length > 1 ? `Part ${pi + 1}` : "From", secInput(p, pi, "startTick"), "to", secInput(p, pi, "endTick"), "s")),
      h("span", { class: "meta" }, fmtLen(lengthOf(it))),
      h("div", { class: "grow" }),
      !it.custom && it.edited
        ? h(
            "button",
            {
              onclick: () => {
                it.parts = plan.clips.find((c) => c.id === it.id).parts.map((p) => ({ ...p }));
                it.edited = false;
                render();
              },
            },
            "Reset times",
          )
        : null,
      it.from ? h("button", { onclick: () => separate(it) }, "Separate again") : null,
      it.custom && !it.from ? h("button", { class: "danger", onclick: () => (items.delete(it.id), picked.delete(it.id), (selected = null), render()) }, "Remove") : null,
    );
  };

  const playerSelect = () =>
    h(
      "select",
      { onchange: (e) => ((who = e.target.value), (selected = null), (focus = firstRound()), render()) },
      [
        ...plan.players.filter((p) => p.steamid === plan.linkedSteamId).map((p) => [p.steamid, `${p.name} (you)`]),
        ...plan.players.filter((p) => p.steamid !== plan.linkedSteamId).sort((a, b) => a.name.localeCompare(b.name)).map((p) => [p.steamid, p.name]),
        ["all", "All players"],
      ].map(([v, label]) => h("option", { value: v, selected: v === who }, label)),
    );

  const render = () => {
    const list = [...items.values()].filter(mine).sort((a, b) => a.round - b.round || a.parts[0].startTick - b.parts[0].startTick);
    const chosen = [...items.values()].filter((i) => picked.has(i.id));
    const again = chosen.filter((i) => recordedIds.has(i.id)).length;
    const secs = chosen.reduce((s, i) => s + lengthOf(i), 0);
    const r = roundOf(focus) ?? plan.rounds[0];
    const scroll = modal.querySelector(".dialog-body")?.scrollTop ?? 0;
    openModal(
      h(
        "div",
        { class: "dialog" },
        h(
          "div",
          { class: "dialog-head" },
          h("h3", {}, mapName(plan.map), " ", h("span", { class: "name" }, name)),
          h("button", { onclick: () => {
            const clip = items.get(selected);
            openReplay(file, { tick: clip?.parts[0]?.startTick ?? r?.freezeEndTick, steamid: clip?.steamid ?? (who === "all" ? undefined : who), onClip: addReplayMoment, onClips: addReplayClips });
          } }, "2D Replay"),
          cs2Button(() => {
            const clip = items.get(selected);
            return { file, tick: clip?.parts[0]?.startTick ?? r?.freezeEndTick, steamid: clip?.steamid ?? (who === "all" ? undefined : who) };
          }),
          h("button", { onclick: closeModal }, "Close"),
        ),
        h(
          "div",
          { class: "dialog-body" },
          h(
            "div",
            { class: "toolbar" },
            h("label", { class: "check" }, "Player ", playerSelect()),
            h("div", { class: "grow" }),
            h(
              "button",
              { class: jobOpen ? "active" : "", onclick: () => ((jobOpen = !jobOpen), render()), title: "Change recording settings for this job only" },
              "Recording settings",
              changedCount() ? h("span", { class: "badge" }, changedCount()) : null,
              jobOpen ? " ▴" : " ▾",
            ),
            h("button", { onclick: () => (list.forEach((c) => !recordedIds.has(c.id) && picked.add(c.id)), render()) }, "Select all"),
            h("button", { onclick: () => (list.forEach((c) => picked.delete(c.id)), render()) }, "Select none"),
          ),
          jobOpen ? jobPanel() : null,
          replayNote ? h("p", { role: "status", class: "bad" }, replayNote) : null,
          !linkedIn ? h("p", { class: "sub" }, "Your account isn't in this match, so every player is shown.") : null,
          plan.rounds.length ? [roundStrip(), roundView(r), combineRow(r), editor()] : null,
          list.length
            ? h(
                "div",
                { class: "pick-list" },
                list.map((c) =>
                  h(
                    "div",
                    {
                      class: `pick ${recordedIds.has(c.id) ? "done" : ""} ${selected === c.id ? "sel" : ""}`,
                      onclick: (e) => {
                        if (e.target.tagName === "INPUT") return;
                        focus = c.round;
                        selected = c.id;
                        render();
                      },
                    },
                    h("input", { type: "checkbox", checked: picked.has(c.id), onchange: (e) => (e.target.checked ? picked.add(c.id) : picked.delete(c.id), render()) }),
                    h("span", { class: "meta" }, `Round ${c.round}`),
                    h("div", {}, h("div", { class: "who" }, c.player, c.linked ? " (you)" : ""), kindChips(c.kinds, c.tags)),
                    h("span", { class: "meta" }, recordedIds.has(c.id) ? "recorded" : c.edited && !c.custom ? "new times" : c.parts.length > 1 ? `${c.parts.length} parts` : ""),
                    h("span", { class: "meta" }, fmtLen(lengthOf(c))),
                  ),
                ),
              )
            : h("div", { class: "empty" }, h("p", {}, "No highlights for this player with the current settings."), h("p", {}, "Click a kill or death on the timeline to clip it.")),
        ),
        h(
          "div",
          { class: "dialog-foot" },
          h(
            "div",
            { class: "grow" },
            picked.size ? `${plural(picked.size, "clip")}, about ${fmtLen(secs)} of video` : "Nothing selected",
            changedCount() ? ` · own recording settings (${plural(changedCount(), "change")})` : "",
          ),
          again
            ? h(
                "div",
                { class: "again" },
                recCheck(jobRec.ctx, "replaceClips", `Replace the old ${again === 1 ? "clip" : "clips"}`),
                h("span", { class: "note" }, `${again} already recorded`),
              )
            : null,
          h(
            "button",
            {
              class: "primary",
              disabled: !picked.size,
              onclick: async (e) => {
                const clipIds = chosen.filter((i) => !i.custom && !i.edited).map((i) => i.id);
                const edits = chosen
                  .filter((i) => i.custom || i.edited)
                  .map((i) => ({ base: i.custom ? undefined : i.id, steamid: i.steamid, round: i.round, parts: i.parts, tags: i.custom ? i.tags : undefined, kinds: i.from ? i.kinds : undefined }));
                e.target.disabled = true;
                try {
                  const changes = jobChanges();
                  await api("POST", "/api/record", { file, clipIds, edits, record: Object.keys(changes).length ? changes : undefined });
                  closeModal();
                  await loadDemos();
                } catch (err) {
                  e.target.disabled = false;
                  toast(`Couldn't queue the clips: ${err.message}`);
                  const note = e.target.closest(".dialog-foot")?.querySelector(".grow");
                  if (note) (note.textContent = err.message), note.classList.add("bad");
                }
              },
            },
            "Record selected",
          ),
        ),
      ),
    );
    const body = modal.querySelector(".dialog-body");
    if (body) body.scrollTop = scroll;
  };
  if (replayMoment?.clips) addReplayClips(replayMoment.clips);
  else if (replayMoment) addReplayMoment(replayMoment);
  else render();
}

/**
 * Recording settings for one job: a copy of the saved ones (`baseRecord`) that can be changed for
 * that job only. `rerender` redraws whatever shows the panel.
 */
function jobRecording(baseRecord, rerender) {
  let job = structuredClone(baseRecord);
  const setKey = (o, k, v) => {
    const ks = k.split(".");
    const last = ks.pop();
    ks.reduce((x, p) => x[p], o)[last] = v;
  };
  const jobCtx = { r: job, base: baseRecord, set: (k, v) => (setKey(job, k, v), rerender()), redraw: () => rerender(), id: "job" };
  /** What this job changes, as the server takes it. */
  const changes = () => {
    const out = {};
    for (const k of ["resolution", "width", "height", "stretch", "fps", "codec", "encoder", "rateMode", "crf", "videoKbps", "maxClipMB", "audioKbps", "musicKit", "musicRoundWin", "trueView", "hideGame", "replaceClips"])
      if (JSON.stringify(job[k]) !== JSON.stringify(baseRecord[k])) out[k] = job[k];
    const hud = {};
    for (const k of Object.keys(baseRecord.hud)) if (job.hud[k] !== baseRecord.hud[k]) hud[k] = job.hud[k];
    if (Object.keys(hud).length) out.hud = hud;
    const vm = {};
    for (const k of Object.keys(baseRecord.viewmodel)) if (job.viewmodel[k] !== baseRecord.viewmodel[k]) vm[k] = job.viewmodel[k];
    if (Object.keys(vm).length) out.viewmodel = vm;
    return out;
  };
  const count = () => {
    const c = changes();
    return Object.keys(c).filter((k) => k !== "hud" && k !== "viewmodel").length + Object.keys(c.hud ?? {}).length + Object.keys(c.viewmodel ?? {}).length;
  };
  const panel = (title = "Recording settings for this job") => {
    const n = count();
    return h(
      "div",
      { class: "job-rec" },
      h(
        "div",
        { class: "job-head" },
        h("strong", {}, title),
        h("span", { class: "note" }, n ? `${plural(n, "setting")} changed from your saved settings, marked in orange` : "Same as your saved settings (Settings → Recording). Changes here are for this job only."),
        h("div", { class: "grow" }),
        h(
          "button",
          {
            disabled: !n,
            onclick: () => {
              job = structuredClone(baseRecord);
              jobCtx.r = job;
              rerender();
            },
          },
          "Reset to saved settings",
        ),
      ),
      recordRows(jobCtx),
      h("div", { class: "job-sub" }, "On screen in clips"),
      hudRows(jobCtx),
    );
  };
  return { changes, count, panel, ctx: jobCtx };
}

// ---------- settings view ----------
let draft = null;

function num(path, min, max, step = 1) {
  return h("input", {
    type: "number",
    min,
    max,
    step,
    value: get(path),
    onchange: (e) => set(path, Math.min(max, Math.max(min, Number(e.target.value) || min))),
  });
}
function check(path, label) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!get(path), onchange: (e) => set(path, e.target.checked) }), label);
}
function get(path) {
  return path.split(".").reduce((o, k) => o?.[k], draft);
}
function set(path, value) {
  saving.error = null;
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], draft)[last] = value;
  renderSettings();
}
const RES_PRESETS = [
  ["1920x1080", "1920 × 1080 (16:9)"],
  ["2560x1440", "2560 × 1440 (16:9)"],
  ["1280x720", "1280 × 720 (16:9)"],
  ["1440x1080", "1440 × 1080 (4:3)"],
  ["1280x960", "1280 × 960 (4:3)"],
  ["1024x768", "1024 × 768 (4:3)"],
];

function text(path, attrs = {}) {
  return h("input", { type: "text", value: get(path) ?? "", spellcheck: false, autocomplete: "off", oninput: (e) => (keys(path).obj[keys(path).last] = e.target.value), onchange: () => renderSettings(), ...attrs });
}
function keys(path) {
  const k = path.split(".");
  const last = k.pop();
  return { obj: k.reduce((o, x) => o[x], draft), last };
}

const STRETCH_RATIOS = { "16:9": 16 / 9, "16:10": 16 / 10, "21:9": 43 / 18 };
/** What the stretch does with these settings (the same sums as src/stretch.ts). */
function stretchNote(r) {
  if (r.stretch === "off") return "4:3 stays 4:3, as recorded";
  const eff = state.settings?.effective ?? {};
  const src = r.resolution === "fixed" ? { width: r.width, height: r.height } : eff.gameSize;
  if (!src) return "";
  const even = (n) => 2 * Math.round(n / 2);
  const ratio = STRETCH_RATIOS[r.stretch] ?? 16 / 9;
  const to =
    r.stretch === "monitor" && eff.monitor
      ? { width: even(eff.monitor.width), height: even(eff.monitor.height) }
      : Math.abs(src.width / src.height / ratio - 1) < 0.005
        ? src
        : src.width / src.height < ratio
          ? { width: even(src.height * ratio), height: even(src.height) }
          : { width: even(src.width), height: even(src.width / ratio) };
  const size = (s) => `${s.width} × ${s.height}`;
  return to.width === src.width && to.height === src.height ? `no change: clips are already ${size(src)}` : `${size(src)} → ${size(to)}`;
}

/** Re-renders the open highlights picker (its recording panel lists encoders too). */
let pickerRefresh = null;

/** Encoders that work on this PC (null while checking). */
let encoders;
function loadEncoders() {
  if (encoders !== undefined) return;
  encoders = null;
  api("GET", "/api/encoders")
    .then((list) => (encoders = list))
    .catch(() => (encoders = [{ encoder: "cpu", codecs: ["h264", "hevc"], label: "CPU (x264 / x265)" }]))
    .finally(() => {
      if (state.view === "settings") renderSettings();
      pickerRefresh?.();
    });
}

function qualityLabel(q) {
  return q <= 16 ? "Near lossless" : q <= 19 ? "Very high" : q <= 23 ? "High" : q <= 26 ? "Medium" : "Low";
}

const AUDIO_KBPS = [96, 128, 160, 192, 256, 320];
const VIDEO_MBPS = [4, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 130, 160];
const nearestIndex = (list, v) => list.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(list[best] - v) ? i : best), 0);

/** Whether Advanced is open (null: open only if something is set there). */
let advancedOpen = null;

function advancedSection() {
  const r = draft.record;
  const argsProblem = r.customArgs.includes('"') ? "Double quotes can't be used; write {QUOTE} where ffmpeg needs one." : /AFX_OUTPUT_FILE/.test(r.customArgs) ? "Leave out the output file; it's added for you." : null;
  return h(
    "details",
    { class: "section advanced", open: advancedOpen ?? !!(r.customArgs.trim() || r.launchOptions.trim()), ontoggle: (e) => (advancedOpen = e.target.open) },
    h("summary", {}, h("h3", {}, "Advanced")),
    h("p", { class: "hint" }, "For ffmpeg and CS2 options the settings above don't cover. Leave empty to use the settings above."),
    h("div", { class: "row" }, h("label", { class: "l" }, "Custom ffmpeg options")),
    h("div", { class: "row" }, text("record.customArgs", { class: "wide mono", placeholder: "-c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p" })),
    h(
      "div",
      { class: "row" },
      argsProblem
        ? h("span", { class: "bad" }, argsProblem)
        : h("span", { class: "note" }, "Video options passed to HLAE's ffmpeg, replacing codec, encoder and quality. The output file is added; audio is added afterwards as AAC."),
    ),
    h("div", { class: "row" }, h("label", { class: "l" }, "Extra CS2 launch options")),
    h("div", { class: "row" }, text("record.launchOptions", { class: "wide mono", placeholder: "-threads 8 +exec democlip.cfg" })),
    h(
      "div",
      { class: "row" },
      r.launchOptions.includes('"')
        ? h("span", { class: "bad" }, "Double quotes can't be used here.")
        : h("span", { class: "note" }, "Added when the clipper starts CS2 (not when it reuses one that's already open)."),
    ),
  );
}

/** Max clip size choices for "File size limit" (MB). */
const SIZE_MB = [5, 8, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500];

/** Video bitrate that keeps a clip of `seconds` under `mb` with this audio (as src/encode.ts picks it). */
function sizeVideoKbps(mb, seconds, audioKbps) {
  return Math.max(300, Math.floor((mb * 8000 * 0.95) / Math.max(1, seconds) - audioKbps - 8));
}

/**
 * Where recording controls read and write: the Settings page (the saved settings) or one recording
 * job in the highlights picker (`base` = the saved settings it starts from, to show what's changed).
 */
function settingsCtx() {
  return { r: draft.record, base: null, set: (k, v) => set(`record.${k}`, v), redraw: renderSettings, id: "settings" };
}

const getKey = (o, k) => k.split(".").reduce((x, p) => x?.[p], o);

/** A settings row; in a job panel it's marked as changed or as the saved setting. */
function recRow(ctx, keys, ...kids) {
  let cls = "row";
  if (kids[0] && typeof kids[0] === "object" && !(kids[0] instanceof Node) && !Array.isArray(kids[0])) cls += ` ${kids.shift().class}`;
  if (ctx.base && keys.length) cls += keys.some((k) => JSON.stringify(getKey(ctx.r, k)) !== JSON.stringify(getKey(ctx.base, k))) ? " changed" : " same";
  return h("div", { class: cls }, ...kids);
}

function recCheck(ctx, key, label) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!getKey(ctx.r, key), onchange: (e) => ctx.set(key, e.target.checked) }), label);
}

function recNum(ctx, key, min, max) {
  return h("input", { type: "number", min, max, value: getKey(ctx.r, key), onchange: (e) => ctx.set(key, Math.min(max, Math.max(min, Number(e.target.value) || min))) });
}

/** File size estimate for the settings being edited, fetched when they change. */
const estimates = {};
function sizeEstimateRow(ctx) {
  const r = ctx.r;
  const id = `size-estimate-${ctx.id}`;
  const mb = (kbps, s) => {
    const m = (kbps * s) / 8 / 1000;
    return m >= 1000 ? `${(m / 1000).toFixed(1)} GB` : `${m < 10 ? m.toFixed(1) : Math.round(m)} MB`;
  };
  if (r.rateMode === "size" && !r.customArgs.trim()) {
    const a = r.audioKbps ?? 192;
    const at = (s) => `${(sizeVideoKbps(r.maxClipMB, s, a) / 1000).toFixed(1)} Mbps video for a ${s} s clip`;
    return h(
      "div",
      { class: "row", id },
      h("label", { class: "l" }, "File size"),
      h("b", {}, `at most ${r.maxClipMB} MB per clip`),
      h("span", { class: "note" }, ` ${at(15)}, ${at(30)}, ${at(60)}`),
    );
  }
  const key = JSON.stringify([r.codec, r.encoder, r.rateMode, r.crf, r.videoKbps, r.audioKbps, r.customArgs, r.resolution, r.width, r.height, r.stretch, r.fps]);
  const est = (estimates[ctx.id] ??= { key: null, value: null });
  if (est.key !== key) {
    est.key = key;
    api("POST", "/api/estimate", { record: r })
      .then((v) => {
        if (est.key !== key) return;
        est.value = v;
        const el = document.getElementById(id);
        if (el) el.replaceWith(sizeEstimateRow(ctx));
      })
      .catch(() => {});
  }
  const v = est.value;
  let body;
  if (!v) body = h("span", { class: "note" }, "Estimating…");
  else if (v.kbps == null) body = h("span", { class: "note" }, "No estimate for these custom options until a clip is recorded with them.");
  else {
    const clipLen = Math.round(v.avgSeconds ?? 15);
    const basis =
      v.basis === "exact"
        ? "from the bitrate; actual size stays close to it"
        : v.basis === "clips"
          ? `from ${plural(v.clips, "of your clips", "of your clips")} with this encoder, scaled to these settings`
          : "a rough guess from typical CS2 footage; it gets better once you've recorded a few clips";
    body = [
      h("b", {}, `≈ ${mb(v.kbps, 60)} per minute`),
      h("span", {}, ` · ≈ ${mb(v.kbps, clipLen)} for a ${clipLen} s clip`),
      h("span", { class: "note" }, ` (${v.width}×${v.height}, ${basis})`),
    ];
  }
  return h("div", { class: "row", id }, h("label", { class: "l" }, "File size"), body);
}

function slider(ctx, keys, label, list, index, show, apply) {
  return recRow(
    ctx,
    keys,
    { class: "quality" },
    h("label", { class: "l" }, label),
    h("span", { class: "note" }, "Smaller files"),
    h("input", {
      type: "range",
      min: 0,
      max: list.length - 1,
      value: index,
      disabled: !!ctx.r.customArgs.trim() && keys[0] !== "audioKbps",
      oninput: (e) => {
        apply(list[Number(e.target.value)]);
        e.target.parentElement.querySelector(".qval").textContent = show(list[Number(e.target.value)]);
      },
      onchange: () => ctx.redraw(),
    }),
    h("span", { class: "note" }, "Better quality"),
    h("b", { class: "qval" }, show(list[index])),
  );
}

/** Resolution, frame rate, encoding, audio and how CS2 runs: the Recording section, also used per job. */
function recordRows(ctx) {
  loadEncoders();
  const r = ctx.r;
  const custom = !!r.customArgs.trim();
  const usable = encoders?.length ? encoders : encoders ? [{ encoder: "cpu", codecs: ["h264", "hevc"], label: "CPU (x264 / x265)" }] : [{ encoder: r.encoder, codecs: [r.codec], label: "Checking…" }];
  const current = usable.find((e) => e.encoder === r.encoder);
  const res = `${r.width}x${r.height}`;
  const crfList = Array.from({ length: 17 }, (_, i) => 30 - i);
  return [
    recRow(
      ctx,
      ["resolution"],
      h("label", { class: "l" }, "Resolution"),
      h(
        "select",
        { onchange: (e) => ctx.set("resolution", e.target.value) },
        h("option", { value: "game", selected: r.resolution === "game" }, "Same as my game"),
        h("option", { value: "fixed", selected: r.resolution === "fixed" }, "Fixed size"),
      ),
    ),
    r.resolution === "fixed"
      ? recRow(
          ctx,
          ["width", "height"],
          h("label", { class: "l" }, "Size"),
          h(
            "select",
            {
              onchange: (e) => {
                if (e.target.value === "custom") return;
                const [w, hh] = e.target.value.split("x").map(Number);
                r.width = w;
                ctx.set("height", hh);
              },
            },
            RES_PRESETS.map(([v, l]) => h("option", { value: v, selected: v === res }, l)),
            h("option", { value: "custom", selected: !RES_PRESETS.some(([v]) => v === res) }, "Custom"),
          ),
          recNum(ctx, "width", 640, 7680),
          "×",
          recNum(ctx, "height", 480, 4320),
        )
      : null,
    recRow(
      ctx,
      ["stretch"],
      h("label", { class: "l" }, "Stretch"),
      h(
        "select",
        { "aria-label": "Stretch", onchange: (e) => ctx.set("stretch", e.target.value) },
        [
          ["off", "Off"],
          ["monitor", "To my monitor's size"],
          ["16:9", "To 16:9"],
          ["16:10", "To 16:10"],
          ["21:9", "To 21:9"],
        ].map(([v, l]) => h("option", { value: v, selected: r.stretch === v }, l)),
      ),
      h("span", { class: "note" }, stretchNote(r)),
    ),
    recRow(ctx, ["fps"], h("label", { class: "l" }, "Frame rate"), h("select", { onchange: (e) => ctx.set("fps", Number(e.target.value)) }, [30, 60, 120].map((f) => h("option", { value: f, selected: r.fps === f }, `${f} fps`)))),
    recRow(
      ctx,
      ["codec"],
      h("label", { class: "l" }, "Codec"),
      h(
        "select",
        { disabled: custom, onchange: (e) => ctx.set("codec", e.target.value) },
        [
          ["h264", "H.264 (AVC): plays everywhere"],
          ["hevc", "H.265 (HEVC): smaller files, same quality"],
          ["av1", "AV1 (experimental): smallest files"],
        ].map(([v, l]) => h("option", { value: v, selected: r.codec === v, disabled: current && !current.codecs.includes(v) }, l)),
      ),
    ),
    r.codec === "hevc" && !custom && !ctx.base ? h("div", { class: "row" }, h("span", { class: "note" }, "Some older players and editors can't open H.265; Windows may need the free HEVC extension.")) : null,
    r.codec === "av1" && !custom && !ctx.base
      ? h("div", { class: "row" }, h("span", { class: "note" }, "Experimental. AV1 plays in Postplant and browsers, but many editors and older devices can't open it; Windows may need the free AV1 Video Extension."))
      : null,
    recRow(
      ctx,
      ["encoder"],
      h("label", { class: "l" }, "Encoder"),
      h(
        "select",
        {
          disabled: custom || !encoders,
          onchange: (e) => {
            // Not every encoder does every codec (AV1 needs a recent GPU).
            const next = usable.find((x) => x.encoder === e.target.value);
            if (next && !next.codecs.includes(r.codec)) r.codec = next.codecs[0];
            ctx.set("encoder", e.target.value);
          },
        },
        usable.map((e) => h("option", { value: e.encoder, selected: r.encoder === e.encoder }, e.label)),
        encoders && !current ? h("option", { value: r.encoder, selected: true, disabled: true }, `${r.encoder} (not available on this PC)`) : null,
      ),
      ctx.base ? null : h("span", { class: "note" }, "a GPU encoder records much faster, especially H.265 and AV1"),
    ),
    recRow(
      ctx,
      ["rateMode"],
      h("label", { class: "l" }, "Size control"),
      h(
        "select",
        { disabled: custom, onchange: (e) => ctx.set("rateMode", e.target.value) },
        h("option", { value: "crf", selected: r.rateMode !== "bitrate" && r.rateMode !== "size" }, "Constant quality (CRF): size follows the action"),
        h("option", { value: "bitrate", selected: r.rateMode === "bitrate" }, "Target bitrate: predictable size per minute"),
        h("option", { value: "size", selected: r.rateMode === "size" }, "File size limit: each clip stays under a size"),
      ),
    ),
    r.rateMode === "bitrate"
      ? slider(ctx, ["videoKbps"], "Video bitrate", VIDEO_MBPS, nearestIndex(VIDEO_MBPS, r.videoKbps / 1000), (m) => `${m} Mbps`, (m) => (r.videoKbps = m * 1000))
      : r.rateMode === "size"
        ? slider(ctx, ["maxClipMB"], "Max file size", SIZE_MB, nearestIndex(SIZE_MB, r.maxClipMB), (m) => `${m} MB`, (m) => (r.maxClipMB = m))
        : slider(ctx, ["crf"], "Quality", crfList, Math.max(0, crfList.indexOf(r.crf)), (q) => `${qualityLabel(q)} (${q})`, (q) => (r.crf = q)),
    r.rateMode === "size" && !custom && !ctx.base
      ? h("div", { class: "row" }, h("span", { class: "note" }, "Each clip gets the video bitrate that fits its length into this size with the audio below; a clip that still comes out bigger is re-encoded to fit."))
      : null,
    custom ? h("div", { class: "row" }, h("span", { class: "note" }, "Your custom ffmpeg options (Advanced) are used instead of these.")) : null,
    slider(ctx, ["audioKbps"], "Audio", AUDIO_KBPS, Math.max(0, AUDIO_KBPS.indexOf(r.audioKbps ?? 192)), (a) => `${a} kbps`, (a) => (r.audioKbps = a)),
    recRow(ctx, ["musicKit"], recCheck(ctx, "musicKit", "Music kit audio"), h("span", { class: "note" }, r.musicKit ? "round start and end music and MVP anthems, as in the match" : "muted in clips")),
    recRow(
      ctx,
      ["musicRoundWin"],
      { class: "sub" },
      recCheck(ctx, "musicRoundWin", "Round-winning kills: keep the music and let it play out"),
      h("span", { class: "note" }, r.musicKit ? "a clip with the kill that wins the round runs on through the MVP anthem" : "music stays on for these clips only, and they run on through the MVP anthem"),
    ),
    recRow(
      ctx,
      ["hideGame"],
      recCheck(ctx, "hideGame", "Hide CS2 while recording"),
      h("span", { class: "note" }, "CS2 runs windowed off-screen and muted, so you can keep using the PC; clips still have sound"),
    ),
    recRow(
      ctx,
      ["replaceClips"],
      recCheck(ctx, "replaceClips", "Replace a clip when I record it again"),
      h("span", { class: "note" }, r.replaceClips ? "the old video is overwritten, whatever the settings" : "with different settings, the new clip is saved next to the old one"),
    ),
    sizeEstimateRow(ctx),
  ];
}

const HUD_PARTS = [
  ["hud", "HUD", "scoreboard bar, health, armor, money, weapon list"],
  ["radar", "Radar", ""],
  ["killfeed", "Kill feed", ""],
  ["killfeedStays", "Kills stay up", "for the whole clip instead of fading after a few seconds", "killfeed"],
  ["killfeedOnlyPlayer", "Only the player's kills", "in the kill feed", "killfeed"],
  ["crosshair", "Crosshair", ""],
  ["grenadeCrosshair", "Grenade crosshair", "the lineup grid while a grenade's pin is pulled", "crosshair"],
  ["weapon", "Weapon", "the gun and hands"],
  ["teamNames", "Teammate names", "over their heads"],
  ["targetNames", "Target name", "the player under the crosshair"],
  ["xray", "X-ray outlines", "players through walls"],
  ["stats", "FPS and ping", "plus the TrueView notice and build info in the corners"],
  ["playbackBar", "Demo playback bar", ""],
];
const HUD_PRESETS = {
  "As in game": { playbackBar: false, hud: true, radar: true, killfeed: true, killfeedStays: false, killfeedOnlyPlayer: false, crosshair: true, weapon: true, teamNames: true, targetNames: true, xray: false, stats: false },
  "Kill feed only": { playbackBar: false, hud: false, radar: false, killfeed: true, killfeedStays: true, killfeedOnlyPlayer: true, crosshair: true, weapon: true, teamNames: false, targetNames: false, xray: false, stats: false },
  Clean: { playbackBar: false, hud: false, radar: false, killfeed: false, killfeedStays: false, killfeedOnlyPlayer: false, crosshair: false, weapon: true, teamNames: false, targetNames: false, xray: false, stats: false },
};

/** The "On screen in clips" presets and switches. */
function hudRows(ctx) {
  const hud = ctx.r.hud;
  const preset = Object.entries(HUD_PRESETS).find(([, p]) => HUD_PARTS.every(([k, , , parent]) => p[k] === hud[k] || (parent && !p[parent] && !hud[parent])))?.[0];
  return [
    h(
      "div",
      { class: "row chips" },
      Object.keys(HUD_PRESETS).map((name) => h("button", { class: "chip" + (preset === name ? " active" : ""), onclick: () => ctx.set("hud", { ...HUD_PRESETS[name] }) }, name)),
    ),
    h(
      "div",
      { class: "hud-grid" },
      HUD_PARTS.map(([key, label, note, parent]) =>
        parent && !hud[parent] ? null : recRow(ctx, [`hud.${key}`], { class: parent ? "sub" : "" }, recCheck(ctx, `hud.${key}`, label), note && !ctx.base ? h("span", { class: "note" }, note) : null),
      ),
    ),
    hud.weapon ? viewmodelRows(ctx) : null,
    recRow(ctx, ["trueView"], recCheck(ctx, "trueView", "TrueView"), ctx.base ? null : h("span", { class: "note" }, "CS2's guess at exactly what the player saw; can play weapon switches twice")),
  ];
}

/** CS2's own viewmodel presets (what `viewmodel_presetpos` 1 and 2 set). */
const VIEWMODEL_PRESETS = {
  Desktop: { fov: 60, x: 1, y: 1, z: -1 },
  Classic: { fov: 68, x: 2.5, y: 0, z: -1.5 },
};
const VIEWMODEL_PARTS = [
  ["fov", "Field of view", 54, 68, 1],
  ["x", "Right / left", -2, 2.5, 0.1],
  ["y", "Forward / back", -2, 2, 0.1],
  ["z", "Up / down", -2, 2, 0.1],
];

/** Viewmodels set with "Custom", which stay Custom even while their values match a preset. */
const pickedCustom = new WeakSet();

/** Where the gun sits on screen: the player's own, a CS2 preset or custom values. */
function viewmodelRows(ctx) {
  const v = ctx.r.viewmodel;
  const preset = !v.custom ? "own" : pickedCustom.has(v) ? "custom" : (Object.entries(VIEWMODEL_PRESETS).find(([, p]) => Object.entries(p).every(([k, n]) => v[k] === n))?.[0] ?? "custom");
  const pick = (name) => {
    if (name === "own") return ctx.set("viewmodel.custom", false);
    const next = { ...v, ...(VIEWMODEL_PRESETS[name] ?? {}), custom: true };
    if (name === "custom") pickedCustom.add(next);
    ctx.set("viewmodel", next);
  };
  return [
    recRow(
      ctx,
      ["viewmodel.custom"],
      h("label", { class: "l" }, "Viewmodel"),
      h("button", { class: "chip" + (preset === "own" ? " active" : ""), onclick: () => pick("own") }, "Player's own"),
      Object.keys(VIEWMODEL_PRESETS).map((name) => h("button", { class: "chip" + (preset === name ? " active" : ""), onclick: () => pick(name) }, name)),
      h("button", { class: "chip" + (preset === "custom" ? " active" : ""), onclick: () => pick("custom") }, "Custom"),
      ctx.base ? null : h("span", { class: "note" }, v.custom ? "for every clip, whoever it follows; your CS2 settings aren't touched" : "where the gun sits, as the player had it in the match"),
    ),
    v.custom
      ? [
          VIEWMODEL_PARTS.map(([key, label, min, max, step]) =>
            recRow(
              ctx,
              [`viewmodel.${key}`],
              { class: "quality" },
              h("label", { class: "l" }, label),
              h("input", {
                type: "range",
                "aria-label": label,
                min,
                max,
                step,
                value: v[key],
                oninput: (e) => {
                  v[key] = Number(e.target.value);
                  e.target.parentElement.querySelector(".qval").textContent = e.target.value;
                },
                onchange: () => ctx.redraw(),
              }),
              h("b", { class: "qval" }, String(v[key])),
            ),
          ),
          recRow(
            ctx,
            ["viewmodel.hand"],
            h("label", { class: "l" }, "Gun hand"),
            h(
              "select",
              { onchange: (e) => ctx.set("viewmodel.hand", e.target.value) },
              [["own", "Player's own"], ["right", "Right"], ["left", "Left"]].map(([val, l]) => h("option", { value: val, selected: v.hand === val }, l)),
            ),
          ),
        ]
      : null,
  ];
}

function hudSection() {
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "On screen in clips"),
    h("p", { class: "hint" }, "Which parts of CS2's screen show in recorded clips. Your own CS2 settings are put back after each recording."),
    hudRows(settingsCtx()),
  );
}

/** Result of the last "Test" of the match bot address and token. */
let botTest = null;

let botFetch = null;

/** The saved bot's state from /api/bot ({ host, bot, error }), refreshed while Settings is open. */
let botView = null;
/** What's typed into the bot panel's forms (kept across redraws; the password is dropped once sent). */
const botForm = { account: "", password: "", code: "", steamId: "", authCode: "", shareCode: "", backfill: "" };
/** The bot panel's last action: { pending } or { ok, text } / { error }. */
let botAction = null;
let botLogOpen = false;
let botPoll = null;

function botSaved() {
  return JSON.stringify(draft.bot) === JSON.stringify(state.settings.settings.bot);
}

async function loadBot() {
  botView = await api("GET", "/api/bot").catch((e) => ({ host: null, bot: null, error: e.message }));
  redrawBotPanel();
}

/** Redraws only the bot panel, unless something in it has focus (someone is typing). */
function redrawBotPanel() {
  const el = document.getElementById("bot-panel");
  if (!el) return;
  if (el.contains(document.activeElement) && document.activeElement !== document.body && document.activeElement.tagName !== "BUTTON") return;
  fill(el, botPanel());
}

function watchBot() {
  const want = state.view === "settings" && state.settings?.settings.bot.enabled;
  if (want && !botPoll) {
    void loadBot();
    botPoll = setInterval(() => (state.view === "settings" ? loadBot() : (clearInterval(botPoll), (botPoll = null))), 3000);
  } else if (!want && botPoll) {
    clearInterval(botPoll);
    botPoll = null;
  }
}

async function botDo(method, route, body, done) {
  botAction = { pending: true };
  redrawBotPanel();
  try {
    const out = await api("POST", "/api/bot/manage", { method, route, body });
    botAction = done ? { ok: true, text: done(out) } : null;
  } catch (e) {
    botAction = { error: e.message };
  }
  await loadBot();
}

function botField(key, attrs = {}) {
  const oninput = (e) => {
    botForm[key] = e.target.value;
    // Only the buttons: redrawing would take the cursor out of the field.
    for (const b of document.querySelectorAll("#bot-panel button[data-needs]")) b.disabled = b.dataset.blocked === "1" || !botFilled(b.dataset.needs);
  };
  return h("input", { type: "text", value: botForm[key], spellcheck: false, autocomplete: "off", oninput, ...attrs });
}

const botFilled = (keys) => keys.split(" ").every((k) => botForm[k].trim());

/** A button that needs these fields filled in (names in botForm, separated by spaces). */
function botButton(label, needs, blocked, onclick) {
  return h("button", { "data-needs": needs, "data-blocked": blocked ? "1" : "0", disabled: blocked || !botFilled(needs), onclick }, label);
}

const STEAM_PAGES = {
  apiKey: "https://steamcommunity.com/dev/apikey",
  matchHistory: "https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128",
  newAccount: "https://store.steampowered.com/join/",
};

/** Opens a Steam page in the Steam app (already logged in there) or in the browser. */
function steamPage(url, steam = true) {
  return [
    steam ? h("button", { class: "small", onclick: () => api("POST", "/api/open-link", { url, steam: true }).catch((e) => toast(e.message)) }, "Open in Steam") : null,
    h("a", { href: url, target: "_blank", rel: "noreferrer" }, steam ? "Open in browser" : "Create one on Steam"),
  ];
}

const botRow = (label, ...rest) => h("div", { class: "row" }, h("label", { class: "l" }, label), ...rest);
const botNote = (...text) => h("div", { class: "row under" }, h("span", { class: "note" }, ...text));

/** The bot's Steam account, players and older matches: on the saved bot, Postplant's own or a connected one. */
function botPanel() {
  const hosted = draft.bot.mode === "hosted";
  const saved = botSaved();
  const { host, bot: live, error } = (saved && botView) || {};
  const hasKey = !!draft.bot.apiKey.trim();
  if (!hosted && !saved) return h("p", { class: "note" }, "Waiting for the settings to save…");
  if (!hosted && !botView) return h("p", { class: "note" }, "Checking the bot…");
  if (!hosted && !live) return h("div", { class: "row" }, error ? h("span", { class: "bad" }, error) : h("span", { class: "note" }, "Enter the bot's address and token to manage it here."));
  // Postplant's own bot only starts once it has the API key: every step shows, the buttons wait for it.
  const bot = live ?? { connected: false, players: [], matches: [] };
  const blocked = !live || !!botAction?.pending;
  const step = (n, title) => h("h4", {}, hosted ? `${n}. ${title}` : title);
  const out = [];
  if (hosted && !live) {
    const problem = hasKey && saved ? ((host && !host.running && host.error) || error) : null;
    out.push(h("div", { class: "row" }, h("span", { class: problem ? "bad" : "note" }, problem ?? (hasKey ? "Starting the bot…" : "Steps 2 and 3 unlock once the API key above is filled in. You can type them in already."))));
  }

  if (live && !hosted) {
    out.push(
      botRow(
        "Connection",
        live.encrypted
          ? h("span", { class: "ok" }, "Encrypted")
          : h("span", { class: "note" }, "Not encrypted: this bot is an older version. Update it to encrypt the connection; until then, Postplant won't send it a Steam login over the network."),
      ),
    );
  }

  const login = bot.login ?? { step: "idle" };
  out.push(step(2, "Log in the bot's Steam account"));
  out.push(botNote("The bot stays logged in to Steam as this account to ask for your demos. Use a spare account, not the one you play on: the bot can't work while a game is running on it. A new free account is fine."));
  out.push(botRow("Need a spare account?", ...steamPage(STEAM_PAGES.newAccount, false)));
  if (live) {
    out.push(
      botRow(
        "Status",
        bot.connected
          ? h("span", { class: "ok" }, `Logged in${bot.account ? ` as ${bot.account}` : ""}${bot.accountInUse ? "; a game is running on it, so the bot is waiting" : ""}`)
          : h("span", { class: "bad" }, bot.tokenIssue || "Not logged in yet"),
      ),
    );
  }
  if (login.step === "code") {
    out.push(
      botRow(
        "Steam Guard code",
        botField("code", { placeholder: "5 characters", size: 8, maxlength: 5 }),
        botButton("Send", "code", blocked, () => botDo("POST", "/api/login/code", { code: botForm.code.trim() }, () => ((botForm.code = ""), "Code sent"))),
        h("button", { disabled: blocked, onclick: () => botDo("POST", "/api/login/cancel") }, "Cancel"),
        h("span", { class: login.wrong ? "bad" : "note" }, login.wrong ? "That code was wrong; try the newest one." : login.emailDomain ? `Steam emailed it to …@${login.emailDomain}` : "From the Steam mobile app of the bot's account"),
      ),
    );
  } else if (login.step === "working") {
    out.push(h("div", { class: "row" }, h("span", { class: "note" }, "Logging in…")));
  } else {
    out.push(
      botRow(bot.connected ? "Use another account" : "Account name", botField("account", { placeholder: "Steam login name, not the profile name", size: 34 })),
      botRow(
        "Password",
        botField("password", { type: "password", size: 34 }),
        botButton("Log in", "account password", blocked, () => {
          const password = botForm.password;
          botForm.password = "";
          botDo("POST", "/api/login", { accountName: botForm.account.trim(), password }, (r) => (r.login?.step === "code" ? "Steam wants a Steam Guard code" : "Logged in"));
        }),
        login.step === "error" ? h("span", { class: "bad" }, login.message) : null,
      ),
      botNote("The password is only sent to Steam and isn't saved. Steam may ask for a Steam Guard code next."),
    );
  }

  out.push(step(3, "Choose whose matches to download"));
  out.push(botNote("Add yourself, and friends who agree. Each player gets their own codes from Steam, so open these pages from that player's account."));
  if (live) {
    out.push(botRow("Following", bot.players.length ? h("span", {}, plural(bot.players.length, "player")) : h("span", { class: "note" }, "No one yet")));
    for (const p of bot.players) {
      out.push(
        h(
          "div",
          { class: "row bot-player" },
          h("span", { class: "l" }),
          h("code", {}, p.steamId),
          p.steamId === state.settings.effective.linkedSteamId ? h("span", { class: "note" }, "you") : null,
          p.backfilling ? h("span", { class: "note" }, "fetching older matches") : null,
          p.error ? h("span", { class: "bad" }, p.error) : null,
          h("button", { disabled: blocked, title: "Stop following this player", onclick: () => confirm(`Stop following ${p.steamId}?`) && botDo("DELETE", `/api/players/${p.steamId}`) }, "Remove"),
        ),
      );
    }
  }
  const me = state.settings.effective.linkedSteamId;
  const canAddMe = me && !bot.players.some((p) => p.steamId === me);
  out.push(
    botRow(
      "SteamID64",
      botField("steamId", { placeholder: "17 digits, starts with 7656", size: 34 }),
      canAddMe ? h("button", { class: "small", onclick: () => ((botForm.steamId = me), redrawBotPanel()) }, "Use mine") : null,
    ),
    botRow("Authentication code", botField("authCode", { placeholder: "AAAA-AAAAA-AAAA", size: 34 }), ...steamPage(STEAM_PAGES.matchHistory)),
    botNote("On that page, create an authentication code under Access to Your Match History. It only lets the bot see match history."),
    botRow(
      "Latest match share code",
      botField("shareCode", { placeholder: "CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx", size: 34 }),
      botButton("Add player", "steamId authCode shareCode", blocked, () =>
        botDo("POST", "/api/players", { steamId: botForm.steamId.trim(), authCode: botForm.authCode.trim(), shareCode: botForm.shareCode.trim() }, () => {
          botForm.steamId = botForm.authCode = botForm.shareCode = "";
          return "Player added";
        }),
      ),
    ),
    botNote("In CS2: Watch → Your Matches, pick your newest match and copy its share link. The bot downloads that match and every one after it."),
  );

  out.push(h("h4", {}, "Downloads"));
  if (live) {
    const downloaded = bot.matches.filter((m) => m.status === "downloaded").length;
    const waiting = bot.matches.filter((m) => m.status !== "downloaded" && m.status !== "expired" && m.status !== "failed").length;
    out.push(
      botRow(
        "Matches",
        h("span", { class: "note" }, `${plural(downloaded, "demo")} downloaded${waiting ? `, ${waiting} waiting for Valve` : ""}${bot.lastPoll ? `; last check ${fmtDate(bot.lastPoll)}` : ""}`),
        h("button", { disabled: blocked, onclick: () => botDo("POST", "/api/check", {}, () => "Checking for new matches") }, "Check now"),
      ),
    );
  }
  out.push(
    botRow(
      "Get older matches",
      botField("backfill", { placeholder: "Share code of an older match", size: 34 }),
      botButton("Download from there on", "backfill", blocked, () => botDo("POST", "/api/backfill", { shareCode: botForm.backfill.trim() }, () => ((botForm.backfill = ""), "Fetching that match and every one after it"))),
    ),
    botNote("Optional. Valve deletes demos after a few weeks, so only recent ones can still be downloaded."),
  );
  if (botAction && !botAction.pending) out.push(h("div", { class: "row" }, botAction.error ? h("span", { class: "bad" }, botAction.error) : h("span", { class: "ok" }, botAction.text)));
  if (host) {
    const details = h(
      "details",
      { class: "bot-log", ontoggle: (e) => (botLogOpen = e.target.open) },
      h("summary", {}, "Bot log"),
      h("pre", {}, host.log.slice(-60).join("\n") || "(nothing yet)"),
    );
    details.open = botLogOpen;
    out.push(details);
  }
  return out;
}

function botSection() {
  const b = draft.bot;
  const live = state.status?.bot;
  const hosted = b.mode === "hosted";
  const mode = (value, label) =>
    h("label", { class: "check" }, h("input", { type: "radio", name: "bot-mode", checked: b.mode === value, onchange: () => ((botAction = null), (botView = null), set("bot.mode", value)) }), label);
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "Match bot"),
    h(
      "p",
      { class: "hint" },
      "Optional. Downloads your Premier and competitive demos by itself, as soon as Valve has them. With Watch on, new matches are clipped automatically too. Use the bot built into Postplant, or connect to one you run separately (",
      h("a", { href: "https://github.com/noman1000/cs2-match-bot", target: "_blank", rel: "noreferrer" }, "cs2-match-bot"),
      ").",
    ),
    h("div", { class: "row" }, check("bot.enabled", "Use the match bot")),
    b.enabled
      ? [
          h("div", { class: "row" }, mode("hosted", "Built in: runs while Postplant is open"), mode("remote", "Separate: one already running on a server or in Docker")),
          hosted
            ? [
                h("h4", {}, "1. Get a Steam Web API key"),
                botNote("The bot uses it to look up new matches. Your main account's key is fine: it only reads. The account needs at least $5 spent on Steam and the Steam Guard Mobile Authenticator turned on (in the Steam mobile app). Steam also asks for a domain name: type anything, such as localhost."),
                botRow("API key", text("bot.apiKey", { type: "password", onfocus: (e) => e.target.select(), placeholder: "32 letters and numbers", class: "wide" }), ...steamPage(STEAM_PAGES.apiKey)),
              ]
            : [
                h("div", { class: "row" }, h("label", { class: "l" }, "Address"), text("bot.url", { placeholder: "http://192.168.1.20:8730", class: "wide" })),
                h("div", { class: "row" }, h("label", { class: "l" }, "Bot token"), text("bot.token", { type: "password", onfocus: (e) => e.target.select(), placeholder: "BOT_TOKEN from the bot's .env", class: "wide" })),
                h("div", { class: "row" }, h("span", { class: "note" }, "The install script prints both (48-character token). Not a Steam Web API key.")),
                h(
                  "div",
                  { class: "row" },
                  h(
                    "button",
                    {
                      onclick: async () => {
                        botTest = { pending: true };
                        renderSettings();
                        botTest = await api("POST", "/api/bot/test", { url: b.url, token: b.token }).catch((e) => ({ ok: false, error: e.message }));
                        renderSettings();
                      },
                      disabled: !b.url || !b.token || botTest?.pending,
                    },
                    botTest?.pending ? "Testing…" : "Test",
                  ),
                  botTest && !botTest.pending
                    ? botTest.ok
                      ? h("span", { class: "ok" }, `Connected${botTest.encrypted ? " and encrypted" : ", not encrypted (update the bot)"}: following ${plural(botTest.players, "player")}, ${plural(botTest.demos, "demo")} downloaded${botTest.connected ? "" : " (the bot isn't logged in to Steam right now)"}`)
                      : h("span", { class: "bad" }, botTest.error)
                    : live && !live.ok
                      ? h("span", { class: "bad" }, `Last check: ${live.error}`)
                      : null,
                ),
                h(
                  "div",
                  { class: "row" },
                  h("label", { class: "l" }, "Older demos"),
                  h("select", { id: "bot-older" }, [5, 10, 25, 100].map((n) => h("option", { value: n }, n === 100 ? "All" : `Newest ${n}`))),
                  h(
                    "button",
                    {
                      disabled: botFetch?.pending || !botSaved(),
                      title: "Waiting for the settings to save",
                      onclick: async () => {
                        botFetch = { pending: true };
                        renderSettings();
                        botFetch = await api("POST", "/api/bot/fetch", { count: Number(document.getElementById("bot-older").value) }).catch((e) => ({ ok: false, error: e.message }));
                        renderSettings();
                      },
                    },
                    botFetch?.pending ? "Fetching…" : "Fetch",
                  ),
                  botFetch && !botFetch.pending
                    ? botFetch.ok
                      ? h("span", { class: "ok" }, botFetch.fetched ? `${plural(botFetch.fetched, "match", "matches")} fetched: clip them under Demos` : "No older matches left to fetch")
                      : h("span", { class: "bad" }, botFetch.error)
                    : h("span", { class: "note" }, "demos the bot has from before Watch was on; they show up under Demos to clip"),
                ),
              ],
          hosted ? h("div", { id: "bot-panel", class: "bot-panel" }, botPanel()) : null,
          hosted ? botRow("Check for new matches every", num("bot.pollMinutes", 2, 120), h("span", { class: "note" }, "minutes")) : null,
          h("div", { class: "row" }, check("bot.deleteDemos", hosted ? "Delete demos once they're clipped" : "Delete fetched demos once they're clipped (the bot keeps its copy)")),
          h(
            "div",
            { class: "row" },
            check("bot.deleteOld", "Delete demos after"),
            num("bot.deleteAfterDays", 1, 365),
            h("span", { class: "note" }, `days, clipped or not. Only demos from the match bot, counted from the download${hosted ? "" : " (the bot keeps its copy)"}. Clips stay.`),
          ),
          hosted ? h("div", { class: "row" }, h("span", { class: "note" }, "Everything the bot downloads shows up under Demos.")) : null,
          hosted ? null : h("div", { id: "bot-panel", class: "bot-panel" }, botPanel()),
        ]
      : null,
  );
}

/** The clips folder as it will be once saved (the default "clips" lives next to the app). */
function outDirShown(eff) {
  if (draft.record.outDir === state.settings.settings.record.outDir) return eff.outDir;
  return draft.record.outDir === "clips" ? "the default clips folder" : draft.record.outDir;
}

function renderSettings() {
  const view = document.getElementById("view");
  if (!state.settings || !draft) {
    fill(view, h("p", {}, "Loading…"));
    return;
  }
  const eff = state.settings.effective;
  const checks = state.settings.checks;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.settings.settings);
  if (dirty && !saving.error) scheduleSave();
  queueMicrotask(watchBot);
  fill(view, 
    h("h2", {}, "Settings"),
    h("p", { class: "sub" }, "Saved to config.json in the app's settings folder. The bot's key and token are encrypted there for your Windows account."),
    h(
      "div",
      { class: "settings" },
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Your account"),
        h("p", { class: "hint" }, "Clips focus on this player. Leave empty to use the account last logged in to Steam on this PC."),
        h(
          "div",
          { class: "row" },
          h("label", { class: "l" }, "SteamID64"),
          h("input", { type: "text", placeholder: eff.linkedSteamId || "7656…", value: draft.linkedSteamId, size: 22, onchange: (e) => set("linkedSteamId", e.target.value.trim()) }),
          !draft.linkedSteamId && eff.linkedSteamId ? h("span", { class: "note" }, `Using ${eff.linkedSteamId} from Steam`) : null,
        ),
        h("div", { class: "row" }, check("clipOthers", "Also clip other players' highlights automatically")),
      ),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Demo folders"),
        h("p", { class: "hint" }, "Each folder and its replays subfolder are watched, like in the CS2 2D viewer."),
        (draft.watch.folders.length ? draft.watch.folders : []).map((f, i) =>
          h("div", { class: "folder" }, h("code", { title: f }, f), h("button", { onclick: () => set("watch.folders", draft.watch.folders.filter((_, j) => j !== i)) }, "Remove")),
        ),
        !draft.watch.folders.length ? h("div", { class: "folder" }, h("code", {}, eff.folders.join(", ")), h("span", { class: "note" }, "default: CS2's own folder")) : null,
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              onclick: async () => {
                const { path } = await api("POST", "/api/pick", { kind: "folder", start: draft.watch.folders.at(-1) ?? eff.folders[0] ?? "" });
                // With no folders set, CS2's own folder is watched: keep it when adding one.
                const current = draft.watch.folders.length ? draft.watch.folders : eff.folders;
                if (path && !current.some((f) => f.toLowerCase() === path.toLowerCase())) set("watch.folders", [...current, path]);
              },
            },
            "Add folder…",
          ),
        ),
        h("div", { class: "row" }, h("label", { class: "l" }, "Check every"), num("watch.pollMinutes", 1, 60), h("span", { class: "note" }, "minutes")),
        h("div", { class: "row" }, h("label", { class: "l" }, "Clips per match when watching"), num("watch.maxClipsPerMatch", 0, 50), h("span", { class: "note" }, "best first; 0 = all")),
      ),
      botSection(),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Highlights"),
        h("p", { class: "hint" }, "What counts as clip-worthy. Big moments absorb small ones: a wallbang inside a 4k is a tag on the 4k clip."),
        h("div", { class: "row" }, check("include.multiKills", "Multi-kills over a round"), h("span", { class: "note" }, "at least"), num("include.minMultiKill", 2, 5), h("span", { class: "note" }, "kills in a round, however far apart")),
        h(
          "div",
          { class: "row" },
          check("include.quickKills", "Quick multi-kills"),
          h("span", { class: "note" }, "at least"),
          num("include.minQuickKill", 2, 5),
          h("span", { class: "note" }, "kills, each within"),
          num("include.quickKillSec", 1, 30, 0.5),
          h("span", { class: "note" }, "seconds of the last"),
        ),
        draft.include.multiKills && draft.include.quickKills
          ? h("div", { class: "row sub" }, h("span", { class: "note" }, `Rounds with ${draft.include.minMultiKill}+ kills are clipped whole. Turn off "over a round" to leave out kills spread through the round.`))
          : null,
        h("div", { class: "row" }, check("include.clutches", "Clutches"), h("span", { class: "note" }, "won 1 vs at least"), num("include.minClutch", 1, 5)),
        h("div", { class: "row" }, check("include.specialKills", "Special kills"), h("span", { class: "note" }, "wallbang, through smoke, noscope, while blind, knife, zeus; several in a round are one clip")),
        h("div", { class: "row" }, check("include.allKills", "Every kill"), h("span", { class: "note" }, "each kill as its own clip")),
        h("div", { class: "row" }, check("include.lowlights", "Lowlights"), h("span", { class: "note" }, "team kills, falls, bomb deaths, dying blind, knifed, tased")),
      ),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Clip length"),
        h("div", { class: "row" }, h("label", { class: "l" }, "Before the moment"), num("padBeforeSec", 0, 20, 0.5), h("span", { class: "note" }, "seconds")),
        h("div", { class: "row" }, h("label", { class: "l" }, "After the moment"), num("padAfterSec", 0, 20, 0.5), h("span", { class: "note" }, "seconds")),
        h(
          "div",
          { class: "row" },
          h("label", { class: "l" }, "Stitch gap"),
          num("stitchGapSec", 2, 60),
          h("span", { class: "note" }, "seconds: kills further apart are cut into parts and joined"),
        ),
      ),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Recording"),
        recordRows(settingsCtx()),

      ),
      hudSection(),
      appSection(),
      hlaeSection(),
      advancedSection(),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Clips"),
        h("p", { class: "hint" }, "Where recorded clips go. Clips already recorded stay where they are: move them along (with their clips.json) to keep them in the library."),
        h(
          "div",
          { class: "folder" },
          h("code", { title: outDirShown(eff) }, outDirShown(eff)),
          h(
            "button",
            {
              onclick: async () => {
                const { path } = await api("POST", "/api/pick", { kind: "clips", start: state.settings.effective.outDir });
                if (path) set("record.outDir", path);
              },
            },
            "Change…",
          ),
          draft.record.outDir !== "clips" ? h("button", { onclick: () => set("record.outDir", "clips") }, "Use default") : null,
          h("button", { onclick: () => api("POST", "/api/reveal", {}), disabled: draft.record.outDir !== state.settings.settings.record.outDir, title: "Waiting for the new folder to save" }, "Open"),
        ),
        h(
          "div",
          { class: "row" },
          check("record.subfolderPerMatch", "Subfolder per match"),
          h("span", { class: "hint" }, draft.record.subfolderPerMatch ? "2026-12-13_0609_…\\R3 player 3k.mp4" : "2026-12-13 0609 Inferno R3 player 3k.mp4"),
        ),
        h("div", { class: "row" }, check("autoplayClips", "Play clips as soon as I open them"), h("span", { class: "note" }, "in the Clips list")),
      ),
      h(
        "div",
        { class: "savebar" },
        h("span", { id: "save-state", class: saving.error ? "bad" : "note" }, saveStateText(dirty)),
        h("div", { class: "grow" }),
        h(
          "button",
          {
            class: resetArmed ? "danger" : "",
            title: "Restore Postplant defaults and keep the match bot address and token",
            onclick: () => {
              if (!resetArmed) {
                resetArmed = true;
                renderSettings();
                setTimeout(() => ((resetArmed = false), state.view === "settings" && renderSettings()), 4000);
                return;
              }
              resetArmed = false;
              const keep = draft.bot;
              draft = structuredClone(state.settings.defaults);
              draft.bot = { ...draft.bot, enabled: keep.enabled, mode: keep.mode, apiKey: keep.apiKey, url: keep.url, token: keep.token };
              renderSettings();
            },
          },
          resetArmed ? "Click again to reset everything" : "Reset to defaults",
        ),
      ),
    ),
  );
}

/** Settings save themselves shortly after each change. */
const saving = { timer: null, busy: false, error: null, at: null };
let resetArmed = false;

function saveStateText(dirty) {
  if (saving.error) return `Not saved: ${saving.error}`;
  if (dirty || saving.busy) return "Saving…";
  return saving.at ? "All changes saved" : "Changes save automatically";
}

function scheduleSave() {
  clearTimeout(saving.timer);
  saving.timer = setTimeout(saveNow, 400);
}

async function saveNow() {
  if (saving.busy) return scheduleSave();
  const sent = structuredClone(draft);
  if (JSON.stringify(sent) === JSON.stringify(state.settings.settings)) return;
  saving.busy = true;
  try {
    await api("PUT", "/api/settings", sent);
    saving.error = null;
    saving.at = Date.now();
    const before = state.settings.effective;
    const fresh = await api("GET", "/api/settings");
    state.settings = { ...fresh, settings: sent };
    // Folders or the clips folder changed: what's listed changes too.
    if (JSON.stringify(before) !== JSON.stringify(fresh.effective)) loadDemos().catch(() => {});
  } catch (e) {
    saving.error = e.message;
  } finally {
    saving.busy = false;
  }
  const el = document.getElementById("save-state");
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.settings.settings);
  // Re-render only when nothing is being typed in, so a field doesn't lose focus.
  if (state.view === "settings" && !document.activeElement?.matches?.("input[type=text], input[type=number], textarea")) renderSettings();
  else if (el) (el.textContent = saveStateText(dirty)), (el.className = saving.error ? "bad" : "note");
  if (dirty && !saving.error) scheduleSave();
}

async function loadSettings() {
  state.settings = await api("GET", "/api/settings");
  draft = structuredClone(state.settings.settings);
  renderBanner();
  if (state.view === "settings") renderSettings();
}

// ---------- navigation ----------
function go(view) {
  state.view = view;
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  location.hash = view;
  ({ clips: renderClips, demos: renderDemos, settings: renderSettings })[view]();
  if (view === "demos") loadDemos();
  if (view === "clips") loadLibrary();
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => go(b.dataset.view)));

// ---------- live updates ----------
// Clips or demos may have been deleted in Explorer in the meantime. Redrawn only if so: a redraw
// would swallow the click that brought the window to the front.
window.addEventListener("focus", () => {
  if (state.view === "demos") refreshDemos().catch(() => {});
  if (state.view === "clips") refreshLibrary().catch(() => {});
});

function connect() {
  const es = new EventSource("/api/events");
  es.addEventListener("status", (e) => {
    const prev = state.status;
    state.status = JSON.parse(e.data);
    renderStatus();
    const hp = prev?.hlae;
    const hn = state.status.hlae;
    if (JSON.stringify(hp) !== JSON.stringify(hn)) {
      if (hp && hp.ffmpeg !== hn.ffmpeg) encoders = undefined;
      // Progress text changes many times a second: only redraw Settings for the rest.
      if (state.view === "settings" && JSON.stringify({ ...hp, busy: !!hp?.busy }) !== JSON.stringify({ ...hn, busy: !!hn.busy })) renderSettings();
      else if (state.view === "settings") document.querySelectorAll(".section .note").forEach((n) => n.textContent.endsWith("…") && hn.busy && (n.textContent = `${hn.busy}…`));
    }
    // Queue or job changes show up in the demo list.
    if (state.view === "demos" && (JSON.stringify(prev?.queue) !== JSON.stringify(state.status.queue) || prev?.lastCheck !== state.status.lastCheck)) loadDemos();
  });
  es.addEventListener("log", (e) => appendLog(JSON.parse(e.data)));
  es.addEventListener("library", () => {
    loadLibrary();
    if (state.view === "demos") loadDemos();
  });
  es.onerror = () => {
    state.status = null;
    renderStatus();
  };
}

renderStatus();
connect();
await loadSettings();
go(["clips", "demos", "settings"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "demos");
