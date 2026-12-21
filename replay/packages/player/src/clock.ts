/**
 * Playback clock. Holds the current tick as a decimal and advances it on requestAnimationFrame.
 * Everything (pause, speed, seek, frame step, jump to round) just changes this state.
 */
export type ClockListener = (tick: number) => void;

/** Playback speeds offered by the speed buttons and ↑ ↓. The slow end is for duels, which often last under a second. */
export const SPEEDS = [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8];

export class PlaybackClock {
  tick: number;
  playing = false;
  speed = 1;
  private raf = 0;
  private last = 0;
  private listeners = new Set<ClockListener>();

  constructor(
    readonly minTick: number,
    readonly maxTick: number,
    readonly tickRate = 64,
  ) {
    this.tick = minTick;
  }

  start() {
    const loop = (now: number) => {
      const dt = this.last ? Math.min(0.25, (now - this.last) / 1000) : 0;
      this.last = now;
      if (this.playing) {
        this.tick += dt * this.tickRate * this.speed;
        if (this.tick >= this.maxTick) {
          this.tick = this.maxTick;
          this.playing = false;
        }
      }
      for (const l of this.listeners) l(this.tick);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.last = 0;
  }

  subscribe(fn: ClockListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  play() {
    if (this.tick >= this.maxTick) this.tick = this.minTick;
    this.playing = true;
  }
  pause() {
    this.playing = false;
  }
  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }
  seek(tick: number) {
    this.tick = Math.max(this.minTick, Math.min(this.maxTick, tick));
  }
  /** Moves by `seconds` of game time. */
  skip(seconds: number) {
    this.seek(this.tick + seconds * this.tickRate);
  }
  setSpeed(speed: number) {
    this.speed = speed;
  }
}
