"""Puts a quiet piano under a video's voice and levels the mix.

    python scripts/story-videos/music.py <work folder> <video id> [--voice-only]

The music is made here, note by note, so there's nothing to license. It drops while someone is speaking.
Writes <work folder>/voice/<id>-mix.wav (what the video uses) and <id>-music.wav.
"""
import argparse
import json
import pathlib
import re
import subprocess

import numpy as np
import soundfile as sf

RATE = 48000
ap = argparse.ArgumentParser()
ap.add_argument("work", type=pathlib.Path)
ap.add_argument("id")
ap.add_argument("--voice-only", action="store_true")
args = ap.parse_args()
folder = args.work / "voice"
voice, _ = sf.read(folder / f"{args.id}.wav", dtype="float32")
info = json.loads((folder / f"{args.id}.json").read_text())
n = len(voice)
rng = np.random.default_rng(sum(map(ord, args.id)))


def piano(midi, length, loud):
    """A soft, felted note: a few harmonics that die away, the high ones first."""
    f, t = 440 * 2 ** ((midi - 69) / 12), np.arange(int(length * RATE)) / RATE
    note = sum(a * np.sin(2 * np.pi * f * h * (1 + 0.00035 * h * h) * t + p) * np.exp(-t * (0.75 + 0.55 * h) * (f / 220) ** 0.35)
               for h, a, p in [(1, 1, 0), (2, 0.34, 0.4), (3, 0.13, 1.1), (4, 0.05, 2.0)])
    return loud * note * np.minimum(1, t / 0.012) * np.minimum(1, (length - t) / 0.4)


# D major, slowly: D, Bm, G, A (each with its ninth or fourth left open), a bar every 4 seconds.
CHORDS = [(38, [57, 62, 64, 66]), (35, [54, 59, 61, 66]), (43, [55, 59, 62, 69]), (45, [57, 59, 64, 69])]
BAR = 4.0
music = np.zeros((n + RATE * 8, 2), np.float32)
bars = int(np.ceil(n / RATE / BAR))
for bar in range(bars):
    bass, notes = CHORDS[bar % 4] if bar < bars - 1 else CHORDS[0]
    for when, midi, loud in [(0, bass, 0.5), (0.02, bass + 12, 0.22)] + [
            (i * 0.5 + rng.normal(0, 0.008), notes[j], 0.2 + 0.05 * (i % 4 == 0) + rng.normal(0, 0.015)) for i, j in enumerate([0, 1, 2, 3, 2, 1, 2, 1])]:
        at, a = max(0, int((bar * BAR + when) * RATE)), piano(midi, 5.5, loud)
        a = a[:len(music) - at]
        pan = np.clip((midi - 60) / 40, -0.35, 0.35)
        music[at:at + len(a), 0] += a * (1 - pan)
        music[at:at + len(a), 1] += a * (1 + pan)

# A room for it: a noise tail, darker and quieter as it dies.
t = np.arange(int(2.6 * RATE)) / RATE
size = 1 << int(np.ceil(np.log2(len(music) + len(t))))
for c in range(2):
    tail = rng.normal(0, 1, len(t)) * np.exp(-t * 2.4)
    tail = np.convolve(tail, np.ones(14) / 14, "same")
    tail /= np.sqrt(np.sum(tail ** 2))
    wet = np.fft.irfft(np.fft.rfft(music[:, c], size) * np.fft.rfft(tail, size), size)[:len(music)]
    music[:, c] = 0.75 * music[:, c] + 0.55 * wet
music = music[:n] / np.max(np.abs(music))

# Quieter while someone speaks, and quietest under the voicemail.
level = np.full(n, 1.0, np.float32)
for b in info["beats"]:
    level[int((b["start"] - 0.15) * RATE):int((b["end"] + 0.1) * RATE)] = 0.22 if b["voicemail"] else 0.5
k = int(0.35 * RATE)
c = np.cumsum(np.concatenate([np.full(k, level[0]), level, np.full(k, level[-1])]))
level = (c[2 * k:] - c[:-2 * k])[:n] / (2 * k)
fade = np.minimum(1, np.arange(n) / (0.8 * RATE)) * np.minimum(1, (n - np.arange(n)) / (1.6 * RATE))
music *= (level * fade)[:, None]
sf.write(folder / f"{args.id}-music.wav", music, RATE)

mix = voice[:, None] / np.max(np.abs(voice)) * 0.8 + (0 if args.voice_only else music * 0.11)
sf.write(folder / "tmp-{}.wav".format(args.id), mix, RATE)
# Two passes, so the level is set once for the whole video and never pumps. -15 LUFS suits YouTube and phones.
target = "loudnorm=I=-15:TP=-1.5:LRA=11"
seen = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(folder / f"tmp-{args.id}.wav"), "-af", target + ":print_format=json", "-f", "null", "-"], capture_output=True, text=True).stderr
m = json.loads(re.search(r"\{[^{}]+\}\s*$", seen).group(0))
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(folder / f"tmp-{args.id}.wav"), "-af",
                f"{target}:linear=true:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}",
                "-ar", str(RATE), str(folder / f"{args.id}-mix.wav")], check=True)
(folder / f"tmp-{args.id}.wav").unlink()
speech = np.concatenate([np.arange(int(b["start"] * RATE), int(b["end"] * RATE)) for b in info["beats"] if not b["voicemail"]])


def rms(a):
    return 20 * np.log10(np.sqrt(np.mean(np.square(a))) + 1e-9)


print(f"{args.id}: music sits {rms(voice[speech] / np.max(np.abs(voice)) * 0.8) - rms(music[speech] * 0.11):.0f} dB under the voice")
