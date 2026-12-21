// Stages the clipper's service for the desktop app: Node's runtime plus src/, ui/ and the runtime
// packages, in desktop/src-tauri/resources/service, which the app bundles and runs.
//
// node.exe is copied from the Node running this script, so build with a Node that runs TypeScript
// directly (type stripping, Node 22.18+).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "desktop", "src-tauri", "resources", "service");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`The app's service needs Node 22.18+ (type stripping); this is Node ${process.versions.node}.`);
  process.exit(1);
}
if (process.platform !== "win32") {
  console.error("prepare-service: the app is Windows-only (CS2 + HLAE); build it on Windows.");
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(process.execPath, path.join(out, "node.exe"));
fs.writeFileSync(path.join(out, "node-version.txt"), process.versions.node);
fs.cpSync(path.join(root, "src"), path.join(out, "src"), { recursive: true });
fs.cpSync(path.join(root, "ui"), path.join(out, "ui"), { recursive: true });
fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE"));
fs.writeFileSync(
  path.join(out, "package.json"),
  JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: "module", dependencies: pkg.dependencies }, null, 2),
);

// Runtime packages (pnpm links them; copy the real folders). demoparser2's native part for Windows
// is its own package.
const skip = new Set(["src", "wasm", "test.js", "parser.test.js", "Cargo.toml", "build.rs"]);
const packages = [...Object.keys(pkg.dependencies), "@laihoe/demoparser2-win32-x64-msvc"];
for (const name of packages) {
  let from;
  try {
    from = fs.realpathSync(path.join(root, "node_modules", name));
  } catch {
    // Not hoisted: find it next to the package that needs it.
    from = fs.realpathSync(path.join(fs.realpathSync(path.join(root, "node_modules", "@laihoe", "demoparser2")), "..", name.split("/")[1]));
  }
  const to = path.join(out, "node_modules", name);
  fs.cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => !(name === "@laihoe/demoparser2" && skip.has(path.relative(from, src).split(path.sep)[0])),
  });
}

// The match bot (the match-bot submodule, github.com/noman1000/cs2-match-bot), which the service
// can run itself: its code and its runtime packages, checked for known vulnerabilities.
const bot = path.join(root, "match-bot");
if (!fs.existsSync(path.join(bot, "package.json"))) {
  console.error("prepare-service: match-bot/ is empty; run `git submodule update --init` first.");
  process.exit(1);
}
const botOut = path.join(out, "match-bot");
fs.mkdirSync(botOut, { recursive: true });
for (const name of ["package.json", "package-lock.json", "README.md", "LICENSE"]) fs.copyFileSync(path.join(bot, name), path.join(botOut, name));
fs.cpSync(path.join(bot, "src"), path.join(botOut, "src"), { recursive: true });
const npm = (args) => execFileSync(`npm ${args}`, { cwd: botOut, stdio: "inherit", shell: true });
npm("ci --omit=dev --ignore-scripts --no-fund --no-audit");
npm("audit --omit=dev --audit-level=low");

// Never ship settings, state, caches or clips, even if they were lying around.
for (const name of ["config.json", "watch-state.json", "cache", "clips"]) {
  if (fs.existsSync(path.join(out, name))) throw new Error(`prepare-service: ${name} ended up in the bundle`);
}

const size = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
console.log(`prepare-service: staged Node ${process.versions.node} and the service in ${path.relative(root, out)} (${(size(out) / 1e6).toFixed(0)} MB)`);
