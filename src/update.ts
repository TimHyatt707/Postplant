// Updates Postplant itself from its GitHub releases. Both the installed and the portable app take the
// release's portable zip and swap in its app and service files (the installed app also updates its
// version in Windows' app list); the installer is only used when a release has no zip. Downloads are
// checked against GitHub's SHA-256 like HLAE's. Updating closes the app, so a small hidden
// PowerShell script finishes the job and starts it again.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DATA, INSTALLED, ROOT } from "./config.ts";
import { asset, download, releaseJson, unzip, type Release } from "./hlae.ts";

const APP_API = "https://api.github.com/repos/TimHyatt707/Postplant/releases/latest";

export const APP_VERSION: string = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

/** How this copy runs: the desktop app tells the service; from source there is nothing to install. */
export type AppKind = "installed" | "portable" | "source";
export const APP_KIND: AppKind = process.env.DEMOCLIP_APP_KIND === "portable" ? "portable" : process.env.DEMOCLIP_APP_KIND === "installed" || (INSTALLED && process.env.DEMOCLIP_APP_EXE) ? "installed" : "source";
const APP_EXE = process.env.DEMOCLIP_APP_EXE ?? "";
const APP_PID = Number(process.env.DEMOCLIP_PARENT_PID ?? 0);

export const canSelfUpdate = () => APP_KIND !== "source" && !!APP_EXE && fs.existsSync(APP_EXE) && APP_PID > 0;

/** A Postplant release and which of its downloads to update from. */
export type AppRelease = Release & { file: "zip" | "setup" };

export async function latestApp(): Promise<AppRelease> {
  const rel = await releaseJson(APP_API);
  const zip = rel.assets.some((a) => a.name === "Postplant-Portable.zip");
  if (zip || APP_KIND === "portable") return { ...asset(rel, (name) => name === "Postplant-Portable.zip", "portable app"), file: "zip" };
  return { ...asset(rel, (name) => name === "Postplant-Setup.exe", "installer"), file: "setup" };
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Where the installer registers Postplant in Windows' app list (per-user install). */
const UNINSTALL_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Postplant";

/**
 * Downloads `rel`, then hands over to a hidden script that waits for the service to exit, closes
 * the app, installs and starts the new version. The caller should exit the service right after.
 */
export async function installApp(rel: AppRelease, progress: (s: string) => void): Promise<void> {
  if (!canSelfUpdate()) throw new Error("This copy runs from source: update it with git pull instead.");
  const work = path.join(DATA, "update");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const exeDir = path.dirname(APP_EXE);
  let finish: string;
  if (rel.file === "zip") {
    const zip = path.join(work, "postplant.zip");
    await download(rel, zip, `Postplant ${rel.version}`, progress);
    progress(`Unpacking Postplant ${rel.version}`);
    const out = path.join(work, "new");
    await unzip(zip, out);
    const top = fs.readdirSync(out).map((d) => path.join(out, d)).find((d) => fs.existsSync(path.join(d, "service", "node.exe")));
    const exe = top && fs.readdirSync(top).find((f) => /\.exe$/i.test(f));
    if (!top || !exe) throw new Error("the download doesn't look like the portable app; nothing was changed");
    // The new exe takes the old one's name, so shortcuts keep working. data/ and tools/ aren't in the
    // zip; the installed app's uninstaller stays, and portable.txt is only for the portable app.
    finish = [
      `Copy-Item -LiteralPath ${q(path.join(top, exe))} -Destination ${q(APP_EXE)} -Force`,
      `robocopy ${q(path.join(top, "service"))} ${q(path.join(exeDir, "service"))} /MIR /R:5 /W:1 /NFL /NDL /NJH /NJS | Out-Null`,
      APP_KIND === "portable"
        ? `Copy-Item -LiteralPath ${q(path.join(top, "portable.txt"))} -Destination ${q(exeDir)} -Force -ErrorAction SilentlyContinue`
        : `Set-ItemProperty -LiteralPath ${q(UNINSTALL_KEY)} -Name DisplayVersion -Value ${q(rel.version)} -ErrorAction SilentlyContinue`,
      `Start-Process -FilePath ${q(APP_EXE)}`,
      `Remove-Item -LiteralPath ${q(work)} -Recurse -Force -ErrorAction SilentlyContinue`,
    ].join("\n");
  } else {
    const setup = path.join(work, `Postplant_${rel.version}_x64-setup.exe`);
    await download(rel, setup, `Postplant ${rel.version}`, progress);
    // /P is passive, /UPDATE preserves the installation, and /R restarts the app.
    finish = [
      `$installer = Start-Process -FilePath ${q(setup)} -ArgumentList '/P','/UPDATE','/R' -Wait -PassThru`,
      'if ($installer.ExitCode -ne 0) { throw "Postplant setup exited with code $($installer.ExitCode)." }',
      `Remove-Item -LiteralPath ${q(work)} -Recurse -Force -ErrorAction SilentlyContinue`,
    ].join("\n");
  }
  const script = [
    "$ErrorActionPreference = 'Continue'",
    `Start-Transcript -LiteralPath ${q(path.join(DATA, "update.log"))} -Force | Out-Null`,
    `Wait-Process -Id ${process.pid} -Timeout 30 -ErrorAction SilentlyContinue`,
    `Stop-Process -Id ${APP_PID} -Force -ErrorAction SilentlyContinue`,
    `Wait-Process -Id ${APP_PID} -Timeout 30 -ErrorAction SilentlyContinue`,
    "Start-Sleep -Milliseconds 500",
    finish,
    "Stop-Transcript | Out-Null",
  ].join("\n");
  // Started through Start-Process so it gets its own (hidden) console and outlives this service:
  // a PowerShell spawned straight from Node ends when Node does.
  const ps1 = path.join(DATA, "update-finish.ps1");
  fs.writeFileSync(ps1, "\ufeff" + script.replace(/\n/g, "\r\n"), "utf8");
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Start-Process -FilePath powershell -WindowStyle Hidden -WorkingDirectory ${q(process.env.SystemRoot ?? "C:\\Windows")} -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${q(`"${ps1}"`)}`,
    ],
    { windowsHide: true, timeout: 30_000 },
  );
}
