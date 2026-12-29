"""Pack the unmodified source inputs, build script and notices for the Windows exporter."""
import gzip
import hashlib
import io
from pathlib import Path
import sys
import tarfile

root = Path(__file__).resolve().parents[1]
sources = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "artifacts/components-build"
notices = root / "licenses/ffmpeg"
output = notices / "ffmpeg-9.1-lite-source.tar.gz"
readme = (notices / "SOURCE.md").read_text(encoding="utf-8")
inputs = ["ffmpeg-9.1.tar.xz", "x264.tar.gz", "zlib-1.4.tar.gz"]
for source in [*(sources / name for name in inputs), root / "resources/ffmpeg/ffmpeg-lite.exe"]:
    if hashlib.sha256(source.read_bytes()).hexdigest() not in readme:
        raise ValueError(f"Unexpected build input: {source}")
with output.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz, \
        tarfile.open(fileobj=gz, mode="w|") as tar:
    for name in [*inputs, "ffmpeg-9.1.tar.xz.asc", "ffmpeg.asc", "SOURCE.md", "COPYING.txt", "ZLIB.txt", "build-lite.sh"]:
        if name in inputs or name.endswith(".asc"):
            data = (sources / name).read_bytes()
        else:
            data = (notices / name).read_bytes().replace(b"\r\n", b"\n")
        info = tarfile.TarInfo("ffmpeg-9.1-lite/" + name)
        info.size = len(data)
        info.mode = 0o755 if name.endswith(".sh") else 0o644
        tar.addfile(info, io.BytesIO(data))
print(output.name, hashlib.sha256(output.read_bytes()).hexdigest())
