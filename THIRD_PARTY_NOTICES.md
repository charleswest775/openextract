# Third-party notices

OpenExtract's own code is under the [MIT License](LICENSE). The app also ships libraries made by
others, under their own licenses. This file covers the ones for sound and pictures, which include
libraries under the GPL and LGPL. The full texts of those licenses are in the `licenses` folder:
[GPL 2](licenses/GPL-2.0.txt), [GPL 3](licenses/GPL-3.0.txt), [LGPL 2.1](licenses/LGPL-2.1.txt)
and [LGPL 3](licenses/LGPL-3.0.txt).

OpenExtract uses these packages as their makers publish them on PyPI, unchanged. Each is a set of
separate library files in the app's `python/_internal` folder.

## PyAV 18.1.1 (the `av` package)

Makes an MP3 of each saved voicemail. PyAV is under the BSD 3-Clause license
([source](https://github.com/PyAV-Org/PyAV)). Its package carries FFmpeg and the libraries FFmpeg
was built with ([how it is built](https://github.com/PyAV-Org/pyav-ffmpeg)):

| Library | License | Source |
|---|---|---|
| FFmpeg 8.1.3 (libavcodec, libavformat, libavutil and the rest) | LGPL 3 or later, as this copy reports it | https://ffmpeg.org |
| LAME (inside libavcodec) | LGPL 2 or later | https://lame.sourceforge.io |
| x264 | GPL 2 or later | https://www.videolan.org/developers/x264.html |
| x265 | GPL 2 or later | https://bitbucket.org/multicoreware/x265_git |
| dav1d | BSD 2-Clause | https://code.videolan.org/videolan/dav1d |
| libvpx | BSD 3-Clause | https://chromium.googlesource.com/webm/libvpx |
| libwebp, libsharpyuv | BSD 3-Clause | https://chromium.googlesource.com/webm/libwebp |
| Opus | BSD 3-Clause | https://opus-codec.org |
| SVT-AV1 | BSD 3-Clause Clear | https://gitlab.com/AOMediaCodec/SVT-AV1 |
| VMAF | BSD 2-Clause Plus Patent | https://github.com/Netflix/vmaf |
| oneVPL (Windows and Linux) | MIT | https://github.com/intel/libvpl |
| GCC runtime (Windows) | GPL 3 with the GCC Runtime Library Exception | https://gcc.gnu.org |
| mingw-w64 winpthreads (Windows) | MIT and BSD | https://www.mingw-w64.org |
| libiconv (Windows) | LGPL 2.1 or later | https://www.gnu.org/software/libiconv/ |
| zlib (Windows) | zlib | https://zlib.net |
| GnuTLS (Linux) | LGPL 2.1 or later | https://www.gnutls.org |
| Nettle, GMP, libunistring (Linux) | LGPL 3 or later, or GPL 2 or later | https://www.gnu.org/software/ |
| ALSA library (Linux) | LGPL 2.1 or later | https://www.alsa-project.org |
| libdrm, libxcb, libXau (Linux) | MIT | https://www.freedesktop.org |

OpenExtract uses only FFmpeg's AMR decoder, its resampler and LAME. The video libraries come with
the package.

## pillow-heif (the `pillow_heif` package)

Opens HEIC photos. Its code is under the BSD 3-Clause license, and its published package as a
whole under GPL 2, because of the libraries in it: libheif and libde265 (LGPL 3) and x265 (GPL 2).
Its own list, with the source of each, is in `LICENSES_bundled.txt` in the package's folder
([source](https://github.com/bigcat88/pillow_heif)).
