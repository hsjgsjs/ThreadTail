// Appended to QuickJS main.js only when packaged with native.programs (ThreadTail v2 local/release builds).
// Implements single-model (23MB bge-small-zh) cached-vector recall, reranking & noise filtering,
// plus first-time home-page mode onboarding and one-click switching between enhanced (~51 MiB) and classic (0 RAM).
;(() => {
  const WARM_WAIT_MS = 120
  const COLD_HOOK_WAIT_MS = 320
  const HOOK_CEILING_MS = 360
  const STUCK_MS = 10_000
  const IDLE_MS = 5 * MINUTE
  const MAX_DOCS = 100
  const MAX_DOC_CHARS = 500
  const MAX_UTF8_BYTES = 1800
  const MAX_WARMED_TRACK = 256

  let requested = false
  let ready = false
  let startFailed = false
  let retryAfter = 0
  let serial = 0
  let idle = 0
  /** @type {Promise<void> | null} */
  let stopPromise = null
  /** @type {Set<string>} */
  const warmedDocs = new Set()
  /** @type {{ id: number, docTexts: string[], settled: boolean, finish: (scores: number[] | null) => void, detach: () => void } | null} */
  let pending = null

  async function localSettingMode() {
    try {
      const v = await kettu.call('settings.get', 'localModel')
      if (v === true || v === 'on') return 'on'
      if (v === false || v === 'off') return 'off'
      return 'ask'
    } catch {
      return 'ask'
    }
  }

  /** @param {State} [existingState] */
  async function isLocalEnabled(existingState) {
    const mode = await localSettingMode()
    if (mode === 'on') return true
    if (mode === 'off') return false
    const st = existingState ?? (await load())
    return st.localMode === 'on'
  }

  /** Replace lone UTF-16 surrogates and cap UTF-8 byte length safely on code point boundaries.
   * @param {string} text @param {number} maxBytes */
  function safeUtf8(text, maxBytes = MAX_UTF8_BYTES) {
    const clean =
      typeof text.toWellFormed === 'function'
        ? text.toWellFormed()
        : text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    let bytes = 0
    let out = ''
    for (const ch of clean) {
      const cp = ch.codePointAt(0) ?? 0
      const need = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
      if (bytes + need > maxBytes) break
      bytes += need
      out += ch
    }
    return out.trim()
  }

  function reset() {
    clearTimeout(idle)
    ready = requested = false
    warmedDocs.clear()
    pending?.finish(null)
  }

  async function stop() {
    if (stopPromise) return stopPromise
    const running = requested
    reset()
    if (!running) return
    stopPromise = (async () => {
      try {
        await kettu.call('native.stop')
      } catch {
        console.warn('Could not stop the local ranking process')
      } finally {
        stopPromise = null
      }
    })()
    return stopPromise
  }

  stopLocal = stop

  function keepAlive() {
    clearTimeout(idle)
    idle = setTimeout(() => {
      void stop()
    }, IDLE_MS)
  }

  async function start() {
    if (stopPromise) {
      await stopPromise
      if (!(await isLocalEnabled().catch(() => false))) return
    }
    if (requested || startFailed || Date.now() < retryAfter) return
    requested = true
    keepAlive()
    try {
      await kettu.call('native.start')
    } catch {
      reset()
      startFailed = true
      await kettu.call('views.refresh', { view: 'home' }).catch(() => {})
    }
  }

  kettu.on('native.message', ({ message }) => {
    if (!requested) return
    // Worker replies `null` when a request fails JSON/size validation: fail this single call
    // immediately without killing the worker or imposing a 60s cooldown.
    if (message === null) {
      pending?.finish(null)
      return
    }
    if (typeof message !== 'object') return
    if ('ready' in message && message.ready === true) {
      ready = true
      if (startFailed) {
        startFailed = false
        void kettu.call('views.refresh', { view: 'home' }).catch(() => {})
      }
      return
    }
    if (pending && 'id' in message && message.id === pending.id) {
      const ok = Array.isArray(message.scores) && message.scores.every((x) => typeof x === 'number' && Number.isFinite(x))
      pending.finish(ok ? message.scores : null)
    }
  })

  kettu.on('native.exited', () => {
    const wasRequested = requested
    const wasReady = ready
    reset()
    if (wasRequested) {
      if (!wasReady) {
        // Exited before ready (e.g. macOS Gatekeeper / missing library): stop auto-retrying
        // to avoid repeated system prompts and surface retry on the home view.
        startFailed = true
        void kettu.call('views.refresh', { view: 'home' }).catch(() => {})
      } else {
        retryAfter = Date.now() + MINUTE
      }
    }
  })

  /** @param {import('../vendor/plugin-api/index.d.ts').SessionInfo} [session] */
  async function warmIfEnabled(session) {
    if (stopPromise) await stopPromise
    if (requested || startFailed || Date.now() < retryAfter) return
    const revision = preferenceRevision
    const st = await load()
    if (!(await isLocalEnabled(st))) return
    if (session && !currentReceiver(st, session.id, keyOf(session))) return
    if (!session && !Object.keys(st.projects).length) return
    const [attach, adaptive, semantic, strict] = await Promise.all([
      on('attach', true),
      on('adaptive', true),
      on('semantic', true),
      on('onlyRelated', false),
    ])
    if (revision === preferenceRevision && attach && adaptive && semantic && !strict) await start()
  }

  kettu.on('settings.changed', async ({ key, value }) => {
    if (!['attach', 'adaptive', 'semantic', 'onlyRelated', 'localModel'].includes(key)) return
    if (key === 'localModel') {
      const enabled = await isLocalEnabled()
      startFailed = false
      await kettu.call('views.refresh', { view: 'home' }).catch(() => {})
      if (!enabled) {
        await stop()
        return
      }
      retryAfter = 0
      await warmIfEnabled()
      return
    }
    if (key === 'onlyRelated' ? value === true : value === false) {
      await stop()
      return
    }
    retryAfter = 0
    await warmIfEnabled()
  })

  // Prewarm worker on new user sessions in opted-in projects without sending query or note data.
  kettu.on('session.created', async ({ session }) => {
    if (requested || session.origin !== 'user' || TEMPORARY.test(session.title ?? '')) return
    await warmIfEnabled(session)
  })

  // First-time onboarding card + ongoing compact mode switcher on the plugin home view.
  localModeBlocks = async (state, zh) => {
    const [settingMode, semanticOn, strictOn] = await Promise.all([
      localSettingMode(),
      on('semantic', true),
      on('onlyRelated', false),
    ])
    if (!semanticOn || strictOn) return []

    const enabled = settingMode === 'on' || (settingMode === 'ask' && state.localMode === 'on')
    const locked = settingMode !== 'ask'

    if (enabled && startFailed) {
      return [
        {
          type: 'notice',
          id: 'local-mode-failed',
          tone: 'warning',
          title: zh ? '本地语义引擎未能启动' : 'Local semantic engine could not start',
          text: zh
            ? '本地模型进程在就绪前退出，当前已自动回退为原版纯 JS 匹配（0 额外内存），不会反复自动重试。若在 macOS 上被系统拦截，请在「系统设置 › 隐私与安全性」放行后点下方重试。'
            : 'The local worker exited before becoming ready. Classic pure-JS matching is active with no repeated auto-retries. On macOS, allow the app in System Settings › Privacy & Security, then retry below.',
          actions: [
            ...(!locked
              ? [
                  { id: 'localModeOn', label: zh ? '重新尝试启动' : 'Retry starting engine', primary: true },
                  { id: 'localModeOff', label: zh ? '切回原版极简模式' : 'Switch to classic mode' },
                ]
              : [{ id: 'localModeRetry', label: zh ? '重新尝试启动' : 'Retry starting engine', primary: true }]),
          ],
        },
      ]
    }

    if (settingMode === 'ask' && state.localMode !== 'on' && state.localMode !== 'off') {
      return [
        {
          type: 'notice',
          id: 'local-mode-guide',
          tone: 'info',
          title: zh ? '首次使用：选择你的本地召回模式' : 'First-time setup: Choose your recall mode',
          text: zh
            ? '拾话狐内置可选的 23MB 本地中文语义模型，可显著提升中文口语换说法与纯标题召回，并过滤部分弱关键词噪音；开启时约占 51 MiB 内存（空闲 5 分钟自动释放，不联网、不落盘索引）。仅对中文首句生效，纯英文与技术名词仍按字面匹配。\n如果更在意零额外内存，选「原版极简模式」即可，永不启动本地进程。未选择前默认关闭（0 内存），之后随时可切换。'
            : 'ThreadTail includes an optional 23 MB on-device Chinese semantic model that improves Chinese paraphrase and title-only recall and filters weak keyword noise (~51 MiB RAM while active, freed after 5 min idle; no network or disk index). Applies to Chinese first turns only; English and technical terms still match literally.\nPrefer zero extra memory? Choose Classic mode (never starts the worker). Stays off (0 RAM) until chosen, and you can switch anytime.',
          actions: [
            {
              id: 'localModeOn',
              label: zh ? '开启本地语义增强（推荐 · 约 51 MiB）' : 'Enable local semantic model (~51 MiB)',
              primary: true,
            },
            {
              id: 'localModeOff',
              label: zh ? '先用原版极简模式（0 额外内存）' : 'Use classic mode (0 extra RAM)',
            },
          ],
        },
      ]
    }

    const statusText = enabled
      ? zh
        ? '已开启本地语义增强（仅中文首句，约 51 MiB 内存，空闲 5 分钟自动释放）'
        : 'Local semantic enhancement on (Chinese first turns only, ~51 MiB RAM, freed after 5 min idle)'
      : zh
        ? '原版极简模式（0 额外内存，不启动本地模型进程）'
        : 'Classic lightweight mode (0 extra RAM, worker never starts)'

    /** @type {import('../vendor/plugin-api/index.d.ts').PageBlock[]} */
    const inner = [
      {
        type: 'text',
        text: locked
          ? zh
            ? `当前已在插件设置「本地召回模式」中固定为：${statusText}。如需改为首页切换，请在插件设置中切回「跟随插件首页选择」。`
            : `Currently locked in plugin settings (“Local recall mode”): ${statusText}. Set it back to “Choose on home page” in settings to toggle here.`
          : zh
            ? `当前状态：${statusText}。切换立即生效，关闭后会立刻退出本地进程并释放全部内存。`
            : `Current mode: ${statusText}. Switching takes effect immediately; turning off stops the worker and releases all memory.`,
      },
    ]
    if (!locked) {
      inner.push({
        type: 'buttons',
        actions: [
          enabled
            ? { id: 'localModeOff', label: zh ? '切换为原版极简模式（0 额外内存）' : 'Switch to classic mode (0 extra RAM)' }
            : { id: 'localModeOn', label: zh ? '开启本地语义增强（约 51 MiB）' : 'Enable local semantic model (~51 MiB)', primary: true },
        ],
      })
    }
    return [
      {
        type: 'disclosure',
        id: 'local-mode-panel',
        title: zh ? '本地召回模式' : 'Local recall mode',
        note: enabled ? (zh ? '增强模式 · ~51 MiB' : 'Enhanced · ~51 MiB') : (zh ? '原版极简 · 0 内存' : 'Classic · 0 RAM'),
        blocks: inner,
      },
    ]
  }

  handleLocalModeAction = async (action, state, zh) => {
    if (action === 'localModeRetry') {
      startFailed = false
      retryAfter = 0
      await warmIfEnabled()
      return { notice: zh ? '正在重新尝试启动本地语义引擎。' : 'Retrying local semantic engine startup.' }
    }
    if (action !== 'localModeOn' && action !== 'localModeOff') return null
    const settingMode = await localSettingMode()
    if (settingMode !== 'ask') {
      return {
        notice: zh
          ? '当前已在插件设置「本地召回模式」中固定，请前往插件设置修改。'
          : 'Locked in plugin settings (“Local recall mode”). Change it in plugin settings.',
      }
    }
    const next = action === 'localModeOn' ? 'on' : 'off'
    state.localMode = next
    startFailed = false
    await save()
    if (next === 'on') {
      retryAfter = 0
      await warmIfEnabled()
      return {
        notice: zh
          ? '已开启本地语义增强（约 51 MiB 内存，空闲 5 分钟自动释放）。'
          : 'Local semantic enhancement enabled (~51 MiB RAM, freed after 5 min idle).',
      }
    }
    await stop()
    return {
      notice: zh
        ? '已切换为原版极简模式（0 额外内存，已停止本地模型进程）。'
        : 'Switched to classic lightweight mode (0 extra RAM; worker stopped).',
    }
  }

  /** @param {number[]} arr */
  function median(arr) {
    if (!arr.length) return 0
    const s = [...arr].sort((a, b) => a - b)
    const m = s.length >> 1
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
  }

  /** @param {string} qText @param {string[]} docTexts @param {number} started */
  function scoreBatch(qText, docTexts, started) {
    let uncached = 0
    for (const d of docTexts) if (!warmedDocs.has(d)) uncached++
    const budgetLeft = Math.max(40, HOOK_CEILING_MS - (Date.now() - started))
    const hookWait = Math.min(budgetLeft, uncached > 0 ? COLD_HOOK_WAIT_MS : WARM_WAIT_MS)
    const id = ++serial
    keepAlive()
    return new Promise((resolve) => {
      let hookTimer = 0
      let stuckTimer = 0
      const entry = {
        id,
        docTexts,
        settled: false,
        // Cold-cache hook deadline: give up on THIS message safely within Kettu's 500ms budget
        // WITHOUT killing the worker, so note vectors finish warming for all subsequent turns.
        detach() {
          if (entry.settled) return
          entry.settled = true
          clearTimeout(hookTimer)
          resolve(null)
        },
        /** @param {number[] | null} scores */
        finish(scores) {
          clearTimeout(hookTimer)
          clearTimeout(stuckTimer)
          if (pending === entry) pending = null
          const valid = !!(scores && scores.length === docTexts.length)
          if (valid) {
            for (const d of docTexts) {
              warmedDocs.delete(d)
              warmedDocs.add(d)
            }
            while (warmedDocs.size > MAX_WARMED_TRACK) {
              const oldest = warmedDocs.keys().next().value
              if (oldest === undefined) break
              warmedDocs.delete(oldest)
            }
          }
          if (!entry.settled) {
            entry.settled = true
            resolve(valid ? scores : null)
          }
        },
      }
      hookTimer = setTimeout(() => {
        if (pending !== entry) return
        if (uncached > 0) {
          entry.detach()
        } else {
          // A warm query timing out may still be slow due to CPU contention: detach first,
          // kill only if genuinely stuck past STUCK_MS.
          entry.detach()
        }
      }, hookWait)
      stuckTimer = setTimeout(() => {
        if (pending !== entry) return
        entry.finish(null)
        retryAfter = Date.now() + MINUTE
        void stop()
      }, STUCK_MS)
      pending = entry
      kettu.call('native.send', { id, q: qText, docs: docTexts }).catch(() => {
        if (pending !== entry) return
        entry.finish(null)
        retryAfter = Date.now() + MINUTE
        void stop()
      })
    })
  }

  // Single-model cached-vector refinement: returns { chosen, weak } or null to keep JS fallback.
  refineLocal = async (query, rawInput, notes, chosen, weak, max, started, live, state) => {
    if (pending || stopPromise || Date.now() - started > 280 || !notes.length) return null
    if (!(await isLocalEnabled(state).catch(() => false)) || !live() || pending || stopPromise) return null
    if (!ready) {
      if (!startFailed) void start()
      return null
    }

    // Always redact BEFORE truncation and focus() so secrets spanning boundaries never leak.
    const fullRedacted = hide(proseOf(rawInput || query)).trim()
    const rawClean = cut(fullRedacted, QUERY_CHARS).trim()
    const focused = rawClean.length > 100 ? focus(rawClean) : rawClean
    const qText = safeUtf8(cut(focused, QUERY_CHARS), MAX_UTF8_BYTES)
    const qHan = (qText.match(/[\u3400-\u9fff]/g) ?? []).length
    if (!qText || qHan < 3 || /[a-z0-9_]{60}/i.test(qText)) return null

    const pool = []
    const docTexts = []
    for (const n of notes) {
      if (pool.length >= MAX_DOCS) break
      const text = safeUtf8(cut(hide([n.title, n.summary, n.words].filter(Boolean).join(' ')).trim(), MAX_DOC_CHARS), MAX_UTF8_BYTES)
      if (!text) continue
      pool.push(n)
      docTexts.push(text)
    }
    if (!pool.length) return null

    const scores = await scoreBatch(qText, docTexts, started)
    if (!scores || !live()) return null

    const byId = new Map(pool.map((n) => [n.id, n]))
    const biById = new Map(pool.map((n, i) => [n.id, scores[i]]))
    const rawHan = (rawClean.match(/[\u3400-\u9fff]/g) ?? []).length
    const isLong = rawClean.length >= 42 && rawHan >= 22

    const ranked = pool
      .map((n, i) => ({ n, bi: scores[i] }))
      .sort((a, b) => b.bi - a.bi)

    const top1 = ranked[0]
    const top2 = ranked[1]
    const top3 = ranked[2]
    const top4 = ranked[3]
    const s1 = top1.bi
    const s2 = top2?.bi ?? 0
    const s3 = top3?.bi ?? 0
    const s4 = top4?.bi ?? 0

    if (pool.length === 1) {
      if (chosen.length && !weak) return { chosen, weak: false }
      if (chosen.length) {
        return s1 >= (isLong ? 0.64 : 0.58) ? { chosen: chosen.slice(0, max), weak: true } : { chosen: [], weak: true }
      }
      return s1 >= (isLong ? 0.68 : 0.62) ? { chosen: [top1.n], weak: true } : { chosen: [], weak: true }
    }

    const med = pool.length >= 3 ? median(scores) : Math.min(s2, 0.42)
    const gap12 = s1 - s2
    const gap23 = top2 ? s2 - (top3 ? s3 : med) : 0
    const lift1 = s1 - med
    const lift2 = top2 ? s2 - med : -1
    const flatSmear = pool.length >= 6 && gap12 < 0.01 && s1 - s4 < 0.08

    if (chosen.length && !weak) {
      const top = distinct(chosen).slice(0, max)
      const kept =
        pool.length >= 4
          ? top.filter((n) => {
              const bi = biById.get(n.id)
              if (bi === undefined) return true
              return !(bi - med < 0.045 && bi < 0.58)
            })
          : [...top]

      if (kept.length === 2) {
        const b0 = biById.get(kept[0].id) ?? 0
        const b1 = biById.get(kept[1].id) ?? 0
        // Check original note summary presence before hideDetail stripped summary on `chosen`.
        const hasSum0 = !!byId.get(kept[0].id)?.summary
        const hasSum1 = !!byId.get(kept[1].id)?.summary
        const swapMargin = !hasSum0 && hasSum1 ? 0.08 : 0.02
        if (b1 - b0 >= swapMargin) return { chosen: [kept[1], kept[0]], weak: false }
      }
      return { chosen: kept, weak: false }
    }

    const floor = isLong ? 0.61 : 0.525
    const minLift = isLong ? 0.16 : 0.13
    const minGap = isLong ? 0.04 : 0.025

    const smallExtra = pool.length === 2 ? 0.04 : 0
    const clear1 = s1 >= floor + smallExtra && lift1 >= minLift + (pool.length === 2 ? 0.02 : 0) && gap12 >= minGap + (pool.length === 2 ? 0.015 : 0)
    const clearPair = !isLong && pool.length >= 3 && top2 && s1 >= floor + 0.03 && s2 >= floor + 0.01 && lift2 >= minLift && gap23 >= 0.045

    if (chosen.length) {
      const jsTop = distinct(chosen).slice(0, max)
      const jsKept = jsTop.filter((n) => {
        const bi = biById.get(n.id)
        if (bi === undefined) return false
        if (flatSmear) return false
        return bi >= (isLong ? 0.56 : 0.49) && bi - med >= (isLong ? 0.12 : 0.09) && s1 - bi <= 0.05
      })
      const ids = jsKept.map((n) => n.id)
      if (clear1 && !ids.includes(top1.n.id)) ids.unshift(top1.n.id)
      ids.sort((a, b) => (biById.get(b) ?? 0) - (biById.get(a) ?? 0))
      return { chosen: ids.slice(0, max).map((id) => byId.get(id)).filter(Boolean), weak: true }
    }

    if (clear1) return { chosen: [top1.n], weak: true }
    if (clearPair) return { chosen: [top1.n, top2.n].slice(0, max), weak: true }
    return { chosen: [], weak: true }
  }
})()
