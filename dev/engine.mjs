// The on-device engine has a version of its own. native/engine.json locks the released files that packages
// link to, so a release that leaves the engine alone links to the same files again and Kettu, which compares
// their SHA-256, downloads nothing.
//
//   node dev/engine.mjs status                   what the next release does with the engine
//   node dev/engine.mjs new                      build a new engine with the version in native/VERSION
//   node dev/engine.mjs lock <programs.json>     link to the engine of a release, once that is public
//   node dev/engine.mjs same                     the sources changed, but not in a way that needs a new engine
//   node dev/engine.mjs fetch <folder>           download the locked files and their programs.json, checked
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { older } from './versions.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const LOCK = 'native/engine.json'
const read = name => readFileSync(path.join(ROOT, name), 'utf8')
const nativeVersion = () => read('native/VERSION').trim()
const repository = () => JSON.parse(read('plugin/plugin.json')).repository

export const PLATFORMS = ['darwin/arm64', 'linux/arm64', 'linux/x64', 'win32/x64']
/** What an engine is made of. The JavaScript in native/ is part of the package, not of the engine. */
export const SOURCES = ['native/engine.cpp', 'native/inputs.sha256', 'dev/build-engine.py']

/** @typedef {{ platform: string, arch: string, url: string, sha256: string, size: number, run: string }} Program */
/** `programs` is null while an engine of this version is still to be built.
 * @typedef {{ version: string, source: string | null, programs: Program[] | null }} Engine */

/** @returns {Engine} */
export const lockedEngine = () => JSON.parse(read(LOCK))

export function fingerprint(source = read) {
  const hash = createHash('sha256')
  for (const name of SOURCES) hash.update(name + '\0' + source(name).replaceAll('\r\n', '\n') + '\0')
  return hash.digest('hex')
}

export const releaseBase = (repo, version) => `${repo}/releases/download/v${version}/`

/** All four platforms, each a file of the one release that holds this engine.
 * @param {Program[]} programs */
export function checkPrograms(programs, version, repo = repository()) {
  assert.ok(Array.isArray(programs), 'The engines must be a list')
  assert.deepEqual(programs.map(p => p.platform + '/' + p.arch).sort(), PLATFORMS)
  const base = releaseBase(repo, version)
  for (const p of programs) {
    assert.ok(!('path' in p), 'A local engine cannot be published')
    assert.ok(p.url.startsWith(base) && /^[\w.-]+$/.test(p.url.slice(base.length)), `Engine outside of release v${version}: ${p.url}`)
    assert.match(p.sha256, /^[0-9a-f]{64}$/)
    assert.ok(Number.isInteger(p.size) && p.size > 0, 'Invalid size: ' + p.size)
    assert.ok(typeof p.run === 'string' && p.run, 'Missing run target')
  }
}

/** Whether a release of `native` builds its engine or links to the locked one. Anything unclear stops it.
 * @param {Engine} engine @returns {'build' | 'reuse'} */
export function engineMode(engine = lockedEngine(), native = nativeVersion(), source = fingerprint()) {
  assert.ok(!older(native, engine.version), `Engine ${engine.version} is newer than the native package ${native}`)
  if (!engine.programs) {
    assert.equal(engine.version, native, `Engine ${engine.version} was never locked. If v${engine.version} is public, run ` +
      `\`node dev/engine.mjs lock <its programs.json>\`. If it was not released, run \`node dev/engine.mjs new\`.`)
    return 'build'
  }
  checkPrograms(engine.programs, engine.version)
  assert.equal(source, engine.source, `The engine sources (${SOURCES.join(', ')}) differ from those of engine ${engine.version}. ` +
    'Run `node dev/engine.mjs new` to release a new engine, or `node dev/engine.mjs same` if users need none.')
  return 'reuse'
}

/** Compares downloaded or built files with what the manifest says of them. @param {Program[]} programs */
export function checkFiles(programs, folder) {
  for (const p of programs) {
    const file = path.join(folder, path.posix.basename(p.url))
    assert.equal(statSync(file).size, p.size, file + ': size differs from the manifest')
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), p.sha256, file + ': hash differs from the manifest')
  }
}

const json = value => JSON.stringify(value, null, 2) + '\n'
/** @param {Engine} engine */
const save = engine => writeFileSync(path.join(ROOT, LOCK), json(engine))

function main([command, arg]) {
  if (command === 'status') {
    const { version } = lockedEngine()
    console.log(engineMode() === 'reuse'
      ? `Package ${nativeVersion()} links to engine ${version}. Nothing is built.`
      : `Package ${nativeVersion()} comes with a new engine.`)
  } else if (command === 'new') {
    const version = nativeVersion(), { version: last, programs } = lockedEngine()
    // Files of a public release never change, so a new engine needs a release of its own.
    assert.ok(!programs || older(last, version), `Engine ${last} is released. Raise native/VERSION first.`)
    save({ version, source: null, programs: null })
    console.log(`The release of ${version} builds a new engine. Lock it once that release is public.`)
  } else if (command === 'lock' && arg) {
    const programs = JSON.parse(readFileSync(arg, 'utf8'))
    const version = /\/releases\/download\/v(\d+\.\d+\.\d+)\//.exec(programs[0]?.url)?.[1]
    assert.ok(version, 'These engines are not from a release')
    checkPrograms(programs, version)
    // The sources of the release itself, not those of today.
    const source = fingerprint(name => execFileSync('git', ['show', `v${version}:${name}`], { cwd: ROOT, encoding: 'utf8' }))
    save({ version, source, programs })
    console.log(`Locked engine ${version}`)
  } else if (command === 'same') {
    const engine = lockedEngine()
    assert.ok(engine.programs, 'No engine is locked')
    save({ ...engine, source: fingerprint() })
    console.log(`Engine ${engine.version} stays in use`)
  } else if (command === 'fetch' && arg) {
    assert.equal(engineMode(), 'reuse', 'There is no locked engine to fetch')
    const programs = /** @type {Program[]} */ (lockedEngine().programs)
    mkdirSync(arg, { recursive: true })
    // Without a sign-in, as Kettu does it: a file that only a maintainer can see fails here.
    for (const { url } of programs) {
      execFileSync('curl', ['-fsSL', '--retry', '4', '--retry-delay', '2', '-o', path.join(arg, path.posix.basename(url)), url], { stdio: 'inherit' })
    }
    checkFiles(programs, arg)
    writeFileSync(path.join(arg, 'programs.json'), json(programs))
    console.log(`Engine ${lockedEngine().version}: ${programs.length} files are public and unchanged`)
  } else throw Error('Usage: node dev/engine.mjs status | new | lock <programs.json> | same | fetch <folder>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
