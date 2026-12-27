"""Build the Kettu install ZIP from an explicit set of regular files. Python 3.10+."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / 'plugin'
FILES = (
    'plugin.json', 'README.md', 'README.zh-CN.md', '.kettu/listing.json',
    'assets/icon.png', 'THIRD_PARTY_NOTICES.txt', 'sh.kettu/main.js',
)


def payload():
    paths = list(PLUGIN.rglob('*'))
    if PLUGIN.is_symlink() or any(p.is_symlink() for p in paths):
        raise ValueError('The plugin must not contain symlinks')
    actual = {p.relative_to(PLUGIN).as_posix() for p in paths if p.is_file()}
    if actual != set(FILES):
        raise ValueError(f'Check files added to or missing from plugin/: {sorted(actual ^ set(FILES))}')
    files = {name: (PLUGIN / name).read_bytes() for name in FILES}
    manifest = json.loads(files['plugin.json'])
    listing = json.loads(files['.kettu/listing.json'])
    if manifest.get('name') != 'threadtail':
        raise ValueError('Changing the package name breaks ZIP upgrades. Expected threadtail.')
    version = manifest['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError('Expected a numeric major.minor.patch version')
    if manifest['extensions']['sh.kettu']['script'] != './sh.kettu/main.js':
        raise ValueError('Check the script path in plugin.json')
    if not {'en', 'zh-CN'}.issubset(listing['locales']):
        raise ValueError('Both listing languages are required')
    return version, files


def archive(files):
    buf = BytesIO()
    with ZipFile(buf, 'w') as package:
        for name, content in files.items():
            entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            package.writestr(entry, content, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(buf) as check:
        if check.namelist() != list(files) or any(check.read(k) != v for k, v in files.items()):
            raise ValueError('ZIP validation failed')
    return buf.getvalue()


def main():
    version, files = payload()
    data = archive(files)
    folder = ROOT / 'dist'
    if folder.is_symlink():
        raise ValueError('dist/ must be a local directory')
    folder.mkdir(exist_ok=True)
    filename = f'threadtail-{version}.zip'
    checksum = f'{sha256(data).hexdigest()}  {filename}\n'.encode()
    outputs = {folder / filename: data, folder / (filename + '.sha256'): checksum}
    for path, content in outputs.items():
        if path.is_symlink() or (path.exists() and path.read_bytes() != content):
            raise FileExistsError(f'Keep the existing {path.name}. Move it or increment the version first.')
    for path, content in outputs.items():
        if not path.exists():
            with path.open('xb') as f:
                f.write(content)
    print(checksum.decode().strip())


if __name__ == '__main__':
    main()
