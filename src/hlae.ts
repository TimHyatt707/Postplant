// Installs and updates HLAE (and the ffmpeg it records with) from their GitHub releases.
// Every download is checked against the SHA-256 GitHub publishes for it.
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HLAE_API = "https://api.github.com/repos/advancedfx/advancedfx/releases/latest";
const FFMPEG_API = "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest";
const HEADERS = { "user-agent": "cs2-democlip", accept: "application/vnd.github+json" };

export interface Release {
  version: string;
  url: string;
  sha256: string;
  size: number;
  page: string;
}

/** Version of the HLAE in `dir` ("2.193.2"), or null when there is none. */
export function installedVersion(dir: string): string | null {
  const exe = path.join(dir, "HLAE.exe");
  if (!fs.existsSync(exe)) return null;
  try {
    const v = execFileSync(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.FileVersion`],
      { encoding: "utf8", windowsHide: true, timeout: 15_000 },
    ).trim();
    return v.split(".").slice(0, 3).join(".") || "unknown";
  } catch {
    return "unknown";
  }
}

export function hasFfmpeg(dir: string): boolean {
  return fs.existsSync(path.join(dir, "ffmpeg", "bin", "ffmpeg.exe")) || fs.existsSync(path.join(dir, "ffmpeg", "ffmpeg.ini"));
}

/** 2.193.10 > 2.193.2 */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

export async function releaseJson(api: string): Promise<{ tag_name: string; html_url: string; assets: { name: string; browser_download_url: string; size: number; digest?: string }[] }> {
  const res = await fetch(api, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 403 ? " (too many checks; try again in an hour)" : ""}`);
  return (await res.json()) as never;
}

export function asset(rel: Awaited<ReturnType<typeof releaseJson>>, test: (name: string) => boolean, what: string): Release {
  const a = rel.assets.filter((x) => test(x.name)).sort((x, y) => y.name.localeCompare(x.name, undefined, { numeric: true }))[0];
  if (!a) throw new Error(`no ${what} download in the latest release`);
  const sha256 = a.digest?.startsWith("sha256:") ? a.digest.slice(7) : "";
  if (!sha256) throw new Error(`the ${what} download has no checksum to check it against`);
  return { version: rel.tag_name.replace(/^v/, ""), url: a.browser_download_url, sha256, size: a.size, page: rel.html_url };
}

export async function latestHlae(): Promise<Release> {
  return asset(await releaseJson(HLAE_API), (n) => /^hlae_[\d_]+\.zip$/i.test(n), "HLAE");
}

/** A release build (ffmpeg-n9.1-latest-win64-gpl-9.1.zip), GPL so it has x264/x265. */
async function latestFfmpeg(): Promise<Release> {
  return asset(await releaseJson(FFMPEG_API), (n) => /^ffmpeg-n[\d.]+-latest-win64-gpl-[\d.]+\.zip$/.test(n), "ffmpeg");
}

type Progress = (text: string) => void;

export async function download(rel: Release, file: string, what: string, progress: Progress): Promise<void> {
  const res = await fetch(rel.url, { headers: { "user-agent": HEADERS["user-agent"] }, signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`downloading ${what} failed (${res.status})`);
  const hash = crypto.createHash("sha256");
  let got = 0;
  let shown = -1;
  const body = Readable.fromWeb(res.body as never);
  body.on("data", (chunk: Buffer) => {
    hash.update(chunk);
    got += chunk.length;
    const pct = Math.floor((got / rel.size) * 100);
    if (pct !== shown && pct % 5 === 0) progress(`Downloading ${what}: ${(shown = pct)}% of ${Math.round(rel.size / 1e6)} MB`);
  });
  await pipeline(body, fs.createWriteStream(file));
  if (hash.digest("hex") !== rel.sha256) {
    fs.rmSync(file, { force: true });
    throw new Error(`the ${what} download doesn't match its published checksum; nothing was changed`);
  }
}

/** Windows' own tar (not Git's, which can't read zips) unpacks zips; `only` limits it to matching entries. */
export function unzip(zip: string, to: string, only?: string): Promise<void> {
  fs.mkdirSync(to, { recursive: true });
  const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return new Promise((resolve, reject) =>
    execFile(tar, ["-xf", zip, "-C", to, ...(only ? [only] : [])], { windowsHide: true, timeout: 10 * 60_000 }, (err) => (err ? reject(new Error(`unpacking failed: ${err.message}`)) : resolve())),
  );
}

function findUp(dir: string, name: string): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === name) return p;
    if (e.isDirectory()) {
      const f = findUp(p, name);
      if (f) return f;
    }
  }
  return null;
}

/**
 * Installs HLAE into `dir`, or replaces the one there with `rel`. The old folder's ffmpeg is kept.
 * The new copy is unpacked next to it first and swapped in only when complete.
 */
export async function installHlae(dir: string, rel: Release, progress: Progress): Promise<void> {
  const work = `${dir}.democlip-download`;
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    const zip = path.join(work, "hlae.zip");
    await download(rel, zip, `HLAE ${rel.version}`, progress);
    progress(`Unpacking HLAE ${rel.version}`);
    const fresh = path.join(work, "HLAE");
    await unzip(zip, fresh);
    const exe = findUp(fresh, "hlae.exe");
    if (!exe) throw new Error("the HLAE download has no HLAE.exe");
    const root = path.dirname(exe);
    const old = `${dir}.democlip-old`;
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(dir)) {
      try {
        fs.renameSync(dir, old);
      } catch {
        throw new Error(`HLAE's folder is in use (${dir}); close HLAE and CS2 and try again`);
      }
    }
    try {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.renameSync(root, dir);
    } catch (e) {
      if (fs.existsSync(old) && !fs.existsSync(dir)) fs.renameSync(old, dir);
      throw e;
    }
    // Keep the ffmpeg that was set up in the old folder (its bin folder or an ffmpeg.ini).
    for (const keep of ["bin", "ffmpeg.ini"]) {
      const from = path.join(old, "ffmpeg", keep);
      const to = path.join(dir, "ffmpeg", keep);
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
      }
    }
    fs.rmSync(old, { recursive: true, force: true });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Puts ffmpeg.exe in HLAE's ffmpeg\bin, where HLAE looks for it. */
export async function installFfmpeg(dir: string, progress: Progress): Promise<void> {
  const rel = await latestFfmpeg();
  const work = path.join(dir, "ffmpeg", ".democlip-download");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    const zip = path.join(work, "ffmpeg.zip");
    await download(rel, zip, "ffmpeg", progress);
    progress("Unpacking ffmpeg");
    await unzip(zip, work, "*/bin/ffmpeg.exe");
    const exe = findUp(work, "ffmpeg.exe");
    if (!exe) throw new Error("the ffmpeg download has no ffmpeg.exe");
    const bin = path.join(dir, "ffmpeg", "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.renameSync(exe, path.join(bin, "ffmpeg.exe"));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
