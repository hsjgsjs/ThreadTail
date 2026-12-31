// Guards for the release workflow. Two packages leave this repository and must never be mixed up:
//   native   threadtail-<native/VERSION>-native.zip, with the permission `native` and four linked engines
//            of their own version, which native/engine.json holds. See dev/engine.mjs.
//   classic  threadtail-<plugin/plugin.json>.zip, the plain plugin/ folder without that permission
//
//   node dev/release.mjs tag                                  check TAG_INPUT or the pushed tag, print tag, versions and engine mode
//   node dev/release.mjs verify native|classic <folder|zip> [assets folder]
//   node dev/release.mjs publish <file>...                    fill the draft release of this very commit
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkFiles, checkPrograms, engineMode, lockedEngine } from './engine.mjs'
import { older } from './versions.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const read = name => readFileSync(path.join(ROOT, name), 'utf8')
export const NATIVE_VERSION = read('native/VERSION').trim()
export const CLASSIC_VERSION = JSON.parse(read('plugin/plugin.json')).version

/** The last version from before the packages were split. Its contents are settled. */
const LAST_SINGLE = '1.9.5'

/** Kettu updates by number alone, across both packages. So the classic one stays below the native one. */
export function checkVersions(classic = CLASSIC_VERSION, native = NATIVE_VERSION) {
  assert.ok(older(LAST_SINGLE, classic), `${LAST_SINGLE} and everything before it was released with other contents`)
  assert.ok(older(classic, native), `The classic version ${classic} must be lower than the native version ${native}`)
}

/** The tag comes from a person. It is only used once it has exactly the expected form and version.
 * @param {Record<string, string | undefined>} env */
export function releaseTag(env, version = NATIVE_VERSION) {
  const tag = (env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME : env.TAG_INPUT) ?? ''
  assert.match(tag, /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/, `The release tag must look like v${version}`)
  assert.equal(tag, 'v' + version, `The tag must match native/VERSION (${version})`)
  return { tag, version }
}

/** @param {'native' | 'classic'} kind @param {string} folder @param {string} [assets]
 * @param {import('./engine.mjs').Engine} [engine] */
export function verifyPackage(kind, folder, assets, engine = lockedEngine()) {
  const file = name => readFileSync(path.join(folder, name), 'utf8')
  const manifest = JSON.parse(file('plugin.json'))
  const config = manifest.extensions['sh.kettu']
  const script = file('sh.kettu/main.js')
  assert.equal(manifest.name, 'threadtail')
  checkVersions()
  if (kind === 'classic') {
    assert.equal(manifest.version, CLASSIC_VERSION, 'Not the current classic version')
    assert.ok(!config.native && !config.permissions.includes('native'), 'The classic package must not ask for native')
    assert.ok(!script.includes('native.start'), 'The classic package must not contain the engine script')
    assert.ok(!config.settings.some(s => s.key === 'localModel'))
    return manifest.version
  }
  assert.equal(kind, 'native')
  assert.equal(manifest.version, NATIVE_VERSION, 'Not the native version. This may be the classic plugin/ folder.')
  assert.ok(config.permissions.includes('native') && config.native?.programs, 'The native package must name its engines')
  assert.equal(config.native.source, manifest.repository)
  assert.ok(script.includes("'native.start'") && config.settings.some(s => s.key === 'localModel'), 'The engine script is missing')
  const { programs } = config.native
  checkPrograms(programs, engine.version, manifest.repository)
  // Another hash for the same engine would make everyone download it again.
  if (engine.programs) assert.deepEqual(programs, engine.programs, 'The engines differ from native/engine.json')
  else assert.equal(engine.version, NATIVE_VERSION, 'A new engine has the version of its package')
  if (assets) checkFiles(programs, assets)
  return manifest.version
}

/**
 * Fills the draft release of `tag` with files built from `sha`. A tag or a draft that belongs to another
 * commit stops it, as does a published release. `gh release create` alone would tag the default branch.
 *
 * A draft of the same commit may be filled again, for example after an interrupted upload. Files of the same
 * name are then replaced, all of them together, so that the hashes in the package fit its engines. A file
 * that this build does not have comes from a build with other contents. Nothing is written in that case,
 * since only a person can tell whether it may go.
 * @param {{ repo: string, tag: string, sha: string, files: string[], gh: (args: string[]) => string }} o
 */
export function publishDraft({ repo, tag, sha, files, gh }) {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/)
  assert.match(sha, /^[0-9a-f]{40}$/, 'Expected the full commit SHA of this build')
  const names = files.map(f => path.basename(f)).sort()
  assert.ok(files.length, 'No files to publish')
  assert.equal(new Set(names).size, names.length, 'Two files of this build have the same name')
  // A failed request throws here. It must not pass for "there is none yet".
  const api = (/** @type {string} */ route) => JSON.parse(gh(['api', `repos/${repo}/${route}`]))
  const taggedCommit = () => {
    const ref = api('git/matching-refs/tags/' + tag).find(r => r.ref === 'refs/tags/' + tag)
    let object = ref?.object ?? null
    while (object?.type === 'tag') object = api('git/tags/' + object.sha).object
    assert.ok(!object || object.type === 'commit', `Tag ${tag} does not point to a commit`)
    return object?.sha ?? null
  }
  const release = () => {
    const found = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`])).flat().filter(r => r.tag_name === tag)
    assert.ok(found.length < 2, `Several releases use the tag ${tag}. Delete the extra drafts first.`)
    return found[0] ?? null
  }
  const check = () => {
    const commit = taggedCommit(), current = release()
    assert.ok(!commit || commit === sha, `Tag ${tag} points to ${commit}, but this build is from ${sha}`)
    if (current) {
      assert.ok(current.draft, `Release ${tag} is already published. Its files stay as they are.`)
      // Without a tag, publishing the draft creates one at its target. A branch name would move on.
      assert.ok(commit || current.target_commitish === sha,
        `The draft of ${tag} targets ${current.target_commitish}, but this build is from ${sha}. Delete that draft and run again.`)
      const foreign = current.assets.map(a => a.name).filter(name => !names.includes(name))
      assert.deepEqual(foreign, [], `The draft of ${tag} holds files that this build does not have: ${foreign.join(', ')}. ` +
        'Remove them or delete the draft, then run again.')
    }
    return { commit, current }
  }

  const { commit, current } = check()
  if (!current) {
    gh(['release', 'create', tag, '--repo', repo, '--draft', '--title', 'ThreadTail ' + tag.slice(1), '--target', sha,
      ...(commit ? ['--verify-tag'] : []), '--notes', notes()])
  }
  gh(['release', 'upload', tag, '--repo', repo, '--clobber', ...files])
  // Look again: a tag, a file or another draft may have been added meanwhile, or an upload be missing.
  const after = check().current
  assert.ok(after, `The draft of ${tag} is gone`)
  assert.deepEqual(after.assets.map(a => a.name).sort(), names, `The draft of ${tag} is incomplete. Run again.`)
}

/** @param {import('./engine.mjs').Engine} engine */
const engineNotes = ({ version, programs }) => programs && version !== NATIVE_VERSION
  ? { zh: `原生增强版沿用 v${version} 的引擎。已安装的引擎文件完整时，升级无需重新下载。首次安装时由 Kettu 自动下载。`,
    en: `This release reuses the engine from v${version}. Kettu downloads it on first install and skips the download on updates if the installed copy is intact.` }
  : { zh: 'Kettu 会自动下载对应的引擎，无需手动安装 `threadtail-rank-*`。',
    en: 'Kettu downloads the appropriate engine automatically. You can skip the `threadtail-rank-*` files.' }

export const notes = (engine = lockedEngine()) => `### 减少无关提示，按需开启追问详情

- 两个版本都会区分独立计算、模拟示例和需要旧约定的任务，并核对编号、版本和相似标题。比较多个对象时请分别写出名称。
- 中文短问题减少了分词开销，也修复了笔记包含大量不同汉字时的插件退出错误。
- 原生版可单独开启「增强模式下的追问详情」。默认关闭。开启后，中文追问在本地匹配通过时可向当前模型发送最多两条旧会话的标题、ID 和摘要。需要同时开启本地增强、中途召回、生成摘要和使用已有摘要，并关闭严格字面匹配。

**两个安装包只选一个。** 从上一版升级时，只要不从经典版切换到原生增强版，就无需新增权限。

- **threadtail-${NATIVE_VERSION}-native.zip** 原生增强版，需授予 \`native\` 权限。本机语义模型默认关闭，支持 Linux x64/arm64、Apple 芯片的 Mac（macOS 14+）和 Windows x64。
- **threadtail-${CLASSIC_VERSION}.zip** 经典版，包含语境识别和来源筛选改进，无需原生程序权限。

${engineNotes(engine).zh}macOS 引擎默认未经 Apple 公证，首次启动时可能被系统拦截。

---

### Fewer unrelated hints and optional summaries on follow-ups

- Both editions distinguish self-contained requests from tasks that rely on earlier decisions. They check identifiers, product versions and similar titles. Name both subjects when comparing records.
- Short Chinese queries use less work per note. Fixed a shutdown error in projects with many distinct Chinese characters.
- Detailed follow-ups are off by default in the native edition. If enabled, Chinese follow-ups can send up to two matching titles, IDs and summaries to the current model after local verification. This requires local enhancement, follow-ups and both summary settings, with strict matching off.

**Install only one package.** Updating within the same edition requires no new permissions.

- **threadtail-${NATIVE_VERSION}-native.zip** requires the \`native\` permission. The optional on-device model is off by default. It supports Linux x64/arm64, Apple Silicon Macs with macOS 14 or later, and Windows x64.
- **threadtail-${CLASSIC_VERSION}.zip** includes the context and source filtering improvements without the \`native\` permission.

${engineNotes(engine).en} The macOS engine is not notarized by default, so macOS may block it on first launch.
`

function main([command, ...args]) {
  if (command === 'tag') {
    checkVersions()
    const { tag, version } = releaseTag(process.env), engine = engineMode()
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nversion=${version}\nclassic=${CLASSIC_VERSION}\nengine=${engine}\n`)
    console.log(tag)
  } else if (command === 'verify' && ['native', 'classic'].includes(args[0]) && args[1]) {
    let folder = path.resolve(args[1]), unpacked = null
    if (statSync(folder).isFile()) {
      unpacked = mkdtempSync(path.join(tmpdir(), 'threadtail-verify-'))
      execFileSync('unzip', ['-q', folder, '-d', unpacked])
      folder = unpacked
    }
    try {
      const version = verifyPackage(/** @type {'native' | 'classic'} */ (args[0]), folder, args[2])
      console.log(`${args[0]} package ${version}: ${readdirSync(folder).length} entries, manifest and script agree`)
    } finally {
      if (unpacked) rmSync(unpacked, { recursive: true, force: true })
    }
  } else if (command === 'publish' && args.length) {
    const { tag } = releaseTag(process.env)
    publishDraft({ repo: process.env.GITHUB_REPOSITORY ?? '', tag, sha: process.env.GITHUB_SHA ?? '', files: args,
      gh: list => execFileSync('gh', list, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] }) })
    console.log(`Draft ${tag} holds the files built from ${process.env.GITHUB_SHA}`)
  } else throw Error('Usage: node dev/release.mjs tag | verify native|classic <folder|zip> [assets] | publish <file>...')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
