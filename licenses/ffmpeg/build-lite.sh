#!/usr/bin/env bash
# Run in the unpacked source bundle under Git Bash (Windows x86-64).
set -euo pipefail
cd "$(dirname "$0")"
export LC_ALL=C
export PATH="$PWD/usr/bin:$PWD/nasm-3.01:/usr/bin:$PWD/w64devkit/bin:$PATH"
prefix="$PWD/local"
export PKG_CONFIG_PATH="$(cygpath -m "$prefix/lib/pkgconfig")"
export SOURCE_DATE_EPOCH=1795132800
mkdir -p "$prefix/lib/pkgconfig" "$prefix/include"
jobs="${JOBS:-8}"

if [[ ! -f "$prefix/lib/libz.a" ]]; then
    (cd zlib-1.4 && make -j"$jobs" -f win32/Makefile.gcc libz.a &&
        cp libz.a "$prefix/lib/" && cp zconf.h zlib.h "$prefix/include/")
fi

if [[ ! -f "$prefix/lib/libx264.a" ]]; then
    (cd x264-31e19f92f00c7003fa115047ce50978bc98c3a0d
     ./configure --prefix="$prefix" --enable-static --disable-cli --disable-opencl \
         --bit-depth=8 --chroma-format=420
     make -j"$jobs"
     make install-lib-static)
fi
cd ffmpeg-9.1
if [[ ! -e ffbuild/config.mak ]]; then
    ./configure --disable-autodetect --disable-everything --disable-network --disable-doc \
        --disable-debug --disable-shared --enable-static --disable-ffprobe --disable-ffplay \
        --disable-avdevice --enable-gpl --enable-version3 \
        --enable-libx264 --enable-zlib --enable-protocol=file,pipe \
        --enable-demuxer=image2pipe,wav --enable-decoder=png,pcm_s16le,pcm_f32le \
        --enable-encoder=libx264,aac --enable-muxer=mp4 --enable-parser=png \
        --enable-filter=scale,aresample,format --enable-small \
        --extra-cflags="-I$(cygpath -m "$prefix/include")" \
        --extra-ldflags="-L$(cygpath -m "$prefix/lib") -static -Wl,--no-insert-timestamp" \
        --pkg-config-flags=--static
fi
make -j"$jobs" ffmpeg.exe
./ffmpeg.exe -version
