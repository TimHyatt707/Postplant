// Stretching clips. HLAE saves the frame as CS2 draws it, so 4:3 comes out as 4:3: the stretch
// players see is done by the graphics card on the way to the monitor. ffmpeg does it here instead,
// as part of the recording's own encode.
import { execFile } from "node:child_process";

export interface Size {
  width: number;
  height: number;
}

export const STRETCH_MODES = ["off", "monitor", "16:9", "16:10", "21:9"] as const;
export type Stretch = (typeof STRETCH_MODES)[number];

// "21:9" monitors are really 43:18 (3440x1440).
const RATIOS: Partial<Record<Stretch, number>> = { "16:9": 16 / 9, "16:10": 16 / 10, "21:9": 43 / 18 };

/** Video needs even sizes. */
const even = (n: number) => 2 * Math.round(n / 2);

/**
 * The size a clip is stretched to, or null when it stays as recorded. A shape keeps the recorded
 * height and widens (or keeps the width and grows taller), so no detail is lost.
 */
export function stretchSize(src: Size, mode: Stretch, monitor: Size | null): Size | null {
  let out: Size;
  if (mode === "off") return null;
  if (mode === "monitor" && monitor) out = { width: even(monitor.width), height: even(monitor.height) };
  else {
    const ratio = RATIOS[mode] ?? 16 / 9;
    // Already that shape, give or take rounding (1366x768).
    if (Math.abs(src.width / src.height / ratio - 1) < 0.005) return null;
    out = src.width / src.height < ratio ? { width: even(src.height * ratio), height: even(src.height) } : { width: even(src.width), height: even(src.width / ratio) };
  }
  return out.width === src.width && out.height === src.height ? null : out;
}

/** ffmpeg's filter for it: square pixels, so every player shows the stretched shape. */
export function stretchArgs(to: Size): string {
  return `-vf scale=${to.width}:${to.height}:flags=lanczos,setsar=1`;
}

let cached: { at: number; size: Promise<Size | null> } | null = null;

/**
 * The main monitor's size in real pixels. Read from Windows' saved display mode, so a game that has
 * switched the monitor to its own resolution doesn't change it.
 */
export function monitorSize(): Promise<Size | null> {
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.size;
  const ps = `$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class PostplantDisplay {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string device, int mode, IntPtr dm);
  public static string Size() {
    IntPtr p = Marshal.AllocHGlobal(220);
    try {
      for (int i = 0; i < 220; i++) Marshal.WriteByte(p, i, 0);
      Marshal.WriteInt16(p, 68, 220);
      if (!EnumDisplaySettingsW(null, -2, p)) return "";
      return Marshal.ReadInt32(p, 172) + "x" + Marshal.ReadInt32(p, 176);
    } finally { Marshal.FreeHGlobal(p); }
  }
}
'@
[PostplantDisplay]::Size()`;
  const size = new Promise<Size | null>((resolve) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true, timeout: 20_000 }, (_e, out) => {
      const m = /^(\d{3,5})x(\d{3,5})\s*$/m.exec(String(out));
      if (!m) cached = null; // try again next time
      resolve(m ? { width: Number(m[1]), height: Number(m[2]) } : null);
    }),
  );
  cached = { at: Date.now(), size };
  return size;
}
