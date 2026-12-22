// How HLAE's ffmpeg encodes clips: codec (H.264 / H.265 / AV1), encoder (CPU or a GPU's), quality, or
// the player's own ffmpeg options.
import { execFile } from "node:child_process";
import type { RecordOptions } from "./config.ts";
import { stretchArgs, type Size } from "./stretch.ts";

export type Codec = "h264" | "hevc" | "av1";
const CODECS: Codec[] = ["h264", "hevc", "av1"];
export type Encoder = "cpu" | "amf" | "nvenc" | "qsv";

const NAMES: Record<Encoder, Record<Codec, string>> = {
  cpu: { h264: "libx264", hevc: "libx265", av1: "libsvtav1" },
  amf: { h264: "h264_amf", hevc: "hevc_amf", av1: "av1_amf" },
  nvenc: { h264: "h264_nvenc", hevc: "hevc_nvenc", av1: "av1_nvenc" },
  qsv: { h264: "h264_qsv", hevc: "hevc_qsv", av1: "av1_qsv" },
};

export const ENCODER_LABELS: Record<Encoder, string> = {
  cpu: "CPU (x264 / x265 / SVT-AV1)",
  amf: "AMD GPU (AMF)",
  nvenc: "NVIDIA GPU (NVENC)",
  qsv: "Intel GPU (Quick Sync)",
};

/**
 * AV1's quality scale runs 0-63. Measured on a CS2 clip (VMAF), this keeps at least x264's quality
 * at the same setting, at about 60% of the size: CRF 20 -> 31.
 */
const av1Quality = (q: number) => Math.min(63, Math.round(q * 1.25 + 6));

/**
 * ffmpeg's video options for HLAE (everything before the output file). Quality is one number for
 * every encoder: x264/x265's CRF, or the closest constant-quality setting of a GPU encoder.
 */
export function videoArgs(opts: Pick<RecordOptions, "codec" | "encoder" | "crf" | "customArgs" | "rateMode" | "videoKbps">, stretch: Size | null = null): string {
  const custom = opts.customArgs.trim();
  // Custom options with a filter of their own keep it: ffmpeg only takes one.
  if (custom) return stretch && !/(^|\s)-(vf|filter)/.test(custom) ? `${custom} ${stretchArgs(stretch)}` : custom;
  const name = NAMES[opts.encoder][opts.codec];
  const args = [`-c:v ${name}`, "-pix_fmt yuv420p"];
  if (opts.rateMode === "bitrate" || opts.rateMode === "size") {
    // "bitrate": an average with headroom for busy moments (smoke, flashes, fast turns).
    // "size": videoKbps is already the clip's budget, so peaks get little room (a clip that still
    // ends up over the limit is re-encoded to fit).
    const b = Math.round(opts.videoKbps);
    const rate = opts.rateMode === "size" ? `-b:v ${b}k -maxrate ${Math.round(b * 1.25)}k -bufsize ${b * 2}k` : `-b:v ${b}k -maxrate ${Math.round(b * 1.5)}k -bufsize ${b * 2}k`;
    // SVT-AV1 takes no peak bitrate when it aims for an average.
    if (opts.encoder === "cpu") args.push(opts.codec === "av1" ? `-preset 8 -b:v ${b}k` : opts.codec === "hevc" ? `-preset fast ${rate}` : `-preset veryfast ${rate}`);
    if (opts.encoder === "amf") args.push(`-quality quality -rc vbr_peak ${rate}`);
    if (opts.encoder === "nvenc") args.push(`-preset p5 -rc vbr ${rate}`);
    if (opts.encoder === "qsv") args.push(rate);
  } else {
    const q = opts.codec === "av1" && opts.encoder !== "qsv" ? av1Quality(opts.crf) : opts.crf;
    if (opts.encoder === "cpu") args.push(opts.codec === "av1" ? `-preset 8 -crf ${q}` : opts.codec === "hevc" ? `-preset fast -crf ${q}` : `-preset veryfast -crf ${q}`);
    // AMD's AV1 encoder counts in quarter steps (0-255). Not tried on an AMD card yet, nor is Intel's.
    if (opts.encoder === "amf" && opts.codec === "av1") args.push(`-quality quality -rc cqp -qp_i ${q * 4} -qp_p ${q * 4}`);
    else if (opts.encoder === "amf") args.push(`-quality quality -rc cqp -qp_i ${q} -qp_p ${q}${opts.codec === "h264" ? ` -qp_b ${q}` : ""}`);
    if (opts.encoder === "nvenc") args.push(`-preset p5 -rc vbr -cq ${q} -b:v 0`);
    if (opts.encoder === "qsv") args.push(`-global_quality ${q}`);
  }
  // hvc1 lets browsers, Windows and Apple players open H.265 MP4s.
  if (opts.codec === "hevc") args.push("-tag:v hvc1");
  if (stretch) args.push(stretchArgs(stretch));
  return args.join(" ");
}

/**
 * Video bitrate for a clip of `seconds` to stay under `mb` (10^6 bytes) with this audio bitrate:
 * 5% is left for the MP4 container and encoder overshoot. The UI shows the same numbers.
 */
export function sizeVideoKbps(mb: number, seconds: number, audioKbps: number): number {
  return Math.max(300, Math.floor((mb * 8000 * 0.95) / Math.max(1, seconds) - audioKbps - 8));
}

/** What can't go into the custom options (HLAE's command quotes them). */
export function customArgsProblem(args: string): string | null {
  if (args.includes('"')) return "Double quotes can't be used here; write {QUOTE} where ffmpeg needs one.";
  if (/AFX_OUTPUT_FILE/.test(args)) return "Leave out the output file; the clipper adds it.";
  return null;
}

export interface EncoderSupport {
  encoder: Encoder;
  codecs: Codec[];
}

let cached: { ffmpeg: string; result: Promise<EncoderSupport[]> } | null = null;

/** Which encoders work on this PC: each GPU one is tried on a few blank frames (once per run). */
export function workingEncoders(ffmpeg: string): Promise<EncoderSupport[]> {
  if (cached?.ffmpeg === ffmpeg) return cached.result;
  const tryOne = (name: string) =>
    new Promise<boolean>((resolve) =>
      execFile(
        ffmpeg,
        ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=30", "-frames:v", "3", "-pix_fmt", "yuv420p", "-c:v", name, "-f", "null", "-"],
        { timeout: 15_000, windowsHide: true },
        (err) => resolve(!err),
      ),
    );
  const result = (async () => {
    const out: EncoderSupport[] = [];
    for (const encoder of Object.keys(NAMES) as Encoder[]) {
      const codecs: Codec[] = [];
      for (const codec of CODECS) if (await tryOne(NAMES[encoder][codec])) codecs.push(codec);
      if (codecs.length) out.push({ encoder, codecs });
    }
    return out;
  })();
  cached = { ffmpeg, result };
  return result;
}

/** What a clip was encoded with, kept in clips.json so sizes can be estimated from real clips. */
export interface EncodeInfo {
  codec: Codec;
  encoder: Encoder;
  rateMode: "crf" | "bitrate" | "size";
  crf: number;
  videoKbps: number;
  audioKbps: number;
  customArgs: string;
  width: number;
  height: number;
  fps: number;
}

/**
 * Typical total bitrate (kbps, with 192k audio) at CRF 20, 2560x1440, 60 fps, measured on a CS2
 * demo clip; the ones not measured are estimated from the others. GPU constant-quality modes don't
 * match x264's CRF scale (AMD's comes out much bigger at the same number).
 */
const CRF20_1440P60: Record<Encoder, Record<Codec, number>> = {
  cpu: { h264: 26_700, hevc: 24_900, av1: 16_800 },
  nvenc: { h264: 26_000, hevc: 21_000, av1: 16_500 },
  amf: { h264: 100_000, hevc: 86_600, av1: 30_000 },
  qsv: { h264: 27_000, hevc: 22_000, av1: 17_000 },
};

/** How bitrate scales between settings: each 6 CRF steps about halves it; pixels and fps scale it sub-linearly. */
function crfFactor(e: Pick<EncodeInfo, "crf" | "width" | "height" | "fps">): number {
  return Math.pow(2, (20 - e.crf) / 6) * Math.pow((e.width * e.height) / (2560 * 1440), 0.8) * Math.pow(e.fps / 60, 0.7);
}

export interface SizeEstimate {
  /** Total bitrate in kbps (video + audio), or null when it can't be estimated. */
  kbps: number | null;
  /** "exact": a set bitrate; "clips": from this many of your clips; "guess": from typical CS2 footage. */
  basis: "exact" | "clips" | "guess" | "none";
  clips: number;
  /** Average length of your clips, for the per-clip figure. */
  avgSeconds: number | null;
}

export function estimateSize(now: EncodeInfo, past: { enc: EncodeInfo; bytes: number; seconds: number }[]): SizeEstimate {
  const usable = past.filter((p) => p.seconds > 0.5 && p.bytes > 0);
  const avgSeconds = usable.length ? usable.reduce((s, p) => s + p.seconds, 0) / usable.length : null;
  if (now.customArgs.trim()) {
    const same = usable.filter((p) => p.enc.customArgs.trim() === now.customArgs.trim());
    if (!same.length) return { kbps: null, basis: "none", clips: 0, avgSeconds };
    return { kbps: median(same.map((p) => (p.bytes * 8) / 1000 / p.seconds)), basis: "clips", clips: same.length, avgSeconds };
  }
  if (now.rateMode === "bitrate" || now.rateMode === "size") return { kbps: now.videoKbps + now.audioKbps, basis: "exact", clips: 0, avgSeconds };
  // CRF: from your own clips with the same codec and encoder, scaled to the current settings.
  const same = usable.filter((p) => !p.enc.customArgs.trim() && p.enc.rateMode === "crf" && p.enc.codec === now.codec && p.enc.encoder === now.encoder);
  if (same.length) {
    const kbps = median(same.map((p) => ((p.bytes * 8) / 1000 / p.seconds - p.enc.audioKbps) * (crfFactor(now) / crfFactor(p.enc)))) + now.audioKbps;
    return { kbps, basis: "clips", clips: same.length, avgSeconds };
  }
  const kbps = (CRF20_1440P60[now.encoder][now.codec] - 192) * crfFactor(now) + now.audioKbps;
  return { kbps, basis: "guess", clips: 0, avgSeconds };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
