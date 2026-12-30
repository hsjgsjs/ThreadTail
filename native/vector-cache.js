// Bundled only in the native package. Base64 belongs to storage and the wire;
// a live entry holds just the decoded vector. Never store queries or localCueText.
const q16Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const q16Digits = new Int16Array(128).fill(-1)
for (let i = 0; i < 64; i++) q16Digits[q16Alphabet.charCodeAt(i)] = i

/** @param {unknown} text */
function decodeQ16(text) {
  if (typeof text !== 'string' || text.length !== 1368 || !text.endsWith('==')) return null
  const data = new Int16Array(512)
  let bits = 0, count = 0, pos = 0, norm = 0
  for (let i = 0; i < 1366; i++) {
    const digit = q16Digits[text.charCodeAt(i)]
    if (!(digit >= 0)) return null
    bits = (bits << 6) | digit
    count += 6
    if (count >= 16) {
      count -= 16
      const pair = bits >>> count
      data[pos] = ((pair & 255) << 8) | ((pair >>> 8) & 255)
      const v = data[pos++]
      if (v === -32768) return null
      norm += v * v
    }
  }
  if (pos !== 512 || (bits & 15) || Math.abs(Math.sqrt(norm) / 32767 - 1) > 0.001) return null
  return data
}

/** @param {Int16Array} data */
function encodeQ16(data) {
  let bits = 0, count = 0, out = ''
  for (const v of data) {
    bits = (bits << 16) | ((v & 255) << 8) | ((v >>> 8) & 255)
    count += 16
    while (count >= 6) {
      count -= 6
      out += q16Alphabet[(bits >>> count) & 63]
    }
  }
  return out + q16Alphabet[(bits << 4) & 63] + '=='
}

/** @param {Int16Array} a @param {Int16Array} b */
function dotQ16(a, b) {
  let sum = 0
  for (let i = 0; i < 512; i++) sum += a[i] * b[i]
  const scaled = sum / (32767 * 32767) * 100000
  return Math.sign(scaled) * Math.round(Math.abs(scaled)) / 100000
}

// A content change detector, never an authorization check. Hash the UTF-16
// units of exactly the redacted, well-formed string passed to the worker.
/** @param {string} text */
function vectorHash(text) {
  let a = 0x811c9dc5, b = 0x9e3779b9
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 16777619)
    b = Math.imul(b ^ c, 16777619)
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}

/** @typedef {{ project: string, h: string, f: number, data: Int16Array }} CachedVector */
/** @param {(n: Note) => string} documentText */
function createVectorCache(documentText) {
  const schema = { v: 1, model: 'bge-small-zh-v1.5-int8', preprocessVersion: 1, dim: 512, fmt: 'q16le-v1' }
  /** @type {Map<string, CachedVector>} */
  const entries = new Map()
  let revision = '', epoch = 0, loaded = false, dirty = false, purge = false, timer = 0
  /** @type {Promise<void> | null} */
  let reading = null
  let writes = Promise.resolve()

  // Take snapshots only when their turn comes. In particular, an older set
  // already in flight must finish BEFORE the delete that supersedes it.
  async function persist() {
    if (purge || !entries.size) {
      await kettu.call('storage.delete', 'vectors')
      purge = false
      return
    }
    const items = Object.create(null)
    let size = 512
    for (const [id, { project, h, f, data }] of entries) {
      // Conservative UTF-8/JSON bound, including escaping the two identifiers.
      size += 1500 + 6 * (project.length + id.length)
      if (size > 990000) break
      items[id] = { project, h, f, d: encodeQ16(data) }
    }
    await kettu.call('storage.set', 'vectors', { ...schema, modelRevision: revision, items })
  }

  function flush(sensitive = false) {
    clearTimeout(timer)
    timer = 0
    const job = writes.then(async () => {
      if (!dirty && !sensitive && !purge) return
      dirty = false
      try {
        await persist()
      } catch {
        if (!sensitive && !purge) {
          dirty = true
          console.warn('Could not save local vectors')
          return
        }
        // If rewriting a subset failed, dispose of the entire disposable index.
        purge = true
        entries.clear()
        epoch++
        try {
          await persist()
        } catch {
          console.warn('Local vector cleanup incomplete. Will retry.')
        }
      }
    })
    writes = job
    return job
  }
  function schedule() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => { void flush() }, 100)
  }

  /** @param {State} state @param {number} mask */
  function prime(state, mask) {
    if (purge) return flush(true)
    if (loaded) return Promise.resolve()
    if (reading) return reading
    const at = epoch
    reading = (async () => {
      const saved = /** @type {any} */ (await kettu.call('storage.get', 'vectors'))
      if (epoch !== at) return
      loaded = true
      if (!saved) return
      if (!Object.entries(schema).every(([k, v]) => saved[k] === v) ||
          typeof saved.modelRevision !== 'string' || !saved.modelRevision || saved.modelRevision.length > 128 ||
          (revision && revision !== saved.modelRevision) || !saved.items || typeof saved.items !== 'object' ||
          Array.isArray(saved.items)) return schedule()
      revision = saved.modelRevision
      for (const [id, row] of Object.entries(/** @type {Record<string, any>} */ (saved.items))) {
        const n = Object.hasOwn(state.notes, id) && state.notes[id]
        if (!n || !current(state, n) || n.dull || entries.size >= KEEP_TOTAL ||
            !row || row.project !== n.project || !Number.isInteger(row.f) || row.f < 1 || row.f > 7 ||
            !(row.f & 1) || (row.f & ~mask) || (n.dirty && (row.f & 6)) ||
            typeof row.h !== 'string' || !/^[0-9a-f]{16}$/.test(row.h)) {
          schedule()
          continue
        }
        const data = decodeQ16(row.d)
        if (!data || row.h !== vectorHash(documentText({ ...n,
          summary: row.f & 2 ? n.summary : '', words: row.f & 4 ? n.words : '' }))) {
          schedule()
          continue
        }
        entries.set(id, { project: n.project, h: row.h, f: row.f, data })
      }
    })().catch(() => {
      // Never stall scoring on a broken or unavailable cache.
      if (epoch === at) loaded = true
    }).finally(() => { if (epoch === at) reading = null })
    return reading
  }

  /** @param {string} model */
  function bind(model) {
    if (revision && revision !== model) {
      entries.clear()
      schedule()
    }
    revision = model
  }

  /** Invalidate pending reads and inference even where there is no L1 yet.
   * @param {(id: string, v: CachedVector) => boolean} drop */
  function invalidate(drop, sensitive = true) {
    epoch++
    reading = null
    for (const [id, v] of entries) if (drop(id, v)) {
      entries.delete(id)
      dirty = true
    }
    if (sensitive) {
      // No snapshot yet: a whole-key delete also covers never-loaded rows.
      loaded = true
      return flush(true)
    }
    if (dirty) schedule()
    return Promise.resolve()
  }

  return {
    prime, bind, invalidate, flush,
    get epoch() { return epoch },
    get incomplete() { return purge },
    /** @param {string} id @param {string} project @param {string} h @param {number} f */
    get(id, project, h, f) {
      const v = entries.get(id)
      return v && v.project === project && v.h === h && v.f === f ? v.data : null
    },
    /** @param {string} id @param {CachedVector} value */
    put(id, value) {
      if (purge || !revision) return
      // A slow initial read can lose the race to a complete recomputation.
      if (!loaded) { loaded = true; reading = null; epoch++ }
      if (entries.size < KEEP_TOTAL || entries.has(id)) {
        entries.set(id, value)
        schedule()
      }
    },
  }
}
