import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { stageParser } from "../src/parser/prepare.ts";

const parent = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(parent, "postplant-sandbox-test-"));
const listener = net.createServer((socket) => socket.destroy());
try {
  const selected = path.join(root, "selected.dem");
  const other = path.join(root, "other.dem");
  const runtime = path.join(root, "runtime");
  fs.writeFileSync(selected, "Selected demo data");
  fs.writeFileSync(other, "Private data");
  fs.mkdirSync(runtime);
  fs.copyFileSync(process.execPath, path.join(runtime, "node.exe"));
  stageParser(runtime);
  // As in the installed app, whose package.json the worker can't read.
  fs.writeFileSync(path.join(runtime, "package.json"), JSON.stringify({ type: "module" }));

  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  const parser = path.join(runtime, "parser");
  fs.writeFileSync(path.join(parser, "worker.mjs"), `
    import { spawn } from "node:child_process";
    import fs from "node:fs";
    import { createRequire } from "node:module";
    import net from "node:net";

    function denied(action) {
      try { action(); return false; }
      catch (error) { return ["EACCES", "EPERM", "EBADF", "EINVAL"].includes(error.code); }
    }
    const result = {
      input: fs.readFileSync(0, "utf8"),
      selectedPathDenied: denied(() => fs.readFileSync(${JSON.stringify(selected)})),
      otherPathDenied: denied(() => fs.readFileSync(${JSON.stringify(other)})),
      inputWriteDenied: denied(() => fs.writeSync(0, "changed", 0, "utf8")),
      directoryWriteDenied: denied(() => fs.writeFileSync("unexpected.txt", "changed")),
      addonWriteDenied: denied(() => fs.closeSync(fs.openSync("demoparser2.node", "r+"))),
      addonLoads: typeof createRequire(import.meta.url)("./demoparser2.node").parseHeader === "function",
      environmentIsolated: process.env.POSTPLANT_SANDBOX_TEST_SECRET === undefined,
    };

    result.childDenied = await new Promise((resolve) => {
      const blocked = (error) => error.syscall.includes("spawn") && ["EACCES", "EPERM", "UNKNOWN"].includes(error.code);
      try {
        const child = spawn(process.execPath, ["--version"], { stdio: "ignore", windowsHide: true });
        child.once("spawn", () => { child.kill(); resolve(false); });
        child.once("error", (error) => resolve(child.pid === undefined && blocked(error)));
      } catch (error) {
        resolve(blocked(error));
      }
    });
    result.loopbackDenied = await new Promise((resolve) => {
      const socket = net.createConnection(${port}, "127.0.0.1");
      const timer = setTimeout(() => finish(false), 2000);
      function finish(blocked) { clearTimeout(timer); socket.destroy(); resolve(blocked); }
      socket.once("connect", () => finish(false));
      socket.once("error", ({ code }) => finish(code === "EACCES" || code === "EPERM"));
    });
    fs.writeSync(1, JSON.stringify(result));
    process.exit(0);
  `);

  const launcher = spawn(path.join(parser, "Launcher.exe"), ["header", selected], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, POSTPLANT_SANDBOX_TEST_SECRET: "test marker" },
  });
  let stdout = "";
  let stderr = "";
  launcher.stdout.setEncoding("utf8").on("data", (data) => { stdout += data; });
  launcher.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  const timeout = setTimeout(() => launcher.kill(), 10_000);
  let code;
  try { [code] = await once(launcher, "close"); }
  finally { clearTimeout(timeout); }
  assert.equal(code, 0, stderr || "The sandbox probe failed or timed out.");
  assert.deepEqual(JSON.parse(stdout), {
    input: "Selected demo data",
    selectedPathDenied: true,
    otherPathDenied: true,
    inputWriteDenied: true,
    directoryWriteDenied: true,
    addonWriteDenied: true,
    addonLoads: true,
    environmentIsolated: true,
    childDenied: true,
    loopbackDenied: true,
  });
  assert.equal(fs.readFileSync(selected, "utf8"), "Selected demo data");
  assert.equal(fs.readFileSync(other, "utf8"), "Private data");
  console.log("Windows parser sandbox checks passed.");
} finally {
  if (listener.listening) await new Promise((resolve) => listener.close(resolve));
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), parent);
  assert.match(path.basename(resolved), /^postplant-sandbox-test-/);
  fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
