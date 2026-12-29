// Assemble a native-enabled ThreadTail plugin folder for local testing (--local) or
// multi-platform Kettu Marketplace release (--release <programs.json>).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const read = (name) => readFileSync(join(root, name), 'utf8')

const setting = {
  key: 'localModel',
  type: 'select',
  default: 'ask',
  showWhen: { key: 'semantic', is: true },
  title: { en: 'Local recall mode', 'zh-CN': '本地召回模式' },
  description: {
    en: 'Choose between the 23 MB on-device Chinese semantic model (~51 MiB RAM while active, freed after 5 min idle) and classic pure-JS matching (0 extra RAM). Default guides you once on the home page and stays off (0 RAM) until chosen.',
    'zh-CN':
      '在 23MB 本地中文语义模型（开启约占 51 MiB 内存，空闲 5 分钟自动释放）与原版纯 JS 匹配（0 额外内存）之间切换。默认在插件首页引导选择一次（未选前保持关闭、0 内存）。',
  },
  options: [
    { value: 'ask', title: { en: 'Choose on home page (off until chosen)', 'zh-CN': '跟随插件首页选择（默认关闭，0 内存）' } },
    { value: 'on', title: { en: 'Local semantic enhancement (~51 MiB RAM)', 'zh-CN': '本地语义增强（约 51 MiB 内存）' } },
    { value: 'off', title: { en: 'Classic lightweight mode (0 extra RAM)', 'zh-CN': '原版极简模式（0 额外内存）' } },
  ],
}

/** @param {'linux'|'darwin'|'win32'} platform */
export function runTargetFor(platform) {
  if (platform === 'darwin') return 'ThreadTailRank.app'
  if (platform === 'win32') return 'threadtail-rank.exe'
  return 'threadtail-rank'
}

/**
 * Build the combined manifest + QuickJS script for a native-enabled plugin.
 * Pass `programs` for multi-platform release builds, or omit to build a local folder manifest for (platform, arch).
 */
export function localPlugin({
  platform = process.platform,
  arch = process.arch,
  archive = platform === 'win32' ? 'threadtail-rank.zip' : 'threadtail-rank.tar.gz',
  programs = null,
  trialTitle = false,
  version = null,
} = {}) {
  const manifest = JSON.parse(read('plugin/plugin.json'))
  if (version) manifest.version = version
  const config = manifest.extensions['sh.kettu']
  const index = config.settings.findIndex((s) => s.key === 'semantic')
  if (index < 0 || config.native || config.settings.some((s) => s.key === setting.key)) {
    throw Error('Review the native build against plugin/plugin.json')
  }
  config.settings.splice(index + 1, 0, setting)
  config.permissions.push('native')
  if (!config.events.includes('session.created')) config.events.push('session.created')
  config.native = {
    source: manifest.repository,
    start: 'demand',
    headless: true,
    programs: programs ?? [
      {
        platform,
        arch,
        path: './' + archive,
        run: runTargetFor(/** @type {'linux'|'darwin'|'win32'} */ (platform)),
      },
    ],
  }
  if (trialTitle) {
    manifest.displayName = 'ThreadTail (v2 local)'
    config.title = { en: 'ThreadTail (v2 local)', 'zh-CN': '拾话狐 ThreadTail（v2 试用）' }
  }
  config.description.en += ' Includes an optional local 23 MB semantic engine with native execution permission.'
  config.description['zh-CN'] += ' 内置可选 23MB 本地语义引擎，安装需授予原生程序权限。'
  manifest.description = config.description.en
  const source = read('plugin/sh.kettu/main.js') + '\n' + read('native/ranking.js')
  return { manifest, source }
}

function validateReleasePrograms(programs, repository) {
  if (!Array.isArray(programs) || programs.length === 0) throw Error('programs.json must be a non-empty array')
  const prefix = `${repository}/releases/download/`
  const seen = new Set()
  for (const p of programs) {
    if (!['linux', 'darwin', 'win32'].includes(p.platform)) throw Error(`Invalid platform: ${p.platform}`)
    if (!['arm64', 'x64', 'universal'].includes(p.arch)) throw Error(`Invalid arch: ${p.arch}`)
    if (typeof p.url !== 'string' || !p.url.startsWith(prefix)) throw Error(`URL must start with ${prefix}: ${p.url}`)
    if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) throw Error(`Invalid sha256: ${p.sha256}`)
    if (!Number.isInteger(p.size) || p.size < 1) throw Error(`Invalid size: ${p.size}`)
    if (typeof p.run !== 'string' || !p.run) throw Error(`Missing run target for ${p.platform}/${p.arch}`)
    if (p.platform === 'darwin' && !/\.app$/i.test(p.run)) throw Error(`macOS run must end with .app: ${p.run}`)
    const key = `${p.platform}/${p.arch}`
    if (seen.has(key)) throw Error(`Duplicate target: ${key}`)
    seen.add(key)
  }
}

function writeFolder(folder, { manifest, source, localArchive = null, force = false }) {
  const resolved = resolve(folder)
  const name = basename(resolved)
  if (['threadtail-local', 'threadtail-context-local', 'plugin'].includes(name)) {
    throw Error('Refusing to overwrite protected folder: ' + name)
  }
  if (existsSync(resolved)) {
    if (!force) throw Error('Target folder already exists: ' + resolved)
    rmSync(resolved, { recursive: true, force: true })
  }
  mkdirSync(dirname(resolved), { recursive: true })
  mkdirSync(resolved)
  const put = (rel, body) => writeFileSync(join(resolved, rel), body, { flag: 'wx' })
  for (const dir of ['.kettu', 'assets', 'sh.kettu']) mkdirSync(join(resolved, dir))
  for (const rel of ['.kettu/listing.json', 'assets/icon.png']) {
    copyFileSync(join(root, 'plugin', rel), join(resolved, rel))
  }
  if (localArchive) {
    copyFileSync(localArchive.src, join(resolved, localArchive.name))
  }
  put('sh.kettu/main.js', source)
  put('plugin.json', JSON.stringify(manifest, null, 2) + '\n')
  const notices = read('plugin/THIRD_PARTY_NOTICES.txt').replace(
    ' No model runtime or third-party\nexecutable code is bundled.',
    '',
  )
  put(
    'THIRD_PARTY_NOTICES.txt',
    notices.trimEnd() +
      `

This build includes an optional on-device CPU semantic worker with a bounded in-memory LRU note vector cache and a quantized INT8 model.
https://huggingface.co/Xenova/bge-small-zh-v1.5
https://huggingface.co/BAAI/bge-small-zh-v1.5
https://github.com/microsoft/onnxruntime/tree/v1.24.3
https://github.com/nlohmann/json/tree/v3.12.0
Each platform archive contains LICENSE.bge, LICENSE.json, LICENSE.onnxruntime and ThirdPartyNotices.txt.
`,
  )
  for (const [rel, prefix, replacement] of [
    [
      'README.md',
      '- Runs **only in selected projects**',
      '- The optional on-device semantic model is off by default (0 extra RAM) with a first-time chooser on the home page. This build requests native permission at installation. When enabled, it scores redacted Chinese first-turn queries against eligible note titles and permitted summaries/keywords in selected projects, keeping a bounded in-memory vector cache only while running. It writes no index to disk and makes no network requests.',
    ],
    [
      'README.zh-CN.md',
      '- 仅在手动勾选的项目内运行',
      '- 本地语义增强默认关闭（0 额外内存），首次打开插件首页会引导选择模式，随时可一键切回原版极简模式。安装时需授予原生程序权限，程序以你的系统用户身份运行。开启后仅在已勾选项目内用脱敏后的中文首句、候选标题及设置允许使用的摘要与关键词打分，并在进程内存中短暂缓存近期笔记向量。程序不联网、不落盘任何索引，关闭或空闲 5 分钟后自动释放。',
    ],
  ]) {
    const lines = read('plugin/' + rel).split('\n')
    const i = lines.findIndex((line) => line.startsWith(prefix))
    if (i < 0) throw Error('Review privacy notice in ' + rel)
    lines[i] = replacement
    put(rel, lines.join('\n'))
  }
  console.log('Packaged native plugin folder:', resolved)
}

function main() {
  const args = process.argv.slice(2)
  const force = args.includes('--force')
  const trialTitle = args.includes('--trial-title')
  const vIdx = args.indexOf('--version')
  const version = vIdx >= 0 ? args[vIdx + 1] : null
  const clean = args.filter((a, i) => a !== '--force' && a !== '--trial-title' && (vIdx < 0 || (i !== vIdx && i !== vIdx + 1)))

  if (clean[0] === '--release' && clean.length === 3) {
    const programs = JSON.parse(readFileSync(clean[1], 'utf8'))
    const baseManifest = JSON.parse(read('plugin/plugin.json'))
    validateReleasePrograms(programs, baseManifest.repository)
    const built = localPlugin({ programs, trialTitle, version })
    writeFolder(clean[2], { ...built, force })
    return
  }

  // Default / --local <archive> <folder>
  const pos = clean[0] === '--local' ? clean.slice(1) : clean
  if (pos.length !== 2) {
    throw Error(
      'Usage:\n' +
        '  node dev/package-engine.mjs --local <engine.tar.gz|.zip> <folder> [--force] [--trial-title]\n' +
        '  node dev/package-engine.mjs --release <programs.json> <folder> [--force] [--version 2.0.0]',
    )
  }
  const [input, folder] = pos
  const archiveName = basename(input)
  const built = localPlugin({ archive: archiveName, trialTitle, version })
  writeFolder(folder, { ...built, localArchive: { src: input, name: archiveName }, force })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
