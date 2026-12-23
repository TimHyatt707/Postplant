import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { acceptEncrypted } from "../match-bot/src/encryption.ts";
import { askBot, WrongToken } from "./bot-connection.ts";

const TOKEN = "a1b2c3d4".repeat(6);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-bot-"));
const file = path.join(dir, "bot-encrypted.json");
const open: http.Server[] = [];
afterAll(() => open.forEach((s) => (s.closeAllConnections(), s.close())));

/** A bot, old (plain only) or new, that says what it received. */
async function bot(isNew: boolean, port = 0) {
  const got: { route: string; auth?: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      got.push({ route: req.url!, auth: req.headers.authorization, body });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  if (isNew) acceptEncrypted(server, TOKEN, () => {});
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  open.push(server);
  const p = (server.address() as AddressInfo).port;
  return { got, server, port: p, url: `http://127.0.0.1:${p}` };
}
/** The same address, as if it were on the network. */
const remote = (port: number) => `http://${os.hostname()}:${port}`;
async function lanBot(isNew: boolean, port = 0) {
  const b = await bot(isNew, port);
  b.server.closeAllConnections();
  await new Promise<void>((r) => b.server.close(() => r()));
  await new Promise<void>((r) => b.server.listen(b.port, r));
  return { ...b, url: remote(b.port) };
}

test("a new bot is reached encrypted, and never sees the token itself", async () => {
  const b = await bot(true);
  const { res, encrypted } = await askBot(b.url, TOKEN, "/api/login", { method: "POST", body: { password: "pw" }, secret: true }, file);
  expect(encrypted).toBe(true);
  expect(await res.json()).toEqual({ ok: true });
  expect(b.got).toEqual([{ route: "/api/login", auth: undefined, body: '{"password":"pw"}' }]);
});

test("a wrong token is told apart from a bot without encryption", async () => {
  const b = await bot(true);
  await expect(askBot(b.url, "0".repeat(48), "/api/status", {}, file)).rejects.toBeInstanceOf(WrongToken);
  expect(b.got).toEqual([]);
});

test("an older bot still works, but doesn't get a Steam password over the network", async () => {
  const b = await lanBot(false);
  const { encrypted } = await askBot(b.url, TOKEN, "/api/status", {}, file);
  expect(encrypted).toBe(false);
  expect(b.got[0]!.auth).toBe(`Bearer ${TOKEN}`);
  await expect(askBot(b.url, TOKEN, "/api/login", { method: "POST", body: { password: "pw" }, secret: true }, file)).rejects.toThrow(/wasn't sent/);
  expect(b.got.length).toBe(1);
});

test("after an encrypted connection, the same address isn't used unencrypted", async () => {
  const b = await lanBot(true);
  expect((await askBot(b.url, TOKEN, "/api/status", {}, file)).encrypted).toBe(true);
  b.server.closeAllConnections();
  await new Promise<void>((r) => b.server.close(() => r()));
  const old = await lanBot(false, b.port);
  await expect(askBot(old.url, TOKEN, "/api/status", {}, file)).rejects.toThrow(/used to encrypt/);
  expect(old.got).toEqual([]);
});

test("a bot that's switched off is unreachable, not suspicious", async () => {
  const b = await bot(true);
  b.server.closeAllConnections();
  await new Promise<void>((r) => b.server.close(() => r()));
  fs.writeFileSync(file, JSON.stringify([`127.0.0.1:${b.port}`]));
  await expect(askBot(b.url, TOKEN, "/api/status", {}, file)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});
