# Stockfish.js 18 Lite · single-threaded WASM

PlyMotion bundles the Lite single-threaded engine from npm package
[stockfish@18.0.8](https://www.npmjs.com/package/stockfish/v/18.0.8).
Stockfish.js © 2026 Chess.com, LLC, based on Stockfish by T. Romstad,
M. Costalba, J. Kiiski, G. Linscott and other contributors (see AUTHORS).
Network by Linmiao Xu (linrock). Distributed under the GNU General Public
License version 3, without warranty. See COPYING.txt for the complete terms.

## Source and build inputs

- [Source tree](https://github.com/nmrugg/stockfish.js/tree/93c994592dcf3b4b21052ab925e9b534df9c0918)
  (the npm gitHead, not the earlier v18.0.0 tag).
- [Upstream source archive](https://codeload.github.com/nmrugg/stockfish.js/tar.gz/93c994592dcf3b4b21052ab925e9b534df9c0918)
  SHA-256 `ef9b6e9bd66de9869dc4715979ada23c6ab4fa96648025823a0a865f300667b2`.
- [NNUE network](https://tests.stockfishchess.org/api/nn/nn-9067e33176e8.nnue)
  SHA-256 `9067e33176e8c5edb7aa8db6a3aedd012f84a1f39872e86357c6c2d0993f314d`.
- `bin/stockfish-18-lite-single.js` (LF) SHA-256
  `5243fd9b276cab7dfe3ad1d43ab9ead73568fac76468c614242977a210c4a391`.
- `bin/stockfish-18-lite-single.wasm` SHA-256
  `a8fbc05ec6920b56d7485826dcb02c5ffd2826bcbf751cf973046f237a9096f1`.

The two runtime files are unmodified. PlyMotion starts them with a separate
TypeScript worker entry. The offline archive includes the upstream sources,
build scripts and notices, the network in src/, and this note and the worker
entry in PlyMotion/. To save the archive from the application, choose
组件管理 → Stockfish 18 Lite → 许可与源码 → 导出源码包.

## Build the engine

Extract the archive with tar. Use a POSIX shell with Node.js, GNU Make and
Emscripten 3.1.7 on PATH as specified by upstream. In the extracted source
root containing build.js, run the following command.

```sh
node build.js --lite --single-threaded --no-split --do-not-verify-nets
```

The last flag uses the already supplied network without downloading it.
The resulting stockfish-18-lite-single.js and .wasm pair belongs in
web/vendor/stockfish/ in the PlyMotion project. For a new engine version,
update the source archive, notice and pinned checksums together.
