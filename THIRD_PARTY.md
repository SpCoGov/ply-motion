# Third-party sources and notices

Original PlyMotion code is licensed under Apache-2.0; see `LICENSE`. Third-party code and assets retain their own licenses. The GPLv3-derived application code listed below remains GPLv3, and distribution of the combined application remains subject to GPLv3; the Apache-2.0 declaration does not relicense upstream code. See https://www.apache.org/licenses/GPL-compatibility.html.

## Interface font — JetBrains Mono (SIL Open Font License 1.1)

- The context menus and move list use the unmodified [JetBrains Mono Regular v2.304](https://github.com/JetBrains/JetBrainsMono/tree/v2.304/fonts/webfonts) in `web/editor/fonts/JetBrainsMono-Regular.woff2`.
- Copyright 2020 The JetBrains Mono Project Authors. The distribution includes the [font license](licenses/jetbrains-mono/OFL.txt).

## Interface icons — Google Material Symbols (Apache-2.0)

- Source: https://github.com/google/material-design-icons, commit `bd8cb85bd4bad964fe6918f79665bb40c3a8efef`.
- Original Outlined SVGs in `web/assets/material/`, with their Apache-2.0 license and source manifest. Paths are not redrawn; CSS masks inherit interface colors. These assets are bundled for offline use.
- Applies to interface controls only. Chess pieces and move-evaluation artwork retain their existing sources below.

## Application analysis code — GPLv3

- Source: https://github.com/Barabosik/chess-analyzer
- Local source revision: `b89cbf1`, read from `D:\chess-analyzer`.
- Adapted files, migrated to TypeScript: `web/lib/review.ts`, `motifs.ts`, `engine.ts`, `board.ts`.
- Upstream authors and contributors retain their copyright and [GPLv3 license](https://www.gnu.org/licenses/gpl-3.0.html).
- PlyMotion modifications: Forced/Miss classifications, SVG marks, transposition-aware opening-position matching, full UCI move history, worker cancellation/errors, Chess.com local piece selection and image accessibility.
- Terminal detection uses chess.js board/history and explicit PGN termination metadata; it does not reproduce all platform adjudication rules.

## chess.js — BSD-2-Clause

- https://github.com/jhlywa/chess.js
- `web/vendor/chess.ts`: original TypeScript source from upstream tag `v1.1.0` (`src/chess.ts`), matching the previously bundled chess.js API and implementation.
- Copyright (c) 2025 Jeff Hlywa. Complete copyright, conditions and disclaimer remain at the beginning of that file.

## Stockfish.js 18 Lite, single-threaded — GPLv3

- [stockfish@18.0.8](https://www.npmjs.com/package/stockfish/v/18.0.8), [source revision 93c994592dcf3b4b21052ab925e9b534df9c0918](https://github.com/nmrugg/stockfish.js/tree/93c994592dcf3b4b21052ab925e9b534df9c0918).
- https://github.com/official-stockfish/Stockfish
- `web/vendor/stockfish/stockfish-18-lite-single.js` and matching `.wasm`, copied unchanged from the upstream revision above.
- `web/vendor/stockfish/stockfish-18-lite-single.ts` is PlyMotion's typed worker entry; the JavaScript file is the generated Emscripten runtime resource, not application source.
- Loader identifies itself as Stockfish.js 18, copyright 2026 Chess.com, LLC. This open-source engine license does not apply to Chess.com website artwork or sounds.
- The [GPLv3 text](licenses/stockfish/COPYING.txt), [build instructions and checksums](licenses/stockfish/SOURCE.md) and [corresponding engine source archive](licenses/stockfish/stockfish-18.0.8-lite-single-source.tar.gz) are included. The desktop executable embeds the archive, including the NNUE input and the separate worker. In 组件管理, choose 许可与源码 next to Stockfish 18 Lite to view the terms or export the archive offline.
- When publishing downloads, also provide this archive, the corresponding PlyMotion sources and build files alongside the matching application version.

## Lichess opening lines — CC0-1.0

- https://github.com/lichess-org/chess-openings
- Source files `a.tsv`–`e.tsv`, refreshed 2026-10-09. Derived typed position index: `web/vendor/openings.ts`, rebuilt by `scripts/build-openings.mjs` from each legal move's resulting FEN (first four fields).
- This is an opening-name/representative-line dataset, not a complete theory book or Chess.com's Book classification database.
- https://github.com/lichess-org/chess-openings/blob/master/COPYING.txt
- Dataset is a collection of facts; any applicable copyright is dedicated under CC0.

## cburnett fallback pieces — GPL

- Colin M. L. Burnett; https://github.com/lichess-org/lila
- `web/vendor/pieces/cburnett/`, copied unchanged from the upstream analyzer. Original SVG metadata is preserved. These are the default fallback when local Chess.com files are absent.

## User-provided extracted SVG icons — separate rights

- The desktop application uses 30 SVGs from the user-provided material archived in `svg-extracted/svg/` at commit `3e836d34c92b`. The [asset README](web/assets/icons/README.md) lists the mappings. Six alternate side files are retained in the source archive and excluded from the desktop bundle.
- The extraction manifest describes a JavaScript bundle supplied by the user; this does not establish an open redistribution license. These assets are not relicensed by the application's Apache-2.0 notice. Verify the original rights before redistribution.
- The application uses only asset-directory copies. It does not load extraction scripts, templates, or source fragments at runtime. These SVGs replace the previous handwritten marks and ten classification PNGs.

## Chess.com local-only pieces and sounds — NOT GPL

- Neo piece PNGs: `https://images.chesscomfiles.com/chess-themes/pieces/neo/150/{w,b}{p,n,b,r,q,k}.png`
- Move audio: https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/move-self.mp3
- Capture audio: https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/capture.mp3
- Terms reviewed: https://www.chess.com/legal/user-agreement (2026-09-27).
- No open redistribution grant verified. Rights remain with the original owners. Git ignores `web/assets/chesscom/`. Vite downloads the two default sounds when missing and verifies them against the hashes in `scripts/download-assets.mjs`. The optional Neo download also generates a manifest for the complete set.
- A local Tauri build embeds both sounds and any installed Neo pieces. Before distributing binaries, obtain permission or replace these files and the extracted SVG icons with assets whose redistribution rights are established.

## Desktop runtime

- Tauri: https://github.com/tauri-apps/tauri (MIT / Apache-2.0 as applicable).
- Resolved Rust dependency versions are recorded in `Cargo.lock`.
- [Component manager dependency notices](licenses/components/NOTICE.txt) cover the Windows download, checksum and ZIP libraries. These notices are also available offline in the component license view.
- Original project `icon.svg` is retained as supplied and used to generate the application icon.

## FFmpeg 9.1 Lite for Windows x64 — GPLv3 or later

- PlyMotion includes a separate command-line build of [FFmpeg](https://ffmpeg.org/), copyright the FFmpeg developers, with [x264](https://www.videolan.org/developers/x264.html) and [zlib](https://zlib.net/). It uses GPL and version 3 build options. This software is based in part on the work of the Independent JPEG Group.
- [Full GPL text](licenses/ffmpeg/COPYING.txt), [zlib notice](licenses/ffmpeg/ZLIB.txt), [source revisions, attribution and build instructions](licenses/ffmpeg/SOURCE.md) and [complete source archive](licenses/ffmpeg/ffmpeg-9.1-lite-source.tar.gz). The application carries the source archive for offline export. Provide the matching archive alongside every binary distribution.
- Video export renders the existing piece and icon assets. Their licenses and redistribution restrictions still apply.

## Optional native components

- On request, the application fetches the chosen Windows x64 archive directly from [Stockfish releases](https://github.com/official-stockfish/Stockfish/releases) or [Gyan's FFmpeg full builds](https://github.com/GyanD/codexffmpeg/releases). These optional binaries are excluded from the installer. Their own GPLv3 terms and credits apply.
- [Version catalog](src/components/catalog.json) records the upstream downloads, project source revisions and SHA-256 digests. Installation preserves the publisher's license, README and, for Stockfish, AUTHORS. The full FFmpeg builds have separate build options and dependencies. The Lite source archive covers only the bundled Lite executable.
- Locally selected programs retain their own licenses. An external FFmpeg needs `libx264` and, for audio exports, `aac`.

## Editor UI and frontend build

- Resolved JavaScript versions: `pnpm-lock.yaml`.
- React / React DOM, Dockview React 8.3.1 (core MIT, no enterprise package), Zustand, Radix UI, Tailwind CSS, class-variance-authority, clsx, tailwind-merge and Vite: MIT.
- TypeScript: Apache-2.0. Lucide React: ISC, with MIT notices for inherited Feather icons.
- `@xzdarcy/react-timeline-editor` 1.0.0: MIT; development-only feasibility probe, excluded from the production bundle.
- PlyMotion applies the reproducible patch in `patches/` to its ESM entry and corresponding TypeScript source: pointer-origin geometry, nearest snapping, minimum resize duration, and disabled auto-scroll handling. Upstream copyrights and license are unchanged; unused CJS/UMD bundles are not patched.
- Vite writes bundled package notices to `dist/dependency-licenses.md`. Original package license files are retained in the dependency installation.
- `web/editor/ui/button.tsx` and `dropdown-menu.tsx` adapt the shadcn/ui composition pattern. Upstream: https://github.com/shadcn-ui/ui ; license: https://github.com/shadcn-ui/ui/blob/main/LICENSE.md . Full notice follows.

MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

