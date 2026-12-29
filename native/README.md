# ThreadTail On-Device Semantic Engine (`native/`)

Cross-platform C++17 CPU semantic worker (`bge-small-zh-v1.5` INT8 + ONNX Runtime `1.24.3`) supporting:
- **Linux**: `x64`, `arm64` (`threadtail-rank-linux-<arch>.tar.gz`, runs `threadtail-rank`)
- **macOS**: `arm64`, `x64` (`threadtail-rank-darwin-<arch>.tar.gz`, runs `ThreadTailRank.app` with `LSUIElement=true`)
- **Windows**: `x64` (`threadtail-rank-win32-x64.zip`, runs `threadtail-rank.exe`)

## Runtime Privacy & Resource Guarantees

- **Off by default (`0` extra RAM, `0` native calls)**: New users choose once on ThreadTail's home page between **Local semantic enhancement (~51 MiB RAM while active)** and **Classic lightweight mode (0 extra RAM)**, and can switch anytime with one click.
- **In-memory LRU cache only**: Keeps at most 256 recent note vectors (~550 KB) in process RAM while active. Zero disk index, zero network requests, core dumps disabled (`RLIMIT_CORE=0` on Unix).
- **Automatic memory release**: Stops immediately when turned off, when switched to literal-only mode, or after 5 minutes of inactivity.
- **Settings & redaction respected**: Only redacted Chinese first-turn queries and permitted note fields (`attachSummary` / `matchKeywords` / `summarize`) are scored. No session IDs, project names, or secrets are sent to the worker.
- **Headless compatible**: Declares `"headless": true` so the pure-CPU worker works on both desktop Kettu and headless daemon hosts.

## Local Build (Current Platform)

Requires Node.js 22, Python 3.12 (`onnxruntime==1.24.3`, `tokenizers==0.21.4`), and a C++17 compiler (`g++` on Linux, `clang++` on macOS, MSVC `cl` on Windows). Upstream inputs are SHA-256 pinned in [inputs.sha256](inputs.sha256).

```bash
python3 dev/build-engine.py <inputs-dir> <output-archive>
node dev/package-engine.mjs --local <output-archive> dist/threadtail-v2-local
```

## Multi-Platform Release Build

Use the GitHub Actions workflow `.github/workflows/build-engine.yml` to compile, verify (96/96 WordPiece parity + batch cache parity), attest (`actions/attest-build-provenance`), and package all 5 platform archives + `programs.json` for Kettu Marketplace release.
