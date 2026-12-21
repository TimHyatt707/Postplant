import { FORMAT_VERSION, type Replay, type Round, type RoundTracks } from "./types";

/**
 * Binary replay file:
 *   "CS2R" | u32 header length | header JSON (UTF-8) | padding to 8 | typed-array blob
 * The header holds everything except the track arrays; each track array is referenced
 * by { o: byte offset into the blob, n: element count }.
 */
const MAGIC = 0x52325343; // "CS2R" little-endian

const TRACK_FIELDS = {
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  yaw: Float32Array,
  health: Uint8Array,
  armor: Uint8Array,
  money: Uint16Array,
  weapon: Uint8Array,
  team: Uint8Array,
  flags: Uint8Array,
  flash: Uint8Array,
  grenadePath: Float32Array,
  place: Uint8Array,
  spotted: Uint32Array,
  inventory: Uint16Array,
  value: Uint16Array,
} as const;
type TrackField = keyof typeof TRACK_FIELDS;
const FIELD_NAMES = Object.keys(TRACK_FIELDS) as TrackField[];

interface ArrayRef {
  o: number;
  n: number;
}

export function encodeReplay(replay: Replay): ArrayBuffer {
  const chunks: { offset: number; arr: ArrayBufferView }[] = [];
  let blobLen = 0;
  const rounds = replay.rounds.map((r) => {
    const refs: Record<string, ArrayRef> = {};
    for (const f of FIELD_NAMES) {
      const arr = r.tracks[f];
      if (!arr) continue; // optional fields
      blobLen = align(blobLen, arr.BYTES_PER_ELEMENT === 1 ? 1 : 4);
      refs[f] = { o: blobLen, n: arr.length };
      chunks.push({ offset: blobLen, arr });
      blobLen += arr.byteLength;
    }
    const { tracks, ...rest } = r;
    return { ...rest, tracks: { firstTick: tracks.firstTick, sampleCount: tracks.sampleCount, ...refs } };
  });
  const header = new TextEncoder().encode(JSON.stringify({ ...replay, rounds }));
  const blobStart = align(8 + header.byteLength, 8);
  const out = new ArrayBuffer(blobStart + blobLen);
  const view = new DataView(out);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, header.byteLength, true);
  new Uint8Array(out, 8, header.byteLength).set(header);
  const bytes = new Uint8Array(out, blobStart);
  for (const c of chunks) {
    bytes.set(new Uint8Array(c.arr.buffer, c.arr.byteOffset, c.arr.byteLength), c.offset);
  }
  return out;
}

export function decodeReplay(buf: ArrayBuffer): Replay {
  const view = new DataView(buf);
  if (view.getUint32(0, true) !== MAGIC) throw new Error("Not a replay file");
  const headerLen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, headerLen)));
  if (header.meta?.formatVersion !== FORMAT_VERSION) {
    throw new Error(`Replay format ${header.meta?.formatVersion} is not supported (expected ${FORMAT_VERSION})`);
  }
  const blobStart = align(8 + headerLen, 8);
  header.rounds = header.rounds.map((r: Round & { tracks: Record<string, ArrayRef> & RoundTracks }) => {
    const t = r.tracks as unknown as Record<string, ArrayRef | number>;
    const tracks: Record<string, unknown> = { firstTick: t.firstTick, sampleCount: t.sampleCount };
    for (const f of FIELD_NAMES) {
      const ref = t[f] as ArrayRef | undefined;
      if (!ref) continue;
      tracks[f] = new TRACK_FIELDS[f](buf, blobStart + ref.o, ref.n);
    }
    return { ...r, tracks };
  });
  return header as Replay;
}

/** Gzip, where the runtime has CompressionStream (all current browsers, Node 18+). */
export async function gzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function align(n: number, a: number): number {
  return Math.ceil(n / a) * a;
}
