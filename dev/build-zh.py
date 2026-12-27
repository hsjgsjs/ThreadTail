"""Rebuild the local Han character lookup table. Python 3.10+, standard library.
Supply the folder containing the two pinned files listed below. No network or model code.
"""
import hashlib
import json
import math
from pathlib import Path
import struct
import sys

SOURCE = 'https://huggingface.co/Jarbas/m2v-256-bge-large-zh-v1.5/tree/d6077ad77a6beec8b500f1112e9a68c21020fca0'
HASHES = {
    'model.safetensors': '219ee3b05001236fd533ac80d392b5fb1e24fbca1f3af513723b97ff89cc8bd8',
    'tokenizer.json': 'fb76c4de11718af89987af8263ebd7254cc1fc1da6db3b21e9dcb4cc5bf47dc9',
}
MARKER = '// BEGIN GENERATED HAN VECTORS'
END = '// END GENERATED HAN VECTORS'
TABLE_SHA256 = '727453e29fe5985e3bd228a0f8e07251b51e9580306d524df2cd9ebbf8d92fa0'


def data(name):
    raw = (Path(sys.argv[1]) / name).read_bytes()
    if hashlib.sha256(raw).hexdigest() != HASHES[name]:
        raise ValueError(f'Expected the pinned {name} from {SOURCE}')
    return raw


def normalize(v):
    length = math.hypot(*v)
    return [x / length for x in v]


def dot(x, y):
    return sum(a * b for a, b in zip(x, y))


def remove_axis(row, axis):
    factor = dot(row, axis)
    return [x - factor * y for x, y in zip(row, axis)]


def vectors():
    vocab = json.loads(data('tokenizer.json'))['model']['vocab']
    raw = data('model.safetensors')
    offset = 8 + int.from_bytes(raw[:8], 'little')
    if json.loads(raw[8:offset])['embeddings'] != {
        'dtype': 'F16', 'shape': [len(vocab), 256], 'data_offsets': [0, len(raw) - offset]
    }:
        raise ValueError('Unexpected tensor shape')
    rows = {c: normalize(struct.unpack_from('<256e', raw, offset + i * 512))
            for c, i in vocab.items() if len(c) == 1 and '\u3400' <= c <= '\u9fff'}
    # Use GB2312 first-level characters as a general reference, never the test or user corpus.
    common = [row for c, row in rows.items()
              if (code := c.encode('gb2312', 'ignore')) and 0xB0 <= code[0] <= 0xD7]
    mean = [sum(column) / len(common) for column in zip(*common)]
    # Deflate the strongest shared directions using power iteration on a fixed subsample.
    for _ in range(3):
        axis = mean
        for _ in range(5):
            scaled = [[x * weight for x in row] for row in common[::10]
                      for weight in [dot(row, axis)]]
            axis = normalize(list(map(sum, zip(*scaled))))
        common = [remove_axis(row, axis) for row in common]
        rows = {c: remove_axis(row, axis) for c, row in rows.items()}
        mean = remove_axis(mean, axis)
    return {c: normalize([x - y for x, y in zip(row, mean)]) for c, row in rows.items()}


def pack(row):
    # Two signed three-bit values per printable character. No executable input.
    q = [max(-3, min(3, round(v * 18))) + 3 for v in row]
    return ''.join(chr(35 + 8 * a + b) for a, b in zip(q[::2], q[1::2]))


def main():
    plugin = Path(__file__).resolve().parents[1] / 'plugin/sh.kettu/main.js'
    prefix, marker, previous = plugin.read_text(encoding='utf-8').partition(MARKER)
    if marker and not previous.rstrip().endswith(END):
        raise ValueError('Unexpected code following the table')
    if sys.argv[1:] == ['--check']:
        _, start, body = previous.partition('const HAN_TABLE = `')
        data, end, tail = body.partition('`\n' + END)
        if not start or not end or tail.strip():
            raise ValueError('Missing or malformed table')
        digest = hashlib.sha256(data.encode('utf-8')).hexdigest()
        if digest != TABLE_SHA256:
            raise ValueError(f'Unexpected table SHA-256: {digest}')
        print(f'{len(data.splitlines())} Han vectors, SHA-256 {digest}')
        return
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 dev/build-zh.py --check | <directory with ' + str(list(HASHES)) + '>')
    table = vectors()
    lines = [c + pack(row) for c, row in sorted(table.items())]
    assert len(lines) == 7322 and all(len(line) == 129 for line in lines)
    if hashlib.sha256('\n'.join(lines).encode('utf-8')).hexdigest() != TABLE_SHA256:
        raise ValueError('Rebuilt vectors differ from the pinned table, leaving the plugin unchanged')
    header = (MARKER + '\n// Static model data only. See THIRD_PARTY_NOTICES.txt and dev/build-zh.py.\n'
              'const HAN_TABLE = `')
    plugin.write_text(prefix.rstrip() + '\n\n' + header + '\n'.join(lines) + '`\n' + END + '\n')
    print(len(lines), 'Han character vectors')


if __name__ == '__main__':
    main()
