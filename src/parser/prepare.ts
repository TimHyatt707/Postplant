import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function inputs() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Postplant's demo parser sandbox requires Windows x64.");
  }
  const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const binding = path.dirname(require.resolve("@laihoe/demoparser2"));
  const addon = require.resolve("@laihoe/demoparser2-win32-x64-msvc", { paths: [binding] });
  return { compiler, addon, launcher: path.join(source, "Launcher.cs"), worker: path.join(source, "worker.ts") };
}

function stage(root: string, files: ReturnType<typeof inputs>): string {
  const dir = path.join(root, "parser");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "worker.mjs"), stripTypeScriptTypes(fs.readFileSync(files.worker, "utf8")));
  // Node looks for the nearest package.json. Without this one it tries the app's, which the sandbox denies.
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
  fs.copyFileSync(files.addon, path.join(dir, "demoparser2.node"));
  const launcher = path.join(dir, "Launcher.exe");
  execFileSync(files.compiler, ["/nologo", "/optimize+", "/platform:x64", `/out:${launcher}`, files.launcher], { windowsHide: true });
  return launcher;
}

/** Prepare the desktop resources next to the bundled node.exe. */
export function stageParser(root: string): void {
  stage(root, inputs());
}

/** A source checkout copies its own Node runtime, so it never changes ACLs on a system Node. */
export function prepareSourceParser(root: string): string {
  const files = inputs();
  const node = fs.statSync(process.execPath);
  const hash = createHash("sha256").update(`${process.version}|${process.execPath}|${node.size}|${node.mtimeMs}`);
  for (const file of [fileURLToPath(import.meta.url), files.launcher, files.worker, files.addon]) hash.update(fs.readFileSync(file));
  const cache = path.join(root, "node_modules", ".postplant-parser");
  const dest = path.join(cache, hash.digest("hex").slice(0, 24));
  const launcher = path.join(dest, "parser", "Launcher.exe");
  if (fs.existsSync(launcher)) return launcher;

  fs.mkdirSync(cache, { recursive: true });
  const temp = fs.mkdtempSync(path.join(cache, "building-"));
  try {
    fs.copyFileSync(process.execPath, path.join(temp, "node.exe"));
    stage(temp, files);
    try {
      fs.renameSync(temp, dest);
    } catch (error) {
      if (!fs.existsSync(launcher)) throw error;
    }
    return launcher;
  } finally {
    for (const file of ["node.exe", "parser/Launcher.exe", "parser/worker.mjs", "parser/package.json", "parser/demoparser2.node"]) {
      fs.rmSync(path.join(temp, file), { force: true });
    }
    if (fs.existsSync(path.join(temp, "parser"))) fs.rmdirSync(path.join(temp, "parser"));
    if (fs.existsSync(temp)) fs.rmdirSync(temp);
  }
}
