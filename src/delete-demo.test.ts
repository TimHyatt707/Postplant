import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { oldDemos } from "./delete-demo.ts";

const DAY = 24 * 60 * 60_000;

test("only demos downloaded more than X days ago count as old, whenever the match was played", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "postplant-old-"));
  const demo = path.join(dir, "2020-01-01_1200_1.dem");
  fs.writeFileSync(demo, "x");
  // Dated to the match, years ago; downloaded just now.
  fs.utimesSync(demo, new Date(2020, 0, 1), new Date(2020, 0, 1));
  fs.writeFileSync(path.join(dir, "2020-01-01_1200_2.dem.part"), "x");
  fs.writeFileSync(path.join(dir, "notes.txt"), "x");
  expect(oldDemos(dir, 7)).toEqual([]);
  expect(oldDemos(dir, 7, Date.now() + 6 * DAY)).toEqual([]);
  expect(oldDemos(dir, 7, Date.now() + 8 * DAY)).toEqual([demo]);
  expect(oldDemos(dir, 0, Date.now() + 8 * DAY)).toEqual([]);
  expect(oldDemos(path.join(dir, "missing"), 7)).toEqual([]);
});
