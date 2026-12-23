// Keys in config.json (the Steam Web API key, a bot's token) are encrypted by Windows (DPAPI) for the
// Windows account that saved them: a copy of the file is no use on another PC or account. It doesn't
// guard against programs running as that same account, which Windows lets decrypt them too.
import { execFile, execFileSync } from "node:child_process";

const PREFIX = "dpapi:";
/** Sent to the settings page instead of a saved key. */
export const MASK = "•".repeat(16);

// Values go in and out through stdin and stdout, never the command line. One line each; "!" if it failed.
const script = (method: "Protect" | "Unprotect") => `
Add-Type -AssemblyName System.Security
while (($line = [Console]::In.ReadLine()) -ne $null) {
  try { [Console]::Out.WriteLine([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}([Convert]::FromBase64String($line), $null, 'CurrentUser'))) }
  catch { [Console]::Out.WriteLine('!') }
}`;
const args = (method: "Protect" | "Unprotect") => ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script(method), "utf16le").toString("base64")];
const options = { encoding: "utf8" as const, windowsHide: true, timeout: 20_000 };

/** Encrypted text -> the key, or null when Windows couldn't decrypt it (another account or PC). */
const known = new Map<string, string | null>();

export const isSealed = (stored: string): boolean => stored.startsWith(PREFIX);

/** The key behind a stored value; "" when it can't be read. Text that isn't encrypted (older settings) is returned as it is. */
export function reveal(stored: string): string {
  if (!isSealed(stored)) return stored;
  if (!known.has(stored)) {
    let key: string | null = null;
    try {
      const line = execFileSync("powershell", args("Unprotect"), { ...options, input: `${stored.slice(PREFIX.length)}\n`, stdio: ["pipe", "pipe", "ignore"] }).trim();
      if (line && line !== "!") key = Buffer.from(line, "base64").toString("utf8");
    } catch {
      // PowerShell didn't run: same as a key that can't be read.
    }
    known.set(stored, key);
  }
  return known.get(stored) ?? "";
}

const unreadable = (stored: string): boolean => isSealed(stored) && known.get(stored) === null;

/** Encrypts a key for config.json. `before` is what's stored now: kept when the key is still the same. */
export async function seal(key: string, before = ""): Promise<string> {
  // An unreadable key shows as empty; saving some other setting must not wipe it.
  if (!key) return unreadable(before) ? before : "";
  if (isSealed(before) && reveal(before) === key) return before;
  const line = await new Promise<string>((resolve, reject) => {
    const child = execFile("powershell", args("Protect"), options, (error, out) => (error ? reject(new Error("Windows couldn't encrypt the key, so it wasn't saved.")) : resolve(out.trim())));
    child.stdin?.on("error", () => {});
    child.stdin?.end(`${Buffer.from(key, "utf8").toString("base64")}\n`);
  });
  if (!line || line === "!") throw new Error("Windows couldn't encrypt the key, so it wasn't saved.");
  const stored = PREFIX + line;
  known.set(stored, key);
  return stored;
}

/** For the settings page: a saved key as dots. */
export const mask = (key: string): string => (key ? MASK : "");

/** What the settings page sent back: dots alone are the saved key; dots around something typed are dropped. */
export function unmask(sent: unknown, saved: string): string {
  if (typeof sent !== "string") return saved;
  return /^•+$/.test(sent) ? saved : sent.replaceAll("•", "").trim();
}
