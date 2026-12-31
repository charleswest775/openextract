# Third-party notices

OpenExtract's own code is under the [MIT License](LICENSE). The app also ships packages made by
others, under their own licenses. This file covers the ones under the GPL and the LGPL, and what is
inside the ones for sound and pictures. The full texts of those licenses are in the `licenses` folder:
[GPL 2](licenses/GPL-2.0.txt), [GPL 3](licenses/GPL-3.0.txt), [LGPL 2.1](licenses/LGPL-2.1.txt)
and [LGPL 3](licenses/LGPL-3.0.txt).

OpenExtract uses these packages unchanged. They are in the app's `python` folder.

## openextract-ffmpeg-audio 9.1

Makes an MP3 of each saved voicemail: a program, `ffmpeg-audio`, that OpenExtract runs. It is FFmpeg
built with only the parts OpenExtract uses, and with none of its GPL parts. You can replace it with
your own build.

| Part | License | Source |
|---|---|---|
| FFmpeg 9.1 | LGPL 2.1 or later | https://ffmpeg.org |
| LAME 4.1 | LGPL 2 or later | https://lame.sourceforge.io |

The exact sources of both are
[beside the package](https://github.com/charleswest775/openextract/releases/tag/ffmpeg-audio-9.1), and
the script that builds it is in
[ffmpeg-audio](https://github.com/charleswest775/openextract/tree/main/ffmpeg-audio).

## pillow-heif (the `pillow_heif` package)

Opens HEIC photos. Its code is under the BSD 3-Clause license, and its published package as a
whole under GPL 2, because of the libraries in it: libheif and libde265 (LGPL 3) and x265 (GPL 2).
Its own list, with the source of each, is in `LICENSES_bundled.txt` in the package's folder
([source](https://github.com/bigcat88/pillow_heif)).

## pymobiledevice3 and its parts

Backs up an iPhone. It and these packages it needs are under GPL 3 or later:
[pymobiledevice3](https://github.com/doronz88/pymobiledevice3),
[pyiosbackup](https://pypi.org/project/pyiosbackup/), [pygnuutils](https://pypi.org/project/pygnuutils/),
[opack2](https://pypi.org/project/opack2/), [pytun-pmd3](https://pypi.org/project/pytun-pmd3/),
[pmd-net-addr](https://pypi.org/project/pmd-net-addr/), [pmd-net-proto](https://pypi.org/project/pmd-net-proto/)
and [pmd-pytcp](https://pypi.org/project/pmd-pytcp/).
[pylzss](https://pypi.org/project/pylzss/) is under LGPL 3.

## pytypedstream

Reads the text of messages. LGPL 3 or later ([source](https://pypi.org/project/pytypedstream/)).
