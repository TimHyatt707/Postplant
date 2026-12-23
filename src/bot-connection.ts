// The connection to a match bot. For an http:// address it's encrypted with a key made from the bot's
// token (TLS with a pre-shared key, see the bot's src/encryption.ts): no certificates, the token is
// never sent, and only a bot that knows it can answer. Bots from before that still work unencrypted,
// with two limits: they never get a Steam password, and once an address has answered encrypted, it's
// never used unencrypted again. An https:// address (a proxy in front of the bot) uses normal HTTPS.
import { hkdfSync } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { DATA } from "./config.ts";

export interface BotRequest {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  /** It carries a Steam password or code: only over an encrypted connection. */
  secret?: boolean;
}

export interface BotAnswer {
  res: Response;
  encrypted: boolean;
}

export class WrongToken extends Error {}
/** The other end is there, but doesn't speak TLS. */
class NotEncrypted extends Error {}

/** Addresses that have answered encrypted. */
const REMEMBERED = path.join(DATA, "bot-encrypted.json");

function remembered(file: string): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

/** On this computer nothing crosses a network. */
const isLocal = (u: URL) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);

function tokenKey(token: string): Buffer {
  return Buffer.from(hkdfSync("sha256", token, "", "cs2-match-bot tls v1", 32));
}

function encrypted(url: URL, token: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const options = {
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || 80,
      path: url.pathname + url.search,
      method: init.method,
      headers: init.headers as Record<string, string>,
      signal: init.signal ?? undefined,
      agent: false, // a kept connection could belong to another token
      servername: "",
      minVersion: "TLSv1.2",
      maxVersion: "TLSv1.2",
      ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
      checkServerIdentity: () => undefined, // knowing the key is the identity
      pskCallback: () => ({ psk: tokenKey(token), identity: "postplant" }),
    } as https.RequestOptions;
    const req = https.request(options, (msg: IncomingMessage) => {
      const headers = Object.entries(msg.headers).map(([k, v]) => [k, String(v)] as [string, string]);
      resolve(new Response(Readable.toWeb(msg) as unknown as ReadableStream, { status: msg.statusCode, headers }));
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      else if (/\balert\b/i.test(e.message)) reject(new WrongToken()); // it does speak TLS, but with another key
      else if (e.code === "EPROTO" || e.code?.startsWith("ERR_SSL")) reject(new NotEncrypted());
      else reject(e);
    });
    req.end(init.body as string | undefined);
  });
}

/** Sends one request to the bot. Network errors come through as they are. */
export async function askBot(root: string, token: string, route: string, req: BotRequest = {}, file = REMEMBERED): Promise<BotAnswer> {
  const url = new URL(`${root}${route}`);
  const init = (withToken: boolean): RequestInit => ({
    method: req.method ?? "GET",
    headers: { ...(withToken ? { Authorization: `Bearer ${token}` } : {}), ...(req.body === undefined ? {} : { "content-type": "application/json" }) },
    body: req.body === undefined ? undefined : JSON.stringify(req.body),
    signal: AbortSignal.timeout(req.timeoutMs ?? 10_000),
  });
  if (url.protocol === "https:") return { res: await fetch(url, init(true)), encrypted: true };

  const known = remembered(file).includes(url.host);
  try {
    const res = await encrypted(url, token, init(false));
    if (!known && !isLocal(url)) fs.writeFileSync(file, JSON.stringify([...remembered(file), url.host]));
    return { res, encrypted: true };
  } catch (e) {
    // Bots from before encryption may also just hang up.
    if (!(e instanceof NotEncrypted) && (known || (e as NodeJS.ErrnoException).code !== "ECONNRESET")) throw e;
  }
  if (known) throw new Error("The bot at this address used to encrypt the connection and now doesn't, so Postplant stopped. Update the bot, or check that this is really your bot and its BOT_TOKEN has at least 24 characters.");
  if (req.secret && !isLocal(url)) throw new Error("This bot can't encrypt the connection yet, so your Steam login wasn't sent. Update the bot first (git pull, then docker compose up -d --build).");
  return { res: await fetch(url, init(true)), encrypted: false };
}
