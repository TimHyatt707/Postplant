// The desktop app's window, and links that should open in the user's own browser. The service has no
// window of its own; the app tells it where its exe is (DEMOCLIP_APP_EXE).
import { execFile, spawn } from "node:child_process";
import path from "node:path";

const APP_EXE = process.env.DEMOCLIP_APP_EXE ?? "";

/** Brings the app's window up, also from the tray. A second copy only shows the running one and exits. */
export function showApp(): void {
  if (APP_EXE) spawn(APP_EXE, [], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}

/** Whether CS2 is the window in front. */
export function cs2InFront(): Promise<boolean> {
  const ps = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);'
$p = 0; [void][W.U]::GetWindowThreadProcessId([W.U]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`;
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true, timeout: 5000 }, (err, out) => resolve(!err && out.trim().toLowerCase() === "cs2"));
  });
}

const LINK_HOSTS = ["github.com", "steamcommunity.com", "help.steampowered.com", "store.steampowered.com"];

/** The link as it may be opened, or null: only https pages on the sites Postplant links to. */
export function outsideLink(link: unknown): string | null {
  if (typeof link !== "string" || !URL.canParse(link)) return null;
  const url = new URL(link);
  return url.protocol === "https:" && LINK_HOSTS.includes(url.hostname) && !url.port && !url.username && !url.password ? url.href : null;
}

/** Whether a link can open inside the Steam app. */
export const isSteamPage = (href: string): boolean => new URL(href).hostname !== "github.com";

/** Opens a link in the default browser, or a Steam page in the Steam app. */
export function openLink(page: string, inSteam = false): void {
  const href = inSteam && isSteamPage(page) ? `steam://openurl/${page}` : page;
  const rundll = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe");
  spawn(rundll, ["url.dll,FileProtocolHandler", href], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}
