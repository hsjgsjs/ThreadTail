# ThreadTail On-Device Semantic Engine (`native/`)

Cross-platform C++17 CPU semantic worker (`bge-small-zh-v1.5` INT8 + ONNX Runtime `1.24.3`) supporting **4 platforms**:
- **Linux**: `x64`, `arm64` (`threadtail-rank-linux-<arch>.tar.gz`, runs `threadtail-rank`; built in `manylinux_2_28` for broad distro compatibility)
- **macOS**: `arm64` (Apple Silicon, macOS 14+, `threadtail-rank-darwin-arm64.tar.gz`, runs `ThreadTailRank.app` with `LSUIElement=true` and resources sealed in `Contents/Resources`)
- **Windows**: `x64` (`threadtail-rank-win32-x64.zip`, runs `threadtail-rank.exe` with bundled `onnxruntime.dll` and VC++ 14 runtime DLLs)

*(Intel macOS `darwin/x64` falls back cleanly to classic pure-JS mode, since ONNX Runtime `1.24.3` publishes macOS `arm64` binaries only.)*

## Runtime Privacy & Resource Guarantees

- **Off by default (`0` extra RAM, `0` native calls)**: New users choose once on ThreadTail's home page between **Local semantic enhancement (~51 MiB RAM while active)** and **Classic lightweight mode (0 extra RAM)**, and can switch anytime with one click.
- **In-memory LRU cache only**: Keeps at most 256 recent note vectors (~1–1.5 MiB worst case including text keys) in process RAM while active. Zero disk index, zero network requests, core dumps disabled (`RLIMIT_CORE=0` on Unix).
- **Immediate cleanup on privacy actions**: Stops the worker process immediately (wiping its RAM cache) when turned off, switched to literal-only mode, after 5 minutes of inactivity, or when the user forgets notes, clears summaries/notes, or unchecks a project.
- **Settings & redaction respected**: Queries are redacted before truncation and focus extraction. Only Chinese first-turn queries and permitted note fields (`attachSummary` / `matchKeywords` / `summarize`) are scored. English-only queries stay on literal matching. No session IDs, project names, or secrets are sent to the worker.
- **Headless compatible**: Declares `"headless": true` so the pure-CPU worker works on both desktop Kettu and headless daemon hosts.

## Local Build (Current Platform)

Requires Node.js 22, Python 3.12 (`onnxruntime==1.24.3`, `tokenizers==0.21.4`), and a C++17 compiler (`g++` on Linux, `clang++` on macOS, MSVC `cl` on Windows). Upstream inputs are SHA-256 pinned in [inputs.sha256](inputs.sha256).

```bash
python3 dev/build-engine.py <inputs-dir> <output-archive>
node dev/package-engine.mjs --local <output-archive> dist/threadtail-v2-local
```

## Multi-Platform Release Build

Use `.github/workflows/build-engine.yml` to compile, verify (96/96 WordPiece parity, cached batch parity, Linux GLIBC ceiling, macOS post-tar `codesign --verify --deep --strict`), attest (`actions/attest-build-provenance`), and package all 4 platform archives + `programs.json` for Kettu Marketplace release. For public macOS distribution without Gatekeeper prompts, configure Apple Developer ID signing and notarization secrets in repository settings.
