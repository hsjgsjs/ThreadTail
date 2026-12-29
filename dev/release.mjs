// Guards for the release workflow. Two packages leave this repository and must never be mixed up:
//   native   threadtail-<native/VERSION>-native.zip, with the permission `native` and four linked engines
//   classic  threadtail-<plugin/plugin.json>.zip, the plain plugin/ folder without that permission
//
//   node dev/release.mjs tag                                  check TAG_INPUT or the pushed tag, print tag and version
//   node dev/release.mjs verify native|classic <folder|zip> [assets folder]
//   node dev/release.mjs publish <file>...                    fill the draft release of this very commit
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')
const read = name => readFileSync(path.join(ROOT, name), 'utf8')
export const NATIVE_VERSION = read('native/VERSION').trim()
export const CLASSIC_VERSION = JSON.parse(read('plugin/plugin.json')).version
const ENGINES = ['darwin/arm64', 'linux/arm64', 'linux/x64', 'win32/x64']

/** The last version from before the packages were split. Its contents are settled. */
const LAST_SINGLE = '1.9.5'

const numbers = version => {
  assert.match(version, /^\d+\.\d+\.\d+$/, 'Expected a version as major.minor.patch')
  return version.split('.').map(Number)
}
export const older = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)]
  const i = x.findIndex((n, j) => n !== y[j])
  return i >= 0 && x[i] < y[i]
}

/** Kettu updates by number alone, across both packages. So the classic one stays below the native one. */
export function checkVersions(classic = CLASSIC_VERSION, native = NATIVE_VERSION) {
  assert.ok(older(LAST_SINGLE, classic), `${LAST_SINGLE} and everything before it was released with other contents`)
  assert.ok(older(classic, native), `The classic version ${classic} must be lower than the native version ${native}`)
}

/** The tag comes from a person. It is only used once it has exactly the expected form and version.
 * @param {Record<string, string | undefined>} env */
export function releaseTag(env, version = NATIVE_VERSION) {
  const tag = (env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME : env.TAG_INPUT) ?? ''
  assert.match(tag, /^v\d{1,4}\.\d{1,4}\.\d{1,4}$/, 'The release tag must look like v2.0.0')
  assert.equal(tag, 'v' + version, `The tag must match native/VERSION (${version})`)
  return { tag, version }
}

/** @param {'native' | 'classic'} kind @param {string} folder @param {string} [assets] */
export function verifyPackage(kind, folder, assets) {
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
  assert.deepEqual(programs.map(p => p.platform + '/' + p.arch).sort(), ENGINES)
  const base = `${manifest.repository}/releases/download/v${NATIVE_VERSION}/`
  for (const p of programs) {
    assert.ok(!('path' in p), 'A local engine cannot be published')
    assert.ok(p.url.startsWith(base) && !p.url.slice(base.length).includes('/'), 'Engine outside of release v' + NATIVE_VERSION + ': ' + p.url)
    assert.match(p.sha256, /^[0-9a-f]{64}$/)
    if (!assets) continue
    const target = path.join(assets, p.url.slice(base.length))
    assert.equal(statSync(target).size, p.size, target + ': size differs from the manifest')
    assert.equal(createHash('sha256').update(readFileSync(target)).digest('hex'), p.sha256, target + ': hash differs from the manifest')
  }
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

export const notes = () => `### 大幅提升召回效果与准确性 / Major Recall & Accuracy Upgrade

相比 1.9.5，本版全面升级了中文召回能力与防误报精度：

- **召回率大幅跃升**：内置可选 23 MB 本机中文语义模型（默认关闭、0 额外内存，打开插件首页可一键切换）。开启后，中文口语换说法召回率从 **44.9% 提升至 75.7%**；即使关闭摘要、纯靠标题匹配（零小模型费用），召回率也从 **15.0% 提升至 61.7%**。冷启动首句即可评分，热查询仅需数毫秒。
- **准确性显著提高，误打扰大降**：重构弱匹配与摘要置信度判断，多轮对话安静轮误提示从 **11/62 降至 1/62**，独立盲测无关轮误报从 **33/70 降至 11/70**，且保持 **0 误附摘要**；修复一句话同时提多个英文专名时的漏召回。
- **跑偏标题也能看懂为何命中**：旧会话后期换题导致标题看不出关联时，若由摘要命中且允许附摘要，仅补出一小句命中的摘要线索（\`摘要提及：…\`），不泄露整段内容。
- **隐私与脱敏加固**：补全常见标注型密钥与分段随机串脱敏；本机引擎全程离线、不落盘索引，空闲 5 分钟或清理记录时立即停止并覆零释放内存缓存。

Compared with 1.9.5, this release significantly improves Chinese recall (paraphrase recall **44.9% → 75.7%**, title-only recall **15.0% → 61.7%** with the optional on-device model enabled) while sharply cutting quiet-turn false positives (**11/62 → 1/62** in multi-turn dialogues, **33/70 → 11/70** on the blind set, **0** wrong summaries), adds single-clause summary cues for drifted titles, and strengthens secret redaction and in-memory cache wiping.

---

### 安装包选择 / Two Packages (Pick One)

Two packages. Pick one, and do not install both.

- **threadtail-${NATIVE_VERSION}-native.zip**（原生增强版）asks for the permission \`native\` to run the optional on-device semantic engine (Linux x64/arm64, Apple Silicon macOS 14+, Windows x64). The engine stays off until it is turned on.
- **threadtail-${CLASSIC_VERSION}.zip**（经典版）is the classic package without that permission. It has the same redaction, anti-noise, and drifted-title cue fixes.

Declining the new permission keeps the installed version as it is, without these fixes. To get them without the permission, install the classic ZIP.

The \`threadtail-rank-*\` archives are the engines that Kettu downloads for the native package. There is no need to install them by hand.
`

function main([command, ...args]) {
  if (command === 'tag') {
    checkVersions()
    const { tag, version } = releaseTag(process.env)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nversion=${version}\nclassic=${CLASSIC_VERSION}\n`)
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
