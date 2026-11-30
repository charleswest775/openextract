/**
 * Playing the iPhone's own sound files in the app: iMessage voice messages
 * (.caf, Opus, AAC or AMR inside) and AMR files (.amr, voicemail's format).
 * Chromium plays neither as they are, so they used to be handed to another app,
 * which on a Mac with GarageBand meant GarageBand opened. Here they're decoded
 * and turned into a WAV the app's own <audio> player plays.
 *
 * The parsing here is pure, so it's tested without a browser. The decoding
 * itself (decodeAppleAudio) needs Chromium's WebCodecs and the AMR decoder.
 */

/** A file's sound, as the app decodes it: 'caf' or 'amr', or null when <audio> plays it as it is. */
export function appleSoundKind(a: { filename?: string | null; transfer_name?: string | null; mime_type?: string | null }): 'caf' | 'amr' | null {
  const ext = (name?: string | null) => {
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  };
  const e = ext(a.filename) || ext(a.transfer_name);
  const mime = (a.mime_type || '').toLowerCase().split(';')[0].trim();
  if (e === 'caf' || mime === 'audio/x-caf') return 'caf';
  if (e === 'amr' || mime === 'audio/amr') return 'amr';
  return null;
}

// ── CAF (Core Audio Format) ──────────────────────────────────────────────────

export interface CafAudio {
  /** 'opus', 'aac ', 'samr' (AMR-NB), 'lpcm', ... */
  formatId: string;
  sampleRate: number;
  channels: number;
  framesPerPacket: number;
  bytesPerPacket: number;
  bitsPerChannel: number;
  /** For little-endian, float PCM ('lpcm'). */
  formatFlags: number;
  /** The codec's own setup ('kuki'): for AAC, an MPEG-4 ES descriptor. */
  cookie: Uint8Array | null;
  /** Frames to drop at the start and the end (the encoder's priming and padding). */
  primingFrames: number;
  remainderFrames: number;
  packets: Uint8Array[];
}

const fourcc = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

/** A CAF file's audio, cut into packets; null when it isn't a CAF file this can read. */
export function parseCaf(bytes: Uint8Array): CafAudio | null {
  if (bytes.length < 8 || fourcc(bytes, 0) !== 'caff') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let desc: Omit<CafAudio, 'cookie' | 'packets' | 'primingFrames' | 'remainderFrames'> | null = null;
  let cookie: Uint8Array | null = null;
  let data: Uint8Array | null = null;
  let packetSizes: number[] | null = null;
  let primingFrames = 0;
  let remainderFrames = 0;

  let at = 8;
  while (at + 12 <= bytes.length) {
    const type = fourcc(bytes, at);
    const hi = view.getInt32(at + 4);
    const lo = view.getUint32(at + 8);
    const start = at + 12;
    // -1 (only for 'data'): the chunk runs to the end of the file
    const size = hi === -1 && lo === 0xffffffff ? bytes.length - start : hi * 2 ** 32 + lo;
    if (size < 0 || start + size > bytes.length) {
      if (type !== 'data') return null;
    }
    const end = Math.min(bytes.length, start + size);
    const body = bytes.subarray(start, end);
    if (type === 'desc' && body.length >= 32) {
      const d = new DataView(body.buffer, body.byteOffset, body.byteLength);
      desc = {
        sampleRate: d.getFloat64(0),
        formatId: fourcc(body, 8),
        formatFlags: d.getUint32(12),
        bytesPerPacket: d.getUint32(16),
        framesPerPacket: d.getUint32(20),
        channels: d.getUint32(24),
        bitsPerChannel: d.getUint32(28),
      };
    } else if (type === 'kuki') {
      cookie = body;
    } else if (type === 'data' && body.length >= 4) {
      data = body.subarray(4); // after the edit count
    } else if (type === 'pakt' && body.length >= 24) {
      const d = new DataView(body.buffer, body.byteOffset, body.byteLength);
      const count = Number(d.getBigInt64(0));
      primingFrames = d.getInt32(16);
      remainderFrames = d.getInt32(20);
      const variableFrames = desc ? desc.framesPerPacket === 0 : false;
      packetSizes = readPacketTable(body.subarray(24), count, variableFrames);
      if (!packetSizes) return null;
    }
    at = end;
  }
  if (!desc || !data) return null;

  const packets: Uint8Array[] = [];
  if (packetSizes) {
    let p = 0;
    for (const n of packetSizes) {
      if (p + n > data.length) break;
      packets.push(data.subarray(p, p + n));
      p += n;
    }
  } else if (desc.bytesPerPacket > 0) {
    for (let p = 0; p + desc.bytesPerPacket <= data.length; p += desc.bytesPerPacket) {
      packets.push(data.subarray(p, p + desc.bytesPerPacket));
    }
  } else if (desc.formatId === 'samr') {
    // AMR frames say their own size: no packet table needed
    const frames = splitAmrFrames(data);
    if (!frames) return null;
    packets.push(...frames);
  } else {
    return null;
  }
  return { ...desc, cookie, primingFrames, remainderFrames, packets };
}

/** The packet table's sizes: one variable-length number per packet (two when frames vary). */
function readPacketTable(b: Uint8Array, count: number, variableFrames: boolean): number[] | null {
  const sizes: number[] = [];
  let at = 0;
  const next = () => {
    let v = 0;
    for (;;) {
      if (at >= b.length) return -1;
      const byte = b[at++];
      v = v * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return v;
    }
  };
  for (let i = 0; i < count; i++) {
    const n = next();
    if (n < 0) return null;
    sizes.push(n);
    if (variableFrames && next() < 0) return null;
  }
  return sizes;
}

// ── AMR ──────────────────────────────────────────────────────────────────────

const AMR_MAGIC = '#!AMR\n';
// Bytes in an AMR-NB frame after its header byte, by frame type (8 = SID, 15 = no data)
const AMR_NB_SIZES = [12, 13, 15, 17, 19, 20, 26, 31, 5, 0, 0, 0, 0, 0, 0, 0];

function splitAmrFrames(b: Uint8Array): Uint8Array[] | null {
  const frames: Uint8Array[] = [];
  let at = 0;
  while (at < b.length) {
    const type = (b[at] >> 3) & 0x0f;
    const n = 1 + AMR_NB_SIZES[type];
    if (type > 8 && type < 15) return null;
    if (at + n > b.length) break;
    frames.push(b.subarray(at, at + n));
    at += n;
  }
  return frames;
}

/** Whether these bytes are an AMR-NB file ("#!AMR\n" first). */
export function isAmrFile(b: Uint8Array): boolean {
  if (b.length < AMR_MAGIC.length) return false;
  for (let i = 0; i < AMR_MAGIC.length; i++) if (b[i] !== AMR_MAGIC.charCodeAt(i)) return false;
  return true;
}

/** An AMR file from a CAF file's AMR frames, for the AMR decoder. */
export function amrFileFromPackets(packets: Uint8Array[]): Uint8Array {
  const total = AMR_MAGIC.length + packets.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  for (let i = 0; i < AMR_MAGIC.length; i++) out[i] = AMR_MAGIC.charCodeAt(i);
  let at = AMR_MAGIC.length;
  for (const p of packets) { out.set(p, at); at += p.length; }
  return out;
}

// ── AAC setup ────────────────────────────────────────────────────────────────

/**
 * The AudioSpecificConfig WebCodecs needs for AAC, from a CAF 'kuki' (an MPEG-4
 * ES descriptor: ES_Descriptor 0x03 > DecoderConfigDescriptor 0x04 >
 * DecoderSpecificInfo 0x05). null when there isn't one.
 */
export function aacConfigFromCookie(cookie: Uint8Array | null): Uint8Array | null {
  if (!cookie) return null;
  let at = 0;
  const length = () => {
    let n = 0;
    for (let i = 0; i < 4 && at < cookie.length; i++) {
      const b = cookie[at++];
      n = (n << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return n;
  };
  while (at < cookie.length) {
    const tag = cookie[at++];
    const n = length();
    if (tag === 0x03) {
      at += 2; // ES_ID
      const flags = cookie[at++];
      if (flags & 0x80) at += 2; // dependsOn_ES_ID
      if (flags & 0x40) at += 1 + cookie[at]; // URL
      if (flags & 0x20) at += 2; // OCR_ES_Id
    } else if (tag === 0x04) {
      at += 13; // objectType, streamType, bufferSize, max and average bitrate
    } else if (tag === 0x05) {
      return at + n <= cookie.length ? cookie.slice(at, at + n) : null;
    } else {
      at += n;
    }
  }
  return null;
}

// ── WAV ──────────────────────────────────────────────────────────────────────

/** A 16-bit PCM WAV file from one Float32Array per channel. */
export function wavFromSamples(channels: Float32Array[], sampleRate: number): Uint8Array {
  const frames = channels.length ? Math.min(...channels.map(c => c.length)) : 0;
  const n = channels.length || 1;
  const dataBytes = frames * n * 2;
  const out = new Uint8Array(44 + dataBytes);
  const v = new DataView(out.buffer);
  const str = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, n, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * n * 2, true); v.setUint16(32, n * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  let at = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels.length; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][f]));
      v.setInt16(at, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      at += 2;
    }
  }
  return out;
}

// ── Decoding (needs Chromium) ────────────────────────────────────────────────

/** Decodes AMR-NB to samples at 8 kHz (benz-amr-recorder, already used for voicemail). */
export type AmrDecode = (amrFile: Uint8Array) => Promise<Float32Array>;

/**
 * A .caf or .amr file as a WAV the app's <audio> plays. Throws when it can't be
 * decoded, so the caller can offer another app instead.
 */
export async function decodeAppleAudio(bytes: Uint8Array, decodeAmr: AmrDecode): Promise<Uint8Array> {
  if (isAmrFile(bytes)) return wavFromSamples([await decodeAmr(bytes)], 8000);
  const caf = parseCaf(bytes);
  if (!caf || !caf.packets.length) throw new Error('Not a sound file the app can read');
  if (caf.formatId === 'samr') return wavFromSamples([await decodeAmr(amrFileFromPackets(caf.packets))], 8000);
  if (caf.formatId === 'lpcm') return wavFromPcm(caf);
  if (caf.formatId === 'opus' || caf.formatId === 'aac ') return decodeWithWebCodecs(caf);
  throw new Error(`Sound in "${caf.formatId.trim()}" format can't play here`);
}

function wavFromPcm(caf: CafAudio): Uint8Array {
  const littleEndian = (caf.formatFlags & 2) !== 0;
  const isFloat = (caf.formatFlags & 1) !== 0;
  const bytesPer = caf.bitsPerChannel / 8;
  const all = caf.packets.reduce((n, p) => n + p.length, 0);
  const joined = new Uint8Array(all);
  let o = 0;
  for (const p of caf.packets) { joined.set(p, o); o += p.length; }
  const v = new DataView(joined.buffer);
  const frames = Math.floor(all / (bytesPer * caf.channels));
  const chans = Array.from({ length: caf.channels }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < caf.channels; c++) {
      const at = (f * caf.channels + c) * bytesPer;
      chans[c][f] = isFloat
        ? (bytesPer === 8 ? v.getFloat64(at, littleEndian) : v.getFloat32(at, littleEndian))
        : bytesPer === 2 ? v.getInt16(at, littleEndian) / 0x8000
          : bytesPer === 4 ? v.getInt32(at, littleEndian) / 0x80000000
            : bytesPer === 1 ? (joined[at] - 128) / 128
              : 0;
    }
  }
  return wavFromSamples(chans, Math.round(caf.sampleRate));
}

async function decodeWithWebCodecs(caf: CafAudio): Promise<Uint8Array> {
  const Decoder = (globalThis as { AudioDecoder?: typeof AudioDecoder }).AudioDecoder;
  if (!Decoder) throw new Error('This computer has no decoder for this sound');
  const config: AudioDecoderConfig = caf.formatId === 'opus'
    ? { codec: 'opus', sampleRate: 48000, numberOfChannels: caf.channels }
    : { codec: 'mp4a.40.2', sampleRate: Math.round(caf.sampleRate), numberOfChannels: caf.channels, description: aacConfigFromCookie(caf.cookie) ?? undefined };
  if (caf.formatId === 'aac ' && !config.description) throw new Error('The AAC sound has no setup');

  const chunks: Float32Array[][] = [];
  let outRate = 0;
  let failure: unknown = null;
  const decoder = new Decoder({
    output: data => {
      outRate = data.sampleRate;
      const chans: Float32Array[] = [];
      for (let c = 0; c < data.numberOfChannels; c++) {
        const buf = new Float32Array(data.numberOfFrames);
        data.copyTo(buf, { planeIndex: c, format: 'f32-planar' });
        chans.push(buf);
      }
      chunks.push(chans);
      data.close();
    },
    error: e => { failure = e; },
  });
  decoder.configure(config);
  const usPerPacket = caf.framesPerPacket > 0 ? (caf.framesPerPacket / caf.sampleRate) * 1e6 : 20000;
  caf.packets.forEach((p, i) => {
    decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(i * usPerPacket), data: p }));
  });
  await decoder.flush();
  decoder.close();
  if (failure) throw failure;
  if (!chunks.length || !outRate) throw new Error('No sound came out of the file');

  const channels = chunks[0].length;
  const total = chunks.reduce((n, c) => n + c[0].length, 0);
  // Drop the encoder's priming and padding (counted at the file's own rate)
  const scale = outRate / caf.sampleRate;
  const skip = Math.min(total, Math.max(0, Math.round(caf.primingFrames * scale)));
  const cut = Math.min(total - skip, Math.max(0, Math.round(caf.remainderFrames * scale)));
  const keep = total - skip - cut;
  const out = Array.from({ length: channels }, () => new Float32Array(keep));
  let src = 0;
  for (const chunk of chunks) {
    const n = chunk[0].length;
    for (let c = 0; c < channels; c++) {
      const from = Math.max(0, skip - src);
      const to = Math.min(n, skip + keep - src);
      if (to > from) out[c].set(chunk[c].subarray(from, to), src + from - skip);
    }
    src += n;
  }
  return wavFromSamples(out, outRate);
}
