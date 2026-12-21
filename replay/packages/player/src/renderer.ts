import { Application, Assets, ColorMatrixFilter, Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import { FLAG_ALIVE, RADAR_SIZE, TEAM_CT, isLowerLevel, worldToRadar, type Replay } from "@cs2v/replay-format";
import type { MapInfo } from "@cs2v/map-data";
import type { ViewState } from "./state";
import type { Duel, ShotClass } from "./duels";
import { playerNumbers, renderHeatCanvas, type HeatKind, type HeatPoint } from "./heatmap";
import { iconUrl } from "./ui/GameIcon";

const SHOT_HEX: Record<ShotClass, number> = { strafe: 0x4cd964, standing: 0x4cd964, slight: 0xf5a524, moving: 0xff4d4d, air: 0xff4d4d };

export const COLORS = {
  t: 0xf5a524,
  ct: 0x4da3ff,
  bg: 0x0b0e13,
  bomb: 0xff4040,
  tracer: 0xfff3b0,
  selected: 0xffffff,
};

const NADE_COLORS: Record<string, number> = {
  smoke: 0xb8c2ce,
  flash: 0xfffbe6,
  he: 0xff3b30,
  molotov: 0xff8a1f,
  incendiary: 0xff8a1f,
  decoy: 0x9aa4b5,
};

/** Game icon per grenade kind, drawn on the map while it's in the air. */
const NADE_ICON: Record<string, string> = {
  he: "hegrenade",
  flash: "flashbang",
  smoke: "smokegrenade",
  molotov: "molotov",
  incendiary: "incgrenade",
  decoy: "decoy",
};
const ICON_NAMES = [...Object.values(NADE_ICON), "c4"];

const DOT = 9;
const CONE_LEN = 54;
const CONE_HALF = (24 * Math.PI) / 180;
/** Effect sizes in world units, matching CS2 gameplay as closely as we can. */
const SMOKE_RADIUS = 144;
const FIRE_RADIUS = 125;
const HE_RADIUS = 350;
const HE_FX_SECONDS = 1.6;
const FLASH_FX_SECONDS = 1.1;
const TRACER_TICKS = 6;
const TRACER_LEN = 1200; // world units when no hit

/**
 * Draws the radar, players, bomb, deaths and tracers with PixiJS (WebGL).
 * Coordinates inside `world` are radar pixels (0..1024 per level). The camera is the
 * `world` container's position and scale.
 */
export class MapRenderer {
  private app = new Application();
  private world = new Container();
  private radarLayer = new Container();
  private fx = new Graphics();
  private dots = new Graphics();
  private labelLayer = new Container();
  private iconLayer = new Container();
  /** Soft sprite effects (smoke clouds, flames, flash glare) under the crisp vector overlays. */
  private fxLayer = new Container();
  private fxTex = new Map<string, Texture>();
  private topLayer = new Container();
  private iconTex = new Map<string, Texture>();
  private sprites: Sprite[] = [];
  private spritesUsed = 0;
  private labels: Text[] = [];
  private numbers: Text[] = [];
  private heatSprite = new Sprite();
  private heat: { points: HeatPoint[]; kind: HeatKind; lines: boolean } | null = null;
  private map: MapInfo | null = null;
  private levels = 1;
  private zoom = 1;
  private fitScale = 1;
  private destroyed = false;
  /** Area to frame when fitting, in radar pixels: where players actually went. */
  private focus: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private ready: Promise<void>;
  selected = -1;
  /** A duel to highlight: a line between the two players while it's live, and its shots by accuracy class. */
  duel: Duel | null = null;
  /** Keep the camera on the duel; off once the user pans, zooms or resets the view. */
  private followDuel = false;
  /** Last camera step, for frame-rate independent easing. */
  private camAt = 0;

  constructor(
    private host: HTMLElement,
    /** Screen space covered by overlay panels; the map is framed inside what's left. */
    private insets = { left: 0, right: 0, top: 0, bottom: 0 },
  ) {
    this.ready = this.init();
  }

  private async init() {
    // Labels are drawn in Barlow Condensed; make sure it's loaded before the first text render.
    await document.fonts?.load('600 28px "Barlow Condensed"').catch(() => undefined);
    await this.app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
    });
    if (this.destroyed) {
      this.app.destroy(true);
      return;
    }
    this.host.appendChild(this.app.canvas);
    this.world.addChild(this.radarLayer, this.heatSprite, this.fxLayer, this.fx, this.iconLayer, this.dots, this.topLayer, this.labelLayer);
    this.makeFxTextures();
    await this.loadIcons();
    this.app.stage.addChild(this.world);
    this.app.ticker.stop(); // we render on the playback clock instead
    this.bindCamera();
    new ResizeObserver(() => this.fit()).observe(this.host);
  }

  /** Rasterises the game's SVG icons once, white, so sprites can tint them. */
  private async loadIcons() {
    await Promise.all(
      ICON_NAMES.map(async (name) => {
        const url = iconUrl(name);
        if (!url) return;
        try {
          const img = new Image();
          img.src = url;
          await img.decode();
          const h = 96;
          const w = Math.max(1, Math.round((img.naturalWidth / Math.max(1, img.naturalHeight)) * h));
          const c = document.createElement("canvas");
          c.width = w + 8;
          c.height = h + 8;
          c.getContext("2d")!.drawImage(img, 4, 4, w, h);
          this.iconTex.set(name, Texture.from(c));
        } catch {
          // Missing icon: the shape fallback is drawn instead.
        }
      }),
    );
  }

  /** Generates the soft effect textures (no image assets needed). */
  private makeFxTextures() {
    const canvas = (w: number, h: number) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      return [c, c.getContext("2d")!] as const;
    };
    // Smoke puffs: lumpy clouds made of many soft blobs, faded at the rim. Three variants.
    for (let v = 0; v < 3; v++) {
      const [c, ctx] = canvas(160, 160);
      for (let i = 0; i < 46; i++) {
        const a = rand(v * 101 + i) * Math.PI * 2;
        const d = Math.sqrt(rand(v * 57 + i * 3)) * 54;
        const r = 18 + rand(v * 31 + i * 7) * 26;
        const x = 80 + Math.cos(a) * d, y = 80 + Math.sin(a) * d;
        const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
        const shade = 200 + Math.round(rand(v * 13 + i) * 55);
        gr.addColorStop(0, `rgba(${shade},${shade},${shade},0.3)`);
        gr.addColorStop(1, `rgba(${shade},${shade},${shade},0)`);
        ctx.fillStyle = gr;
        ctx.fillRect(0, 0, 160, 160);
      }
      ctx.globalCompositeOperation = "destination-in";
      const mask = ctx.createRadialGradient(80, 80, 56, 80, 80, 80);
      mask.addColorStop(0, "rgba(0,0,0,1)");
      mask.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = mask;
      ctx.fillRect(0, 0, 160, 160);
      this.fxTex.set(`smoke${v}`, Texture.from(c));
    }
    // Flame: hot white core through yellow and orange to a transparent red rim.
    {
      const [c, ctx] = canvas(128, 128);
      const gr = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, "rgba(255,250,225,1)");
      gr.addColorStop(0.22, "rgba(255,214,110,0.95)");
      gr.addColorStop(0.5, "rgba(255,120,30,0.6)");
      gr.addColorStop(0.78, "rgba(200,45,10,0.22)");
      gr.addColorStop(1, "rgba(150,20,0,0)");
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, 128, 128);
      this.fxTex.set("flame", Texture.from(c));
    }
    // Glare: bright centre with a long soft falloff.
    {
      const [c, ctx] = canvas(256, 256);
      const gr = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
      gr.addColorStop(0, "rgba(255,255,255,1)");
      gr.addColorStop(0.08, "rgba(255,255,255,0.9)");
      gr.addColorStop(0.25, "rgba(255,250,230,0.35)");
      gr.addColorStop(0.6, "rgba(255,245,220,0.08)");
      gr.addColorStop(1, "rgba(255,245,220,0)");
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, 256, 256);
      this.fxTex.set("glare", Texture.from(c));
    }
    // Streak: a thin horizontal lens-flare line.
    {
      const [c, ctx] = canvas(512, 32);
      const gx = ctx.createLinearGradient(0, 0, 512, 0);
      gx.addColorStop(0, "rgba(255,255,255,0)");
      gx.addColorStop(0.5, "rgba(255,255,255,1)");
      gx.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gx;
      ctx.fillRect(0, 0, 512, 32);
      ctx.globalCompositeOperation = "destination-in";
      const gy = ctx.createLinearGradient(0, 0, 0, 32);
      gy.addColorStop(0, "rgba(0,0,0,0)");
      gy.addColorStop(0.5, "rgba(0,0,0,1)");
      gy.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gy;
      ctx.fillRect(0, 0, 512, 32);
      this.fxTex.set("streak", Texture.from(c));
    }
  }

  /** Places an effect sprite sized w × h (world units) centred on x, y. */
  private fxSprite(name: string, x: number, y: number, w: number, h: number, tint: number, alpha: number, rot = 0, add = false) {
    const tex = this.fxTex.get(name);
    if (!tex || alpha <= 0.002) return;
    const sp = this.nextSprite(this.fxLayer);
    sp.texture = tex;
    sp.tint = tint;
    sp.alpha = Math.min(1, alpha);
    sp.rotation = rot;
    sp.blendMode = add ? "add" : "normal";
    sp.scale.set(w / tex.width, h / tex.height);
    sp.position.set(x, y);
  }

  private nextSprite(layer: Container) {
    let sp = this.sprites[this.spritesUsed];
    if (!sp) {
      sp = new Sprite();
      sp.anchor.set(0.5);
      this.sprites.push(sp);
    }
    this.spritesUsed++;
    if (sp.parent !== layer) layer.addChild(sp);
    sp.visible = true;
    return sp;
  }

  /** Places a tinted icon sprite of height `h` (world units) centred on x, y. Returns false if unavailable. */
  private icon(layer: Container, name: string, x: number, y: number, h: number, tint: number, alpha = 1, rot = 0): boolean {
    const tex = this.iconTex.get(name);
    if (!tex) return false;
    const sp = this.nextSprite(layer);
    sp.texture = tex;
    sp.blendMode = "normal";
    sp.tint = tint;
    sp.alpha = alpha;
    sp.rotation = rot;
    sp.scale.set(h / (tex.height - 8));
    sp.position.set(x, y);
    return true;
  }

  private beginIcons() {
    this.spritesUsed = 0;
  }

  private endIcons() {
    for (let i = this.spritesUsed; i < this.sprites.length; i++) this.sprites[i].visible = false;
  }

  async setMap(map: MapInfo, replay?: Replay) {
    await this.ready;
    if (this.destroyed) return;
    this.map = map;
    this.radarLayer.removeChildren();
    const urls = [map.radar, ...(map.radarLower ? [map.radarLower] : [])];
    const textures = await Promise.all(urls.map((u) => Assets.load<Texture>(u)));
    textures.forEach((tex, i) => {
      const s = new Sprite(tex);
      s.width = RADAR_SIZE;
      s.height = RADAR_SIZE;
      s.x = i * RADAR_SIZE;
      this.radarLayer.addChild(s);
    });
    this.levels = textures.length;
    // Cool, slightly desaturated radar with more contrast, so players and utility pop on top.
    const grade = new ColorMatrixFilter();
    grade.saturate(-0.35, false);
    grade.contrast(0.18, true);
    grade.tint(0xc8d6ff, true);
    grade.brightness(1.08, true);
    this.radarLayer.filters = [grade];
    this.focus = null;
    if (replay) this.focusOn(replay);
    else this.fit();
    if (this.heat) this.setHeatmap(this.heat);
  }

  /** Frames the part of the radar players actually used, so big empty margins don't waste space. */
  focusOn(replay: Replay) {
    if (!this.map) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of replay.rounds) {
      const t = r.tracks;
      for (let i = 0; i < t.x.length; i += 3) {
        if (!(t.flags[i] & FLAG_ALIVE)) continue;
        const [x, y] = this.toScreen(t.x[i], t.y[i], t.z[i]);
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    if (!isFinite(x0)) return;
    const pad = 60;
    this.focus = { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(RADAR_SIZE * this.levels, x1 + pad), y1: Math.min(RADAR_SIZE, y1 + pad) };
    this.fit();
  }

  /** The part of the canvas not covered by panels, optionally less some more at the bottom. */
  private viewArea(extraBottom = 0) {
    // Drop side insets on narrow screens, where the panels move below the map.
    const ins = this.app.screen.width > 1100 ? this.insets : { left: 0, right: 0, top: this.insets.top, bottom: this.insets.bottom };
    return {
      ins,
      w: this.app.screen.width - ins.left - ins.right,
      h: Math.max(80, this.app.screen.height - ins.top - ins.bottom - extraBottom),
    };
  }

  /** Highlights a duel and moves the camera onto it, or clears it and goes back to the whole map. */
  showDuel(d: Duel | null) {
    const had = this.duel;
    this.duel = d;
    this.followDuel = d !== null;
    this.camAt = performance.now();
    if (!d && had) this.fit();
  }

  /** Fits the radar(s) to the canvas and resets zoom. */
  fit() {
    if (!this.app.renderer) return;
    this.followDuel = false;
    const { ins, w, h } = this.viewArea();
    const f = this.focus ?? { x0: 0, y0: 0, x1: RADAR_SIZE * this.levels, y1: RADAR_SIZE };
    const cw = f.x1 - f.x0;
    const ch = f.y1 - f.y0;
    this.fitScale = Math.min(w / cw, h / ch) * 0.98;
    this.zoom = 1;
    this.world.scale.set(this.fitScale);
    this.world.position.set(
      ins.left + (w - cw * this.fitScale) / 2 - f.x0 * this.fitScale,
      ins.top + (h - ch * this.fitScale) / 2 - f.y0 * this.fitScale,
    );
  }

  private bindCamera() {
    const canvas = this.app.canvas;
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        this.followDuel = false;
        const newZoom = Math.max(0.5, Math.min(8, this.zoom * factor));
        const k = newZoom / this.zoom;
        this.zoom = newZoom;
        this.world.scale.set(this.fitScale * this.zoom);
        this.world.position.set(mx - (mx - this.world.x) * k, my - (my - this.world.y) * k);
      },
      { passive: false },
    );
    let drag: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (e.clientX !== drag.x || e.clientY !== drag.y) this.followDuel = false;
      this.world.x += e.clientX - drag.x;
      this.world.y += e.clientY - drag.y;
      drag = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener("pointerup", () => (drag = null));
    canvas.addEventListener("dblclick", () => this.fit());
  }

  /** Radar-pixel position for a world position, picking the level for multi-level maps. */
  private toScreen(x: number, y: number, z: number): [number, number] {
    const map = this.map!;
    const [px, py] = worldToRadar(map, x, y);
    return [px + (this.levels > 1 && isLowerLevel(map, z) ? RADAR_SIZE : 0), py];
  }

  /** Switches to heatmap mode with these points, or back to the live replay with null. */
  setHeatmap(heat: { points: HeatPoint[]; kind: HeatKind; lines: boolean } | null) {
    this.heat = heat;
    if (this.heatSprite.texture && this.heatSprite.texture !== Texture.EMPTY) this.heatSprite.texture.destroy(true);
    this.heatSprite.texture = Texture.EMPTY;
    this.heatSprite.visible = false;
    if (!heat || !this.map) return;
    const pts = heat.points.map((p) => this.toScreen(...p.pos));
    const canvas = renderHeatCanvas(pts, RADAR_SIZE * this.levels, RADAR_SIZE);
    this.heatSprite.texture = Texture.from(canvas);
    this.heatSprite.width = RADAR_SIZE * this.levels;
    this.heatSprite.height = RADAR_SIZE;
    this.heatSprite.visible = true;
  }

  private renderHeat() {
    const h = this.heat!;
    const inv = 1 / this.zoom;
    const fx = this.fx.clear();
    const dots = this.dots.clear();
    for (const l of this.labels) l.visible = false;
    for (const n of this.numbers) n.visible = false;
    this.beginIcons();
    this.endIcons();
    for (const p of h.points) {
      const [x, y] = this.toScreen(...p.pos);
      const c = p.side === TEAM_CT ? COLORS.ct : COLORS.t;
      if (h.lines && p.other) {
        const [ox, oy] = this.toScreen(...p.other);
        fx.moveTo(x, y).lineTo(ox, oy).stroke({ width: 1.3 * inv, color: c, alpha: 0.6 });
      }
      if (h.kind === "deaths") {
        const r = 3.2 * inv;
        dots.moveTo(x - r, y - r).lineTo(x + r, y + r).moveTo(x + r, y - r).lineTo(x - r, y + r).stroke({ width: 1.6 * inv, color: c, alpha: 0.95 });
      } else {
        dots.circle(x, y, 2.6 * inv).fill({ color: c, alpha: 0.95 }).stroke({ width: 1 * inv, color: 0x000000, alpha: 0.7 });
      }
    }
    this.app.render();
  }

  render(replay: Replay, s: ViewState) {
    if (!this.map || !this.app.renderer) return;
    if (this.heat) return this.renderHeat();
    const inv = 1 / this.zoom; // keep markers a constant size on screen while zooming
    const fx = this.fx.clear();
    const dots = this.dots.clear();
    this.beginIcons();
    const P = replay.players.length;

    // Deaths this round.
    for (const k of s.kills) {
      const [x, y] = this.toScreen(...k.victimPos);
      const victimTeam = s.frames.find((f) => f.index === k.victim)?.team;
      const c = victimTeam === TEAM_CT ? COLORS.ct : COLORS.t;
      const r = 4.5 * inv;
      fx.circle(x, y, r * 1.9).fill({ color: 0x000000, alpha: 0.35 });
      fx.moveTo(x - r, y - r).lineTo(x + r, y + r).moveTo(x + r, y - r).lineTo(x - r, y + r).stroke({ width: 2.2 * inv, color: c, alpha: 0.85, cap: "round" });
    }

    this.drawGrenades(fx, s, inv);

    // Shot tracers: from the shooter along their view; end on the victim if the shot hit.
    const byIndex = new Map(s.frames.map((f) => [f.index, f]));
    for (const e of s.round.events) {
      if (e.tick > s.tick) break;
      if (e.type !== "shot" || e.tick < s.tick - TRACER_TICKS || isUtility(e.weapon)) continue;
      const f = byIndex.get(e.player);
      if (!f) continue;
      const hit = s.round.events.find((h) => h.type === "hurt" && h.attacker === e.player && Math.abs(h.tick - e.tick) <= 1);
      const victim = hit && hit.type === "hurt" ? byIndex.get(hit.victim) : undefined;
      const [x0, y0] = this.toScreen(f.x, f.y, f.z);
      let x1: number, y1: number;
      if (victim) [x1, y1] = this.toScreen(victim.x, victim.y, victim.z);
      else {
        const a = (f.yaw * Math.PI) / 180;
        [x1, y1] = this.toScreen(f.x + Math.cos(a) * TRACER_LEN, f.y + Math.sin(a) * TRACER_LEN, f.z);
      }
      const alpha = 1 - (s.tick - e.tick) / TRACER_TICKS;
      fx.moveTo(x0, y0).lineTo(x1, y1).stroke({ width: 1.5 * inv, color: COLORS.tracer, alpha: 0.8 * alpha });
    }

    if (this.duel && this.followDuel) this.trackDuel(s, byIndex, replay.meta.tickRate);
    if (this.duel) this.drawDuel(fx, s, byIndex, inv, replay.meta.tickRate);

    // Bomb on the ground / planted.
    const b = s.bomb;
    if (b && b.kind !== "carried") {
      const [x, y] = this.toScreen(...b.pos);
      const r = 9 * inv;
      const color = b.kind === "defused" ? COLORS.ct : COLORS.bomb;
      const faded = b.kind === "exploded" ? 0.45 : 1;
      if (b.kind === "planted") {
        const pulse = 0.5 + 0.5 * Math.sin(s.tick / 8);
        fx.circle(x, y, r * (1.5 + pulse)).stroke({ width: 2 * inv, color, alpha: 0.65 });
        fx.circle(x, y, r * 1.25).fill({ color, alpha: 0.18 + 0.12 * pulse });
      }
      fx.circle(x, y, r).fill({ color: 0x0a0d12, alpha: 0.9 * faded }).stroke({ width: 2 * inv, color, alpha: faded });
      if (!this.icon(this.iconLayer, "c4", x, y, r * 1.2, b.kind === "dropped" ? 0xffffff : color, faded)) {
        fx.rect(x - r * 0.6, y - r * 0.45, r * 1.2, r * 0.9).fill({ color, alpha: faded });
      }
    }

    // Players.
    while (this.labels.length < P) {
      const t = new Text({ text: "", style: { fontFamily: "Barlow Condensed, system-ui, sans-serif", fontWeight: "600", fontSize: 28, letterSpacing: 1, fill: 0xffffff, stroke: { color: 0x05070a, width: 6, join: "round" } } });
      t.anchor.set(0.5, 0);
      this.labels.push(t);
      this.labelLayer.addChild(t);
    }
    while (this.numbers.length < P) {
      const t = new Text({ text: "", style: { fontFamily: "Barlow Condensed, system-ui, sans-serif", fontWeight: "700", fontSize: 44, fill: 0x0a0d12 } });
      t.anchor.set(0.5, 0.52);
      this.numbers.push(t);
      this.topLayer.addChild(t);
    }
    for (const l of this.labels) l.visible = false;
    for (const n of this.numbers) n.visible = false;
    const nums = playerNumbers(replay);
    for (const f of s.frames) {
      if (!(f.flags & FLAG_ALIVE)) continue;
      const [x, y] = this.toScreen(f.x, f.y, f.z);
      const color = f.team === TEAM_CT ? COLORS.ct : COLORS.t;
      const a = (-f.yaw * Math.PI) / 180; // screen y points down
      const r = DOT * inv;
      const cl = CONE_LEN * inv;
      const dim = this.selected >= 0 && this.selected !== f.index ? 0.6 : 1;
      // Soft view cone: three stacked wedges fake a fade-out away from the player.
      for (const [len, alpha] of [[cl, 0.07], [cl * 0.72, 0.09], [cl * 0.45, 0.12]] as const) {
        dots
          .moveTo(x, y)
          .lineTo(x + Math.cos(a - CONE_HALF) * len, y + Math.sin(a - CONE_HALF) * len)
          .arc(x, y, len, a - CONE_HALF, a + CONE_HALF)
          .lineTo(x, y)
          .fill({ color, alpha: alpha * dim });
      }
      // Drop shadow so tokens read on light and dark parts of the radar.
      dots.circle(x, y + 1 * inv, r + 4 * inv).fill({ color: 0x000000, alpha: 0.45 * dim });
      // HP ring: dark track always, coloured arc for what's left.
      const rr = r + 2.6 * inv;
      dots.circle(x, y, rr).stroke({ width: 2.4 * inv, color: 0x07090d, alpha: 0.9 * dim });
      // moveTo first: arc() otherwise joins the previous path with a straight line.
      dots
        .moveTo(x, y - rr)
        .arc(x, y, rr, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * f.health) / 100)
        .stroke({ width: 2 * inv, color: f.health >= 100 ? mix(color, 0xffffff, 0.35) : hpColor(f.health), alpha: dim });
      // Body: team-coloured disc with a soft top highlight and the player's number.
      // Blind players flash white and fade back to their team colour.
      const bl = s.blind.get(f.index);
      const flash = bl ? Math.min(1, bl.remaining / 1.5) : 0;
      const body = flash > 0 ? mix(color, 0xffffff, flash) : color;
      dots.circle(x, y, r).fill({ color: mix(body, 0x000000, 0.18), alpha: dim });
      dots.circle(x, y - r * 0.12, r * 0.86).fill({ color: body, alpha: dim });
      dots.circle(x, y - r * 0.38, r * 0.5).fill({ color: 0xffffff, alpha: 0.16 * dim });
      dots.circle(x, y, r).stroke({ width: 1 * inv, color: 0xffffff, alpha: 0.35 * dim });
      const num = this.numbers[f.index];
      num.visible = true;
      num.text = String(nums.get(f.index) ?? "");
      num.alpha = dim;
      num.scale.set((r * 1.45) / 44);
      num.position.set(x, y);
      // Aim pointer: a bright notch outside the ring in the facing direction.
      const tip = r + 11 * inv;
      const base = r + 3.8 * inv;
      const spread = 0.42;
      dots
        .poly([
          x + Math.cos(a) * tip, y + Math.sin(a) * tip,
          x + Math.cos(a - spread) * base, y + Math.sin(a - spread) * base,
          x + Math.cos(a + spread) * base, y + Math.sin(a + spread) * base,
        ])
        .fill({ color: mix(color, 0xffffff, 0.55), alpha: dim })
        .stroke({ width: 1 * inv, color: 0x07090d, alpha: 0.8 * dim });
      if (bl) {
        // Blind timer: white ring that drains as the flash wears off.
        const br = r + 6.5 * inv;
        dots.circle(x, y, br).stroke({ width: 1.5 * inv, color: 0xffffff, alpha: 0.15 });
        dots
          .moveTo(x, y - br)
          .arc(x, y, br, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (bl.remaining / bl.duration))
          .stroke({ width: 2.5 * inv, color: 0xffffff, alpha: 0.95 });
      }
      if (f.index === this.selected) dots.circle(x, y, r + 7 * inv).stroke({ width: 2 * inv, color: COLORS.selected });
      if (s.bomb?.kind === "carried" && s.bomb.player === f.index) {
        const bx = x + r * 1.1, by = y + r * 0.9, br = r * 0.75;
        dots.circle(bx, by, br).fill({ color: 0x0a0d12 }).stroke({ width: 1.4 * inv, color: COLORS.bomb });
        if (!this.icon(this.topLayer, "c4", bx, by, br * 1.25, COLORS.bomb)) dots.circle(bx, by, br * 0.5).fill({ color: COLORS.bomb });
      }
      const label = this.labels[f.index];
      label.visible = true;
      label.text = replay.players[f.index].name;
      label.alpha = this.selected < 0 || this.selected === f.index ? 1 : 0.55;
      label.scale.set(0.5 * inv);
      label.position.set(x, y + r + 5 * inv);
    }

    this.endIcons();
    this.app.render();
  }

  private drawGrenades(g: Graphics, s: ViewState, inv: number) {
    const map = this.map!;
    const t = s.tick;
    const path = s.round.tracks.grenadePath;
    const units = (u: number) => u / map.scale;
    const grenades = s.round.grenades;
    for (let gi = 0; gi < grenades.length; gi++) {
      const n = grenades[gi];
      if (n.pathStartTick > t) break;
      const color = NADE_COLORS[n.kind];
      const detonated = n.detonateTick >= 0 && t >= n.detonateTick;

      // Effect on the ground.
      if (detonated && n.detonatePos) {
        const [x, y] = this.toScreen(...n.detonatePos);
        const age = (t - n.detonateTick) / 64;
        const left = (n.endTick - t) / 64;
        const total = Math.max(1, n.endTick - n.detonateTick) / 64;
        if (n.kind === "smoke" && t < n.endTick) {
          this.drawSmoke(g, x, y, units(SMOKE_RADIUS), age, left, total, gi, this.teamColorOf(s, n.thrower), inv, t);
        } else if ((n.kind === "molotov" || n.kind === "incendiary") && t < n.endTick) {
          this.drawFire(g, x, y, units(FIRE_RADIUS), age, left, total, t, gi, inv);
        } else if (n.kind === "he" && age < HE_FX_SECONDS) {
          this.drawHe(g, x, y, age, units, inv, gi);
        } else if (n.kind === "flash" && age < FLASH_FX_SECONDS) {
          this.drawFlash(g, s, n.thrower, n.detonateTick, x, y, age, units, inv);
        } else if (n.kind === "decoy" && t < n.endTick) {
          const pulse = 0.5 + 0.5 * Math.sin(t / 6);
          g.circle(x, y, (6 + 6 * pulse) * inv).stroke({ width: 1.2 * inv, color, alpha: 0.6 * (1 - pulse) });
          this.nadeIcon(g, "decoy", x, y, inv);
        }
      }

      // Flight: trail plus the grenade icon. The trail lingers briefly after it lands.
      const flightEnd = n.pathStartTick + (n.pathCount - 1) * n.pathStride;
      // Grenades that never went off (a molotov that fizzled mid-air, a nade still flying when the
      // round ended) fade out once their flight is over instead of staying on the map.
      const linger = detonated
        ? 1 - (t - Math.max(flightEnd, n.detonateTick)) / 64
        : t > flightEnd
          ? 1 - (t - flightEnd) / 64
          : 1;
      if (linger <= 0 || n.pathCount < 2) continue;
      const upto = Math.min(n.pathCount - 1, Math.floor((t - n.pathStartTick) / n.pathStride));
      const o = n.pathOffset * 3;
      let [px, py] = this.toScreen(path[o], path[o + 1], path[o + 2]);
      g.moveTo(px, py);
      for (let i = 1; i <= upto; i++) {
        [px, py] = this.toScreen(path[o + i * 3], path[o + i * 3 + 1], path[o + i * 3 + 2]);
        g.lineTo(px, py);
      }
      g.stroke({ width: 1.4 * inv, color, alpha: 0.55 * linger });
      if (t <= flightEnd) this.nadeIcon(g, n.kind, px, py, inv);
      else if (!detonated) this.fxSprite("smoke0", px, py, 22 * inv, 22 * inv, 0x9aa4b5, 0.6 * linger, 0); // fizzle puff
    }
  }

  /** The game's icon for the grenade on a dark badge ringed in its colour; shapes if icons failed to load. */
  private nadeIcon(g: Graphics, kind: string, x: number, y: number, inv: number) {
    const c = NADE_COLORS[kind];
    const r = 10 * inv;
    g.circle(x, y, r).fill({ color: 0x0a0d12, alpha: 0.88 }).stroke({ width: 1.6 * inv, color: c });
    const tint = kind === "smoke" ? 0xdfe5ec : kind === "flash" ? 0xffffff : c;
    if (this.icon(this.iconLayer, NADE_ICON[kind] ?? "decoy", x, y, r * 1.35, tint)) return;
    this.nadeShape(g, kind, x, y, inv);
  }

  /** Fallback shapes per grenade type. */
  private nadeShape(g: Graphics, kind: string, x: number, y: number, inv: number) {
    const s = 4.6 * inv;
    const edge = { width: 1.2 * inv, color: 0x05070a, alpha: 0.9 };
    const c = NADE_COLORS[kind];
    if (kind === "he") {
      g.poly(starPoints(x, y, s * 1.35, s * 0.7, 8, 0)).fill({ color: c }).stroke(edge);
    } else if (kind === "flash") {
      g.poly([x, y - s * 1.4, x + s * 0.8, y, x, y + s * 1.4, x - s * 0.8, y]).fill({ color: c }).stroke(edge);
    } else if (kind === "smoke") {
      g.circle(x, y, s).fill({ color: 0x8c96a3 }).stroke(edge);
      g.circle(x, y, s * 0.45).fill({ color: 0xe9eef4 });
    } else if (kind === "molotov" || kind === "incendiary") {
      // Flame drop: point up, round bottom.
      g.moveTo(x, y - s * 1.5)
        .quadraticCurveTo(x + s * 1.2, y - s * 0.1, x + s * 0.85, y + s * 0.5)
        .arc(x, y + s * 0.4, s * 0.85, 0, Math.PI)
        .quadraticCurveTo(x - s * 1.2, y - s * 0.1, x, y - s * 1.5)
        .fill({ color: c })
        .stroke(edge);
    } else {
      g.rect(x - s * 0.75, y - s * 0.75, s * 1.5, s * 1.5).fill({ color: c }).stroke(edge);
    }
  }

  /** Smoke: opaque cloud at its real radius with a crisp edge and a timer ring. */
  private drawSmoke(g: Graphics, x: number, y: number, R: number, age: number, left: number, total: number, seed: number, team: number, inv: number, t: number) {
    const grow = easeOut(Math.min(1, age / 0.6));
    const k = Math.min(1, age / 0.25) * Math.min(1, left / 1.5);
    const rad = R * (0.5 + 0.5 * grow);
    // Billowing cloud: a dense core plus puffs that slowly turn and breathe, all kept inside the radius.
    const spin = t / 64 / 40;
    this.fxSprite(`smoke${seed % 3}`, x, y, rad * 2.45, rad * 2.45, 0xaab3be, k, seed + spin);
    for (let i = 0; i < 9; i++) {
      const ang = rand(seed * 13 + i) * Math.PI * 2 + spin * (i % 2 ? 1 : -1);
      const d = rad * (0.3 + 0.3 * rand(seed * 7 + i * 3));
      const D = rad * (1.0 + 0.2 * rand(seed * 5 + i * 11)) * (1 + 0.04 * Math.sin(t / 40 + i));
      const shade = i % 3 === 0 ? 0xd7dde4 : 0xbcc4cd;
      this.fxSprite(`smoke${(seed + i) % 3}`, x + Math.cos(ang) * d, y + Math.sin(ang) * d, D, D, shade, 0.5 * k, ang * 2);
    }
    // Crisp edge at the real radius, team colour, and the time left.
    g.circle(x, y, rad).stroke({ width: 1.6 * inv, color: 0xeef2f6, alpha: 0.7 * k });
    g.circle(x, y, rad + 2 * inv).stroke({ width: 1.2 * inv, color: team, alpha: 0.65 * k });
    this.timerRing(g, x, y, rad + 5 * inv, left / total, 0xffffff, k, inv);
  }

  /** Fire: scorch under dozens of additive, flickering flame sprites, with the area edge and a timer. */
  private drawFire(g: Graphics, x: number, y: number, R: number, age: number, left: number, total: number, t: number, seed: number, inv: number) {
    const k = Math.min(1, age / 0.3) * Math.min(1, left / 0.8);
    const rad = R * (0.45 + 0.55 * easeOut(Math.min(1, age / 1.5)));
    this.fxSprite(`smoke${seed % 3}`, x, y, rad * 2.05, rad * 2.05, 0x2a0c04, 0.8 * k, seed);
    const N = 22;
    for (let i = 0; i < N; i++) {
      const ang = rand(seed * 17 + i) * Math.PI * 2;
      const d = rad * 0.8 * Math.sqrt(rand(seed * 29 + i * 5));
      const ph = t * (0.18 + 0.12 * rand(i * 3 + seed)) + i * 1.7;
      const flick = 0.75 + 0.25 * Math.sin(ph) * Math.sin(ph * 0.53 + 1);
      const D = rad * (0.55 + 0.35 * rand(seed * 3 + i * 7)) * flick;
      // Flames lick a little: drift slightly with the flicker.
      const jx = Math.sin(ph * 0.7) * rad * 0.04, jy = Math.cos(ph * 0.6) * rad * 0.04;
      this.fxSprite("flame", x + Math.cos(ang) * d + jx, y + Math.sin(ang) * d + jy, D, D, 0xffffff, (0.45 + 0.35 * flick) * k, 0, true);
    }
    this.fxSprite("glare", x, y, rad * 1.6, rad * 1.6, 0xff9a3c, 0.35 * k * (0.85 + 0.15 * Math.sin(t * 0.4)), 0, true);
    g.circle(x, y, rad).stroke({ width: 1.2 * inv, color: 0xff8a2a, alpha: 0.55 * k });
    this.timerRing(g, x, y, rad + 5 * inv, left / total, 0xffa424, k, inv);
  }

  /** HE: fireball that bursts outward, a shockwave to its damage radius, then lingering smoke and scorch. */
  private drawHe(g: Graphics, x: number, y: number, age: number, units: (u: number) => number, inv: number, seed: number) {
    const red = NADE_COLORS.he;
    const k = age / HE_FX_SECONDS;
    // Lingering smoke and scorch.
    this.fxSprite(`smoke${seed % 3}`, x, y, units(150), units(150), 0x1b0d08, 0.8 * (1 - k), seed);
    this.fxSprite(`smoke${(seed + 1) % 3}`, x, y, units(120) * (1 + 0.6 * k), units(120) * (1 + 0.6 * k), 0x6b6f75, 0.5 * Math.min(1, age / 0.3) * (1 - k), -seed);
    // Shockwave.
    if (age < 0.45) {
      const w = easeOut(age / 0.45);
      g.circle(x, y, units(HE_RADIUS) * w).stroke({ width: 3 * inv, color: red, alpha: 0.85 * (1 - w) });
    }
    // Fireball burst.
    if (age < 0.8) {
      const b = age / 0.8;
      const pop = easeOut(Math.min(1, age / 0.15));
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2 + rand(seed + i);
        const d = units(20 + 110 * easeOut(b)) * (0.6 + 0.4 * rand(seed * 3 + i));
        const D = units(90) * pop * (1 - 0.5 * b);
        this.fxSprite("flame", x + Math.cos(ang) * d, y + Math.sin(ang) * d, D, D, 0xffffff, 0.9 * (1 - b), 0, true);
      }
      this.fxSprite("glare", x, y, units(320) * pop, units(320) * pop, 0xffb35c, (1 - b) * 0.95, 0, true);
    }
  }

  /** Flash: a blinding glare with lens-flare streaks, plus lines to every player it blinded. */
  private drawFlash(g: Graphics, s: ViewState, thrower: number, tick: number, x: number, y: number, age: number, units: (u: number) => number, inv: number) {
    const k = age / FLASH_FX_SECONDS;
    const fade = 1 - k;
    // Lines to the players it blinded, fading with the effect.
    for (const e of s.round.events) {
      if (e.tick > tick + 4) break;
      if (e.type !== "blind" || e.attacker !== thrower || e.tick < tick - 4) continue;
      const f = s.frames.find((p) => p.index === e.victim);
      if (!f || !(f.flags & FLAG_ALIVE)) continue;
      const [vx, vy] = this.toScreen(f.x, f.y, f.z);
      const strong = Math.min(1, e.duration / 2.5);
      g.moveTo(x, y).lineTo(vx, vy).stroke({ width: (1 + 1.5 * strong) * inv, color: 0xfff6c8, alpha: 0.75 * fade });
    }
    const pop = easeOut(Math.min(1, age / 0.08));
    const glow = fade * fade;
    this.fxSprite("glare", x, y, units(520) * pop, units(520) * pop, 0xffffff, 0.9 * glow, 0, true);
    this.fxSprite("glare", x, y, units(150), units(150), 0xffffff, fade, 0, true);
    const len = units(900) * pop * (1 - 0.35 * k);
    this.fxSprite("streak", x, y, len, units(34), 0xffffff, 0.95 * glow, 0, true);
    this.fxSprite("streak", x, y, len * 0.55, units(24), 0xfff2c4, 0.8 * glow, Math.PI / 2, true);
    this.fxSprite("streak", x, y, len * 0.35, units(16), 0xcfe6ff, 0.5 * glow, Math.PI / 4, true);
    this.fxSprite("streak", x, y, len * 0.35, units(16), 0xcfe6ff, 0.5 * glow, -Math.PI / 4, true);
  }

  private timerRing(g: Graphics, x: number, y: number, r: number, frac: number, color: number, alpha: number, inv: number) {
    g.circle(x, y, r).stroke({ width: 2 * inv, color: 0x05070a, alpha: 0.5 * alpha });
    if (frac <= 0) return;
    g.moveTo(x, y - r)
      .arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac))
      .stroke({ width: 2 * inv, color, alpha: 0.9 * alpha, cap: "round" });
  }

  private teamColorOf(s: ViewState, player: number) {
    const f = s.frames.find((p) => p.index === player);
    return f?.team === TEAM_CT ? COLORS.ct : COLORS.t;
  }

  /**
   * Eases the camera so both duel players are in frame, zoomed in as far as fits, centred in the
   * space between the side panels and above the duel strip. Follows them while the duel plays.
   */
  private trackDuel(s: ViewState, byIndex: Map<number, { x: number; y: number; z: number }>, rate: number) {
    const d = this.duel!;
    if (s.roundIndex !== d.roundIndex || s.tick < d.startTick - 2 * rate || s.tick > d.endTick + 2 * rate) return;
    const a = byIndex.get(d.sides[0].player);
    const b = byIndex.get(d.sides[1].player);
    if (!a || !b) return;
    const [ax, ay] = this.toScreen(a.x, a.y, a.z);
    const [bx, by] = this.toScreen(b.x, b.y, b.z);
    const PAD = 70; // radar pixels around the two players
    const bw = Math.abs(bx - ax) + PAD * 2;
    const bh = Math.abs(by - ay) + PAD * 2;
    const { ins, w, h } = this.viewArea(150); // the duel strip sits above the timeline
    const zoom = Math.max(1, Math.min(3.5, Math.min(w / bw, h / bh) / this.fitScale));
    const scale = this.fitScale * zoom;

    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0, (now - this.camAt) / 1000));
    this.camAt = now;
    const k = 1 - Math.exp(-dt * 6); // about 95% of the way in half a second
    const fromScale = this.world.scale.x;
    const newScale = fromScale + (scale - fromScale) * k;
    // Ease the screen position of the duel's centre, not the raw offset, so zooming doesn't swing it.
    const cx = (ax + bx) / 2;
    const cy = (ay + by) / 2;
    const sx = this.world.x + cx * fromScale;
    const sy = this.world.y + cy * fromScale;
    const nsx = sx + (ins.left + w / 2 - sx) * k;
    const nsy = sy + (ins.top + h / 2 - sy) * k;
    this.zoom = newScale / this.fitScale;
    this.world.scale.set(newScale);
    this.world.position.set(nsx - cx * newScale, nsy - cy * newScale);
  }

  private drawDuel(fx: Graphics, s: ViewState, byIndex: Map<number, { x: number; y: number; z: number }>, inv: number, rate: number) {
    const d = this.duel!;
    if (s.roundIndex !== d.roundIndex || s.tick < d.startTick - rate || s.tick > d.endTick + rate) return;
    const a = byIndex.get(d.sides[0].player);
    const b = byIndex.get(d.sides[1].player);
    if (!a || !b) return;
    const [ax, ay] = this.toScreen(a.x, a.y, a.z);
    const [bx, by] = this.toScreen(b.x, b.y, b.z);
    const live = s.tick >= d.startTick && s.tick <= d.endTick;
    // Dashed line between the two.
    const len = Math.hypot(bx - ax, by - ay);
    const dash = 7 * inv;
    for (let t = 0; t < len; t += dash * 2) {
      const k0 = t / len;
      const k1 = Math.min(1, (t + dash) / len);
      fx.moveTo(ax + (bx - ax) * k0, ay + (by - ay) * k0).lineTo(ax + (bx - ax) * k1, ay + (by - ay) * k1);
    }
    fx.stroke({ width: 1.6 * inv, color: 0xffffff, alpha: live ? 0.7 : 0.3 });
    for (const [x, y] of [[ax, ay], [bx, by]]) {
      fx.circle(x, y, 13 * inv).stroke({ width: 2 * inv, color: 0xffffff, alpha: live ? 0.55 : 0.25 });
    }
    // Each shot pulses on the shooter in its class colour for half a second.
    for (const side of d.sides) {
      const f = byIndex.get(side.player);
      if (!f) continue;
      const [x, y] = this.toScreen(f.x, f.y, f.z);
      for (const sh of side.shots) {
        const age = s.tick - sh.tick;
        if (age < 0 || age > rate / 2) continue;
        const k = 1 - age / (rate / 2);
        fx.circle(x, y, (10 + 10 * (1 - k)) * inv).stroke({ width: 3 * inv, color: SHOT_HEX[sh.cls], alpha: k });
      }
    }
  }

  destroy() {
    this.destroyed = true;
    if (this.app.renderer) this.app.destroy(true, { children: true });
  }
}

function isUtility(weapon: string) {
  return /grenade|flashbang|molotov|incgrenade|decoy|knife|bayonet|c4|taser/i.test(weapon);
}

function hpColor(hp: number) {
  return hp > 60 ? 0x4cd964 : hp > 25 ? 0xffcc00 : 0xff3b30;
}

function mix(a: number, b: number, k: number) {
  const ch = (c: number, s: number) => (c >> s) & 255;
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * k) << s;
  return m(16) | m(8) | m(0);
}

function easeOut(k: number) {
  return 1 - (1 - k) * (1 - k);
}

/** Deterministic 0..1 noise so smoke puffs don't jump between frames. */
function rand(n: number) {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}

function starPoints(x: number, y: number, outer: number, inner: number, spikes: number, rot: number) {
  const pts: number[] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = rot + (i * Math.PI) / spikes - Math.PI / 2;
    pts.push(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  return pts;
}
