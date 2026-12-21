// CS2 takes fullscreen from cs2_video.txt even when launched with -windowed, and fullscreen at a
// recording size other than the desktop's changes the monitor's resolution. To record hidden, the
// file is switched to a borderless window of the recording size while CS2 runs, then put back.

const SETTINGS: [key: string, value: (w: number, h: number) => string][] = [
  ["setting.fullscreen", () => "0"],
  ["setting.coop_fullscreen", () => "0"],
  ["setting.nowindowborder", () => "1"],
  ["setting.defaultres", (w) => String(w)],
  ["setting.defaultresheight", (_, h) => String(h)],
];

/** `text` (a cs2_video.txt) set to a borderless window of `width` x `height`. */
export function windowedVideoConfig(text: string, width: number, height: number): string {
  let out = text;
  for (const [key, value] of SETTINGS) {
    const re = new RegExp(`("${key.replace(/\./g, "\\.")}"\\s+)"[^"]*"`);
    if (re.test(out)) out = out.replace(re, `$1"${value(width, height)}"`);
    else if (key !== "setting.coop_fullscreen") {
      // Missing: add it before the file's closing brace, indented like the rest.
      const end = out.lastIndexOf("}");
      if (end < 0) continue;
      const nl = out.includes("\r\n") ? "\r\n" : "\n";
      out = `${out.slice(0, end).replace(/\s*$/, "")}${nl}\t"${key}"\t\t"${value(width, height)}"${nl}${out.slice(end)}`;
    }
  }
  return out;
}
