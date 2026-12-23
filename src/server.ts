// Local web UI and API: http://127.0.0.1:8741 (this PC only).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { openLink, outsideLink } from "./app-window.ts";
import { ROOT, checkJobRecord, readSettings, defaultSettings, resolveHlaeDir, writeSettings, type Config } from "./config.ts";
import { Engine } from "./engine.ts";
import type { ClipEdit } from "./highlights.ts";
import { botEnabled, botLink, botStatus, manageBot } from "./bot.ts";
import { botHost } from "./bot-host.ts";
import { ENCODER_LABELS, customArgsProblem, estimateSize, workingEncoders } from "./encode.ts";
import { encodeInfo, ffmpegPath, gameResolution } from "./record.ts";
import { monitorSize } from "./stretch.ts";
import { mask, unmask } from "./secrets.ts";

const PORT = Number(process.env.DEMOCLIP_PORT ?? 8741);
const MAX_JSON_BYTES = 1024 * 1024;
const UI = path.join(ROOT, "ui");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};
/** Fonts shared with the CS2 2D viewer, served from their npm packages. */
const FONTS: Record<string, string> = {
  inter: path.join(ROOT, "node_modules", "@fontsource-variable", "inter"),
  barlow: path.join(ROOT, "node_modules", "@fontsource", "barlow-condensed"),
};

const engine = new Engine();

function send(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function body<T>(req: http.IncomingMessage): Promise<T> {
  if (req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new RequestError(415, "Expected application/json.");
  }
  if (Number(req.headers["content-length"]) > MAX_JSON_BYTES) {
    throw new RequestError(413, "JSON request exceeds 1 MiB.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) throw new RequestError(413, "JSON request exceeds 1 MiB.");
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = chunks.length ? JSON.parse(Buffer.concat(chunks, size).toString("utf8")) : {};
  } catch {
    throw new RequestError(400, "Malformed JSON request.");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, "Expected a JSON object.");
  }
  return value as T;
}

function serveFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string): void {
  const size = fs.statSync(file).size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes" });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  }
}

/** A clip path from the UI, kept inside the clips folder. */
function clipPath(rel: string): string {
  const root = path.resolve(engine.cfg.record.outDir);
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) throw new Error("not a clip");
  return file;
}

/**
 * Windows' own folder picker (the Explorer-style "Select Folder" dialog, IFileOpenDialog with
 * FOS_PICKFOLDERS); the old tree-only FolderBrowserDialog is what .NET gives otherwise.
 */
const FOLDER_PICKER = `
using System;
using System.Runtime.InteropServices;
public static class DemoclipFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint n, IntPtr specs);
    void SetFileTypeIndex(uint i);
    void GetFileTypeIndex(out uint i);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint fos);
    void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
    void GetResult(out IShellItem item);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
  public static string Pick(string title, string start, IntPtr owner) {
    var d = (IFileOpenDialog)new FileOpenDialog();
    uint fos; d.GetOptions(out fos);
    d.SetOptions(fos | 0x20 | 0x40); // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM
    d.SetTitle(title);
    if (!string.IsNullOrEmpty(start) && System.IO.Directory.Exists(start)) {
      try { var iid = typeof(IShellItem).GUID; IShellItem s; SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out s); d.SetFolder(s); } catch {}
    }
    if (d.Show(owner) != 0) return null;
    IShellItem r; d.GetResult(out r);
    string path; r.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
    return path;
  }
}`;

function psString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** Windows dialogs, shown on top of the browser. */
function dialog(kind: "folder" | "clips" | "demo", start = ""): Promise<string | null> {
  const owner = "Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.Form; $f.TopMost=$true; $f.ShowInTaskbar=$false; $f.Opacity=0; $null=$f.Show();";
  const ps =
    kind !== "demo"
      ? `${owner} Add-Type -TypeDefinition @'\n${FOLDER_PICKER}\n'@\n$p=[DemoclipFolderPicker]::Pick(${psString(kind === "clips" ? "Folder for recorded clips" : "Folder with CS2 demos")}, ${psString(start)}, $f.Handle); if($p){[Console]::Out.Write("<<$p>>")}`
      : `${owner} $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Filter='CS2 demos (*.dem)|*.dem'; if($d.ShowDialog($f) -eq 'OK'){[Console]::Out.Write("<<$($d.FileName)>>")}`;
  // Encoded, so the C# and quotes pass through unchanged.
  const encoded = Buffer.from(ps, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-STA", "-EncodedCommand", encoded], { windowsHide: true }, (err, out) => resolve(err ? null : (/<<(.+?)>>/s.exec(out)?.[1] ?? null)));
  });
}

/** Opens Explorer on a folder, or on a file's folder with the file selected. */
function reveal(target: string): void {
  const p = path.resolve(target);
  const isDir = fs.existsSync(p) && fs.statSync(p).isDirectory();
  // Explorer parses its own command line: the path must be quoted as one piece after /select,.
  const args = isDir ? `"${p}"` : `/select,"${p}"`;
  spawn("explorer.exe", [args], { detached: true, stdio: "ignore", windowsVerbatimArguments: true }).unref();
}

function checks(cfg: Config) {
  const { dir } = resolveHlaeDir(cfg.record);
  return {
    hlae: fs.existsSync(path.join(dir, "HLAE.exe")),
    ffmpeg: fs.existsSync(ffmpegPath(cfg.record)),
    hlaeDir: dir,
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("cross-origin-resource-policy", "same-origin");
  res.setHeader("content-security-policy", "frame-ancestors 'self'; base-uri 'none'; object-src 'none'");
  try {
    // The Host check blocks DNS rebinding. Browser API requests and clip loads stay same-origin.
    const host = req.headers.host?.toLowerCase();
    const port = req.socket.localPort === 80 ? "" : `:${req.socket.localPort}`;
    if (host !== `127.0.0.1${port}` && host !== `localhost${port}`) return send(res, 403, { error: "forbidden" });
    const origin = `http://${host}`;
    const url = new URL(req.url ?? "/", origin);
    if (url.origin !== origin || (req.headers.origin !== undefined && req.headers.origin !== origin)) {
      return send(res, 403, { error: "forbidden" });
    }
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) {
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin" && site !== "none") return send(res, 403, { error: "forbidden" });
    }
    if (req.method !== "GET" && req.headers["x-democlip"] !== "1") return send(res, 403, { error: "forbidden" });

    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      const push = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      push("status", engine.status);
      push("log", engine.recentLog());
      const onStatus = (s: unknown) => push("status", s);
      const onLog = (l: string) => push("log", [l]);
      const onLibrary = () => push("library", {});
      engine.on("status", onStatus).on("log", onLog).on("library", onLibrary);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => {
        clearInterval(ping);
        engine.off("status", onStatus).off("log", onLog).off("library", onLibrary);
      });
      return;
    }
    if (route === "GET /api/status") return send(res, 200, { product: "Postplant", ...engine.status });
    if (route === "GET /api/settings") {
      const cfg = engine.cfg;
      // The page never gets the keys themselves, and neither does any other program that asks.
      const settings = readSettings();
      settings.bot = { ...settings.bot, apiKey: mask(settings.bot.apiKey), token: mask(settings.bot.token) };
      return send(res, 200, { settings, defaults: defaultSettings(), effective: { linkedSteamId: cfg.linkedSteamId, folders: cfg.watch.folders, outDir: cfg.record.outDir, gameSize: gameResolution(cfg.linkedSteamId), monitor: await monitorSize() }, checks: checks(cfg) });
    }
    if (route === "PUT /api/settings") {
      const next = await body<Config>(req);
      const problem = next.record?.customArgs?.trim() ? customArgsProblem(next.record.customArgs) : null;
      if (problem) return send(res, 400, { error: `Custom ffmpeg options: ${problem}` });
      if (next.record?.launchOptions?.includes('"')) return send(res, 400, { error: "Extra launch options can't contain double quotes." });
      const saved = readSettings().bot;
      next.bot = { ...saved, ...next.bot, apiKey: unmask(next.bot?.apiKey, saved.apiKey), token: unmask(next.bot?.token, saved.token) };
      await writeSettings(next);
      engine.reloadConfig();
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/bot/fetch") {
      const { count } = await body<{ count: number }>(req);
      try {
        return send(res, 200, { ok: true, fetched: await engine.fetchOlderBotDemos(Math.max(1, Math.min(100, Number(count) || 5))) });
      } catch (e) {
        return send(res, 200, { ok: false, error: (e as Error).message });
      }
    }
    if (route === "POST /api/estimate") {
      const { record } = await body<{ record: Config["record"] }>(req);
      const now = encodeInfo({ ...engine.cfg.record, ...record }, await monitorSize(), engine.cfg.linkedSteamId);
      const past = engine
        .library()
        .filter((c) => c.enc && c.bytes)
        .slice(0, 200)
        .map((c) => ({ enc: c.enc!, bytes: c.bytes!, seconds: c.seconds }));
      return send(res, 200, { ...estimateSize(now, past), width: now.width, height: now.height });
    }
    if (route === "POST /api/update/check") return send(res, 200, await engine.checkApp());
    if (route === "POST /api/update/install") {
      try {
        await engine.updateApp();
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/hlae/check") return send(res, 200, await engine.checkHlae());
    if (route === "POST /api/hlae/install") {
      engine.askHlae();
      return send(res, 200, { ok: true });
    }
    if (route === "GET /api/encoders") {
      const file = ffmpegPath(engine.cfg.record);
      if (!fs.existsSync(file)) return send(res, 200, []);
      return send(res, 200, (await workingEncoders(file)).map((e) => ({ ...e, label: ENCODER_LABELS[e.encoder] })));
    }
    if (route === "GET /api/demos") return send(res, 200, await engine.listDemos());
    if (route === "POST /api/replay/demo") {
      const { file } = await body<{ file?: string }>(req);
      if (typeof file !== "string" || !path.isAbsolute(file) || !/\.dem$/i.test(file)) {
        return send(res, 400, { error: "Choose a CS2 .dem file." });
      }
      const demo = await fs.promises.open(file, "r").catch(() => null);
      if (!demo) return send(res, 404, { error: "The demo could not be opened." });
      try {
        const stat = await demo.stat();
        const header = Buffer.alloc(8);
        if (!stat.isFile() || stat.size <= header.length || (await demo.read(header, 0, header.length, 0)).bytesRead !== header.length ||
            header.toString("ascii") !== "PBDEMS2\0") {
          return send(res, 400, { error: "This file does not look like a CS2 demo." });
        }
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": stat.size, "cache-control": "no-store" });
        await pipeline(demo.createReadStream({ start: 0, end: stat.size - 1, autoClose: false }), res);
        return;
      } finally {
        await demo.close();
      }
    }
    if (route === "POST /api/plan") {
      const { file } = await body<{ file: string }>(req);
      if (!/\.dem$/i.test(file) || !fs.existsSync(file)) return send(res, 400, { error: "Demo not found." });
      return send(res, 200, await engine.planDemo(file));
    }
    if (route === "POST /api/record") {
      const { file, clipIds, edits, record } = await body<{ file: string; clipIds: string[] | null; edits?: ClipEdit[]; record?: unknown }>(req);
      if (!/\.dem$/i.test(file) || !fs.existsSync(file)) return send(res, 400, { error: "Demo not found." });
      if (clipIds != null && (!Array.isArray(clipIds) || clipIds.some((id) => typeof id !== "string"))) return send(res, 400, { error: "Bad clip list." });
      if (edits != null && !Array.isArray(edits)) return send(res, 400, { error: "Bad clip edits." });
      let job;
      try {
        job = checkJobRecord(record);
        await engine.checkEdits(path.resolve(file), edits ?? []);
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
      engine.enqueue(path.resolve(file), clipIds, edits ?? [], job);
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/open-link") {
      const { url: link, steam } = await body<{ url: string; steam?: boolean }>(req);
      const href = outsideLink(link);
      if (!href) return send(res, 400, { error: "Postplant doesn't open that link." });
      openLink(href, steam === true);
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/demos/delete") {
      const { file } = await body<{ file: string }>(req);
      try {
        await engine.deleteDemo(String(file ?? ""));
        return send(res, 200, { ok: true });
      } catch (e) {
        return send(res, 409, { error: (e as Error).message });
      }
    }
    if (route === "POST /api/cs2/open") {
      const { file, tick, steamid } = await body<{ file: string; tick?: number; steamid?: string }>(req);
      if (typeof file !== "string" || !/\.dem$/i.test(file) || !fs.existsSync(file)) return send(res, 400, { error: "Demo not found." });
      if (tick != null && (!Number.isSafeInteger(tick) || tick < 0)) return send(res, 400, { error: "Bad tick." });
      if (steamid != null && !/^\d{17}$/.test(steamid)) return send(res, 400, { error: "Bad player." });
      try {
        // Answers once the demo is playing (starting CS2 takes a while).
        return send(res, 200, { ok: true, ...(await engine.openInCs2(file, tick ?? undefined, steamid ?? undefined)) });
      } catch (e) {
        return send(res, 409, { error: (e as Error).message });
      }
    }
    if (route === "POST /api/watch") {
      const { on, backlog } = await body<{ on: boolean; backlog?: number }>(req);
      engine.setWatching(on, backlog ?? 0);
      return send(res, 200, engine.status);
    }
    if (route === "POST /api/stop") {
      engine.stop();
      return send(res, 200, engine.status);
    }
    if (route === "POST /api/forget") {
      engine.forget((await body<{ file: string }>(req)).file);
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/bot/test") {
      // Checks the address and token typed in Settings, before they're saved.
      const { url: botUrl, token } = await body<{ url: string; token: string }>(req);
      if (!/^https?:\/\/[^\s]+$/i.test(botUrl?.trim() ?? "")) return send(res, 200, { ok: false, error: "The address should look like http://192.168.1.20:8730." });
      try {
        const st = await botStatus({ url: botUrl, token: unmask(token, engine.cfg.bot.token) });
        return send(res, 200, {
          ok: true,
          connected: st.connected,
          encrypted: st.encrypted,
          players: st.players.length,
          demos: st.matches.filter((m) => m.status === "downloaded").length,
        });
      } catch (e) {
        return send(res, 200, { ok: false, error: (e as Error).message });
      }
    }
    if (route === "GET /api/bot") {
      // The bot Settings manages: Postplant's own (with its log) or the one it connects to.
      const cfg = engine.cfg;
      const host = cfg.bot.mode === "hosted" ? botHost.status() : null;
      if (!botEnabled(cfg)) return send(res, 200, { host, bot: null, error: null });
      try {
        return send(res, 200, { host, bot: await botStatus(botLink(cfg)), error: null });
      } catch (e) {
        return send(res, 200, { host, bot: null, error: (e as Error).message });
      }
    }
    if (route === "POST /api/bot/manage") {
      const { method, route: botRoute, body: botBody } = await body<{ method: string; route: string; body?: unknown }>(req);
      try {
        return send(res, 200, await manageBot(engine.cfg, String(method), String(botRoute), botBody));
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
    }
    if (route === "GET /api/library") return send(res, 200, engine.libraryWithDemos());
    if (route === "DELETE /api/clips") {
      engine.deleteClip(url.searchParams.get("file") ?? "");
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/reveal") {
      const { clip, file } = await body<{ clip?: string; file?: string }>(req);
      const target = clip ? clipPath(clip) : file && fs.existsSync(file) ? file : engine.cfg.record.outDir;
      fs.mkdirSync(engine.cfg.record.outDir, { recursive: true });
      reveal(target);
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/pick") {
      const { kind, start } = await body<{ kind: "folder" | "clips" | "demo"; start?: string }>(req);
      return send(res, 200, { path: await dialog(kind, start) });
    }
    if (req.method === "GET" && url.pathname.startsWith("/media/")) {
      const file = clipPath(decodeURIComponent(url.pathname.slice("/media/".length)));
      if (!fs.existsSync(file)) return send(res, 404, { error: "Not found." });
      return serveFile(req, res, file, "video/mp4");
    }
    const font = /^\/fonts\/(inter|barlow)\/(.+)$/.exec(url.pathname);
    if (req.method === "GET" && font) {
      const base = FONTS[font[1]!]!;
      const file = path.resolve(base, decodeURIComponent(font[2]!));
      if (!file.startsWith(base + path.sep) || !/\.(css|woff2?)$/.test(file) || !fs.existsSync(file)) return send(res, 404, { error: "Not found." });
      res.writeHead(200, { "content-type": TYPES[path.extname(file)]!, "cache-control": "max-age=86400" });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = path.resolve(UI, rel);
      if (!file.startsWith(UI + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, { error: "Not found." });
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      return fs.createReadStream(file).pipe(res);
    }
    send(res, 404, { error: "Not found." });
  } catch (e) {
    if (e instanceof RequestError) {
      if (e.status === 413) res.setHeader("connection", "close");
      return send(res, e.status, { error: e.message });
    }
    engine.log(`API error: ${(e as Error).message}`);
    if (!res.headersSent) send(res, 500, { error: (e as Error).message });
  }
});

server.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") {
    console.log(`Already running: http://127.0.0.1:${PORT}`);
    if (!process.argv.includes("--no-open")) spawn("cmd", ["/c", "start", "", `http://127.0.0.1:${PORT}`], { detached: true, stdio: "ignore" }).unref();
    process.exit(0);
  }
  throw e;
});

// Started by the desktop app: stop when the app is gone (closed, crashed or killed).
const parent = Number(process.env.DEMOCLIP_PARENT_PID ?? 0);
if (parent) {
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      console.log("the desktop app is gone; stopping");
      process.exit(0);
    }
  }, 3000).unref();
}

server.listen(PORT, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${PORT}`;
  engine.log(`Postplant on ${url}`);
  if (!process.argv.includes("--no-open")) spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  void engine.run();
  void monitorSize(); // ready by the time the settings ask for it
});
