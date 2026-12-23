// Runs the match bot (github.com/noman1000/cs2-match-bot) inside Postplant, with no Docker: the
// app carries the bot's code next to its own (match-bot/, a git submodule in a source checkout)
// and runs it on the same Node. The bot listens on 127.0.0.1 only, with a token made for this
// run, and quits when its stdin closes, which also happens if Postplant dies.
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { DATA, ROOT } from "./config.ts";
import { reveal, seal } from "./secrets.ts";

/** The bot's code: the submodule in a source checkout, staged next to src/ in the app. */
export const BOT_CODE = path.join(ROOT, "match-bot");
/** The bot's login token (encrypted, with its key in login-key), followed players and match list. */
export const BOT_HOME = path.join(DATA, "bot-home");

const PREFERRED_PORT = 8731;
const LOG_LINES = 200;

export interface HostSettings {
  apiKey: string;
  pollMinutes: number;
  demosDir: string;
  /** Folders that may already have a match's demo, so it isn't downloaded again. */
  otherDirs?: string[];
}

export interface HostStatus {
  /** This copy of Postplant carries the bot. */
  available: boolean;
  running: boolean;
  error: string | null;
  log: string[];
}

export class BotHost {
  private child: ChildProcess | null = null;
  private port = 0;
  private token = "";
  private settings: HostSettings | null = null;
  private error: string | null = null;
  private lines: string[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private startedAt = 0;

  private readonly code: string;
  private readonly home: string;

  constructor(code = BOT_CODE, home = BOT_HOME) {
    this.code = code;
    this.home = home;
  }

  available(): boolean {
    return fs.existsSync(path.join(this.code, "src", "main.ts")) && fs.existsSync(path.join(this.code, "node_modules", "steam-user"));
  }

  status(): HostStatus {
    return { available: this.available(), running: !!this.child, error: this.error, log: [...this.lines] };
  }

  /** Where Postplant reaches the running bot; null when it isn't running. */
  link(): { url: string; token: string } | null {
    return this.child && this.port ? { url: `http://127.0.0.1:${this.port}`, token: this.token } : null;
  }

  /** Starts, restarts or stops the bot to match the settings (null: stop). */
  async sync(want: HostSettings | null): Promise<void> {
    if (!want) {
      this.settings = null;
      this.stop();
      return;
    }
    const same = this.settings && JSON.stringify(this.settings) === JSON.stringify(want);
    this.settings = want;
    if (same && (this.child || this.restartTimer)) return;
    this.stop();
    await this.start();
  }

  stop(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    this.child = null;
    this.port = 0;
    if (!child) return;
    // Closing stdin asks the bot to log off and quit; kill it if it hasn't after a few seconds.
    child.stdin?.end();
    const timer = setTimeout(() => child.kill(), 5000);
    timer.unref();
    child.once("exit", () => clearTimeout(timer));
  }

  private note(line: string): void {
    const clean = line.replace(/\r/g, "").trimEnd();
    if (!clean) return;
    this.lines.push(clean);
    if (this.lines.length > LOG_LINES) this.lines.splice(0, this.lines.length - LOG_LINES);
  }

  /**
   * The key the bot encrypts its Steam login with, made on first use and itself encrypted by Windows.
   * One that can't be decrypted (a copy from another PC or account) is set aside for a new key; the
   * bot then asks to log in again.
   */
  private async loginKey(): Promise<string> {
    const file = path.join(this.home, "login-key");
    const stored = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
    const saved = stored && reveal(stored);
    if (saved) return saved;
    const key = crypto.randomBytes(32).toString("hex");
    const sealed = await seal(key);
    fs.mkdirSync(this.home, { recursive: true });
    if (stored) {
      fs.renameSync(file, `${file}.old`);
      this.note("The bot's saved Steam login was encrypted on another PC or Windows account. Log it in again.");
    }
    fs.writeFileSync(file, sealed);
    return key;
  }

  private async start(): Promise<void> {
    const s = this.settings;
    if (!s) return;
    this.error = null;
    if (!this.available()) {
      this.error = "This copy of Postplant doesn't include the match bot.";
      return;
    }
    if (!s.apiKey.trim()) {
      this.error = "Enter a Steam Web API key.";
      return;
    }
    let loginKey: string;
    try {
      loginKey = await this.loginKey();
    } catch (e) {
      this.error = `The match bot wasn't started, so its Steam login isn't saved unprotected: ${(e as Error).message}`;
      return;
    }
    const port = await freePort(PREFERRED_PORT);
    // Changed or switched off in the meantime: that call starts it, or nothing does.
    if (this.settings !== s) return;
    this.port = port;
    this.token = crypto.randomBytes(24).toString("hex");
    fs.mkdirSync(path.join(this.home, "data"), { recursive: true });
    fs.mkdirSync(s.demosDir, { recursive: true });
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(this.code, "src", "main.ts"), "run"], {
      cwd: this.code,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        STEAM_API_KEY: s.apiKey.trim(),
        DATA_DIR: path.join(this.home, "data"),
        DEMOS_DIR: s.demosDir,
        OTHER_DEMO_DIRS: (s.otherDirs ?? []).join(path.delimiter),
        POLL_MINUTES: String(s.pollMinutes),
        STATUS_PORT: String(this.port),
        BOT_TOKEN: this.token,
        LOGIN_KEY: loginKey,
        LISTEN_HOST: "127.0.0.1",
        EXIT_WITH_STDIN: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.startedAt = Date.now();
    this.note(`starting the match bot on 127.0.0.1:${this.port}`);
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream?.setEncoding("utf8");
      stream?.on("data", (chunk: string) => {
        const parts = (rest + chunk).split("\n");
        rest = parts.pop() ?? "";
        for (const p of parts) this.note(p);
      });
    }
    child.on("error", (e) => {
      this.error = `Couldn't start the match bot: ${e.message}`;
      this.note(this.error);
    });
    child.on("exit", (code) => {
      if (this.child !== child) return; // stopped on purpose
      this.child = null;
      this.port = 0;
      const last = this.lines.at(-1) ?? "";
      this.error = `The match bot stopped (exit code ${code}). ${last}`.trim();
      // Try again after a minute if it had been running a while; a bot that quits at once (bad key,
      // broken install) stays stopped until the settings change.
      if (this.settings && Date.now() - this.startedAt > 60_000) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          void this.start();
        }, 60_000);
        this.restartTimer.unref();
      }
    });
  }
}

/** The preferred port if it's free on 127.0.0.1, otherwise any free one. */
export function freePort(preferred: number): Promise<number> {
  const tryPort = (port: number) =>
    new Promise<number | null>((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(null));
      srv.listen(port, "127.0.0.1", () => {
        const got = (srv.address() as net.AddressInfo).port;
        srv.close(() => resolve(got));
      });
    });
  return tryPort(preferred).then((p) => p ?? tryPort(0).then((q) => q ?? preferred));
}

export const botHost = new BotHost();
process.on("exit", () => botHost.stop());
