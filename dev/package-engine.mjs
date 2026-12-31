// Assemble a native-enabled ThreadTail plugin folder for local testing (--local) or
// multi-platform Kettu Marketplace release (--release <programs.json>).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkPrograms, lockedEngine } from './engine.mjs'
import { CLASSIC_VERSION, NATIVE_VERSION, checkVersions } from './release.mjs'

const root = resolve(import.meta.dirname, '..')
const read = (name) => readFileSync(join(root, name), 'utf8')

const setting = {
  key: 'localModel',
  type: 'select',
  default: 'ask',
  showWhen: { key: 'semantic', is: true },
  title: { en: 'Local recall mode', 'zh-CN': '本地召回模式' },
  description: {
    en: 'Switch between the optional 23 MB on-device Chinese semantic model (~50 MB while active, note vectors saved locally until disabled or removed) and classic pure-JS mode (0 extra RAM). Off until chosen on the home page.',
    'zh-CN':
      '在可选的 23 MB 本地中文语义模型（运行约 50 MB，笔记向量存于本机，关闭增强或删除笔记时清除）与原版极简模式（0 额外内存）间切换。未选择前默认关闭。',
  },
  options: [
    { value: 'ask', title: { en: 'Choose on home page (off until chosen)', 'zh-CN': '跟随插件首页选择（默认关闭，0 内存）' } },
    { value: 'on', title: { en: 'Local semantic enhancement (~50 MB RAM)', 'zh-CN': '本地语义增强（约 50 MB 内存）' } },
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
 * Its version comes from native/VERSION. The one in plugin/plugin.json belongs to the classic package.
 */
export function localPlugin({
  platform = process.platform,
  arch = process.arch,
  archive = platform === 'win32' ? 'threadtail-rank.zip' : 'threadtail-rank.tar.gz',
  programs = null,
  trialTitle = false,
  version = NATIVE_VERSION,
} = {}) {
  const manifest = JSON.parse(read('plugin/plugin.json'))
  checkVersions(manifest.version, version)
  manifest.version = version
  const config = manifest.extensions['sh.kettu']
  const index = config.settings.findIndex((s) => s.key === 'semantic')
  if (index < 0 || config.native || config.settings.some((s) => s.key === setting.key)) {
    throw Error('Review the native build against plugin/plugin.json')
  }
  config.settings.splice(index + 1, 0, setting)
  const follow = config.settings.findIndex(s => s.key === 'followUp')
  if (follow < 0) throw Error('Missing follow-up preference')
  config.settings[follow].description = {
    en: 'Automatic follow-ups normally send one new title and ID. Turn off for first-message suggestions only. [recall] still works.',
    'zh-CN': '中途自动召回默认只附一条新标题和 ID。关闭后仍可用 [回忆] 主动查找。',
  }
  config.settings.splice(follow + 1, 0, {
    key: 'followUpDetails', type: 'boolean', default: false,
    showWhen: { key: 'followUp', is: true },
    title: { en: 'Detailed follow-ups in enhanced mode', 'zh-CN': '增强模式下的追问详情' },
    description: {
      en: 'Allow up to two matching chats with summaries to be sent to the current model on later messages. Requires local enhancement and both summary settings, with “Only when words match” off. Respects the hint limit.',
      'zh-CN': '允许在高置信追问时把最多两条旧会话的标题、ID 和摘要发给当前模型。需开启本地增强、生成摘要和使用已有摘要，受「最多附上」限制。启用「只在字面相关时附上」后不生效。',
    },
  })
  config.settings.find(s => s.key === 'maxAttach').description = {
    en: 'Limit for first messages and [recall]. Follow-ups allow one chat by default, up to two with detailed follow-ups.',
    'zh-CN': '首句或 [回忆] 的上限。追问默认只附一条，开启追问详情后不超过两条。',
  }
  config.settings.find(s => s.key === 'attachSummary').description = {
    en: 'Match and send summaries on first messages, [recall], and optionally on detailed follow-ups.',
    'zh-CN': '允许用摘要匹配，并在首句、[回忆] 或已开启的追问详情中附给当前模型。',
  }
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
  config.description.en =
    'Lets your agent reference relevant recent chats in the same project. Chinese-only semantics with an optional 23 MB on-device model (off by default; requests native permission).'
  config.description['zh-CN'] =
    '让 AI 在合适时参考同项目的近期对话。仅支持中文语义，内置可选 23 MB 本地模型（默认关闭，安装需原生程序权限）；摘要发给轻量模型，命中线索发给当前模型。'
  manifest.description = config.description.en
  const source = [read('plugin/sh.kettu/main.js'), read('native/vector-cache.js'), read('native/ranking.js')].join('\n')
  return { manifest, source }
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
  for (const [rel, rules] of [
    [
      'README.md',
      [
        [
          '- **Opt-in per project:**',
          '- **Opt-in per project & two modes:** Nothing is selected on install; disable **Write summaries** for titles only. Includes an optional 23 MB on-device Chinese semantic model (~50 MB RAM, off by default, switchable anytime on the home page) for stronger Chinese paraphrase and title-only recall. Detailed follow-ups are off by default. Enabling them can send up to two matched chats with summaries to the current model. English and technical terms match literally.',
        ],
        [
          '- **Permissions:**',
          `- **Permissions & platforms:** Requests native execution permission for the optional on-device engine (Linux x64/arm64, Apple Silicon macOS 14+, Windows x64; Intel Mac uses classic mode). Off until enabled; computes and saves note vectors locally, without network requests. Idle workers exit after 30 seconds to 5 minutes. Disabling enhancement clears the vector cache. On macOS, first launch may require allowing the app once in System Settings › Privacy & Security. Prefer not to grant it? Declining keeps your current version without its fixes; install the classic \`threadtail-${CLASSIC_VERSION}.zip\` from GitHub Releases instead. Local notes are stored in plain text.`,
        ],
      ],
    ],
    [
      'README.zh-CN.md',
      [
        [
          '- **本机匹配，按项目开启**',
          '- **双模式本机匹配，按项目开启**：默认不勾选任何项目；支持关闭「生成摘要」仅用标题匹配。内置可选 23 MB 本地中文语义模型（默认关闭、0 内存，首页随时一键切换，开启约占 50 MB 内存），可提升中文口语换说法与纯标题召回（如旧会话《登录接口限流》，直接问「接口老是被人刷怎么办」也能命中）。追问详情默认关闭，开启后可把最多两条匹配来源及摘要发给当前模型。英文与技术词仍按字面匹配。',
        ],
        [
          '- **权限边界**',
          `- **权限与平台**：原生增强包安装时需授予原生程序权限，仅在手动开启增强模式时启动，笔记向量在本机后台计算并保存，不联网。进程空闲 30 秒到 5 分钟后退出，关闭增强时清除向量缓存。支持 Linux (x64/arm64)、Apple Silicon macOS 14+ 与 Windows (x64)，Intel Mac 自动用原版模式；macOS 首次启用若遇系统拦截，在「系统设置 › 隐私与安全性」放行一次后重试即可。不想授予该权限时，拒绝更新会停在旧版、得不到修复，可从 GitHub Releases 改装经典版 \`threadtail-${CLASSIC_VERSION}.zip\`。本机笔记明文存放，随时可清除。`,
        ],
      ],
    ],
  ]) {
    const lines = read('plugin/' + rel).split('\n')
    for (const [prefix, replacement] of rules) {
      const i = lines.findIndex((line) => line.startsWith(prefix))
      if (i < 0) throw Error('Review notice line in ' + rel + ': ' + prefix)
      lines[i] = replacement
    }
    put(rel, lines.join('\n'))
  }
  console.log('Packaged native plugin folder:', resolved)
}

function main() {
  const args = process.argv.slice(2)
  const force = args.includes('--force')
  const trialTitle = args.includes('--trial-title')
  const vIdx = args.indexOf('--version')
  const version = vIdx >= 0 ? args[vIdx + 1] : NATIVE_VERSION
  const clean = args.filter((a, i) => a !== '--force' && a !== '--trial-title' && (vIdx < 0 || (i !== vIdx && i !== vIdx + 1)))

  if (clean[0] === '--release' && clean.length === 3) {
    const programs = JSON.parse(readFileSync(clean[1], 'utf8'))
    // The engine may come from an older release than the package. See dev/engine.mjs.
    checkPrograms(programs, lockedEngine().version)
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
        '  node dev/package-engine.mjs --release <programs.json> <folder> [--force] [--version <version>]',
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
