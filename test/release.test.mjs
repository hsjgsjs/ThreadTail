// The release path with invented files and a stand-in for the GitHub CLI. Nothing is published.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SOURCES, checkPrograms, engineMode, fingerprint, lockedEngine } from '../dev/engine.mjs'
import { localPlugin, runTargetFor } from '../dev/package-engine.mjs'
import { CLASSIC_VERSION, NATIVE_VERSION, checkVersions, notes, publishDraft, releaseTag, verifyPackage } from '../dev/release.mjs'
import { older } from '../dev/versions.mjs'

const root = path.resolve(import.meta.dirname, '..')
const text = name => readFileSync(path.join(root, name), 'utf8')
const TAG = 'v' + NATIVE_VERSION
const SHA = 'a'.repeat(40), OTHER = 'b'.repeat(40)

test('both packages have versions of their own, in an order that updates cannot confuse', () => {
  checkVersions()
  assert.notEqual(CLASSIC_VERSION, NATIVE_VERSION)
  assert.ok(older('1.9.5', CLASSIC_VERSION) && older(CLASSIC_VERSION, NATIVE_VERSION))
  assert.ok(older('1.9.6', '1.10.0') && !older('2.0.0', '2.0.0') && !older('2.0.0', '1.9.9'))
  assert.throws(() => checkVersions('1.9.5', '2.0.0'), /other contents/)
  assert.throws(() => checkVersions('2.0.0', '2.0.0'), /must be lower/)
  // The default build is the native version, never the number of the classic package.
  assert.equal(localPlugin({ platform: 'linux', arch: 'x64' }).manifest.version, NATIVE_VERSION)
  assert.throws(() => localPlugin({ version: CLASSIC_VERSION }), /must be lower/)
  // Users read about both by their full names.
  for (const file of ['README.md', 'docs/GUIDE.md', 'docs/GUIDE.zh-CN.md', 'CONTRIBUTING.md', 'CHANGELOG.md']) {
    assert.ok(text(file).includes(CLASSIC_VERSION) && text(file).includes(NATIVE_VERSION), file)
  }
  for (const name of [`threadtail-${NATIVE_VERSION}-native.zip`, `threadtail-${CLASSIC_VERSION}.zip`]) {
    for (const said of [notes(), text('README.md'), text('docs/GUIDE.md'), text('docs/GUIDE.zh-CN.md')]) assert.ok(said.includes(name), name)
  }
})

test('only the exact tag of the native version is accepted, from an input as from a push', () => {
  assert.deepEqual(releaseTag({ TAG_INPUT: TAG }), { tag: TAG, version: NATIVE_VERSION })
  assert.deepEqual(releaseTag({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: TAG, TAG_INPUT: 'v9.9.9' }), { tag: TAG, version: NATIVE_VERSION })
  for (const bad of ['', undefined, NATIVE_VERSION, TAG + '-rc1', TAG + '\n', TAG + '"; id; "', '$(id)', '`id`', TAG + ' --draft=false', 'v2.0', 'refs/tags/' + TAG]) {
    assert.throws(() => releaseTag({ TAG_INPUT: bad }), /must look like/, String(bad))
  }
  assert.throws(() => releaseTag({ TAG_INPUT: 'v' + CLASSIC_VERSION }), /native\/VERSION/)
  assert.throws(() => releaseTag({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v2.99.0' }), /native\/VERSION/)
  // The input is never pasted into a script, where the shell would read it as code.
  const workflow = text('.github/workflows/build-engine.yml')
  assert.ok(workflow.includes(`default: '${TAG}'`), 'The manual release form must default to the current package tag')
  const uses = workflow.split('\n').filter(l => /inputs\.release_tag|github\.(ref_name|head_ref)/.test(l))
  assert.deepEqual(uses.map(l => l.trim()), ['TAG_INPUT: ${{ inputs.release_tag }}'])
})

test('the check of a package tells the classic folder from the native one and compares every engine', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'threadtail-release-'))
  try {
    const repo = JSON.parse(text('plugin/plugin.json')).repository
    const programs = [['darwin', 'arm64', 'tar.gz'], ['win32', 'x64', 'zip'], ['linux', 'x64', 'tar.gz'], ['linux', 'arm64', 'tar.gz']].map(([platform, arch, ext]) => {
      const name = `threadtail-rank-${platform}-${arch}.${ext}`, body = 'invented ' + name
      writeFileSync(path.join(tmp, name), body)
      return { platform, arch, url: `${repo}/releases/download/${TAG}/${name}`, size: body.length,
        sha256: createHash('sha256').update(body).digest('hex'), run: runTargetFor(/** @type {'linux'} */ (platform)) }
    })
    const folder = path.join(tmp, 'native')
    const put = list => {
      rmSync(folder, { recursive: true, force: true })
      cpSync(path.join(root, 'plugin'), folder, { recursive: true })
      const { manifest, source } = localPlugin({ programs: list })
      writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest))
      writeFileSync(path.join(folder, 'sh.kettu/main.js'), source)
    }
    put(programs)
    // A new engine, whose files belong to the release of this very version.
    const built = { version: NATIVE_VERSION, source: null, programs: null }
    const verify = (engine = built, assets = tmp) => verifyPackage('native', folder, assets, engine)
    assert.equal(verify(), NATIVE_VERSION)
    assert.equal(verifyPackage('classic', path.join(root, 'plugin')), CLASSIC_VERSION)
    // Publishing plugin/ from the repository instead of the assembled package is the mistake to catch.
    assert.throws(() => verifyPackage('native', path.join(root, 'plugin')), /classic plugin\/ folder/)
    assert.throws(() => verifyPackage('classic', folder), /classic version/)
    put(programs.slice(1))
    assert.throws(() => verify(), /darwin\/arm64/)
    put(programs.map(p => ({ ...p, url: p.url.replace(TAG, 'v1.0.0') })))
    assert.throws(() => verify(), /outside of release/)
    put(null)
    assert.throws(() => verify())
    // An engine of an older release is fine exactly as it was locked. A rebuilt one has another hash.
    const old = programs.map(p => ({ ...p, url: p.url.replace(TAG, 'v2.0.0') }))
    const locked = { version: '2.0.0', source: 'any', programs: old }
    put(old)
    assert.equal(verify(locked), NATIVE_VERSION)
    assert.throws(() => verify({ ...locked, programs: null }), /version of its package/)
    put(old.map((p, i) => i ? p : { ...p, sha256: 'c'.repeat(64) }))
    assert.throws(() => verify(locked), /differ from native\/engine\.json/)
    put(programs)
    assert.throws(() => verify(locked), /outside of release v2\.0\.0/)
    put(programs)
    writeFileSync(path.join(tmp, 'threadtail-rank-linux-x64.tar.gz'), 'other content of any size')
    assert.throws(() => verify(), /differs from the manifest/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('a release reuses the locked engine until its sources change, and never guesses', () => {
  // What the repository holds right now has to be releasable.
  assert.ok(['build', 'reuse'].includes(engineMode()))
  const repo = JSON.parse(text('plugin/plugin.json')).repository
  const programs = [['darwin', 'arm64'], ['linux', 'arm64'], ['linux', 'x64'], ['win32', 'x64']].map(([platform, arch]) => ({
    platform, arch, url: `${repo}/releases/download/v2.1.0/${platform}-${arch}.zip`, sha256: 'a'.repeat(64), size: 1, run: 'x' }))
  const locked = { version: '2.1.0', source: 'same', programs }
  assert.equal(engineMode(locked, '2.1.0', 'same'), 'reuse')
  assert.equal(engineMode(locked, '2.2.0', 'same'), 'reuse')
  assert.throws(() => engineMode(locked, '2.2.0', 'changed'), /engine\.mjs new/)
  assert.throws(() => engineMode(locked, '2.0.0', 'same'), /newer than the native package/)
  const pending = { version: '2.2.0', source: null, programs: null }
  assert.equal(engineMode(pending, '2.2.0', 'any'), 'build')
  // Released, but nobody locked it: building again would cost every user a download.
  assert.throws(() => engineMode(pending, '2.3.0', 'any'), /never locked/)
  // One release holds all four.
  assert.throws(() => checkPrograms([...programs.slice(1), { ...programs[0], url: programs[0].url.replace('v2.1.0', 'v2.0.0') }], '2.1.0'), /outside of release/)
  assert.throws(() => checkPrograms([...programs.slice(1), { ...programs[0], url: programs[0].url + '?x' }], '2.1.0'), /outside of release/)
  // Only what goes into the engine counts, and line endings do not.
  const seen = []
  const plain = fingerprint(name => { seen.push(name); return 'a\nb\n' })
  assert.deepEqual(seen, SOURCES)
  assert.equal(fingerprint(() => 'a\r\nb\r\n'), plain)
  assert.notEqual(fingerprint(name => name.endsWith('.cpp') ? 'other' : 'a\nb\n'), plain)
})

test('the release notes say when the engine is an older one', () => {
  assert.match(notes({ ...lockedEngine(), version: '2.0.0', programs: [] }), /沿用 v2\.0\.0[^]*reuses the engine from v2\.0\.0/)
  assert.match(notes({ version: NATIVE_VERSION, source: null, programs: null }), /threadtail-rank-/)
})

test('a release that reuses the engine builds and publishes none', () => {
  const workflow = text('.github/workflows/build-engine.yml')
  assert.match(workflow, /\n  build:\n    needs: resolve\n    if: needs\.resolve\.outputs\.engine == 'build'\n/)
  assert.match(workflow, /needs\.build\.result == 'skipped' && needs\.resolve\.outputs\.engine == 'reuse'/)
  assert.equal(workflow.match(/if \[ "\$ENGINE" = build \]; then engines=/g)?.length, 2)
})

/** A repository with a tag and releases. It acts on the commands as the real CLI would. */
function github({ tag = null, annotated = false, releases = [], broken = '', onUpload = _ => {} } = {}) {
  const log = []
  const gh = args => {
    log.push(args.join(' '))
    if (args[0] === 'api') {
      const route = args.at(-1)
      if (broken && route.includes(broken)) throw Error('HTTP 502')
      if (route.includes('matching-refs')) {
        // GitHub matches by prefix, so a longer tag comes back as well.
        const refs = [{ ref: `refs/tags/${TAG}0`, object: { type: 'commit', sha: OTHER } }]
        if (tag) refs.unshift({ ref: 'refs/tags/' + TAG, object: annotated ? { type: 'tag', sha: 'f'.repeat(40) } : { type: 'commit', sha: tag } })
        return JSON.stringify(refs)
      }
      if (route.includes('git/tags/')) return JSON.stringify({ object: { type: 'commit', sha: tag } })
      return JSON.stringify([releases])
    }
    if (args[1] === 'create') releases.push({ tag_name: args[2], draft: true, target_commitish: args[args.indexOf('--target') + 1], assets: [] })
    if (args[1] === 'upload') {
      const release = releases.find(r => r.tag_name === args[2])
      for (const file of args.slice(args.indexOf('--clobber') + 1)) {
        const name = path.basename(file)
        if (!release.assets.some(a => a.name === name)) release.assets.push({ name })
      }
      onUpload(release)
    }
    return ''
  }
  return { log, releases, writes: () => log.filter(l => l.startsWith('release')), run: () =>
    publishDraft({ repo: 'someone/project', tag: TAG, sha: SHA, files: ['out/a.zip', 'out/b.zip'], gh }) }
}
const draft = (target, assets = []) => ({ tag_name: TAG, draft: true, target_commitish: target, assets: assets.map(name => ({ name })) })

test('a new draft is bound to the built commit, and an existing one is only filled for that commit', () => {
  const fresh = github()
  fresh.run()
  assert.match(fresh.writes()[0], new RegExp(`^release create ${TAG} .*--draft .*--target ${SHA}`))
  assert.doesNotMatch(fresh.writes()[0], /--verify-tag/)
  assert.equal(fresh.releases[0].assets.length, 2)
  // A tag on the same commit, light or annotated.
  for (const annotated of [false, true]) {
    const tagged = github({ tag: SHA, annotated })
    tagged.run()
    assert.match(tagged.writes()[0], /--verify-tag/)
  }
  // Running again replaces the files of its own draft.
  const again = github({ releases: [draft(SHA, ['a.zip'])] })
  again.run()
  assert.equal(again.writes().length, 1)
  assert.match(again.writes()[0], /^release upload .*--clobber out\/a\.zip out\/b\.zip$/)
  github({ tag: SHA, releases: [draft('main')] }).run()
})

test('a draft with a file of another build is refused before anything is written', () => {
  // The name of this build is there too, and an upload would have replaced it.
  for (const [target, tag] of [[SHA, null], [SHA, SHA], ['main', SHA]]) {
    const repo = github({ tag, releases: [draft(target, ['old.zip', 'a.zip'])] })
    assert.throws(repo.run, /does not have: old\.zip/)
    assert.deepEqual(repo.writes(), [])
    assert.deepEqual(repo.releases[0].assets.map(a => a.name), ['old.zip', 'a.zip'])
  }
  // The same files under a draft of another commit are not taken for a second run.
  const other = github({ releases: [draft(OTHER, ['a.zip', 'b.zip'])] })
  assert.throws(other.run, /targets b+/)
  assert.deepEqual(other.writes(), [])
  // The same commit again, complete or interrupted: every file of this build is uploaded, none is skipped.
  for (const left of [['a.zip', 'b.zip'], ['b.zip'], []]) {
    const again = github({ releases: [draft(SHA, left)] })
    again.run()
    assert.deepEqual(again.writes(), [`release upload ${TAG} --repo someone/project --clobber out/a.zip out/b.zip`])
    assert.deepEqual(again.releases[0].assets.map(a => a.name).sort(), ['a.zip', 'b.zip'])
  }
})

test('a file that appears during the upload, or one that is lost, is noticed afterwards', () => {
  for (const [change, message] of /** @type {const} */ ([
    [r => r.assets.push({ name: 'late.zip' }), /does not have: late\.zip/], [r => r.assets.pop(), /incomplete/],
    [r => { r.target_commitish = OTHER }, /targets b+/], [r => { r.draft = false }, /already published/],
  ])) {
    const repo = github({ onUpload: change })
    assert.throws(repo.run, message)
    assert.equal(repo.writes().length, 2)
  }
  assert.throws(() => publishDraft({ repo: 'a/b', tag: TAG, sha: SHA, files: ['x/a.zip', 'y/a.zip'], gh: () => '[]' }), /same name/)
})

test('another commit, a published release or a failed request stops the release', () => {
  const refused = [
    [{ tag: OTHER }, /points to b+/], [{ tag: OTHER, annotated: true }, /points to b+/],
    [{ releases: [draft(OTHER)] }, /targets b+/], [{ releases: [draft('main')] }, /targets main/],
    [{ tag: OTHER, releases: [draft(SHA)] }, /points to b+/],
    [{ tag: SHA, releases: [{ ...draft(SHA), draft: false }] }, /already published/],
    [{ releases: [draft(SHA), draft(SHA)] }, /Several releases/],
    [{ broken: 'matching-refs' }, /502/], [{ broken: 'releases' }, /502/],
  ]
  for (const [state, message] of refused) {
    const repo = github(state)
    assert.throws(repo.run, message)
    assert.deepEqual(repo.writes(), [], 'nothing may be created or uploaded: ' + message)
  }
  assert.throws(() => publishDraft({ repo: 'a/b', tag: TAG, sha: 'main', files: ['x'], gh: () => '[]' }), /full commit SHA/)
})
