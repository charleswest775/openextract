#!/bin/sh
# Builds the small FFmpeg that turns voicemails into MP3s, for one system:
#
#   ./build.sh mac-arm64 <folder>    on an Apple silicon Mac with Xcode's command line tools
#   ./build.sh linux-x64 <folder>    on Ubuntu 22.04 (the oldest Linux OpenExtract runs on)
#   ./build.sh win-x64 <folder>      on Debian 13 with gcc and gcc-mingw-w64-x86-64-win32 (Ubuntu 22.04's crashes on LAME)
#
# It leaves ffmpeg-audio (.exe) in <folder>/<system>. README.md says how a new one is made and used.
# Neither --enable-gpl nor --enable-nonfree: FFmpeg is then under the LGPL, and this stops if it isn't.
set -eu

FFMPEG=9.1
FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
LAME=4.1
LAME_SHA256=9e429838b6f7d222c1c8b13aba22adf51a3dbb5e85ef835a1a9dc3d17967bb11

system=$1
mkdir -p "$2/$system"
out=$(cd "$2" && pwd)
work=$out/$system/work
jobs=$(getconf _NPROCESSORS_ONLN)
rm -rf "$work"
mkdir -p "$work"

get() { # <file> <sha256> <url>
  [ -f "$out/$1" ] || curl -fsSL --retry 3 -o "$out/$1" "$3"
  if command -v sha256sum >/dev/null; then sum=$(sha256sum "$out/$1"); else sum=$(shasum -a 256 "$out/$1"); fi
  [ "${sum%% *}" = "$2" ] || { echo "$1 has the wrong checksum: ${sum%% *}" >&2; exit 1; }
}
get "ffmpeg-$FFMPEG.tar.xz" "$FFMPEG_SHA256" "https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz"
get "lame-$LAME.tar.gz" "$LAME_SHA256" "https://downloads.sourceforge.net/project/lame/lame/$LAME/lame-$LAME.tar.gz"
tar -xf "$out/ffmpeg-$FFMPEG.tar.xz" -C "$work"
tar -xf "$out/lame-$LAME.tar.gz" -C "$work"

lame_flags=
set -- # FFmpeg's flags for this system
ldflags=
exe=
case $system in
  mac-arm64)
    export MACOSX_DEPLOYMENT_TARGET=11.0 # as the rest of the engine
    ;;
  linux-x64) ;;
  win-x64)
    exe=.exe
    ldflags=-static # no libgcc DLL to carry
    lame_flags=--host=x86_64-w64-mingw32
    set -- --enable-cross-compile --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32-
    ;;
  *) echo "Unknown system: $system" >&2; exit 1 ;;
esac

cd "$work/lame-$LAME"
./configure $lame_flags --prefix="$work/lame" --disable-shared --enable-static --disable-frontend --disable-decoder >configure.log
make -j"$jobs" install >make.log 2>&1

# AMR is voicemail. CAF, Opus and AAC are what iMessage's voice messages use.
cd "$work/ffmpeg-$FFMPEG"
./configure "$@" --disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug \
  --disable-ffprobe --disable-ffplay --disable-avdevice --disable-swscale --disable-x86asm --enable-small \
  --enable-libmp3lame --enable-encoder=libmp3lame --enable-muxer=mp3 \
  --enable-demuxer=amr,caf --enable-decoder=amrnb,amrwb,opus,aac --enable-parser=amr,opus,aac \
  --enable-filter=aresample,aformat,anull --enable-protocol=pipe,file \
  --extra-cflags="-I$work/lame/include" --extra-ldflags="-L$work/lame/lib $ldflags" >configure.log
grep -qx 'License: LGPL version 2.1 or later' configure.log || { grep License configure.log >&2; exit 1; }
make -j"$jobs" "ffmpeg$exe" >make.log 2>&1 || { tail -20 make.log >&2; exit 1; }
cp "ffmpeg$exe" "$out/$system/ffmpeg-audio$exe"
cp COPYING.LGPLv2.1 "$out/COPYING.FFmpeg"
cp "$work/lame-$LAME/COPYING" "$out/COPYING.LAME"
rm -rf "$work"
ls -l "$out/$system"
