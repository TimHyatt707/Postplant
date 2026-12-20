// CS2's remote console (-netconport): send commands, read what the console prints.
import net from "node:net";

export class NetCon {
  private sock: net.Socket | null = null;
  private buf = "";
  private listeners: ((line: string) => void)[] = [];

  private port: number;
  private host: string;

  constructor(port: number, host = "127.0.0.1") {
    this.port = port;
    this.host = host;
  }

  /** Connects, retrying until the game opens the port or the timeout runs out. */
  async connect(timeoutMs = 180_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      try {
        this.sock = await new Promise<net.Socket>((resolve, reject) => {
          const s = net.connect(this.port, this.host, () => resolve(s));
          s.once("error", reject);
        });
        break;
      } catch {
        if (Date.now() > until) throw new Error(`CS2 console not reachable on port ${this.port}`);
        await sleep(1000);
      }
    }
    this.sock.setEncoding("utf8");
    this.sock.on("data", (d: string) => {
      this.buf += d;
      const lines = this.buf.split(/\r?\n/);
      this.buf = lines.pop() ?? "";
      for (const l of lines) for (const f of this.listeners) f(l);
    });
    this.sock.on("error", () => {});
  }

  get connected(): boolean {
    return !!this.sock && !this.sock.destroyed;
  }

  send(cmd: string): void {
    if (!this.sock) throw new Error("not connected");
    this.sock.write(cmd + "\n");
  }

  onLine(f: (line: string) => void): () => void {
    this.listeners.push(f);
    return () => (this.listeners = this.listeners.filter((g) => g !== f));
  }

  /** Sends a command and collects console output for `ms`. */
  async query(cmd: string, ms = 1500): Promise<string[]> {
    const lines: string[] = [];
    const off = this.onLine((l) => lines.push(l));
    this.send(cmd);
    await sleep(ms);
    off();
    return lines;
  }

  /** Waits for a console line matching `re`. */
  waitFor(re: RegExp, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        reject(new Error(`timed out waiting for ${re}`));
      }, timeoutMs);
      const off = this.onLine((l) => {
        if (re.test(l)) {
          clearTimeout(t);
          off();
          resolve(l);
        }
      });
    });
  }

  close(): void {
    this.sock?.end();
    this.sock = null;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
