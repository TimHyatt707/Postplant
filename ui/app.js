// CS2 Democlip UI: plain JS, talks to the local service (src/server.ts).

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
const state = {
  view: "clips",
  status: null,
  settings: null,
  library: [],
  demos: [],
  filter: { mineOnly: false, kind: "all", q: "" },
};

// ---------- status bar ----------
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
      return [s.watching ? "on" : "", s.watching ? "Watching for new demos" : "Not watching", s.queue.length ? `${s.queue.length} queued` : ""];
  }
}

function renderStatus() {
  const s = state.status;
  const [dot, main, detail] = phaseText(s);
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

/** The newer Democlip release, if one is out and this copy can install it. */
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
                `CS2 Democlip ${up.latest} is out (you have ${up.version}). `,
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
      h("span", { class: "ok" }, `CS2 Democlip ${a.version}`),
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
    up && a.canInstall ? h("div", { class: "row" }, h("span", { class: "note" }, "Updating closes Democlip, installs the new version and starts it again. Settings and clips stay.")) : null,
    a.error ? h("div", { class: "row" }, h("span", { class: "bad" }, a.error)) : null,
    a.kind !== "source"
      ? h(
          "div",
          { class: "row" },
          check("closeToTray", "Closing the window keeps Democlip running in the tray"),
          h("span", { class: "note" }, draft.closeToTray ? "so Watch keeps clipping; quit from the tray icon" : "the close button quits Democlip; Watch stops until you open it again"),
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
    h("p", { class: "hint" }, "HLAE records CS2 frame by frame, and ffmpeg encodes what it records. Democlip can install both from their GitHub releases and keep HLAE up to date: CS2 updates often need a new HLAE."),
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
document.addEventListener("keydown", (e) => e.key === "Escape" && !modal.classList.contains("hidden") && closeModal());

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

function openPlayer(c) {
  openModal(
    h(
      "div",
      { class: "dialog" },
      h("div", { class: "dialog-head" }, h("h3", {}, c.title), h("button", { onclick: closeModal }, "Close")),
      h("div", { class: "dialog-body player" }, h("video", { src: mediaUrl(c.file), controls: true, autoplay: true })),
      h(
        "div",
        { class: "dialog-foot" },
        h("div", { class: "grow" }, kindChips(c.kinds, c.tags)),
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
    { class: "card", onclick: () => openPlayer(c), tabindex: 0, onkeydown: (e) => e.key === "Enter" && openPlayer(c) },
    h(
      "div",
      { class: "thumb" },
      h("video", { src: mediaUrl(c.file) + "#t=1.5", preload: "metadata", muted: true }),
      c.linked ? h("span", { class: "mine" }, "YOU") : null,
      h("span", { class: "len" }, fmtLen(c.seconds)),
    ),
    h("div", { class: "card-body" }, h("div", { class: "card-title" }, h("span", { class: "round" }, `R${c.round}`), c.player), kindChips(c.kinds, c.tags)),
  );
}

function renderClips() {
  const f = state.filter;
  const kinds = ["all", "multikill", "clutch", "special", "kill", "lowlight"].filter((k) => k === "all" || state.library.some((c) => c.kinds.includes(k)));
  const shown = state.library.filter(
    (c) => (!f.mineOnly || c.linked) && (f.kind === "all" || c.kinds.includes(f.kind)) && (!f.q || `${c.title} ${c.map}`.toLowerCase().includes(f.q.toLowerCase())),
  );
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
      h("input", { type: "text", placeholder: "Search player, map, tag…", value: f.q, oninput: (e) => ((f.q = e.target.value), renderClipsDebounced()) }),
      h("button", { onclick: () => api("POST", "/api/reveal", {}) }, "Open clips folder"),
    ),
    shown.length
      ? [...groups].map(([demo, list]) =>
          h(
            "section",
            { class: "match" },
            h("div", { class: "match-head" }, h("h3", {}, mapName(list[0].map)), h("span", {}, fmtDate(list[0].demoTime)), h("span", {}, demo.split(/[\\/]/).pop())),
            h("div", { class: "grid" }, list.map(clipCard)),
          ),
        )
      : h(
          "div",
          { class: "empty" },
          state.library.length
            ? h("p", {}, "No clips match the filter.")
            : [
                h("p", {}, h("strong", {}, "No clips yet.")),
                h("p", {}, "Turn on Watch to clip new demos as they arrive, or pick highlights from a demo under Demos."),
                h("p", {}, h("button", { class: "primary", onclick: () => go("demos") }, "Go to Demos")),
              ],
        ),
  );
  const search = view.querySelector("input[type=text]");
  if (f.q && document.activeElement?.tagName !== "INPUT") search.focus(), search.setSelectionRange(f.q.length, f.q.length);
}
let clipsTimer = 0;
function renderClipsDebounced() {
  clearTimeout(clipsTimer);
  clipsTimer = setTimeout(() => {
    renderClips();
    const s = document.querySelector("#view input[type=text]");
    s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  }, 200);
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
  const label = { done: plural(j.clips?.length ?? 0, "clip"), "no-clips": "No highlights", skipped: "Not clipped", failed: `Failed (${j.attempts}/3)` }[j.status];
  return h("span", { class: `badge ${j.status}`, title: j.error ?? "" }, label);
}

function renderDemos() {
  const view = document.getElementById("view");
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
    state.demos.length
      ? h(
          "table",
          {},
          h("thead", {}, h("tr", {}, h("th", {}, "Demo"), h("th", {}, "Map"), h("th", {}, "Played"), h("th", {}, "Size"), h("th", {}, "Status"), h("th", {}))),
          h(
            "tbody",
            {},
            state.demos.map((d) =>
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
                ),
              ),
            ),
          ),
        )
      : h("div", { class: "empty" }, h("p", {}, "No demos found in your folders."), h("p", {}, h("button", { class: "primary", onclick: () => go("settings") }, "Add a demo folder"))),
  );
}

async function loadDemos() {
  state.demos = await api("GET", "/api/demos");
  if (state.view === "demos") renderDemos();
}

async function openPicker(file) {
  const name = file.split(/[\\/]/).pop();
  openModal(h("div", { class: "dialog" }, h("div", { class: "dialog-head" }, h("h3", {}, name)), h("div", { class: "dialog-body" }, "Reading the demo…")));
  let plan;
  try {
    plan = await api("POST", "/api/plan", { file });
  } catch (e) {
    openModal(h("div", { class: "dialog" }, h("div", { class: "dialog-head" }, h("h3", {}, name), h("button", { onclick: closeModal }, "Close")), h("div", { class: "dialog-body" }, e.message)));
    return;
  }
  const tr = plan.tickRate || 64;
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
          h("span", { class: "lbl" }, it.custom ? "Custom" : KIND_LABEL[it.kinds[0]] ?? ""),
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
      it.custom ? h("button", { class: "danger", onclick: () => (items.delete(it.id), picked.delete(it.id), (selected = null), render()) }, "Remove") : null,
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
    const secs = chosen.reduce((s, i) => s + lengthOf(i), 0);
    const r = roundOf(focus) ?? plan.rounds[0];
    const scroll = modal.querySelector(".dialog-body")?.scrollTop ?? 0;
    openModal(
      h(
        "div",
        { class: "dialog" },
        h("div", { class: "dialog-head" }, h("h3", {}, mapName(plan.map), " ", h("span", { class: "name" }, name)), h("button", { onclick: closeModal }, "Close")),
        h(
          "div",
          { class: "dialog-body" },
          h(
            "div",
            { class: "toolbar" },
            h("label", { class: "check" }, "Player ", playerSelect()),
            h("div", { class: "grow" }),
            h("button", { onclick: () => (list.forEach((c) => !recordedIds.has(c.id) && picked.add(c.id)), render()) }, "Select all"),
            h("button", { onclick: () => (list.forEach((c) => picked.delete(c.id)), render()) }, "Select none"),
          ),
          !linkedIn ? h("p", { class: "sub" }, "Your account isn't in this match, so every player is shown.") : null,
          plan.rounds.length ? [roundStrip(), roundView(r), editor()] : null,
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
          h("div", { class: "grow" }, picked.size ? `${plural(picked.size, "clip")}, about ${fmtLen(secs)} of video` : "Nothing selected"),
          h(
            "button",
            {
              class: "primary",
              disabled: !picked.size,
              onclick: async (e) => {
                const clipIds = chosen.filter((i) => !i.custom && !i.edited).map((i) => i.id);
                const edits = chosen
                  .filter((i) => i.custom || i.edited)
                  .map((i) => ({ base: i.custom ? undefined : i.id, steamid: i.steamid, round: i.round, parts: i.parts, tags: i.custom ? i.tags : undefined }));
                e.target.disabled = true;
                try {
                  await api("POST", "/api/record", { file, clipIds, edits });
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
  render();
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
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], draft)[last] = value;
  renderSettings();
}
const RES_PRESETS = [
  ["1920x1080", "1920 × 1080 (16:9)"],
  ["2560x1440", "2560 × 1440 (16:9)"],
  ["1280x720", "1280 × 720 (16:9)"],
  ["1440x1080", "1440 × 1080 (4:3 stretched)"],
  ["1280x960", "1280 × 960 (4:3 stretched)"],
  ["1024x768", "1024 × 768 (4:3 stretched)"],
];

function text(path, attrs = {}) {
  return h("input", { type: "text", value: get(path) ?? "", spellcheck: false, autocomplete: "off", oninput: (e) => (keys(path).obj[keys(path).last] = e.target.value), onchange: () => renderSettings(), ...attrs });
}
function keys(path) {
  const k = path.split(".");
  const last = k.pop();
  return { obj: k.reduce((o, x) => o[x], draft), last };
}

/** Encoders that work on this PC (null while checking). */
let encoders;
function loadEncoders() {
  if (encoders !== undefined) return;
  encoders = null;
  api("GET", "/api/encoders")
    .then((list) => (encoders = list))
    .catch(() => (encoders = [{ encoder: "cpu", codecs: ["h264", "hevc"], label: "CPU (x264 / x265)" }]))
    .finally(() => state.view === "settings" && renderSettings());
}

function qualityLabel(q) {
  return q <= 16 ? "Near lossless" : q <= 19 ? "Very high" : q <= 23 ? "High" : q <= 26 ? "Medium" : "Low";
}

const AUDIO_KBPS = [96, 128, 160, 192, 256, 320];
const VIDEO_MBPS = [4, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 130, 160];
const nearestIndex = (list, v) => list.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(list[best] - v) ? i : best), 0);

/** File size estimate for the settings being edited, fetched when they change. */
let estimate = { key: null, value: null };
function sizeEstimateRow() {
  const r = draft.record;
  const key = JSON.stringify([r.codec, r.encoder, r.rateMode, r.crf, r.videoKbps, r.audioKbps, r.customArgs, r.resolution, r.width, r.height, r.fps]);
  if (estimate.key !== key) {
    estimate = { key, value: estimate.value };
    api("POST", "/api/estimate", { record: r })
      .then((v) => {
        if (estimate.key !== key) return;
        estimate.value = v;
        const el = document.getElementById("size-estimate");
        if (el) el.replaceWith(sizeEstimateRow());
      })
      .catch(() => {});
  }
  const v = estimate.value;
  const mb = (kbps, s) => {
    const m = (kbps * s) / 8 / 1000;
    return m >= 1000 ? `${(m / 1000).toFixed(1)} GB` : `${m < 10 ? m.toFixed(1) : Math.round(m)} MB`;
  };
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
  return h("div", { class: "row", id: "size-estimate" }, h("label", { class: "l" }, "File size"), body);
}

function encodingRows() {
  loadEncoders();
  const r = draft.record;
  const custom = !!r.customArgs.trim();
  const usable = encoders?.length ? encoders : encoders ? [{ encoder: "cpu", codecs: ["h264", "hevc"], label: "CPU (x264 / x265)" }] : [{ encoder: r.encoder, codecs: [r.codec], label: "Checking…" }];
  const current = usable.find((e) => e.encoder === r.encoder);
  return [
    h(
      "div",
      { class: "row" },
      h("label", { class: "l" }, "Codec"),
      h(
        "select",
        { disabled: custom, onchange: (e) => set("record.codec", e.target.value) },
        [
          ["h264", "H.264 (AVC): plays everywhere"],
          ["hevc", "H.265 (HEVC): smaller files, same quality"],
        ].map(([v, l]) => h("option", { value: v, selected: r.codec === v, disabled: current && !current.codecs.includes(v) }, l)),
      ),
    ),
    r.codec === "hevc" && !custom ? h("div", { class: "row" }, h("span", { class: "note" }, "Some older players and editors can't open H.265; Windows may need the free HEVC extension.")) : null,
    h(
      "div",
      { class: "row" },
      h("label", { class: "l" }, "Encoder"),
      h(
        "select",
        { disabled: custom || !encoders, onchange: (e) => set("record.encoder", e.target.value) },
        usable.map((e) => h("option", { value: e.encoder, selected: r.encoder === e.encoder }, e.label)),
        encoders && !current ? h("option", { value: r.encoder, selected: true, disabled: true }, `${r.encoder} (not available on this PC)`) : null,
      ),
      h("span", { class: "note" }, "a GPU encoder records much faster, especially H.265"),
    ),
    h(
      "div",
      { class: "row" },
      h("label", { class: "l" }, "Size control"),
      h(
        "select",
        { disabled: custom, onchange: (e) => set("record.rateMode", e.target.value) },
        h("option", { value: "crf", selected: r.rateMode !== "bitrate" }, "Constant quality (CRF): size follows the action"),
        h("option", { value: "bitrate", selected: r.rateMode === "bitrate" }, "Target bitrate: predictable size"),
      ),
    ),
    r.rateMode === "bitrate"
      ? h(
          "div",
          { class: "row quality" },
          h("label", { class: "l" }, "Video bitrate"),
          h("span", { class: "note" }, "Smaller files"),
          h("input", { type: "range", min: 0, max: VIDEO_MBPS.length - 1, value: nearestIndex(VIDEO_MBPS, r.videoKbps / 1000), disabled: custom, oninput: (e) => {
            r.videoKbps = VIDEO_MBPS[Number(e.target.value)] * 1000;
            e.target.parentElement.querySelector(".qval").textContent = `${VIDEO_MBPS[Number(e.target.value)]} Mbps`;
          }, onchange: () => renderSettings() }),
          h("span", { class: "note" }, "Better quality"),
          h("b", { class: "qval" }, `${r.videoKbps / 1000} Mbps`),
        )
      : h(
          "div",
          { class: "row quality" },
          h("label", { class: "l" }, "Quality"),
          h("span", { class: "note" }, "Smaller files"),
          h("input", { type: "range", min: 14, max: 30, value: 44 - r.crf, disabled: custom, oninput: (e) => {
            r.crf = 44 - Number(e.target.value);
            e.target.parentElement.querySelector(".qval").textContent = `${qualityLabel(r.crf)} (${r.crf})`;
          }, onchange: () => renderSettings() }),
          h("span", { class: "note" }, "Better quality"),
          h("b", { class: "qval" }, `${qualityLabel(r.crf)} (${r.crf})`),
        ),
    custom ? h("div", { class: "row" }, h("span", { class: "note" }, "Your custom ffmpeg options (Advanced) are used instead of these.")) : null,
    h(
      "div",
      { class: "row quality" },
      h("label", { class: "l" }, "Audio"),
      h("span", { class: "note" }, "Smaller files"),
      h("input", { type: "range", min: 0, max: AUDIO_KBPS.length - 1, value: Math.max(0, AUDIO_KBPS.indexOf(r.audioKbps ?? 192)), oninput: (e) => {
        r.audioKbps = AUDIO_KBPS[Number(e.target.value)];
        e.target.parentElement.querySelector(".qval").textContent = `${r.audioKbps} kbps`;
      }, onchange: () => renderSettings() }),
      h("span", { class: "note" }, "Better quality"),
      h("b", { class: "qval" }, `${r.audioKbps ?? 192} kbps`),
    ),
    sizeEstimateRow(),
  ];
}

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

const HUD_PARTS = [
  ["hud", "HUD", "scoreboard bar, health, armor, money, weapon list"],
  ["radar", "Radar", ""],
  ["killfeed", "Kill feed", ""],
  ["killfeedStays", "Kills stay up", "for the whole clip instead of fading after a few seconds", "killfeed"],
  ["killfeedOnlyPlayer", "Only the player's kills", "in the kill feed", "killfeed"],
  ["crosshair", "Crosshair", ""],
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

function hudSection() {
  const hud = draft.record.hud;
  const preset = Object.entries(HUD_PRESETS).find(([, p]) => HUD_PARTS.every(([k]) => p[k] === hud[k]))?.[0];
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "On screen in clips"),
    h("p", { class: "hint" }, "Which parts of CS2's screen show in recorded clips. Your own CS2 settings are put back after each recording."),
    h(
      "div",
      { class: "row chips" },
      Object.keys(HUD_PRESETS).map((name) =>
        h("button", { class: "chip" + (preset === name ? " active" : ""), onclick: () => set("record.hud", { ...HUD_PRESETS[name] }) }, name),
      ),
    ),
    h(
      "div",
      { class: "hud-grid" },
      HUD_PARTS.map(([key, label, note, parent]) =>
        parent && !hud[parent] ? null : h("div", { class: "row" + (parent ? " sub" : "") }, check(`record.hud.${key}`, label), note ? h("span", { class: "note" }, note) : null),
      ),
    ),
  );
}

/** Result of the last "Test" of the match bot address and token. */
let botTest = null;

let botFetch = null;

function botSection() {
  const b = draft.bot;
  const live = state.status?.bot;
  return h(
    "div",
    { class: "section" },
    h("h3", {}, "Match bot"),
    h(
      "p",
      { class: "hint" },
      "Optional. Clips the matches the CS2 2D viewer's match bot downloads, also when it runs on another computer. Matches played after you turn Watch on are fetched and clipped automatically; older ones can be fetched below. The bot keeps its own copies.",
    ),
    h("div", { class: "row" }, check("bot.enabled", "Use the match bot")),
    b.enabled
      ? [
          h("div", { class: "row" }, h("label", { class: "l" }, "Address"), text("bot.url", { placeholder: "http://192.168.1.20:8730", class: "wide" })),
          h("div", { class: "row" }, h("span", { class: "note" }, "The bot built into the 2D viewer app answers at http://127.0.0.1:8731 while the viewer is open.")),
          h("div", { class: "row" }, h("label", { class: "l" }, "Bot token"), text("bot.token", { type: "password", placeholder: "BOT_TOKEN from the bot's .env", class: "wide" })),
          h("div", { class: "row" }, h("span", { class: "note" }, "The same token the viewer uses for the bot (48 characters). Not a Steam Web API key.")),
          h("div", { class: "row" }, check("bot.deleteDemos", "Delete fetched demos once they're clipped")),
          h(
            "div",
            { class: "row" },
            h("label", { class: "l" }, "Older matches"),
            h("select", { id: "bot-older" }, [5, 10, 25, 100].map((n) => h("option", { value: n }, n === 100 ? "All" : `Newest ${n}`))),
            h(
              "button",
              {
                disabled: botFetch?.pending || JSON.stringify(draft.bot) !== JSON.stringify(state.settings.settings.bot),
                title: "Save first",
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
              : h("span", { class: "note" }, "matches played before Watch was on; they show up under Demos to clip"),
          ),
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
                ? h("span", { class: "ok" }, `Connected: following ${plural(botTest.players, "player")}, ${plural(botTest.demos, "demo")} downloaded${botTest.connected ? "" : " (the bot isn't logged in to Steam right now)"}`)
                : h("span", { class: "bad" }, botTest.error)
              : live && !live.ok
                ? h("span", { class: "bad" }, `Last check: ${live.error}`)
                : null,
          ),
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
  const res = `${draft.record.width}x${draft.record.height}`;
  fill(view, 
    h("h2", {}, "Settings"),
    h("p", { class: "sub" }, "Saved to config.json in the app's settings folder."),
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
        h("div", { class: "row" }, check("include.multiKills", "Multi-kills"), h("span", { class: "note" }, "at least"), num("include.minMultiKill", 2, 5), h("span", { class: "note" }, "kills in a round")),
        h("div", { class: "row" }, check("include.clutches", "Clutches"), h("span", { class: "note" }, "won 1 vs at least"), num("include.minClutch", 1, 5)),
        h("div", { class: "row" }, check("include.specialKills", "Special kills"), h("span", { class: "note" }, "wallbang, through smoke, noscope, while blind, knife, zeus")),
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
        h(
          "div",
          { class: "row" },
          h("label", { class: "l" }, "Resolution"),
          h(
            "select",
            { onchange: (e) => set("record.resolution", e.target.value) },
            h("option", { value: "game", selected: draft.record.resolution === "game" }, "Same as my game (aspect ratio and stretch too)"),
            h("option", { value: "fixed", selected: draft.record.resolution === "fixed" }, "Fixed size"),
          ),
        ),
        draft.record.resolution === "fixed"
          ? h(
              "div",
              { class: "row" },
              h("label", { class: "l" }, "Size"),
              h(
                "select",
                {
                  onchange: (e) => {
                    if (e.target.value === "custom") return;
                    const [w, hh] = e.target.value.split("x").map(Number);
                    draft.record.width = w;
                    set("record.height", hh);
                  },
                },
                RES_PRESETS.map(([v, l]) => h("option", { value: v, selected: v === res }, l)),
                h("option", { value: "custom", selected: !RES_PRESETS.some(([v]) => v === res) }, "Custom"),
              ),
              num("record.width", 640, 7680),
              "×",
              num("record.height", 480, 4320),
            )
          : null,
        h("div", { class: "row" }, h("label", { class: "l" }, "Frame rate"), h("select", { onchange: (e) => set("record.fps", Number(e.target.value)) }, [30, 60, 120].map((f) => h("option", { value: f, selected: draft.record.fps === f }, `${f} fps`)))),
        encodingRows(),

      ),
      hudSection(),
      appSection(),
      hlaeSection(),
      advancedSection(),
      h(
        "div",
        { class: "section" },
        h("h3", {}, "Clips folder"),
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
          h("button", { onclick: () => api("POST", "/api/reveal", {}), disabled: draft.record.outDir !== state.settings.settings.record.outDir, title: "Save first to open a new folder" }, "Open"),
        ),
        h(
          "div",
          { class: "row" },
          check("record.subfolderPerMatch", "Subfolder per match"),
          h("span", { class: "hint" }, draft.record.subfolderPerMatch ? "2026-12-13_0609_…\\R3 player 3k.mp4" : "2026-12-13 0609 Inferno R3 player 3k.mp4"),
        ),
      ),
      h(
        "div",
        { class: "savebar" },
        h(
          "button",
          {
            class: "primary",
            disabled: !dirty,
            onclick: async () => {
              await api("PUT", "/api/settings", draft);
              await loadSettings();
              await loadDemos();
            },
          },
          "Save",
        ),
        h("button", { disabled: !dirty, onclick: () => ((draft = structuredClone(state.settings.settings)), renderSettings()) }, "Discard changes"),
        dirty ? h("span", { class: "note" }, "Unsaved changes") : null,
      ),
    ),
  );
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
go(["clips", "demos", "settings"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "clips");
