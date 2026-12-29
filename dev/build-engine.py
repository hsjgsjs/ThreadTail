#!/usr/bin/env python3
"""Cross-platform build & verification script for ThreadTail's on-device CPU semantic worker.
Supports Linux (x64/arm64 -> .tar.gz), macOS (arm64/x64 -> .app in .tar.gz), and Windows (x64 -> .zip).
Takes SHA-256 pinned inputs with zero network access during compilation."""
import hashlib
import json
import os
import platform
import plistlib
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import onnxruntime as ort
from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT / 'native'
VERSION = '1.24.3'
MAC_BUNDLE = 'ThreadTailRank.app'


def verify_inputs(folder: Path):
    for entry in (NATIVE / 'inputs.sha256').read_text(encoding='utf-8').splitlines():
        if not entry.strip():
            continue
        digest, name = entry.split()
        target = folder / name
        if not target.is_file():
            raise FileNotFoundError(f'Missing pinned input: {name}')
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
            raise ValueError(f'Unexpected SHA-256 for {name}')


def boundaries(tokenizer: Tokenizer, output: Path):
    # This pinned, case-sensitive BERT normalizer processes each scalar independently.
    # Derive its Unicode rules once, so deployed binaries need neither Python nor ICU.
    normalize = tokenizer.normalizer.normalize_str
    split = tokenizer.pre_tokenizer.pre_tokenize_str

    def category(code: int) -> str:
        if 0xD800 <= code <= 0xDFFF:
            return 'Drop'
        ch = chr(code)
        clean = normalize(ch)
        if not clean:
            return 'Drop'
        if clean != ch and clean not in (' ', ' ' + ch + ' '):
            raise ValueError('Normalizer no longer supported')
        if clean.startswith(' ') and len(clean) > 1:
            return 'Single'
        words = split('a' + clean + 'b')
        return {1: 'Join', 2: 'Space', 3: 'Single'}[len(words)]

    rows = []
    last = None
    for i in range(0x110000):
        kind = category(i)
        if last != kind:
            rows.append(f'    {{{i}, {kind}}},')
            last = kind
    output.write_text(
        """enum Kind { Drop, Space, Single, Join };
inline Kind boundary(char32_t code) {
    struct Start { char32_t code; Kind kind; };
    static constexpr Start ranges[] = {
"""
        + '\n'.join(rows)
        + """
    };
    return std::prev(std::upper_bound(std::begin(ranges), std::end(ranges), code,
        [](char32_t c, const Start& s) { return c < s.code; }))->kind;
}
""",
        encoding='utf-8',
    )


def check_tokens(tok: Tokenizer, exe: Path):
    corpus = json.loads(subprocess.check_output(['node', 'dev/recall.mjs', 'all', '--cases'], cwd=ROOT))
    cases = [q['text'] for q in corpus['queries']]
    cases += [' '.join(n[field] for field in ('title', 'summary', 'words')) for n in corpus['notes']]
    cases += [
        'a\u0000b\nA🙂，CSV。',
        '🦊𠀀 vs. [MASK] [CLS] test',
        'å Ω foo_bar  #123',
        'a' * 101,
        '拾话狐' * 180,
        'café\u00a0\tこんにちは',
        'abc[SEP]xyz',
        '',
    ]
    payload = ''.join(json.dumps(text, ensure_ascii=False) + '\n' for text in cases).encode('utf-8')
    out = subprocess.check_output([str(exe), '--tokens'], input=payload)
    lines = out.decode('utf-8').splitlines()
    for i, (text, line) in enumerate(zip(cases, lines, strict=True)):
        if tok.encode(text).ids != json.loads(line):
            raise ValueError(f'WordPiece mismatch, synthetic case {i}')
    print(f'Token IDs agree on {len(cases)} synthetic inputs')


def check_worker(exe: Path):
    corpus = json.loads(subprocess.check_output(['node', 'dev/recall.mjs', 'all', '--cases'], cwd=ROOT))
    docs = [' '.join(n[f] for f in ('title', 'summary', 'words') if n.get(f)) for n in corpus['notes'][:30]]
    queries = [q['text'] for q in corpus['queries'][:15]]

    # Protocol & error-resilience sanity check
    trial = (
        json.dumps({'id': 1, 'q': '登录失败', 'docs': ['导出表格', '登录失败']}, ensure_ascii=False)
        + '\nnot-json\n'
        + json.dumps({'id': 2, 'q': '登录失败', 'docs': ['导出表格', '登录失败']}, ensure_ascii=False)
        + '\n'
    ).encode('utf-8')
    got_raw = subprocess.check_output([str(exe)], input=trial, timeout=25).decode('utf-8').splitlines()
    got = [json.loads(line) for line in got_raw]
    if got[0] != {'ready': True} or got[1]['id'] != 1 or not (got[1]['scores'][1] > got[1]['scores'][0]):
        raise ValueError(f'Unexpected worker reply: {got[:2]}')
    if got[2] is not None or got[3] != {'id': 2, 'scores': got[1]['scores']}:
        raise ValueError(f'Unexpected worker recovery/cache reply: {got[2:]}')

    # Cold vs warm cache timing check
    proc = subprocess.Popen([str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    assert proc.stdin and proc.stdout
    assert json.loads(proc.stdout.readline().decode('utf-8')) == {'ready': True}

    t0 = time.perf_counter()
    proc.stdin.write((json.dumps({'id': 1, 'q': queries[0], 'docs': docs}, ensure_ascii=False) + '\n').encode('utf-8'))
    proc.stdin.flush()
    r1 = json.loads(proc.stdout.readline().decode('utf-8'))
    cold_ms = (time.perf_counter() - t0) * 1000
    assert r1['id'] == 1 and len(r1['scores']) == 30

    warm_ms = []
    for idx, q in enumerate(queries, 2):
        ts = time.perf_counter()
        proc.stdin.write((json.dumps({'id': idx, 'q': q, 'docs': docs}, ensure_ascii=False) + '\n').encode('utf-8'))
        proc.stdin.flush()
        resp = json.loads(proc.stdout.readline().decode('utf-8'))
        assert resp['id'] == idx and len(resp['scores']) == 30
        if idx == 2:
            assert resp['scores'] == r1['scores'], 'Cache parity mismatch'
        warm_ms.append((time.perf_counter() - ts) * 1000)

    proc.stdin.close()
    proc.wait(timeout=10)
    warm_ms.sort()
    print(f'Worker verified: cold_30docs={cold_ms:.1f}ms, warm_med={warm_ms[len(warm_ms)//2]:.2f}ms')


def write_ort_model(inputs: Path, dest: Path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_EXTENDED
    options.optimized_model_filepath = str(dest)
    ort.InferenceSession(str(inputs / 'model_quantized.onnx'), options, providers=['CPUExecutionProvider'])


def build_linux(inputs: Path, stage: Path, work: Path, tok: Tokenizer):
    runtime = Path(ort.__file__).parent
    shutil.copyfile(runtime / 'capi' / f'libonnxruntime.so.{VERSION}', stage / 'libonnxruntime.so.1')
    shutil.copyfile(runtime / 'LICENSE', stage / 'LICENSE.onnxruntime')
    shutil.copyfile(runtime / 'ThirdPartyNotices.txt', stage / 'ThirdPartyNotices.txt')
    for name in ('LICENSE.bge', 'LICENSE.json'):
        shutil.copyfile(inputs / name, stage / name)

    vocab = [tok.id_to_token(i) for i in range(tok.get_vocab_size())]
    (stage / 'vocab.txt').write_text('\n'.join(vocab) + '\n', encoding='utf-8')
    write_ort_model(inputs, stage / 'embedding.ort')

    exe = stage / 'threadtail-rank'
    subprocess.run(
        [
            'g++', '-std=c++17', '-O3', '-s', '-Wall', '-Wextra',
            '-I', str(inputs), '-I', str(work),
            str(NATIVE / 'engine.cpp'),
            '-L', str(stage), '-l:libonnxruntime.so.1',
            '-Wl,-rpath,$ORIGIN', '-pthread',
            '-o', str(exe),
        ],
        check=True,
    )
    check_tokens(tok, exe)
    check_worker(exe)


def build_macos(inputs: Path, stage: Path, work: Path, tok: Tokenizer):
    app = stage / MAC_BUNDLE
    contents = app / 'Contents'
    macos = contents / 'MacOS'
    resources = contents / 'Resources'
    macos.mkdir(parents=True)
    resources.mkdir(parents=True)

    plist = {
        'CFBundleDevelopmentRegion': 'en',
        'CFBundleExecutable': 'threadtail-rank',
        'CFBundleIdentifier': 'io.github.hsjgsjs.threadtail.rank',
        'CFBundleInfoDictionaryVersion': '6.0',
        'CFBundleName': 'ThreadTailRank',
        'CFBundlePackageType': 'APPL',
        'CFBundleShortVersionString': '2.0.0',
        'CFBundleVersion': '2.0.0',
        'LSBackgroundOnly': True,
        'LSUIElement': True,
    }
    with (contents / 'Info.plist').open('wb') as f:
        plistlib.dump(plist, f)

    runtime = Path(ort.__file__).parent
    capi = runtime / 'capi'
    dylib_src = capi / f'libonnxruntime.{VERSION}.dylib'
    if not dylib_src.is_file():
        candidates = sorted(capi.glob('libonnxruntime*.dylib'))
        if not candidates:
            raise FileNotFoundError(f'No libonnxruntime dylib found in {capi}')
        dylib_src = candidates[0]
    dylib_name = dylib_src.name
    dylib_dst = macos / dylib_name
    shutil.copyfile(dylib_src, dylib_dst)
    os.chmod(dylib_dst, 0o755)
    subprocess.run(['install_name_tool', '-id', f'@rpath/{dylib_name}', str(dylib_dst)], check=True)

    shutil.copyfile(runtime / 'LICENSE', resources / 'LICENSE.onnxruntime')
    shutil.copyfile(runtime / 'ThirdPartyNotices.txt', resources / 'ThirdPartyNotices.txt')
    for name in ('LICENSE.bge', 'LICENSE.json'):
        shutil.copyfile(inputs / name, resources / name)

    vocab = [tok.id_to_token(i) for i in range(tok.get_vocab_size())]
    (macos / 'vocab.txt').write_text('\n'.join(vocab) + '\n', encoding='utf-8')
    write_ort_model(inputs, macos / 'embedding.ort')

    exe = macos / 'threadtail-rank'
    subprocess.run(
        [
            'clang++', '-std=c++17', '-O3', '-Wall', '-Wextra',
            '-I', str(inputs), '-I', str(work),
            str(NATIVE / 'engine.cpp'),
            str(dylib_dst),
            '-Wl,-rpath,@executable_path',
            '-o', str(exe),
        ],
        check=True,
    )
    subprocess.run(['strip', '-x', str(exe)], check=True)
    # Ensure binary loads the bundled dylib via @rpath, never an absolute build path
    otool = subprocess.check_output(['otool', '-L', str(exe)], text=True)
    for line in otool.splitlines()[1:]:
        dep = line.strip().split(' ')[0]
        if 'onnxruntime' in dep and not dep.startswith('@rpath/'):
            subprocess.run(['install_name_tool', '-change', dep, f'@rpath/{dylib_name}', str(exe)], check=True)

    subprocess.run(['codesign', '--force', '--deep', '--sign', '-', str(app)], check=True)
    check_tokens(tok, exe)
    check_worker(exe)


def build_windows(inputs: Path, stage: Path, work: Path, tok: Tokenizer):
    runtime = Path(ort.__file__).parent
    dll_src = inputs / 'onnxruntime.dll'
    lib_src = inputs / 'onnxruntime.lib'
    if not dll_src.is_file() or not lib_src.is_file():
        raise FileNotFoundError('Windows build requires onnxruntime.dll and onnxruntime.lib in inputs dir')
    shutil.copyfile(dll_src, stage / 'onnxruntime.dll')
    shutil.copyfile(runtime / 'LICENSE', stage / 'LICENSE.onnxruntime')
    shutil.copyfile(runtime / 'ThirdPartyNotices.txt', stage / 'ThirdPartyNotices.txt')
    for name in ('LICENSE.bge', 'LICENSE.json'):
        shutil.copyfile(inputs / name, stage / name)

    vocab = [tok.id_to_token(i) for i in range(tok.get_vocab_size())]
    (stage / 'vocab.txt').write_text('\n'.join(vocab) + '\n', encoding='utf-8')
    write_ort_model(inputs, stage / 'embedding.ort')

    exe = stage / 'threadtail-rank.exe'
    obj = work / 'engine.obj'
    subprocess.run(
        [
            'cl', '/nologo', '/std:c++17', '/O2', '/EHsc', '/utf-8', '/W3',
            f'/I{inputs}', f'/I{work}',
            f'/Fo{obj}',
            str(NATIVE / 'engine.cpp'),
            f'/Fe{exe}',
            '/link', str(lib_src),
        ],
        check=True,
    )
    check_tokens(tok, exe)
    check_worker(exe)


def pack_tar_gz(stage: Path, output: Path):
    with tarfile.open(output, 'x:gz', format=tarfile.USTAR_FORMAT) as archive:
        for file in sorted(stage.rglob('*')):
            if not file.is_file():
                continue
            rel = file.relative_to(stage).as_posix()
            info = archive.gettarinfo(str(file), arcname=rel)
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ''
            is_exec = file.name == 'threadtail-rank' or file.suffix == '.dylib' or file.name.startswith('libonnxruntime')
            info.mode = 0o755 if is_exec else 0o644
            with file.open('rb') as stream:
                archive.addfile(info, stream)


def pack_zip(stage: Path, output: Path):
    with ZipFile(output, 'x') as archive:
        for file in sorted(stage.rglob('*')):
            if not file.is_file():
                continue
            rel = file.relative_to(stage).as_posix()
            entry = ZipInfo(rel, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if file.suffix == '.exe' else 0o100644) << 16
            archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)


def main():
    if len(sys.argv) != 3:
        sys.exit('Usage: python dev/build-engine.py <input dir> <new output.tar.gz|.zip>')
    if ort.__version__ != VERSION:
        sys.exit(f'Expected onnxruntime {VERSION}, got {ort.__version__}')
    machine = platform.machine().lower()
    if sys.platform == 'linux' and machine not in ('aarch64', 'arm64', 'x86_64', 'amd64'):
        sys.exit(f'Unsupported Linux arch: {machine}')
    if sys.platform == 'darwin' and machine not in ('arm64', 'x86_64'):
        sys.exit(f'Unsupported macOS arch: {machine}')
    if sys.platform == 'win32' and machine not in ('amd64', 'x86_64'):
        sys.exit(f'Unsupported Windows arch: {machine}')

    inputs = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2]).resolve()
    verify_inputs(inputs)

    tok = Tokenizer.from_file(str(inputs / 'tokenizer.json'))
    tok.enable_truncation(max_length=256)

    with TemporaryDirectory() as temp:
        base = Path(temp)
        work = base / 'work'
        stage = base / 'stage'
        work.mkdir()
        stage.mkdir()
        boundaries(tok, work / 'boundaries.h')

        if sys.platform == 'linux':
            build_linux(inputs, stage, work, tok)
            pack_tar_gz(stage, output)
        elif sys.platform == 'darwin':
            build_macos(inputs, stage, work, tok)
            pack_tar_gz(stage, output)
        elif sys.platform == 'win32':
            build_windows(inputs, stage, work, tok)
            pack_zip(stage, output)
        else:
            sys.exit(f'Unsupported platform: {sys.platform}')

    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    size = output.stat().st_size
    print(json.dumps({'file': output.name, 'sha256': digest, 'size': size}))


if __name__ == '__main__':
    main()
