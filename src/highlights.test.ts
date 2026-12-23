import { expect, test } from "vitest";
import { checkJobRecord, defaultSettings, withJobRecord } from "./config.ts";
import { editedClip, findClips, killBursts } from "./highlights.ts";
import { viewTarget } from "./open-cs2.ts";
import type { Match, Round } from "./parse.ts";
import { hudCvars, viewmodelCommands } from "./record.ts";

const ME = "76561198000000001";
const FOES = ["2", "3", "4", "5", "6"].map((n) => `7656119800000000${n}`);
const TR = 64;

/** One round where ME kills an enemy at each of these seconds. */
function match(seconds: number[], extra: Partial<Round> = {}, kill: Partial<Round["kills"][number]>[] = []): Match {
  const teams = Object.fromEntries([[ME, 2], ...FOES.map((id) => [id, 3])]);
  const kills = seconds.map((s, i) => ({
    tick: 1000 + s * TR, attacker: ME, victim: FOES[i]!, attackerTeam: 2, victimTeam: 3, weapon: "ak47", headshot: false,
    wallbang: false, throughSmoke: false, noscope: false, attackerBlind: false, victimFlash: 0, ...kill[i],
  }));
  const round = { number: 1, startTick: 0, freezeEndTick: 900, endTick: 0, lastTick: 1000 + 120 * TR, winner: 3, teams, alive: [ME, ...FOES], slots: { [ME]: 4 }, kills, defuses: [], ...extra };
  return { map: "de_nuke", tickRate: TR, players: [{ steamid: ME, name: "me" }], rounds: [round] } as unknown as Match;
}
function config(include: Partial<ReturnType<typeof defaultSettings>["include"]>) {
  const cfg = defaultSettings();
  cfg.linkedSteamId = ME;
  Object.assign(cfg.include, { multiKills: false, quickKills: true, minQuickKill: 3, quickKillSec: 6, clutches: false }, include);
  return cfg;
}

test("bursts split where the gap is too long", () => {
  expect(killBursts([{ tick: 30 }, { tick: 0 }, { tick: 10 }, { tick: 100 }], 20).map((b) => b.length)).toEqual([3, 1]);
});

test("quick multi-kills take kills close together and leave out ones spread through the round", () => {
  expect(findClips(match([0, 5, 10]), config({})).map((c) => c.tags)).toEqual([["3k"]]);
  expect(findClips(match([0, 20, 40, 60]), config({}))).toEqual([]);
  // The round-wide kind still takes them, as before.
  expect(findClips(match([0, 20, 40]), config({ multiKills: true, quickKills: false })).map((c) => c.tags)).toEqual([["3k"]]);
});

test("two bursts in a round are two clips with their own names", () => {
  const clips = findClips(match([0, 2, 40, 42]), config({ minQuickKill: 2 }));
  expect(clips.map((c) => c.title)).toEqual(["R1 me 2k", "R1 me 2k (2)"]);
  expect(new Set(clips.map((c) => c.id)).size).toBe(2);
});

test("a round that counts as a whole isn't clipped again as a burst", () => {
  const clips = findClips(match([0, 2, 4, 60]), config({ multiKills: true }));
  expect(clips.map((c) => c.tags)).toEqual([["4k"]]);
});

test("a special kill inside a burst is a tag; one outside keeps its own clip", () => {
  const clips = findClips(match([0, 2, 4, 60], {}, [{}, { wallbang: true }, {}, { throughSmoke: true }]), config({}));
  expect(clips.map((c) => c.tags)).toEqual([["3k", "wallbang", "ak47"], ["through smoke", "ak47"]]);
});

test("a player's special kills in a round are one clip, cut into parts when far apart", () => {
  const smoke = { throughSmoke: true, weapon: "p250" };
  const [clip, ...rest] = findClips(match([0, 13], {}, [smoke, smoke]), config({}));
  expect(rest).toEqual([]);
  expect(clip).toMatchObject({ kinds: ["special"], tags: ["2k", "through smoke", "p250"], title: "R1 me 2k, through smoke, p250" });
  expect(clip!.parts).toHaveLength(2);
  // A clip of only the first kill, recorded before, isn't taken for this one.
  expect(clip!.id).not.toBe(findClips(match([0], {}, [smoke]), config({}))[0]!.id);
});

test("clips combined by hand keep their kinds, and anything else is a custom clip", () => {
  const parts = [{ startTick: 1000, endTick: 1200 }, { startTick: 2000, endTick: 2200 }];
  const edit = { steamid: ME, round: 1, parts, tags: ["2k"] };
  const joined = editedClip(match([0, 16]), config({}), { ...edit, kinds: ["special", "multikill"] });
  expect(joined).toMatchObject({ kinds: ["multikill", "special"], tags: ["2k"], parts });
  expect(editedClip(match([0, 16]), config({}), { ...edit, kinds: ["nonsense"] as never }).kinds).toEqual(["custom"]);
});

test("a burst during a clutch is part of the clutch clip", () => {
  const clips = findClips(match([0, 2, 4], { winner: 2, endTick: 1000 + 5 * TR, alive: [ME, "76561198000000009", ...FOES.slice(0, 3)], teams: { [ME]: 2, "76561198000000009": 2, ...Object.fromEntries(FOES.map((id) => [id, 3])) } as never,
    kills: [{ tick: 950, attacker: FOES[0], victim: "76561198000000009", attackerTeam: 3, victimTeam: 2, weapon: "ak47" }, ...match([0, 2, 4]).rounds[0]!.kills] as never }), config({ clutches: true }));
  expect(clips.map((c) => c.kinds)).toEqual([["multikill", "clutch"]]);
});

test("the grenade crosshair is switched off by itself or with the crosshair, and otherwise left to the player", () => {
  const hud = defaultSettings().record.hud;
  const nades = (h: Partial<typeof hud>) => hudCvars({ ...hud, ...h }).filter(([k]) => k.startsWith("cl_grenadecrosshair_"));
  expect(nades({})).toEqual([]);
  expect(nades({ grenadeCrosshair: false })).toHaveLength(5);
  expect(nades({ crosshair: false })).toHaveLength(5);
});

test("the viewmodel is HLAE's override, off unless custom", () => {
  const v = defaultSettings().record.viewmodel;
  expect(viewmodelCommands(v)).toEqual(["mirv_viewmodel enabled 0"]);
  expect(viewmodelCommands({ ...v, custom: true, fov: 68, x: 2.5, y: 0, z: -1.5 })).toEqual(["mirv_viewmodel set 2.5 0 -1.5 68 *", "mirv_viewmodel enabled 1"]);
  expect(viewmodelCommands({ ...v, custom: true, hand: "left" })[0]).toMatch(/ 1$/);
});

test("a job can change part of the viewmodel, within what CS2 takes", () => {
  const base = defaultSettings().record;
  expect(withJobRecord(base, checkJobRecord({ viewmodel: { custom: true, fov: 68 } })).viewmodel).toEqual({ ...base.viewmodel, custom: true, fov: 68 });
  expect(() => checkJobRecord({ viewmodel: { fov: 90 } })).toThrow(/between 54 and 68/);
  expect(() => checkJobRecord({ viewmodel: { hand: "1; quit" } })).toThrow(/Bad viewmodel/);
});

test("Open in CS2 follows the player by the slot they have in that round", () => {
  const m = match([0]);
  m.rounds.push({ ...m.rounds[0]!, number: 2, startTick: 20000, freezeEndTick: 21000, slots: { [ME]: 7 } });
  expect(viewTarget(m, 20500, ME)).toEqual({ tick: 20500, spec: 8, player: "me" });
  expect(viewTarget(m, undefined, ME)).toEqual({ tick: 900 - 3 * TR, spec: 5, player: "me" });
  expect(viewTarget(m, 20500, FOES[0])).toMatchObject({ spec: 0, player: null });
});
