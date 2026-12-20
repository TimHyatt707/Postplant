// How HLAE's ffmpeg encodes clips: codec (H.264 / H.265), encoder (CPU or a GPU's), quality, or
// the player's own ffmpeg options.
import { execFile } from "node:child_process";
import type { RecordOptions } from "./config.ts";

export type Codec = "h264" | "hevc";
export type Encoder = "cpu" | "amf" | "nvenc" | "qsv";

const NAMES: Record<Encoder, Record<Codec, string>> = {
  cpu: { h264: "libx264", hevc: "libx265" },
  amf: { h264: "h264_amf", hevc: "hevc_amf" },
  nvenc: { h264: "h264_nvenc", hevc: "hevc_nvenc" },
  qsv: { h264: "h264_qsv", hevc: "hevc_qsv" },
};

export const ENCODER_LABELS: Record<Encoder, string> = {
  cpu: "CPU (x264 / x265)",
  amf: "AMD GPU (AMF)",
  nvenc: "NVIDIA GPU (NVENC)",
  qsv: "Intel GPU (Quick Sync)",
};

/**
 * ffmpeg's video options for HLAE (everything before the output file). Quality is one number for
 * every encoder: x264/x265's CRF, or the closest constant-quality setting of a GPU encoder.
 */
export function videoArgs(opts: Pick<RecordOptions, "codec" | "encoder" | "crf" | "customArgs">): string {
  if (opts.customArgs.trim()) return opts.customArgs.trim();
  const name = NAMES[opts.encoder][opts.codec];
  const q = opts.crf;
  const args = [`-c:v ${name}`, "-pix_fmt yuv420p"];
  if (opts.encoder === "cpu") args.push(opts.codec === "hevc" ? `-preset fast -crf ${q}` : `-preset veryfast -crf ${q}`);
  if (opts.encoder === "amf") args.push(`-quality quality -rc cqp -qp_i ${q} -qp_p ${q}${opts.codec === "h264" ? ` -qp_b ${q}` : ""}`);
  if (opts.encoder === "nvenc") args.push(`-preset p5 -rc vbr -cq ${q} -b:v 0`);
  if (opts.encoder === "qsv") args.push(`-global_quality ${q}`);
  // hvc1 lets browsers, Windows and Apple players open H.265 MP4s.
  if (opts.codec === "hevc") args.push("-tag:v hvc1");
  return args.join(" ");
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
      for (const codec of ["h264", "hevc"] as Codec[]) if (await tryOne(NAMES[encoder][codec])) codecs.push(codec);
      if (codecs.length) out.push({ encoder, codecs });
    }
    return out;
  })();
  cached = { ffmpeg, result };
  return result;
}
