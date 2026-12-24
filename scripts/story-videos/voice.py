"""Reads scripts.json aloud: one WAV per video, and the time of every word.

    python scripts/story-videos/voice.py <work folder> --kokoro <folder> --asr <folder> [video id]

--kokoro holds kokoro-v1.0.onnx and voices-v1.0.bin (github.com/thewh1teagle/kokoro-onnx; the Kokoro model is Apache 2.0).
--asr holds sherpa-onnx's Parakeet model (github.com/k2-fsa/sherpa-onnx): it listens to the result, which
gives each word's time for the captions and shows any word that came out wrong.
Needs: pip install kokoro-onnx sherpa-onnx soundfile numpy
"""
import argparse
import difflib
import json
import pathlib
import re
import subprocess

import numpy as np
import sherpa_onnx
import soundfile as sf
from kokoro_onnx import Kokoro

RATE = 48000
HERE = pathlib.Path(__file__).parent

ap = argparse.ArgumentParser()
ap.add_argument("work", type=pathlib.Path)
ap.add_argument("--kokoro", type=pathlib.Path, required=True)
ap.add_argument("--asr", type=pathlib.Path, required=True)
ap.add_argument("only", nargs="?")
args = ap.parse_args()
script = json.loads((HERE / "scripts.json").read_text())
out = args.work / "voice"
out.mkdir(parents=True, exist_ok=True)

tts = Kokoro(str(args.kokoro / "kokoro-v1.0.onnx"), str(args.kokoro / "voices-v1.0.bin"))
asr = sherpa_onnx.OfflineRecognizer.from_transducer(
    encoder=str(args.asr / "encoder.int8.onnx"), decoder=str(args.asr / "decoder.int8.onnx"),
    joiner=str(args.asr / "joiner.int8.onnx"), tokens=str(args.asr / "tokens.txt"),
    model_type="nemo_transducer", num_threads=2)


def ffmpeg_filter(samples, rate, chain):
    """samples through an ffmpeg filter chain, back as 48 kHz mono."""
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-",
                        "-af", chain, "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-"],
                       input=samples.astype(np.float32).tobytes(), capture_output=True, check=True)
    return np.frombuffer(r.stdout, np.float32)


def trim(a, rate, level=0.004, pad=0.04):
    loud = np.flatnonzero(np.abs(a) > level)
    return a[max(0, loud[0] - int(pad * rate)):loud[-1] + int(pad * 2 * rate)]


NARRATOR = "highpass=f=70,equalizer=f=220:t=q:w=1:g=1.2,equalizer=f=3800:t=q:w=1.2:g=1.5,acompressor=threshold=-20dB:ratio=2.2:attack=8:release=140"
# The voicemail in the first video: an older woman's voice on a phone line.
PHONE = "asetrate=22300,aresample=48000,vibrato=f=5.2:d=0.05,highpass=f=300,lowpass=f=3200,acompressor=threshold=-22dB:ratio=4,equalizer=f=1400:t=q:w=1:g=4,acrusher=bits=11:mode=log:mix=0.25"


def plain(w):
    return re.sub(r"[^a-z0-9]", "", w.lower())


def words(samples):
    """What the recognizer hears: [(word, start, end)]."""
    s = asr.create_stream()
    s.accept_waveform(RATE, samples)
    asr.decode_stream(s)
    r, heard = s.result, []
    for tok, t in zip(r.tokens, r.timestamps):
        if tok.startswith((" ", "▁")) or not heard:
            heard.append([tok.strip(" ▁"), t, t])
        else:
            heard[-1][0] += tok
            heard[-1][2] = t
    return heard


def align(said, heard, length):
    """A time for each written word: the heard one where they match, spread evenly where they don't."""
    a, b = [plain(w) for w in said], [plain(h[0]) for h in heard]
    at, missed = [None] * len(said), []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == "equal":
            for i, j in zip(range(i1, i2), range(j1, j2), strict=True):
                at[i] = heard[j][1]
        elif i2 > i1:
            missed.append((" ".join(said[i1:i2]), " ".join(h[0] for h in heard[j1:j2])))
            if j2 > j1:
                at[i1] = heard[j1][1]
    known = [(-1, 0.0)] + [(i, t) for i, t in enumerate(at) if t is not None] + [(len(said), length)]
    for (i, t), (j, u) in zip(known, known[1:], strict=False):
        for k in range(i + 1, j):
            at[k] = t + (u - t) * (k - i) / (j - i)
    return at, missed


for video in script["videos"]:
    if args.only and video["id"] != args.only:
        continue
    track, beats, t = [np.zeros(int(0.5 * RATE), np.float32)], [], 0.5
    for beat in video["beats"]:
        if "voicemail" in beat:
            a, rate = tts.create(beat["voicemail"], voice="af_bella", speed=0.86, lang="en-us")
            a = ffmpeg_filter(trim(a, rate), rate, PHONE) * 0.9
            text = beat["voicemail"]
        else:
            a, rate = tts.create(beat["say"], voice=script["voice"], speed=script["speed"], lang="en-us")
            a = ffmpeg_filter(trim(a, rate), rate, NARRATOR)
            text = beat["say"]
        said = text.split()
        at, missed = align(said, words(a), len(a) / RATE)
        for wrote, hears in missed:
            print(f'  {video["id"]}/{beat["id"]}: wrote "{wrote}", heard "{hears}"')
        gap = beat.get("gap", 0.45) if beat is not video["beats"][-1] else beat.get("tail", 1.5)
        beats.append({"id": beat["id"], "start": round(t, 3), "end": round(t + len(a) / RATE, 3), "text": text,
                      "voicemail": "voicemail" in beat, "words": [[w, round(t + x, 3)] for w, x in zip(said, at, strict=True)]})
        track += [a, np.zeros(int(gap * RATE), np.float32)]
        t += len(a) / RATE + int(gap * RATE) / RATE
    samples = np.concatenate(track)
    sf.write(out / f'{video["id"]}.wav', samples, RATE)
    (out / f'{video["id"]}.json').write_text(json.dumps({"id": video["id"], "title": video["title"], "length": round(len(samples) / RATE, 3), "beats": beats}, indent=1))
    print(f'{video["id"]}: {len(samples) / RATE:.1f} s')
