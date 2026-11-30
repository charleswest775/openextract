// Tests for playing the iPhone's own sound files in the app (src/lib/appleAudio.ts):
// iMessage voice messages (.caf) and AMR files used to open in another app
// (GarageBand, on a Mac). The CAF files here are built byte by byte in the test.
// Run with: node --test scripts/apple-audio.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './test-helpers/load-ts.mjs';

const au = loadTs('src/lib/appleAudio.ts');

const ascii = s => [...s].map(c => c.charCodeAt(0));
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const i64 = n => [...u32(Math.floor(n / 2 ** 32)), ...u32(n >>> 0)];
const f64 = n => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, n); return [...new Uint8Array(b.buffer)]; };
const chunk = (type, body, size = body.length) => [...ascii(type), ...(size === -1 ? [255, 255, 255, 255, 255, 255, 255, 255] : i64(size)), ...body];
const desc = ({ rate, id, flags = 0, bpp = 0, fpp = 0, ch = 1, bits = 0 }) =>
  chunk('desc', [...f64(rate), ...ascii(id), ...u32(flags), ...u32(bpp), ...u32(fpp), ...u32(ch), ...u32(bits)]);
const caf = (...chunks) => new Uint8Array([...ascii('caff'), 0, 1, 0, 0, ...chunks.flat()]);
// A packet table: count, valid frames, priming, remainder, then each size as a variable-length number
const varint = n => { const out = [n & 0x7f]; n = Math.floor(n / 128); while (n) { out.unshift(0x80 | (n & 0x7f)); n = Math.floor(n / 128); } return out; };
const pakt = (sizes, priming = 0, remainder = 0) => chunk('pakt', [...i64(sizes.length), ...i64(0), ...u32(priming), ...u32(remainder), ...sizes.flatMap(varint)]);

test('which sounds the app decodes itself, by name or by type', () => {
  assert.equal(au.appleSoundKind({ filename: '~/Library/SMS/Attachments/ab/Audio Message.caf' }), 'caf');
  assert.equal(au.appleSoundKind({ filename: '', transfer_name: 'Audio Message.CAF' }), 'caf');
  assert.equal(au.appleSoundKind({ mime_type: 'audio/x-caf' }), 'caf');
  assert.equal(au.appleSoundKind({ filename: 'Voicemail.amr' }), 'amr');
  assert.equal(au.appleSoundKind({ mime_type: 'audio/amr' }), 'amr');
  // Chromium plays these as they are
  assert.equal(au.appleSoundKind({ filename: 'song.mp3', mime_type: 'audio/mpeg' }), null);
  assert.equal(au.appleSoundKind({ filename: 'a.opus', mime_type: 'audio/ogg' }), null);
  assert.equal(au.appleSoundKind({}), null);
});

test('an Opus voice message is cut into its packets, with its priming kept for trimming', () => {
  const packets = [[1, 2, 3], new Array(200).fill(7), [9]];
  const file = caf(
    desc({ rate: 16000, id: 'opus', fpp: 320 }),
    chunk('kuki', [0, 0, 8, 0]),
    pakt(packets.map(p => p.length), 104, 50),
    chunk('data', [0, 0, 0, 1, ...packets.flat()]),
  );
  const a = au.parseCaf(file);
  assert.equal(a.formatId, 'opus');
  assert.equal(a.sampleRate, 16000);
  assert.equal(a.channels, 1);
  assert.equal(a.framesPerPacket, 320);
  assert.equal(a.primingFrames, 104);
  assert.equal(a.remainderFrames, 50);
  assert.deepEqual(a.packets.map(p => [...p]), packets);
  assert.deepEqual([...a.cookie], [0, 0, 8, 0]);
});

test('a data chunk whose size is "to the end of the file" still reads', () => {
  const file = caf(desc({ rate: 16000, id: 'opus', fpp: 320 }), pakt([2, 2]), chunk('data', [0, 0, 0, 0, 5, 6, 7, 8], -1));
  assert.deepEqual(au.parseCaf(file).packets.map(p => [...p]), [[5, 6], [7, 8]]);
});

test('AMR inside a CAF file is split by its frame headers and becomes an AMR file', () => {
  // Frame type 7 (12.2 kbit/s) is 1 + 31 bytes; type 15 (no data) is 1 byte
  const f7 = [7 << 3 | 4, ...new Array(31).fill(1)];
  const f15 = [15 << 3 | 4];
  const a = au.parseCaf(caf(desc({ rate: 8000, id: 'samr', fpp: 160 }), chunk('data', [0, 0, 0, 0, ...f7, ...f15, ...f7])));
  assert.equal(a.formatId, 'samr');
  assert.deepEqual(a.packets.map(p => p.length), [32, 1, 32]);
  const amr = au.amrFileFromPackets(a.packets);
  assert.ok(au.isAmrFile(amr));
  assert.equal(amr.length, 6 + 65);
  assert.ok(!au.isAmrFile(new Uint8Array(ascii('caff'))));
});

test('plain PCM in a CAF file is cut into fixed-size packets', () => {
  const a = au.parseCaf(caf(desc({ rate: 8000, id: 'lpcm', flags: 2, bpp: 2, fpp: 1, bits: 16 }), chunk('data', [0, 0, 0, 0, 1, 0, 2, 0, 3, 0])));
  assert.deepEqual(a.packets.map(p => [...p]), [[1, 0], [2, 0], [3, 0]]);
});

test('files that aren\'t a readable CAF say so instead of throwing', () => {
  assert.equal(au.parseCaf(new Uint8Array(ascii('RIFF....WAVE'))), null);
  assert.equal(au.parseCaf(new Uint8Array(0)), null);
  // No data chunk
  assert.equal(au.parseCaf(caf(desc({ rate: 16000, id: 'opus', fpp: 320 }))), null);
  // A packet table that stops short
  assert.equal(au.parseCaf(caf(desc({ rate: 16000, id: 'opus', fpp: 320 }), chunk('pakt', [...i64(3), ...i64(0), ...u32(0), ...u32(0), 4]), chunk('data', [0, 0, 0, 0]))), null);
});

test('AAC\'s setup comes out of the CAF cookie\'s MPEG-4 descriptor', () => {
  // The cookie macOS afconvert writes for 16 kHz mono AAC-LC
  const cookie = new Uint8Array([
    0x03, 0x80, 0x80, 0x80, 0x22, 0x00, 0x00, 0x00,
    0x04, 0x80, 0x80, 0x80, 0x14, 0x40, 0x14, 0x00, 0x18, 0x00, 0x00, 0x00, 0x7d, 0x68, 0x00, 0x00, 0x5d, 0xc0,
    0x05, 0x80, 0x80, 0x80, 0x02, 0x14, 0x08,
    0x06, 0x80, 0x80, 0x80, 0x01, 0x02,
  ]);
  assert.deepEqual([...au.aacConfigFromCookie(cookie)], [0x14, 0x08]);
  assert.equal(au.aacConfigFromCookie(null), null);
  assert.equal(au.aacConfigFromCookie(new Uint8Array([0x06, 0x01, 0x02])), null);
});

test('decoded sound becomes a 16-bit WAV the app\'s player plays', () => {
  const wav = au.wavFromSamples([new Float32Array([0, 1, -1, 0.5])], 8000);
  const v = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');
  assert.equal(v.getUint16(22, true), 1); // mono
  assert.equal(v.getUint32(24, true), 8000);
  assert.equal(v.getUint32(40, true), 8); // 4 frames × 2 bytes
  assert.deepEqual([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true)), [0, 32767, -32768, 16383]);
});

test('AMR files and AMR-in-CAF go through the AMR decoder; PCM needs no decoder', async () => {
  const seen = [];
  const decodeAmr = async b => { seen.push(au.isAmrFile(b)); return new Float32Array(160); };
  const amrFile = au.amrFileFromPackets([new Uint8Array([7 << 3 | 4, ...new Array(31).fill(1)])]);
  let wav = await au.decodeAppleAudio(amrFile, decodeAmr);
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 8000);
  const f7 = [7 << 3 | 4, ...new Array(31).fill(1)];
  wav = await au.decodeAppleAudio(caf(desc({ rate: 8000, id: 'samr', fpp: 160 }), chunk('data', [0, 0, 0, 0, ...f7])), decodeAmr);
  assert.deepEqual(seen, [true, true]);
  wav = await au.decodeAppleAudio(caf(desc({ rate: 8000, id: 'lpcm', flags: 2, bpp: 2, fpp: 1, bits: 16 }), chunk('data', [0, 0, 0, 0, 0, 0x40, 0, 0xc0])), decodeAmr);
  const v = new DataView(wav.buffer);
  assert.deepEqual([v.getInt16(44, true), v.getInt16(46, true)], [16383, -16384]);
  await assert.rejects(au.decodeAppleAudio(new Uint8Array(ascii('not a sound')), decodeAmr));
  await assert.rejects(au.decodeAppleAudio(caf(desc({ rate: 8000, id: 'ilbc', bpp: 38, fpp: 240 }), chunk('data', [0, 0, 0, 0, ...new Array(38).fill(0)])), decodeAmr), /ilbc/);
});
