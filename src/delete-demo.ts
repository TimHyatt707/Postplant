// Deleting demos: by hand (to the Recycle Bin), and old bot downloads after a number of days.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Moves a file to the Recycle Bin. Drives without one, such as network drives, delete it for good. */
export function recycle(file: string): Promise<void> {
  const ps = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:POSTPLANT_DELETE, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")],
      { windowsHide: true, timeout: 60_000, env: { ...process.env, POSTPLANT_DELETE: file } },
      () => (fs.existsSync(file) ? reject(new Error(`Couldn't delete ${path.basename(file)}. Is it open in another program?`)) : resolve()),
    );
  });
}

/** Demos in `dir` that were downloaded more than `days` days ago (by when the file was made, not when the match was played). */
export function oldDemos(dir: string, days: number, now = Date.now()): string[] {
  if (!(days >= 1) || !fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || !/\.dem$/i.test(e.name)) continue;
    const file = path.join(dir, e.name);
    try {
      const st = fs.statSync(file);
      // Where the file system doesn't keep when a file was made, its last change stands in.
      if (now - (st.birthtimeMs || st.ctimeMs) > days * 24 * 60 * 60_000) out.push(file);
    } catch {
      // gone in the meantime
    }
  }
  return out;
}
