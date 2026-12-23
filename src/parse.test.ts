import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { demoMap, readMatch } from "./parse.ts";

test("empty and barely started demos are refused instead of crashing the parser", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-parse-"));
  for (const size of [0, 1, 15, 16, 40]) {
    const file = path.join(dir, `${size}.dem`);
    fs.writeFileSync(file, Buffer.from("PBDEMS2\0".padEnd(size, "\0")).subarray(0, size));
    expect(await demoMap(file, size, 1)).toBe("");
    await expect(readMatch(file)).rejects.toThrow();
  }
});
