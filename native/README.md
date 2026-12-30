# ThreadTail On-Device Semantic Engine (`native/`)

Cross-platform C++17 CPU semantic worker (`bge-small-zh-v1.5` INT8 + ONNX Runtime `1.24.3`) supporting **4 platforms**:
- **Linux**: `x64`, `arm64` (`threadtail-rank-linux-<arch>.tar.gz`, runs `threadtail-rank`; built in `manylinux_2_28` for broad distro compatibility)
- **macOS**: `arm64` (Apple Silicon, macOS 14+, `threadtail-rank-darwin-arm64.tar.gz`, runs `ThreadTailRank.app` with `LSUIElement=true` and resources sealed in `Contents/Resources`)
- **Windows**: `x64` (`threadtail-rank-win32-x64.zip`, runs `threadtail-rank.exe` with bundled `onnxruntime.dll` and VC++ 14 runtime DLLs)

*(Intel macOS `darwin/x64` falls back cleanly to classic pure-JS mode, since ONNX Runtime `1.24.3` publishes macOS `arm64` binaries only.)*

## Runtime Privacy & Resource Guarantees

- **Off by default (`0` extra RAM, `0` native calls)**: New users choose once on ThreadTail's home page between **Local semantic enhancement (~51 MiB RAM while active)** and **Classic lightweight mode (0 extra RAM)**, and can switch anytime with one click.
- **On-device q16**. A worker advertising `embed: true`, `dim: 512`, `fmt: "q16"` and a model revision accepts `{id, embed: [text, ...]}` and returns `{id, vecs: [...]}`. Each vector is a normalized CLS, rounded after scaling by 32767, packed as 512 signed little-endian 16-bit integers and Base64 encoded. Up to 101 inputs share an IPC request, with one inference per input. The worker bypasses its LRU. Legacy workers still accept `q/docs` and optional `forget`.
- **Storage and lifetime**. QuickJS caches up to 300 authorized note vectors under the plugin storage key `vectors`. It checks model and preprocessing versions, project, field permissions and document fingerprints before reuse. Queries and vectors derived from temporary local terms are excluded. Changes to notes or permissions invalidate affected entries. Turning enhancement off removes this key. Inference is offline and Unix core dumps are disabled. A background run fills missing notes two at a time and yields to foreground requests. Idle timeout is 30 seconds for a single background run, 2 minutes for repeated runs within 120 seconds, and 5 minutes after foreground use.
- **Started by hand**: A worker that the user starts on Kettu's page of the plugin is taken over once it is ready, released when idle like any other, and stopped at once where the current settings do not allow it.
- **Settings & redaction respected**: Queries are redacted before truncation and focus extraction. Only Chinese first-turn queries with at least three meaningful characters and permitted note fields (`attachSummary` / `matchKeywords` / `summarize`) are scored. English-only queries stay on literal matching. No session IDs, project names, or secrets are sent to the worker.
- **Headless compatible**: Declares `"headless": true` so the pure-CPU worker works on both desktop Kettu and headless daemon hosts.

## Local Build (Current Platform)

`bash dev/fetch-engine-inputs.sh <inputs-dir>` downloads the pinned inputs and checks their hashes.

Requires Node.js 22, Python 3.12 (`onnxruntime==1.24.3`, `tokenizers==0.21.4`), and a C++17 compiler (`g++` on Linux, `clang++` on macOS, MSVC `cl` on Windows). Upstream inputs are SHA-256 pinned in [inputs.sha256](inputs.sha256).

```bash
python3 dev/build-engine.py <inputs-dir> <output-archive>
node dev/package-engine.mjs --local <output-archive> dist/threadtail-v2-local
node dev/eval.mjs dist/threadtail-v2-local --enhanced --check
node dev/check-engine.mjs <Kettu checkout> dist/threadtail-v2-local   # optional, with Kettu's own host code
node dev/check-engine.mjs <Kettu checkout> dist/threadtail-v2-local --cache  # wall-clock L1/L2 benchmark
```

`--enhanced` compares real scores with `dev/eval/baseline-enhanced.json` and fails when a question that needs the engine is answered without it. Without the flag, `eval.mjs` measures the classic matching only.

## Multi-Platform Release Build

The version of the package comes from [VERSION](VERSION), and the release tag must be `v` plus that version. The engine has a version of its own. [engine.json](engine.json) locks its four released files and a fingerprint of its sources (`engine.cpp`, `inputs.sha256`, `dev/build-engine.py`). While these stay the same, the workflow skips the build and the package links to the files of the older release. Kettu compares SHA-256 hashes, so users who have that engine do not download it again.

```bash
node dev/engine.mjs status                 # does the next release build or reuse the engine?
node dev/engine.mjs new                    # raise native/VERSION first; the next release builds an engine
node dev/engine.mjs lock <programs.json>   # after that release is public, lock its files
node dev/engine.mjs same                   # the sources changed, for example in a comment, but the engine stays
```

A release whose engine is locked must stay public with its files unchanged. To build a new engine, use `.github/workflows/build-engine.yml` to compile, verify (96/96 WordPiece parity, cached batch parity, Linux GLIBC ceiling, macOS post-tar `codesign --verify --deep --strict`), attest (`actions/attest-build-provenance`), and package all 4 platform archives + `programs.json` for Kettu Marketplace release. The draft release is bound to the commit of the run and also holds the classic package without the `native` permission. Submit the verified `-native.zip` to the Marketplace, never the repository's `plugin/` folder, which is the classic package. See the [release steps](../CONTRIBUTING.md#维护者发布流程). For public macOS distribution without Gatekeeper prompts, configure Apple Developer ID signing and notarization secrets in repository settings.
