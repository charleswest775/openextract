# Story videos

Five short videos about why someone would want OpenExtract, each in a widescreen (1920×1080) and a
vertical (1080×1920) cut with the same voiceover:

| Video | About |
|---|---|
| `1-voicemail` | Keeping a loved one's voicemails |
| `2-the-record` | Texts someone else needs to see, as a PDF |
| `3-new-phone` | Photos, before trading in the phone |
| `4-broken-phone` | A dead phone and an old backup |
| `5-trust` | What the app sends (nothing from the backup), and who makes it |

The app on screen is the real one, on a synthetic backup (backupgen's Maren); the files, PDF and
spreadsheet shown are ones it saved. The voices are synthetic. The videos themselves aren't in the repo.

## Changing one

1. Edit the words in `scripts.json`. Each beat has an `id` that the scenes refer to.
2. Edit what's shown in `scenes.js`. Times come from the words: `said('open', 'When')` is the moment
   "When" is spoken in the beat `open`, so a new take moves the pictures with it.
3. Rebuild, in this order (`WORK` is any scratch folder):

```bash
npx tsc -p tsconfig.electron.json && npx vite --port 5179 --strictPort --host 127.0.0.1 &
node scripts/story-videos/capture.mjs wide "$WORK" "$BACKUP"     # and: tall. Under xvfb-run on Linux
pdftoppm -r 110 -png "$WORK/saves/wide/ray/"*.pdf "$WORK/ray"    # the PDF's pages
python scripts/story-videos/voice.py "$WORK" --kokoro "$KOKORO" --asr "$ASR" 1-voicemail
python scripts/story-videos/music.py "$WORK" 1-voicemail         # --voice-only leaves the music out
node scripts/story-videos/render.mjs "$WORK" 1-voicemail wide --at 3,12.5,40   # a few frames to look at
node scripts/story-videos/render.mjs "$WORK" 1-voicemail wide    # the video, in $WORK/videos
```

Afterwards, put the tracked build back: `git checkout -- dist-electron && git clean -fd dist-electron`.

- `voice.py` says where its two models come from. It listens to its own result and prints any word that
  was heard differently from how it's written. "41" for "Forty-one" is fine; a wrong word isn't.
- A recording by a person works too: save it as `$WORK/voice/<id>.wav`. The word times in
  `$WORK/voice/<id>.json` have to match it.
- `capture.mjs` tells its throwaway profile that the pay screen and "Did that come out right?" have been
  answered, so neither is in the videos. People do see them on their first save.
- Never use a real person's backup.
