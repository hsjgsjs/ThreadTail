#!/usr/bin/env bash
# Downloads the public engine inputs that native/inputs.sha256 pins, and checks every hash.
#   bash dev/fetch-engine-inputs.sh <folder>
set -euo pipefail
work="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$work"
hf="https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/75c43b069aac4d136ba6bc1122f995fedcfd2781"
raw="https://raw.githubusercontent.com"
get() { curl --http1.1 -fsSL --retry 4 --retry-delay 2 "$1" -o "$work/$2"; }
get "$hf/onnx/model_quantized.onnx" model_quantized.onnx
get "$hf/tokenizer.json" tokenizer.json
for f in c_api ep_c_api float16 cxx_api cxx_inline; do
  get "$raw/microsoft/onnxruntime/v1.24.3/include/onnxruntime/core/session/onnxruntime_$f.h" "onnxruntime_$f.h"
done
get "$raw/nlohmann/json/v3.12.0/single_include/nlohmann/json.hpp" json.hpp
get "$raw/nlohmann/json/v3.12.0/LICENSE.MIT" LICENSE.json
get "$raw/FlagOpen/FlagEmbedding/897baa67c0ffddbfccf4e6776ff55310d67809d4/LICENSE" LICENSE.bge
cd "$work"
# macOS has shasum, the other runners sha256sum.
list() { tr -d '\r' < "$root/native/inputs.sha256"; }
if command -v sha256sum >/dev/null; then list | sha256sum -c -; else list | shasum -a 256 -c -; fi
