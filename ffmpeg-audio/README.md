# The voicemail converter

`openextract-ffmpeg-audio` is an FFmpeg with only what OpenExtract uses: it reads the iPhone's voice
recordings and writes MP3s (`python/voicemail_audio.py`). The usual ready-made FFmpeg packages are 20 to
37 MB more to download and carry the x264 and x265 video encoders, which are under the GPL. This one is
1 MB, under the LGPL, and runs on macOS 11 and later like the rest of the engine.

It's built once per FFmpeg version, not in every build of the app. `python/requirements.txt` names one
package a system (Mac with Apple silicon, 64-bit Windows, 64-bit Linux), each with its checksum, and pip
refuses any other file. On another system there is no converter, and voicemails are saved as the iPhone's
AMR files alone.

## A new version

Worth doing when FFmpeg or LAME fixes a security problem in reading AMR, CAF, Opus or AAC, or in writing MP3.

1. In `build.sh`, change the versions and checksums. Check FFmpeg's checksum somewhere besides ffmpeg.org,
   such as [Homebrew's](https://formulae.brew.sh/api/formula/ffmpeg.json). Change `VERSION` in
   `make_wheels.py`, and the versions in `THIRD_PARTY_NOTICES.md`.
2. Run `build.sh` three times into one folder: on a Mac, and in Linux containers for Linux and Windows
   (its first lines say which). It stops if FFmpeg would be under the GPL.
3. `python make_wheels.py <that folder> <that folder>/wheels` packs them and prints the lines for
   `python/requirements.txt`.
4. Publish the three wheels with the two source archives `build.sh` downloaded, as a **pre-release** named
   `ffmpeg-audio-<version>` in this repository. The sources have to be there: the LGPL asks for them. It
   must be a pre-release so it never counts as OpenExtract's latest version.
5. Open a PR. CI converts recordings on all three systems, and the Installers check does it in the packaged
   engines.
