// Chess.com files stay local and are NOT covered by this project's Apache-2.0 license.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const base = new URL('../web/assets/chesscom/', import.meta.url);
const manifest = { source: 'https://images.chesscomfiles.com/chess-themes/', terms: 'https://www.chess.com/legal/user-agreement', license: 'Proprietary; no open redistribution license verified. Excluded from Git.', files: [] };
const soundsOnly = process.argv.includes('--sounds-only');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(new URL('sounds/', base), { recursive: true });
if (!soundsOnly) await mkdir(new URL('pieces/', base), { recursive: true });
const files = [
  ['sounds/move.mp3', 'sounds/_MP3_/default/move-self.mp3', '3a2eb75af1334c06dafd735c23388a560285e0df9436a44d27adc95a010a8547'],
  ['sounds/capture.mp3', 'sounds/_MP3_/default/capture.mp3', '7158a77f3eb9a763fe723e9c9291819de8748444a1192d10383159fd8175709b'],
];
if (!soundsOnly) for (const color of 'wb') for (const piece of 'pnbrqk')
  files.push([`pieces/${color}${piece}.png`, `pieces/neo/150/${color}${piece}.png`]);
for (const [file, remote, digest] of files) {
  const url = manifest.source + remote, target = new URL(file, base);
  let bytes = digest && await readFile(target).catch(() => null);
  if (!bytes || sha256(bytes) !== digest) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) })
      .catch(cause => { throw new Error(`无法下载 Chess.com 素材，请检查网络后重试。\n${url}`, { cause }); });
    if (!response.ok) throw new Error(`${response.status}: ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (digest && sha256(bytes) !== digest) throw new Error(`Chess.com 音效校验失败：${url}`);
    if (file.endsWith('.png') && bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`Invalid PNG: ${url}`);
    await writeFile(target, bytes);
    console.log(file, bytes.length);
  }
  manifest.files.push({ file, url, bytes: bytes.length, sha256: sha256(bytes) });
}
// The application uses this manifest to detect the optional Neo piece set.
if (!soundsOnly) await writeFile(new URL('manifest.json', base), JSON.stringify(manifest, null, 2));
