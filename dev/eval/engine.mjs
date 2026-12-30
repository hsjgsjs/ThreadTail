// Drives the real semantic worker behind the plugin test host, for the enhanced-mode evaluation.
// Every failure is loud. An evaluation that silently fell back to classic matching proves nothing.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

const READY_MS = 30_000
const REPLY_MS = 30_000

/** Finds the archive for this computer: given explicitly, or bundled in a --local package. */
function locate(folder, archive) {
  const manifest = JSON.parse(readFileSync(path.join(folder, 'plugin.json'), 'utf8'))
  const programs = manifest.extensions['sh.kettu'].native?.programs
  assert.ok(Array.isArray(programs), folder + ' has no native.programs. Package it with dev/package-engine.mjs first.')
  const program = programs.find(p => p.platform === process.platform && p.arch === process.arch)
  assert.ok(program, `No engine for ${process.platform}/${process.arch} in ${folder}`)
  const file = archive ?? (program.path && path.join(folder, program.path))
  assert.ok(file, 'A release package only links its engines. Name the archive for this computer with --engine.')
  assert.ok(existsSync(file), 'Engine archive not found: ' + file)
  return { file: path.resolve(file), run: program.run }
}

/**
 * Starts one worker for a whole evaluation. The plugin still sees its own start, stop and replies
 * through `hooks`, so a chat that stops the worker stays without one until the plugin asks again.
 * @param {string} folder @param {string} [archive]
 */
export async function openEngine(folder, archive) {
  const { file, run } = locate(folder, archive)
  const home = mkdtempSync(path.join(tmpdir(), 'threadtail-eval-'))
  const clean = () => rmSync(home, { recursive: true, force: true })
  process.once('exit', clean)
  let child
  try {
    // bsdtar on Windows and macOS also reads the ZIP archive.
    execFileSync('tar', ['-xf', file, '-C', home])
    const target = process.platform === 'darwin' ? path.join(run, 'Contents', 'MacOS', 'threadtail-rank') : run
    child = spawn(path.join(home, target), [], { cwd: home, stdio: ['pipe', 'pipe', 'inherit'],
      env: process.platform === 'win32' ? process.env : {} })
  } catch (error) {
    clean()
    throw error
  }

  /** @type {Error | null} */
  let failed = null
  /** @type {{ resolve: (value: any) => void, reject: (error: Error) => void } | null} */
  let waiting = null
  let closing = false
  const fail = error => {
    failed ??= error
    waiting?.reject(failed)
    waiting = null
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.on('exit', (code, signal) => { if (!closing) fail(Error(`The engine ended early (${signal ?? code})`)) })
  createInterface({ input: child.stdout }).on('line', line => {
    const next = waiting
    waiting = null
    try { next?.resolve(JSON.parse(line)) } catch (error) { fail(/** @type {Error} */ (error)) }
  })
  const receive = (ms, what) => new Promise((resolve, reject) => {
    if (failed) return reject(failed)
    assert.equal(waiting, null, 'Only one request at a time')
    const timer = setTimeout(() => fail(Error(`No ${what} from the engine within ${ms} ms`)), ms)
    const settle = done => value => { clearTimeout(timer); done(value) }
    waiting = { resolve: settle(resolve), reject: settle(reject) }
  })

  let serial = 0, requests = 0, pairs = 0
  /** @param {{ q: string, docs: string[] }} request */
  async function score({ q, docs }) {
    const id = ++serial
    const answer = receive(REPLY_MS, 'reply')
    child.stdin.write(JSON.stringify({ id, q, docs }) + '\n')
    const reply = await answer
    assert.ok(reply && reply.id === id && Array.isArray(reply.scores) && reply.scores.length === docs.length &&
      reply.scores.every(Number.isFinite), 'The engine sent no usable scores')
    requests++
    pairs += docs.length
    return reply.scores
  }

  const welcome = await receive(READY_MS, 'ready message')
  assert.equal(welcome?.ready, true)
  if (welcome.embed) {
    assert.equal(welcome.dim, 512)
    assert.equal(welcome.fmt, 'q16')
    assert.ok(welcome.modelRevision)
  }
  let embedded = 0
  return {
    score,
    /** Requests the worker really answered, and the note scores in them. */
    get used() { return { requests, pairs, embedded } },
    /** For loadPlugin(). A failure cannot reach the caller through the plugin, so it is rethrown by check(). */
    hooks: {
      nativeStart: native => native.say(welcome),
      nativeSend: async ({ id, q, docs, embed }, native) => {
        try {
          if (!welcome.embed) return await native.say({ id, scores: await score({ q, docs }) })
          assert.ok(embed?.length, 'The new engine must receive embed')
          const seq = ++serial
          const answer = receive(REPLY_MS, 'vectors')
          child.stdin.write(JSON.stringify({ id: seq, embed }) + '\n')
          const reply = await answer
          assert.ok(reply?.id === seq && reply.vecs?.length === embed.length &&
            reply.vecs.every(v => typeof v === 'string' && Buffer.from(v, 'base64').length === 1024))
          requests++
          embedded++
          pairs += embed.length - 1
          await native.say({ id, vecs: reply.vecs })
        } catch (error) {
          fail(/** @type {Error} */ (error))
          throw error
        }
      },
    },
    check() { if (failed) throw failed },
    async close() {
      closing = true
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
        await new Promise(resolve => child.once('exit', resolve))
        clearTimeout(timer)
      }
      process.off('exit', clean)
      clean()
    },
  }
}
