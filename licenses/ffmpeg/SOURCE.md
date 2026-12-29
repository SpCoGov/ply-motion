# FFmpeg 9.1 Lite for PlyMotion · Windows x86-64

This is a separate command-line build of [FFmpeg](https://ffmpeg.org/),
copyright the FFmpeg developers. It is distributed under GNU GPL version 3
or later without warranty. Read COPYING.txt for the full license. The build
enables GPL and version 3, and does not enable nonfree components. PlyMotion
uses the executable to encode PNG frames and PCM WAV audio as H.264 and AAC
in MP4. Network protocols are disabled.

PlyMotion ffmpeg-lite.exe SHA-256
cc241993a25ac9d0f05fd1877a030f15fc004fa70be4be7c535c2315fcc15beb

The three upstream source trees are unchanged. All build options are in
build-lite.sh. The matching upstream archives and this script are included in
ffmpeg-9.1-lite-source.tar.gz, available offline from 组件管理 → 许可与源码.
The same archive should accompany binary downloads.

## Corresponding source inputs and SHA-256

- [FFmpeg 9.1](https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz)
  1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
  Release signature fingerprint FCF986EA15E6E293A5644F10B4322F04D67658D8.
  This software is based in part on the work of the Independent JPEG Group.
  No changes were made to the IJG files. See LICENSE.md in the source.
- [x264](https://www.videolan.org/developers/x264.html), copyright the x264
  project, GPL v2 or later. [Source mirror at commit 31e19f92](https://codeload.github.com/mirror/x264/tar.gz/31e19f92f00c7003fa115047ce50978bc98c3a0d)
  d053c9d86988d6bc78237ca5205865c5ddf99c98ef4cd9927eec8f6d388f6dd9
- [zlib 1.4](https://github.com/madler/zlib/releases/download/v1.4/zlib-1.4.tar.gz)
  02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584
  Copyright 1995–2026 Jean-loup Gailly and Mark Adler. See ZLIB.txt.

## Build instructions

Extract the outer archive to a fresh directory on Windows x64. In that
directory use Windows tar.exe to unpack each of the following source files.

```powershell
tar.exe -xf ffmpeg-9.1.tar.xz
tar.exe -xf x264.tar.gz
tar.exe -xf zlib-1.4.tar.gz
```

Use Git for Windows Bash and unpack these development tools in the same
directory with tar.exe. No system installation of these tools is required.

- [w64devkit x64 2.12.1](https://github.com/skeeto/w64devkit/releases/download/v2.12.1/w64devkit-x64-2.12.1.7z.exe) (GCC 16.2.0)
  4b83a2d99084cd47a63d7845cfcf6cb21423a2b941ef59f7b17d152d82e3333a
- [MSYS2 make 4.4.1-3](https://repo.msys2.org/msys/x86_64/make-4.4.1-3-x86_64.pkg.tar.zst)
  af0bdba17f06fe037f0194069adaa31a8fe45f1a11381501896aea1fae37bd5d
- [NASM 3.01 for Win64](https://www.nasm.us/pub/nasm/releasebuilds/3.01/win64/nasm-3.01-win64.zip)
  e0ba5157007abc7b1a65118a96657a961ddf55f7e3f632ee035366dfce039ca4

In Git Bash run `bash build-lite.sh`. Copy the resulting ffmpeg-9.1/ffmpeg.exe
to resources/ffmpeg/ffmpeg-lite.exe in the application tree and rebuild the
desktop app. Different build paths and tool versions may change the binary.
The full builds optionally installed from Gyan are independent upstream
downloads. Each has its own version-specific source information and license.
