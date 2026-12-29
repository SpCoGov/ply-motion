import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { NAG_ICONS } from './web/lib/glyphs.ts';

const iconDirectory = resolve('web/assets/icons');
const nagFiles = new Set<string>(Object.values(NAG_ICONS));
// Keep the offline source archives in sync with the binaries and build instructions.
function verifyBundledComponents() {
  const base = 'web/vendor/stockfish/stockfish-18-lite-single';
  const sources = 'licenses/stockfish/';
  for (const [file, expected] of [
    [base + '.js', '5243fd9b276cab7dfe3ad1d43ab9ead73568fac76468c614242977a210c4a391'],
    [base + '.wasm', 'a8fbc05ec6920b56d7485826dcb02c5ffd2826bcbf751cf973046f237a9096f1'],
    [base + '.ts', '41434d4f4a6f1fc3fd4bfbe00a2cdee3436e80456d91a0535f9f8346c99a57dd'],
    [sources + 'COPYING.txt', '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'],
    [sources + 'SOURCE.md', '039dd97876dd2692de12f5ef7be8cc207907136949fdad127230f25fcbb7e4c1'],
    [sources + 'stockfish-18.0.8-lite-single-source.tar.gz', '507d233ce8f24ca506a8d9ea26d9bdcf3f574c76aeb872417ba342e8b260f6e2'],
    ['resources/ffmpeg/ffmpeg-lite.exe', 'cc241993a25ac9d0f05fd1877a030f15fc004fa70be4be7c535c2315fcc15beb'],
    ['licenses/ffmpeg/ffmpeg-9.1-lite-source.tar.gz', '6d2939aa064ae4397e22342f1df14b7e11d4f2c43f529976d46245a8e6b68b8a'],
    ['licenses/ffmpeg/COPYING.txt', '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'],
    ['licenses/ffmpeg/ZLIB.txt', 'e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2'],
    ['licenses/ffmpeg/SOURCE.md', 'c46fa5129cc6cc56df2ba5b7a6861c03e7d298a7e12e3251b20ffb27a12f74fe'],
    ['licenses/ffmpeg/build-lite.sh', '82735ed7d5edfff557691264df908425b94d984ce6c973ace4e53348ef482ab6'],
  ]) {
    const data = readFileSync(resolve(file));
    const bytes = /\.(js|ts|txt|md|sh)$/.test(file) ? data.toString('utf8').replaceAll('\r\n', '\n') : data;
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('请同步内置组件的源码包、许可证和校验值：' + file);
  }
}
function includeAsset(source: string) {
  if (source.endsWith('.ts')) return false;
  return dirname(source) !== iconDirectory || !source.endsWith('.svg') || nagFiles.has(basename(source));
}

// Keep the existing asset/Worker URLs in development and packaged Tauri builds.
export default defineConfig({
  root: 'web',
  // Prebundle the development-only timeline from the pnpm-patched dependency.
  optimizeDeps: { include: ['@xzdarcy/react-timeline-editor'] },
  resolve: { alias: { '@': resolve('web/editor') } },
  plugins: [react(), tailwindcss(), {
    name: 'local-chess-assets',
    config() {
      verifyBundledComponents();
      execFileSync(process.execPath, [resolve('scripts/download-assets.mjs'), '--sounds-only'], { stdio: 'inherit', windowsHide: true });
      // Bundle both samples even in development. Download managers can intercept local MP3 requests.
      const sample = (name: string) => readFileSync(resolve('web/assets/chesscom/sounds', `${name}.mp3`), 'base64');
      return { define: { __CHESSCOM_SOUNDS__: JSON.stringify({ move: sample('move'), capture: sample('capture') }) } };
    },
    async closeBundle() {
      for (const name of ['vendor', 'assets', 'icon.svg'])
        await cp(resolve('web', name), resolve('dist', name), { recursive: true, filter: includeAsset });
      for (const name of ['LICENSE', 'THIRD_PARTY.md']) await cp(resolve(name), resolve('dist', name));
    },
  }],
  server: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', license: { fileName: 'dependency-licenses.md' } },
});
