// Appended to QuickJS main.js only when packaged with native.programs (ThreadTail v2 local/release builds).
// Implements single-model (23MB bge-small-zh) cached-vector recall, reranking & noise filtering,
// plus first-time home-page mode onboarding and one-click switching between enhanced (~51 MiB) and classic (0 RAM).
;(() => {
  const WARM_WAIT_MS = 120
  const COLD_HOOK_WAIT_MS = 320
  /** Counted from the start of the hook. Kettu allows 500 ms, which includes loading this script. */
  const HOOK_CEILING_MS = 400
  /** The latest moment for a request to go out. Later ones would hardly be answered in time. */
  const LATEST_SEND_MS = 280
  /** A scoring or a start that takes longer than this is not worth waiting for. */
  const STUCK_MS = 10_000
  const IDLE_MS = 5 * MINUTE
  const MAX_DOCS = 100
  const MAX_DOC_CHARS = 500
  const MAX_UTF8_BYTES = 1800
  /** As many texts as the worker caches. */
  const MAX_WARMED_TRACK = 256
  /** How long the worker may take to confirm that it dropped a text. Then it is stopped instead. */
  const TRIM_MS = 1000

  let requested = false
  let ready = false
  /** Whether a process may still be there, whatever the two above say: Kettu can tell of the end of an
   * earlier worker after the next start. Only a stop or an end of its own settles it. */
  let launched = false
  /** Counts the starts and stops, so that a late answer to an earlier one changes nothing. */
  let life = 0
  /** Why it is not tried again by itself. `unsupported`: no program for this computer. `down`: Kettu keeps
   * it down after repeated ends. `failed`: anything else before it was ready.
   * @type {'' | 'unsupported' | 'down' | 'failed'} */
  let trouble = ''
  let retryAfter = 0
  let startedAt = 0
  /** Questions that wait for a worker to be ready. They look again at every start, stop and end.
   * @type {Set<() => void>} */
  const waiting = new Set()
  /** What the home page showed last, to redraw it only for a change. */
  let shown = ''
  let serial = 0
  let idle = 0
  /** @type {Promise<void> | null} */
  let stopPromise = null
  /** @type {Set<string>} */
  const warmedDocs = new Set()
  /** Every text this worker was sent and may still hold, with its note and what that said at the time.
   * @type {Map<string, { note: Note, said: string }>} */
  const held = new Map()
  /** @param {Note} note */
  const saying = (note) => [note.title, note.summary, note.words].join('\n')
  /** Requests to drop texts that are not confirmed yet: how many go, and how many have to be left.
   * @type {Map<number, { forgot: number, cached: number, timer: number }>} */
  const trims = new Map()
  /** Whether this worker can drop single texts. One that can says so with its scores. */
  let trimmable = false
  /** `preferenceRevision` when this worker was started. */
  let startRevision = 0
  const cache = createVectorCache(documentText)
  let model = ''
  let legacy = false
  /** @type {{ id: number, background: boolean, finish: (scores: number[] | null) => void, receive: (message: any) => void } | null} */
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
    model = ''
    foregroundUntil = 0
    warmedDocs.clear()
    held.clear()
    for (const { timer } of trims.values()) clearTimeout(timer)
    trims.clear()
    trimmable = false
    pending?.finish(null)
    news()
  }

  function news() {
    for (const look of [...waiting]) look()
  }

  /** @returns {'unsupported' | 'down' | 'failed' | 'running' | 'starting' | 'cooling' | 'idle'} */
  function status() {
    if (trouble) return trouble
    if (requested) return ready ? 'running' : 'starting'
    return Date.now() < retryAfter ? 'cooling' : 'idle'
  }

  function redraw() {
    if (shown && shown !== status()) void kettu.call('views.refresh', { view: 'home' }).catch(() => {})
  }

  async function stop() {
    if (stopPromise) return stopPromise
    const running = requested || launched
    life++
    reset()
    if (!running) return
    stopPromise = (async () => {
      try {
        await kettu.call('native.stop')
        launched = false
      } catch {
        console.warn('Could not stop the local ranking process')
      } finally {
        stopPromise = null
      }
    })()
    return stopPromise
  }

  stopLocal = stop

  /** The worker keeps its other vectors, so the next first message needs no new ones. Its count of what is
   * left has to match ours. Any doubt ends it, as does a change of settings since its start.
   * @param {State} state */
  trimLocal = (state) => {
    if (!requested && !launched) return
    if (model) return // No legacy LRU. The caller also removes the entry in both JS tiers.
    if (!ready || !trimmable || startRevision !== preferenceRevision || held.size > MAX_WARMED_TRACK) return void stop()
    // What a note that is still there said before a new title or summary goes as well. With nothing to drop
    // the count is still compared.
    const texts = [...held].filter(([, { note, said }]) => !current(state, note) || saying(note) !== said).map(([text]) => text)
    for (const text of texts) {
      held.delete(text)
      warmedDocs.delete(text)
    }
    const id = ++serial
    trims.set(id, { forgot: texts.length, cached: held.size, timer: setTimeout(() => void stop(), TRIM_MS) })
    // The worker answers in order: what it is still scoring is dropped after that, not missed.
    kettu.call('native.send', { id, forget: texts }).catch(() => { if (trims.has(id)) void stop() })
  }

  function keepAlive(until = Date.now() + IDLE_MS) {
    clearTimeout(idle)
    const mine = life
    const expire = () => {
      if (life !== mine) return
      if (pending || foreground) {
        idle = setTimeout(expire, 1000)
        return
      }
      void stop()
    }
    idle = setTimeout(expire, Math.max(0, Math.max(until, foregroundUntil) - Date.now()))
  }

  /** Whether the worker may run now: chosen, of use with the current settings, and with a project to serve.
   * @param {import('../vendor/plugin-api/index.d.ts').SessionInfo} [session] */
  async function allowed(session) {
    for (;;) {
      const revision = preferenceRevision
      const at = life
      const st = await load()
      if (!(await isLocalEnabled(st))) return false
      if (session ? !currentReceiver(st, session.id, keyOf(session)) : !Object.keys(st.projects).length) return false
      const [attach, adaptive, semantic, strict] = await Promise.all([
        on('attach', true),
        on('adaptive', true),
        on('semantic', true),
        on('onlyRelated', false),
      ])
      // Look again after a stop: switching off on the home page changes no setting.
      if (revision === preferenceRevision && at === life) return attach && adaptive && semantic && !strict
    }
  }

  /** @returns {Promise<boolean>} Whether a worker runs or is on its way. */
  async function start() {
    if (stopPromise) {
      await stopPromise
      if (!(await allowed().catch(() => false))) return false
    }
    if (requested) return true
    if (trouble || Date.now() < retryAfter) return false
    const mine = ++life
    requested = launched = true
    startedAt = Date.now()
    startRevision = preferenceRevision
    keepAlive()
    redraw()
    try {
      await kettu.call('native.start')
    } catch (error) {
      // Stopping it, or its own end, also rejects a start that is still under way.
      if (mine !== life || !requested) return requested
      launched = false
      reset()
      const said = String(error)
      trouble = /brings no program for this computer/i.test(said) ? 'unsupported'
        : /stays down until the user/i.test(said) ? 'down' : 'failed'
      redraw()
      if (trouble === 'unsupported') await remember(true).catch(() => {})
    }
    return requested
  }

  /** Waits for a ready worker until the given time and starts one if there is none. In Kettu the first
   * message comes right after its chat, so it always finds the worker still starting. A stop on the way,
   * such as for a note over the limit, only costs time. Whether the question may still be asked is checked
   * at every turn, last of all when the worker is ready.
   * @param {number} until @param {() => Promise<boolean>} permitted */
  async function awake(until, permitted) {
    while (await permitted()) {
      if (ready) return true
      const left = until - Date.now()
      if (left <= 0 || (requested && Date.now() - startedAt > STUCK_MS)) return false
      const again = await new Promise((resolve) => {
        /** @param {boolean} more */
        const done = (more) => {
          clearTimeout(timer)
          waiting.delete(look)
          resolve(more)
        }
        const look = () => done(true)
        const timer = setTimeout(() => done(false), left)
        waiting.add(look)
        void start().then((coming) => { if (!coming) done(false) })
      })
      if (!again) return false
    }
    return false
  }

  /** Keeps that this computer has no engine, so the home page is right before the first try of each run.
   * @param {boolean} missing */
  async function remember(missing) {
    const st = await load()
    if (!!st.noEngine === missing) return
    if (missing) st.noEngine = true
    else delete st.noEngine
    await save()
  }

  /** The worker is ready: after a start of ours, or because the user started it on Kettu's page of this
   * plugin once ours had failed. That one is taken over as if it were ours, or ended if it may not run. */
  async function welcome(/** @type {any} */ message) {
    // A worker that is being stopped may still have said so.
    if (stopPromise) return
    const adopted = !requested
    const mine = adopted ? ++life : life
    if (adopted) startRevision = preferenceRevision
    model = message.embed === true && message.dim === 512 && message.fmt === 'q16' &&
      typeof message.modelRevision === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(message.modelRevision)
      ? message.modelRevision : ''
    legacy = !model
    if (model) cache.bind(model)
    requested = ready = launched = true
    trouble = ''
    retryAfter = 0
    if (adopted) keepAlive()
    news()
    redraw()
    if (adopted && !(await allowed().catch(() => false)) && mine === life) await stop()
    await remember(false).catch(() => {})
  }

  kettu.on('native.message', async ({ message }) => {
    if (message && typeof message === 'object' && 'ready' in message && message.ready === true) return welcome(message)
    if (!requested) return
    // Worker replies `null` when a request fails JSON/size validation: fail this single call
    // immediately without killing the worker or imposing a 60s cooldown.
    if (message === null) {
      pending?.finish(null)
      // Which request it refused is not said.
      if (trims.size) void stop()
      return
    }
    if (typeof message !== 'object' || !('id' in message)) return
    const trim = trims.get(Number(message.id))
    if (trim) {
      clearTimeout(trim.timer)
      trims.delete(Number(message.id))
      if (!('forgot' in message && 'cached' in message) || message.forgot !== trim.forgot || message.cached !== trim.cached) void stop()
      return
    }
    if (pending && message.id === pending.id) pending.receive(message)
  })

  kettu.on('native.exited', ({ outcome }) => {
    const wasRequested = requested
    const wasReady = ready
    reset()
    // Ended by this script or by the user. The end of an earlier worker can arrive after the next start:
    // the ready message of that one takes it up again. Should it never come, it is still released.
    if (outcome === 'stopped') {
      if (wasRequested) keepAlive()
      return redraw()
    }
    launched = false
    if (outcome === 'down') trouble = 'down'
    else if (wasRequested) {
      // Exited before ready (e.g. macOS Gatekeeper / missing library): stop auto-retrying
      // to avoid repeated system prompts and surface retry on the home view.
      if (!wasReady) trouble = 'failed'
      else retryAfter = Date.now() + MINUTE
    }
    redraw()
  })

  /** @param {import('../vendor/plugin-api/index.d.ts').SessionInfo} [session] */
  async function warmIfEnabled(session) {
    if (stopPromise) await stopPromise
    if (requested || trouble || Date.now() < retryAfter) return
    if (await allowed(session)) await start()
  }

  kettu.on('settings.changed', async ({ key, value }) => {
    // What was allowed into the worker before may not stay there. The next chat starts a new one.
    if (['attachSummary', 'matchKeywords', 'summarize'].includes(key) && value === false) {
      const forbidden = key === 'summarize' ? 6 : key === 'matchKeywords' ? 4 : 2
      await Promise.all([cache.invalidate((_, row) => !!(row.f & forbidden)), stop()])
      return
    }
    if (!['attach', 'adaptive', 'semantic', 'onlyRelated', 'localModel'].includes(key)) return
    if (key === 'localModel') {
      const enabled = await isLocalEnabled()
      trouble = ''
      if (enabled) {
        retryAfter = 0
        await warmIfEnabled()
        backfill()
      } else await disableLocal()
      await kettu.call('views.refresh', { view: 'home' }).catch(() => {})
      return
    }
    if (key === 'onlyRelated' ? value === true : value === false) return stop()
    retryAfter = 0
    await warmIfEnabled()
  })

  // Prewarm worker on new user sessions in opted-in projects without sending query or note data.
  kettu.on('session.created', async ({ session }) => {
    if (requested || trouble || session.origin !== 'user' || TEMPORARY.test(session.title ?? '')) return
    await warmIfEnabled(session)
  })

  // First-time onboarding card + ongoing compact mode switcher on the plugin home view.
  localModeBlocks = async (state, zh) => {
    const [settingMode, semanticOn, strictOn, attachOn, adaptiveOn] = await Promise.all([
      localSettingMode(),
      on('semantic', true),
      on('onlyRelated', false),
      on('attach', true),
      on('adaptive', true),
    ])
    shown = status()
    if (shown === 'idle' && state.noEngine) shown = 'unsupported'
    if (cache.incomplete) return [{ type: 'notice', tone: 'warning',
      text: zh ? '本机向量缓存清理未完成，将重试。' : 'Local vector cleanup incomplete. Will retry.' }]
    if (!semanticOn || strictOn) return []

    const enabled = settingMode === 'on' || (settingMode === 'ask' && state.localMode === 'on')
    const locked = settingMode !== 'ask'

    if (enabled && shown === 'unsupported') {
      return [
        {
          type: 'notice',
          id: 'local-mode-unsupported',
          tone: 'info',
          title: zh ? '此电脑不支持本地语义引擎' : 'No local semantic engine for this computer',
          text: (zh
            ? '安装包里没有适用于当前系统或处理器的引擎，目前支持 Linux (x64/arm64)、Apple Silicon Mac 与 Windows (x64)。本地语义增强未启动，正在使用原版极简模式，其他功能不受影响。'
            : 'This package has no engine for the current system or processor. Linux (x64/arm64), Apple Silicon Macs and Windows (x64) are supported. Semantic enhancement is not running. Classic matching is in use, and everything else works as usual.') +
            (locked ? (zh ? '可在插件设置的「本地召回模式」中改为原版极简模式。' : ' You can set “Local recall mode” to Classic in plugin settings.') : ''),
          ...(locked ? {} : { actions: [{ id: 'localModeOff', label: zh ? '切换为原版极简模式' : 'Switch to classic mode', primary: true }] }),
        },
      ]
    }

    if (enabled && trouble) {
      return [
        {
          type: 'notice',
          id: 'local-mode-failed',
          tone: 'warning',
          title: zh ? '本地语义引擎未能启动' : 'Local semantic engine could not start',
          text: trouble === 'down'
            ? zh
              ? '本地引擎短时间内多次意外退出，Kettu 已暂停它。当前使用原版纯 JS 匹配。请在 Kettu 的插件详情页手动启动，成功后会自动接回。'
              : 'The local engine kept ending, so Kettu holds it down. Classic pure-JS matching is active. Start it on this plugin’s page in Kettu, and it is picked up again automatically.'
            : zh
              ? '本地引擎启动失败或在就绪前退出，当前已自动回退为原版纯 JS 匹配，不会反复自动重试。若在 macOS 上被系统拦截，请在「系统设置 › 隐私与安全性」放行后点下方重试。也可在 Kettu 的插件详情页手动启动，成功后会自动接回。'
              : 'The local engine did not start or exited before becoming ready. Classic pure-JS matching is active with no repeated auto-retries. On macOS, allow the app in System Settings › Privacy & Security, then retry below. You can also start it on this plugin’s page in Kettu, and it is picked up automatically.',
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
          title: zh ? '首次使用：选择本地召回模式' : 'First-time setup: Choose recall mode',
          text: zh
            ? '可选启用内置 23 MB 中文语义模型，提升中文口语换说法与纯标题召回（如旧会话《登录接口限流》，直接问「接口老是被人刷怎么办」也能命中）。默认只处理中文首句，追问详情需单独开启。运行时约占 50 MB 内存，空闲自动退出。会在本机后台补算并保存笔记向量，不联网，关闭增强时清除。\n更在意零额外内存可选「原版极简模式」（不启动本地进程）。未选前默认关闭，随时可切换。'
            : 'Optional 23 MB on-device Chinese semantic model improves Chinese paraphrase and title-only recall (~50 MB while active, exits on idle, no network access). Note vectors are computed in the background and stored locally until removed or switched off. Chinese follow-ups require a separate opt-in. English still matches literally.\nPrefer zero extra RAM? Choose Classic mode (worker never starts). Off until chosen; switch anytime.',
          actions: [
            {
              id: 'localModeOn',
              label: zh ? '开启本地语义增强（推荐 · 约 50 MB）' : 'Enable local semantic model (~50 MB)',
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

    // Say what the engine does right now. Being chosen does not mean that it runs.
    const waits = !Object.keys(state.projects).length
      ? zh ? '尚未勾选项目，引擎不会启动' : 'no project is selected, so the engine stays off'
      : !attachOn || !adaptiveOn
        ? zh ? '「附加旧会话线索」或「按话题智能召回」已关闭，引擎不会启动' : '“Chat recall” or “Match the topic” is off, so the engine stays off'
        : shown === 'starting'
          ? zh ? '引擎正在启动，就绪前使用原版匹配' : 'the engine is starting, with classic matching until it is ready'
          : shown === 'cooling'
            ? zh ? '引擎刚才意外退出，暂用原版匹配，约 1 分钟后随新会话重试' : 'the engine ended unexpectedly, with classic matching until a new chat retries in about a minute'
            : shown === 'idle'
              ? zh ? '引擎当前未运行，已勾选项目的语义匹配或后台补算会启动它' : 'the engine is idle and starts for semantic matching or local indexing in a selected project'
              : ''
    const statusText = enabled
      ? waits
        ? zh ? `已选择本地语义增强，${waits}` : `Local semantic enhancement chosen; ${waits}`
        : zh
          ? '已开启本地语义增强（仅中文，运行约 50 MB，空闲退出，笔记向量保存在本机）'
          : 'Local semantic enhancement on (Chinese only, ~50 MB while active, note vectors saved locally)'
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
            ? `当前状态：${statusText}。笔记向量会在本机保存，关闭增强后清除并停止进程。`
            : `Current mode: ${statusText}. Note vectors are stored locally. Turning off clears them and stops the worker.`,
      },
    ]
    if (!locked) {
      inner.push({
        type: 'buttons',
        actions: [
          enabled
            ? { id: 'localModeOff', label: zh ? '切换为原版极简模式（0 额外内存）' : 'Switch to classic mode (0 extra RAM)' }
            : { id: 'localModeOn', label: zh ? '开启本地语义增强（约 50 MB）' : 'Enable local semantic model (~50 MB)', primary: true },
        ],
      })
    }
    return [
      {
        type: 'disclosure',
        id: 'local-mode-panel',
        title: zh ? '本地召回模式' : 'Local recall mode',
        note: enabled ? waits ? (zh ? '增强模式 · 未运行' : 'Enhanced · not running') : (zh ? '增强模式 · ~50 MB' : 'Enhanced · ~50 MB') : (zh ? '原版极简 · 0 内存' : 'Classic · 0 RAM'),
        blocks: inner,
      },
    ]
  }

  /** What came of a start, for the notice after a click. @param {State} state @param {boolean} zh */
  function outcomeText(state, zh) {
    if (trouble === 'unsupported') return zh ? '此电脑不支持本地语义引擎，继续使用原版极简模式。' : 'No local engine for this computer. Classic matching stays in use.'
    if (trouble) return zh ? '本地语义引擎未能启动，暂用原版匹配。处理办法见插件首页。' : 'The local engine could not start. Classic matching is in use. See the home page for what to do.'
    if (ready) {
      return zh ? '已开启本地语义增强（运行约 50 MB，空闲退出，笔记向量保存在本机）。' : 'Local semantic enhancement enabled (~50 MB while active, note vectors saved locally).'
    }
    if (requested) return zh ? '已选择本地语义增强，引擎正在启动，就绪前使用原版匹配。' : 'Local semantic enhancement chosen. The engine is starting, with classic matching until it is ready.'
    if (!Object.keys(state.projects).length) return zh ? '已选择本地语义增强。勾选项目后，引擎才会启动。' : 'Local semantic enhancement chosen. The engine starts once a project is selected.'
    return zh ? '已选择本地语义增强，引擎当前未运行，原因见插件首页。' : 'Local semantic enhancement chosen. The engine is not running now. See the home page for why.'
  }

  handleLocalModeAction = async (action, state, zh) => {
    if (action === 'localModeRetry') {
      trouble = ''
      retryAfter = 0
      await warmIfEnabled()
      return { notice: outcomeText(state, zh) }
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
    trouble = ''
    await save()
    if (next === 'on') {
      retryAfter = 0
      await warmIfEnabled()
      backfill()
      return { notice: outcomeText(state, zh) }
    }
    await disableLocal()
    if (cache.incomplete) return cleanupResult(zh)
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

  /** @param {Note} n */
  function documentText(n) {
    return safeUtf8(cut(hide([n.title, n.summary, n.words].filter(Boolean).join(' ')).trim(), MAX_DOC_CHARS))
  }

  /** @param {Note} n @param {Note} source @param {string} text */
  function vectorInput(n, source, text) {
    const f = 1 | (n.summary ? 2 : 0) | (n.words ? 4 : 0)
    const h = vectorHash(text)
    const reusable = !(n.transientWords && n.words) && n.title === source.title &&
      (!n.summary || n.summary === source.summary) && (!n.words || n.words === source.words)
    const data = reusable ? cache.get(n.id, n.project, h, f) : null
    return { source, said: saying(source), text, f, h, reusable, data }
  }

  /** A hook timeout only detaches the caller. Its response still belongs to
   * this slot until it arrives, the worker exits, or the watchdog fires.
   * @param {object} payload @param {number} started @param {boolean} cold
   * @param {boolean} background @param {(message: any) => number[] | null} accept
   * @returns {Promise<number[] | null>} */
  function requestScores(payload, started, cold, background, accept) {
    const id = ++serial
    const left = HOOK_CEILING_MS - (Date.now() - started)
    if (!ready || pending || (!background && Date.now() - started > LATEST_SEND_MS)) return Promise.resolve(null)
    if (!background) {
      foregroundUntil = Date.now() + IDLE_MS
      keepAlive(foregroundUntil)
    }
    return new Promise(resolve => {
      let hookTimer = 0, stuckTimer = 0
      const entry = {
        id, background,
        /** @param {any} message */
        receive(message) { entry.finish(accept(message)) },
        /** @param {number[] | null} scores */
        finish(scores) {
          clearTimeout(hookTimer)
          clearTimeout(stuckTimer)
          if (pending !== entry) return
          pending = null
          if (!background && ready && model) {
            foregroundUntil = Date.now() + IDLE_MS
            keepAlive(foregroundUntil)
          }
          resolve(scores)
          news()
        },
      }
      if (!background) {
        hookTimer = setTimeout(() => resolve(null), Math.min(left, cold ? COLD_HOOK_WAIT_MS : WARM_WAIT_MS))
      }
      const fail = () => {
        if (pending !== entry) return
        entry.finish(null)
        retryAfter = Date.now() + MINUTE
        void stop()
      }
      stuckTimer = setTimeout(fail, STUCK_MS)
      pending = entry
      kettu.call('native.send', { id, ...payload }).catch(fail)
    })
  }

  /** @param {number} until */
  function waitForSlot(until) {
    return new Promise(resolve => {
      const done = () => {
        waiting.delete(check)
        clearTimeout(timer)
        resolve(undefined)
      }
      const check = () => { if (!pending) done() }
      const timer = setTimeout(done, Math.max(0, until - Date.now()))
      waiting.add(check)
      check()
    })
  }

  /** @param {State} state @param {ReturnType<typeof vectorInput>[]} rows
   * @param {string} query Empty only for background work. @param {number} started */
  function embed(state, rows, query, started) {
    const generation = cache.epoch, at = life, revision = preferenceRevision
    const missing = rows.filter(row => !row.data)
    const texts = missing.map(row => row.text)
    if (query) texts.unshift(query)
    if (!texts.length) return Promise.resolve([])
    // All ordinary strings fit (101 * 1800 bytes). Bound the exceptional
    // expansion of controls, quotes and backslashes in the worker's JSON line.
    let bytes = 128
    for (const t of texts) bytes += 3 + 3 * t.length + 5 * (t.match(/[\x00-\x1f"\\]/g)?.length ?? 0)
    if (bytes > 262144) return Promise.resolve(null)
    return requestScores({ embed: texts }, started, !!missing.length, !query, message => {
      if (generation !== cache.epoch || revision !== preferenceRevision || at !== life || !model ||
          !Array.isArray(message.vecs) || message.vecs.length !== texts.length ||
          rows.some(({ source, said }) => !current(state, source) || saying(source) !== said)) return null
      const values = message.vecs.map(decodeQ16)
      if (values.includes(null)) return null
      // Validate the entire response before admitting any row. The query is
      // never a cache candidate, even if it equals one of the documents.
      for (const [i, row] of missing.entries()) {
        const data = values[i + (query ? 1 : 0)]
        row.data = data
        if (row.reusable) cache.put(row.source.id, { project: row.source.project, h: row.h, f: row.f, data })
      }
      return query ? rows.map(row => dotQ16(values[0], /** @type {Int16Array} */ (row.data))) : []
    })
  }

  /** Legacy workers keep their own bounded cache.
   * @param {string} qText @param {string[]} docTexts @param {number} started */
  function scoreBatch(qText, docTexts, started) {
    const cold = docTexts.some(d => !warmedDocs.has(d))
    return requestScores({ q: qText, docs: docTexts }, started, cold, false, message => {
      trimmable = Number.isInteger(message.cached)
      if (!Array.isArray(message.scores) || message.scores.length !== docTexts.length ||
          !message.scores.every(Number.isFinite)) return null
      for (const d of docTexts) {
        warmedDocs.delete(d)
        if (held.has(d)) warmedDocs.add(d)
      }
      while (warmedDocs.size > MAX_WARMED_TRACK) {
        const oldest = warmedDocs.keys().next().value
        if (oldest === undefined) break
        warmedDocs.delete(oldest)
      }
      return message.scores
    })
  }

  const BG_CHUNK = 2
  const BG_IDLE_MS = 30_000
  const BURST_MS = 2 * MINUTE
  let foreground = 0, foregroundUntil = 0
  let lastRound = -Infinity
  let filling = false, fillAll = false, checkedChoice = false
  const fillIds = new Set()
  /** @type {null | (() => void)} */
  let resume = null

  // Coalesce requests across a wake, manual writes and enabling the model.
  // Only ids wait in this queue. Rebuild authorized inputs from live notes.
  /** @param {string[]} [ids] */
  function backfill(ids) {
    if (ids) for (const id of ids) fillIds.add(id)
    else fillAll = true
    if (filling) return
    filling = true
    void (async () => {
      try {
        while (fillAll || fillIds.size) {
          const selected = fillAll ? null : new Set(fillIds)
          fillAll = false
          fillIds.clear()
          await fillRound(selected)
        }
      } catch {
        console.warn('Local vector backfill deferred')
      } finally {
        filling = false
      }
    })()
  }

  /** @param {Set<string> | null} selected */
  async function fillRound(selected) {
    if (cache.incomplete) await cache.flush(true)
    if (legacy || trouble || Date.now() < retryAfter || cache.incomplete) return
    const state = await load()
    const revision = preferenceRevision, generation = cache.epoch
    const valid = () => revision === preferenceRevision && generation === cache.epoch
    // The plugin may have exited between saving the user's choice and
    // deleting the separate vector key. Reconcile once, even when disabled.
    if (!checkedChoice) {
      const enabled = await isLocalEnabled(state)
      if (!valid()) return
      checkedChoice = true
      if (!enabled) {
        await cache.invalidate(() => true)
        return
      }
    }
    if (!await allowed() || !valid()) return
    const [summaries, show, keywords, days, count] = await Promise.all([
      on('summarize', true), on('attachSummary', true), on('matchKeywords', true),
      number('keepDays', 14), number('keepCount', 30),
    ])
    if (!valid()) return
    await cache.prime(state, 1 | (summaries && show ? 2 : 0) | (summaries && keywords ? 4 : 0))
    let began = false, burst = false, worker = 0
    try {
      for (const project of Object.keys(state.projects)) {
        if (!valid()) return
        if (selected && ![...selected].some(id => state.notes[id]?.project === project)) continue
        const notes = await available(state, project, '', summaries, false, days, count, Date.now())
        // A recent turn is still waiting for its summary. Encoding its bare
        // title now would wake the worker a second time for the same turn.
        const candidates = notes.filter(n => !n.active && !(summaries && n.dirty) && (!selected || selected.has(n.id)))
        while (candidates.length && valid()) {
          // No request may overtake a user, even one still checking the session list.
          if (foreground) await new Promise(resolve => { resume = () => resolve(undefined) })
          if (pending) await waitForSlot(Date.now() + STUCK_MS)
          if (!valid() || pending || legacy) return
          if (foreground) continue
          const rows = []
          while (candidates.length && rows.length < BG_CHUNK) {
            const n = candidates.shift()
            if (!n || !current(state, n.source)) continue
            if (!show) n.summary = ''
            if (!keywords || n.transientWords) n.words = ''
            const text = documentText(n)
            if (!text) continue
            const row = vectorInput(n, n.source, text)
            if (!row.data && row.reusable) rows.push(row)
          }
          if (!rows.length) continue
          if (!ready && !(await awake(Date.now() + STUCK_MS, async () => valid() && await allowed() && valid()))) return
          if (!ready || !model || !valid()) return
          // Startup or a foreground request could have filled this chunk.
          if (foreground || pending) {
            backfill()
            return
          }
          const missing = rows.filter(r => !cache.get(r.source.id, project, r.h, r.f))
          if (!missing.length) continue
          if (!began) {
            began = true
            worker = life
            burst = Date.now() - lastRound <= BURST_MS
          }
          if (worker !== life || !await embed(state, missing, '', Date.now())) return
        }
      }
    } finally {
      if (began && worker === life && ready) {
        lastRound = Date.now()
        keepAlive(lastRound + (burst ? BURST_MS : BG_IDLE_MS))
        await cache.flush()
      }
    }
  }

  async function disableLocal() {
    lastRound = -Infinity
    fillIds.clear()
    fillAll = false
    await Promise.all([cache.invalidate(() => true), stop()])
  }

  localVectors = {
    clean(state, kind, moved) {
      return cache.invalidate((id, row) => {
        const note = state.notes[id]
        return kind === 'all' || id === moved || !note || !current(state, note) ||
          note.project !== row.project || (kind === 'details' && !!(row.f & 6))
      })
    },
    changed(id) { void cache.invalidate(key => key === id, false) },
    incomplete: () => cache.incomplete,
    foreground() {
      foreground++
      return () => {
        if (--foreground === 0 && resume) {
          const go = resume
          resume = null
          go()
        }
      }
    },
    prepare(state, project, id, mask, revision) {
      if (!Object.values(state.notes).some(n => n.project === project && n.id !== id && !n.dull)) return
      void isLocalEnabled(state).then(enabled => {
        if (!enabled || revision !== preferenceRevision || !currentReceiver(state, id, project)) return
        if (!legacy) void cache.prime(state, mask)
        if (!requested) void start()
      })
    },
    backfill,
  }

  // A name written as one: with a digit, as in "game7", or with a capital, as in "Arc".
  const PROPER = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{2})(?:[A-Za-z]+\d|[A-Z])/

  /** Whether a question says enough to be compared by meaning alone. The classic pass has the same floor
   * for characters that carry meaning. What is left of "vim 怎么退出" without the name fits any note.
   * "game7 的 arc 版更新了吗" is as short, but its names tell exactly what is meant. The caller drops every
   * note without them that only seems alike. Some Chinese has to be left, since the model knows little else.
   * @param {string} text */
  function tellsEnough(text) {
    const { count } = embedding(text)
    if (count < 3) {
      const { names } = dissect(text)
      if (!count || !names.size || (names.size < 2 && !PROPER.test(text))) return false
    }
    return !bareMention(text)
  }

  /** @param {FallbackReason} reason @returns {Refinement} */
  const fallback = reason => ({ kind: 'fallback', reason })
  /** @type {Refinement} */
  const classic = { kind: 'classic' }

  // Only an eligible question whose model was unavailable needs the stricter fallback.
  // `literal` has the ids the classic pass found by a technical name or by two separate points.
  refineLocal = async (query, rawInput, notes, chosen, weak, literal, max, started, live, state) => {
    const result = await scoreLocal(query, rawInput, notes, started, live, state, false)
    if (result.kind !== 'rated') return result
    const { pool, scores, isLong, qText } = result
    const wholeInput = normalized(qText) === normalized(hide(rawInput || query))
    return { kind: 'scored', ...decide(pool, scores, chosen, weak, literal, max, isLong, qText, started, wholeInput) }
  }

  // On a trade-off question a single topical phrase may be all we get.
  // The same distinctive phrase must appear in the title AND the current
  // summary. Overlapping word pairs still only justify a title, never details.
  function tradeoffTopic(text, n, kept) {
    if (text.length > 60 || !/优化|改进|加速|提升|缩短|降低/.test(text) ||
        !/代价|成本|收益|取舍|副作用|划算|值得/.test(text)) return false
    return [...text.matchAll(/(?=([\u3400-\u9fff]{3}))/g)].some(([, phrase]) =>
      kept.includes(phrase.slice(0, 2)) && kept.includes(phrase.slice(1)) &&
      n.title.includes(phrase) && n.summary.includes(phrase) && tellingChars(phrase).size >= 2)
  }

  // A second high score often repeats the first subject. Require separate
  // words on opposite sides of a conjunction, each naming just one title.
  // Keywords never count here. For details the two words must also occur
  // in their respective current summaries.
  function separateTopics(question, a, b, details) {
    const parts = normalized(question).split(/以及|还有|和|与|跟|、/)
    if (parts.length < 2) return false
    // 上 and 下 normally break words, but here they distinguish periods.
    const points = text => new Set([...terms(text), ...(text.match(/[上中下]旬|[上下]半年/g) ?? [])])
    const requested = parts.map(part => [...points(part)].filter(t =>
      t && !VAGUE.has(t) && !ASPECTS.has(t) && !CIRCUMSTANCES.has(t) &&
      !COMMON_NAMES.has(t) && !/^\d/.test(t)))
    const names = (note, other) => {
      const rival = points(visibleText(other))
      const title = points(note.title), summary = points(note.summary)
      return requested.map(part => part.some(t =>
        !rival.has(t) && title.has(t) && (!details || summary.has(t))))
    }
    const left = names(a, b), right = names(b, a)
    return left.some((hit, i) => hit && right.some((other, j) => other && i !== j))
  }

  // Compare a short list of fresh, independently anchored notes.
  refineFollow = async (text, notes, first, max, started, live, state, tentative) => {
    if (!notes.some(n => n.id === first) || !await isLocalEnabled(state) || !live()) return []
    const clean = hide(text).trim()
    if (clean !== proseOf(clean).trim() || skipAutomatic(clean)) return []
    const wanted = terms(clean)
    const proofFor = proofOf(clean, dissect(clean), new Map())
    const multiple = !tentative && max > 1 && /以及|还有|分别|各自|和|与|、|两[个条次]/.test(clean)
    const candidates = []
    for (const n of notes) {
      if (!multiple && n.id !== first) continue
      if (Date.now() - started > LATEST_SEND_MS) return []
      const shown = visibleText(n)
      const title = new Set(terms(n.title)), summary = new Set(terms(n.summary))
      const proof = proofFor(n.title, shown)
      const hits = shared(shown, wanted, new Set([...title, ...summary]), () => true, new Map(), proof)
      const kept = [...hits.kept].filter(t => !VAGUE.has(t) && !ASPECTS.has(t) && !CIRCUMSTANCES.has(t) && !/^\d/.test(t))
      if (kept.length < 2 || !kept.some(t => title.has(t)) || !kept.some(t => summary.has(t))) continue
      if (tentative ? !tradeoffTopic(clean, n, kept) : hits.count < 2) continue
      if (contradicts(clean, n)) continue
      candidates.push({ n, kept })
    }
    const primary = candidates.find(c => c.n.id === first)
    if (!primary || candidates.length > 6) return []
    const leave = localVectors.foreground()
    try {
      const result = await scoreLocal(clean, clean, candidates.map(c => c.n), started, live, state, true)
      if (result.kind !== 'rated' || !live() || result.pool.length !== candidates.length) return []
      const scores = new Map(result.pool.map((n, i) => [n.id, result.scores[i]]))
      const score = c => scores.get(c.n.id)
      if (tentative) return score(primary) >= 0.55 && !conflicts(clean, primary.n) ? [primary.n] : []
      if (score(primary) < 0.60) return []
      const second = candidates.filter(c => c !== primary && !same(primary.n.title, c.n.title) &&
        score(c) >= 0.60 && c.kept.some(t => !primary.kept.includes(t)) &&
        primary.kept.some(t => !c.kept.includes(t)) &&
        separateTopics(clean, primary.n, c.n, false)).sort((a, b) => score(b) - score(a))[0]
      const matches = second ? [primary.n, second.n] : [primary.n]
      // Don't pass a version or product contradiction, even when two titles
      // together (rather than one by itself) are needed to cover the names.
      if (conflicts(clean, { title: matches.map(n => n.title).join(' '), summary: matches.map(n => n.summary).join(' ') })) return []
      return matches
    } finally {
      leave()
    }
  }

  async function scoreLocal(query, rawInput, notes, started, live, state, follow) {
    if (!notes.length || trouble === 'unsupported') return classic

    // Always redact BEFORE truncation and focus() so secrets spanning boundaries never leak.
    const fullRedacted = hide(proseOf(rawInput || query)).trim()
    const rawClean = cut(fullRedacted, QUERY_CHARS).trim()
    const spoken = rawClean.length > 100 ? focus(rawClean) : rawClean
    // Only what is scored gets shorter, after redaction. `rawInput` and `rawClean` stay whole, so whoever
    // compares `qText` with them sees that something was left out, and gives no summary on part of a question.
    // Keep a short request for updates intact so that a score for just
    // the subject is never taken as a vote for the entire request.
    const focused = follow || updateSubject(spoken) ? spoken : comparedPart(spoken)
    const qText = safeUtf8(cut(focused, QUERY_CHARS), MAX_UTF8_BYTES)
    if (follow && normalized(qText) !== normalized(rawInput)) return classic
    if (!qText || !tellsEnough(qText) || /[a-z0-9_]{60}/i.test(qText)) return classic

    let enabled = false
    const permitted = async () => {
      enabled = await isLocalEnabled(state)
      return enabled && live()
    }
    // Only one of several questions that waited together is asked.
    const until = started + LATEST_SEND_MS
    if (!(await awake(until, permitted))) {
      if (!enabled || status() === 'unsupported') return classic
      if (trouble || Date.now() < retryAfter) return fallback('failed')
      return fallback(requested ? 'starting' : 'timeout')
    }
    if (pending?.background) await waitForSlot(until)
    if (!ready || !live()) return fallback('failed')
    if (Date.now() > until) return fallback('timeout')
    if (pending) return fallback('busy')

    const pool = []
    /** @type {string[]} */
    const docTexts = []
    /** @type {Note[]} */
    const sources = []
    for (const n of notes) {
      if (pool.length >= MAX_DOCS) break
      // The list predates the wait above. Never hand a note to the worker that was removed meanwhile:
      // the stop that wiped it may already be over.
      const { source } = /** @type {Note & { source: Note }} */ (n)
      if (!current(state, source)) continue
      const text = documentText(n)
      if (!text) continue
      pool.push(n)
      docTexts.push(text)
      sources.push(source)
    }
    if (!pool.length) return classic
    if (Date.now() > until) return fallback('timeout')
    let scores
    if (model) {
      const rows = pool.map((n, i) => vectorInput(n, sources[i], docTexts[i]))
      // A title+summary comparison must not evict a cached first-turn
      // vector that also includes keywords.
      if (follow) for (const row of rows) row.reusable = false
      scores = await embed(state, rows, qText, started)
    } else {
      for (const [i, text] of docTexts.entries()) {
        held.set(text, { note: sources[i], said: saying(sources[i]) })
      }
      scores = await scoreBatch(qText, docTexts, started)
    }
    if (!live() || !ready) return fallback('failed')
    if (Date.now() - started > HOOK_CEILING_MS) return fallback('timeout')
    // Detaching on timeout leaves the slot occupied until the late reply.
    if (!scores) return fallback(pending ? 'timeout' : 'invalid-response')

    const rawHan = (rawClean.match(/[\u3400-\u9fff]/g) ?? []).length
    const isLong = rawClean.length >= 42 && rawHan >= 22
    return { kind: 'rated', pool, scores, isLong, qText }
  }

  // Which weak match may also give its summary. A model puts another task on the same subject as high as
  // the same task in other words: "卧室窗帘怎么搭配" is nearer to 《卧室纱窗防蚊》 than most questions are to the
  // right note. A clear lead is needed, but only counts when something outside the model agrees with it.

  /** From here on, and with a wide lead, the engine leaves no doubt what the question is about. It still can
   * not tell the opposite side of a matter, which scores as high. */
  const SURE_SCORE = 0.74

  /** Whether the question names something the visible note does not have, or contradicts it.
   * @param {string} question @param {Note} note */
  function conflicts(question, note) {
    const asked = normalized(question)
    const shown = visibleText(note)
    if (terms(asked).some((t) => t && /^[a-z0-9]/.test(t) && !containsName(shown, t))) return true
    const numbers = new Set(shown.match(/\d+(?:\.\d+)*/g))
    return (asked.match(/\d+(?:\.\d+)*/g) ?? []).some((x) => !numbers.has(x)) || contradicts(question, note)
  }

  /** Whether the character table, which knows nothing of the model, also puts this note first, by the title
   * and by the summary. Without the time to compare all notes, the answer is no.
   * @param {string} question @param {Note} note @param {Note[]} pool @param {number} started */
  function tableAgrees(question, note, pool, started) {
    const query = embedding(question)
    if (!query.norm) return false
    /** @param {Note} n */
    const fit = (n) => {
      const [title, second] = noteVectors(n, /** @type {Note & { source: Note }} */ (n).source)
      /** @param {Vector} [field] */
      const to = (field) => field && field.count >= 2 && field.norm ? cosine(query, field) : 0
      const a = to(title)
      const b = n.summary ? to(second) : a * 0.3
      return { least: Math.min(a, b), sum: a + b }
    }
    const own = fit(note)
    if (own.least < 0.2) return false
    for (const n of pool) {
      if (Date.now() - started > HOOK_CEILING_MS) return false
      if (n !== note && fit(n).sum >= own.sum) return false
    }
    return true
  }

  /** A complete update request, without a second task or a pasted quotation.
   * @param {string} text */
  function updateSubject(text) {
    const topic = /^([\u3400-\u9fff]{3,16}?)(?:最近|目前)?有(?:什么|哪些|没有)(?:新(?:的)?)?(?:研究)?(?:进展|进度)[吗呢了？?。]*$/.exec(text)?.[1]
    return topic && tellingChars(topic).size >= 2 ? topic : ''
  }

  /**
   * Whether the best scored note is so clearly meant that its summary may go along with its title.
   * @param {{ n: Note, bi: number }[]} ranked @param {number} med @param {Note[]} pool @param {Note[]} chosen
   * @param {boolean} isLong @param {string} question @param {number} started
   */
  function clearlyMeant(ranked, med, pool, chosen, isLong, question, started) {
    const { n: top, bi: score } = ranked[0]
    // With few notes a lead means little, and in a long text shared words do.
    if (!top.summary || pool.length < 6 || isLong) return false
    // The classic pass found other chats.
    const own = chosen.find((n) => n.id === top.id)
    if (chosen.length && !own) return false
    const lead = score - ranked[1].bi
    const rise = score - med
    if (conflicts(question, top)) return false
    // A short request for news names the subject but no second task. Require
    // that exact subject in both visible fields, and nowhere else in the pool.
    const topic = updateSubject(question)
    const prominent = score >= 0.6 && rise >= 0.22
    const clearTopic = (prominent && lead >= 0.06) || (lead >= 0.12 && score >= 0.55 && rise >= 0.16)
    if (topic && own?.summary && clearTopic &&
        top.title.includes(topic) && top.summary.includes(topic) &&
        !pool.some(n => n.id !== top.id && visibleText(n).includes(topic))) {
      return tableAgrees(question, top, pool, started)
    }
    if (!prominent || lead < 0.12) return false
    const { phrase, names, inTitle, inSummary } = sharedPoints(question, top, pool)
    const sure = lead >= 0.15 && rise >= 0.25
    // One shared character, word or name is never enough. Two points of the summary count by themselves only
    // where the engine leaves no doubt. That also outweighs a classic pass that withheld the summary for
    // having met no more than scraps of it. A question about another side of the subject has no such points.
    if (score >= SURE_SCORE && sure && inSummary >= 2) return tableAgrees(question, top, pool, started)
    if (own && !own.summary) return false
    // Else the title has to name the subject too, or no repeated word may explain the score, which then has
    // to stand out.
    const backed = (names + inTitle >= 1 && inSummary >= 2) || (sure && !phrase && inTitle + inSummary >= 2)
    return backed && tableAgrees(question, top, pool, started)
  }

  /**
   * Literal evidence and similarity check each other. Similarity may withdraw the summary of a literal
   * match, but the match itself stays unless a better literal one remains. A lone shared word needs
   * the model's backing, and similarity alone needs a clear lead. A weak result names its chats without
   * their summaries, except for a winner that is clearly meant.
   * @param {Note[]} pool @param {number[]} scores @param {Note[]} chosen @param {boolean} weak
   * @param {Set<string>} literal @param {number} max @param {boolean} isLong
   * @param {string} question @param {number} started @param {boolean} [wholeInput]
   * @returns {{ chosen: Note[], weak: boolean }}
   */
  function decide(pool, scores, chosen, weak, literal, max, isLong, question, started, wholeInput = false) {
    const small = pool.length < 3
    const byId = new Map(pool.map((n, i) => [n.id, { n, bi: scores[i] }]))
    const ranked = [...byId.values()].sort((a, b) => b.bi - a.bi)
    /** @param {number} i */
    const at = (i) => ranked[i]?.bi ?? 0
    const s1 = at(0)
    const med = small ? Math.min(at(1), 0.42) : median(scores)
    const candidates = distinct(chosen).slice(0, max)
    /** @param {Note} n */
    const bi = (n) => byId.get(n.id)?.bi ?? s1
    // No nearer than an average note of this project, in a pool large enough to tell.
    /** @param {Note} n */
    const unlike = (n) => pool.length >= 4 && bi(n) - med < 0.045 && bi(n) < 0.58

    if (candidates.length && !weak) {
      // A multi-topic question compresses scores toward the median; keep a literal match
      // that still ranks top-2 right next to #1.
      const close = candidates.filter((n) => !unlike(n) || (bi(n) >= at(1) && s1 - bi(n) <= 0.03 && bi(n) >= 0.52))
      // Every literal match looks unrelated: keep the pointers, without a claim or a summary.
      if (!close.length) return { chosen: candidates, weak: true }
      const lead = Math.max(...close.map(bi))
      // Shared words name a subject. Unless they name the whole chat, an engine that sees little likeness
      // tells that the question is another one.
      /** @param {Note} n */
      const doubted = (n) => lead - bi(n) > 0.12 || (bi(n) < 0.56 && !sharedPoints(question, n, pool).whole)
      const top = ranked[0]
      const vouched = top.bi >= SURE_SCORE && top.bi - at(1) >= 0.15
      const kept = close.map((n) => doubted(n) ? { ...n, summary: '', faint: true }
        : vouched && n.id === top.n.id ? { ...n, engine: { read: question, alone: false } } : n)
      // When literal matching found only one chat on a two-part question, allow a clear
      // top-2 semantic outlier that beats #3 cleanly into the open second slot.
      if (kept.length === 1 && max >= 2 && pool.length >= 4 && !isLong) {
        const companion = ranked.slice(0, 2).find((r) =>
          r.n.id !== kept[0].id && !same(r.n.title, kept[0].title) && !contradicts(question, r.n) &&
          r.bi >= 0.65 && r.bi - med >= 0.16 && r.bi - at(2) >= 0.08 && bi(kept[0]) - r.bi <= 0.10)
        if (companion && separateTopics(question, kept[0], companion.n, false)) {
          kept.push({ ...companion.n, summary: '', faint: true })
        }
      }
      if (kept.length === 2) {
        // A combined question dilutes each score. When the two best notes
        // have separate corroborated subjects, let the caller check their
        // full-message evidence together. Never vouch on a shortened query.
        const a = ranked[0].n, b = ranked[1]?.n
        if (wholeInput && !isLong && pool.length >= 4 && at(1) >= 0.60 && at(1) - at(2) >= 0.08 &&
            kept.every(n => n.id === a.id || n.id === b.id) && a.summary && b.summary &&
            separateTopics(question, a, b, true) &&
            ![a, b].some(n => contradicts(question, n)) &&
            !conflicts(question, { title: a.title + ' ' + b.title, summary: a.summary + ' ' + b.summary })) {
          for (const [i, n] of kept.entries()) {
            const original = n.id === a.id ? a : b
            const partner = original === a ? b.id : a.id
            kept[i] = { ...original, engine: { read: question, alone: false, partner } }
          }
        }
        // Check original note summary presence before hideDetail stripped summary on `chosen`.
        const [bare, full] = kept.map((n) => !!byId.get(n.id)?.n.summary)
        if (bi(kept[1]) - bi(kept[0]) >= (!bare && full ? 0.08 : 0.02)) kept.reverse()
      }
      return { chosen: kept, weak: false }
    }

    /** `weak: false` lets summaries through, so everything beside the winner loses its own here.
     * @param {Note[]} found */
    const pointers = (found) => {
      const top = ranked[0].n
      if (!found.some((n) => n.id === top.id) || !clearlyMeant(ranked, med, pool, chosen, isLong, question, started)) {
        return { chosen: found, weak: true }
      }
      // The caller knows the whole message. Code, quotes and the rest of a long one were not compared here.
      const rows = found.map((n) => n.id === top.id
        ? { ...n, summary: top.summary, engine: { read: question, alone: true } } : { ...n, summary: '', faint: true })
      return { chosen: rows, weak: false }
    }

    // When all the evidence comes from generated or temporary words, require
    // support from the ranking. Don't replace rejected pointers
    // with a new guess. Keep ties at third place and small pools intact.
    const backed = candidates.filter((n) => literal.has(n.id))
    if (backed.length) {
      const supported = backed.filter(n => !n.keywordsOnly || bi(n) >= at(2))
      if (!supported.length) return { chosen: [], weak: true }
      const near = supported.filter((n) => !unlike(n))
      // Two names in a failure report can be a product and its platform.
      // Two unrelated pointers (one for each name) don't explain the
      // incident when neither beats a typical note or mentions both.
      if (!near.length && /报错|出错|打不开|失败|崩溃|闪退|异常/.test(question) &&
          supported.every(n => n.soleName && bi(n) <= med + 0.01)) {
        const names = [...new Set(supported.map(n => n.soleName))]
        if (names.length > 1 && supported.every(n =>
          !names.some(name => name !== n.soleName && containsName(visibleText(n), name)))) {
          return { chosen: [], weak: true }
        }
      }
      // A Chinese-only model barely reads Latin product/branch names. When a question names two
      // separate entities (e.g. "gta6" and "arc"), do not let `unlike` drop the only candidate
      // covering an asked name that `near` does not mention at all.
      if (near.length && near.length < supported.length) {
        const askedNames = products(normalized(question)).filter((t) => !COMMON_NAMES.has(t))
        if (askedNames.length >= 2) {
          /** @param {Note} n */
          const body = (n) => [n.title, n.summary, n.words].filter(Boolean).join('\n')
          const missing = askedNames.filter((name) => !near.some((n) => containsName(body(n), name)))
          if (missing.length) {
            for (const n of supported) {
              if (!near.includes(n) && missing.some((name) => containsName(body(n), name))) near.push(n)
            }
          }
        }
      }
      const ordered = (near.length ? near : supported).sort((a, b) => bi(b) - bi(a))
      // When no candidate stands out from the pool, a second, below-median
      // pointer based on the very same name adds no evidence.
      const first = ordered[0]
      if (!near.length && first.soleName && bi(first) >= med) {
        return pointers(ordered.filter(n => n.soleName !== first.soleName || bi(n) >= med || bi(first) - bi(n) < 0.045))
      }
      return pointers(ordered)
    }

    if (pool.length === 1) {
      const bar = (isLong ? 0.64 : 0.58) + (candidates.length ? 0 : 0.04)
      return { chosen: s1 >= bar ? [ranked[0].n] : [], weak: true }
    }

    const gap = s1 - at(1)
    // With only two notes there is no middle to compare with, so the winner has to be clearer.
    const clear = s1 >= (isLong ? 0.61 : 0.525) + (small ? 0.04 : 0) && s1 - med >= (isLong ? 0.16 : 0.13) + (small ? 0.02 : 0) &&
      gap >= 0.045
    const flat = pool.length >= 6 && gap < 0.01 && s1 - at(3) < 0.08
    const picked = candidates.filter((n) => {
      const s = bi(n)
      if (s < (isLong ? 0.56 : 0.49) || s - med < (isLong ? 0.12 : 0.08)) return false
      // When the whole top is level, only a candidate that both passes put there stands out.
      return s1 - s <= (flat ? 0.01 : 0.05)
    })
    if (clear && !picked.some((n) => n.id === ranked[0].n.id)) picked.push(ranked[0].n)
    if (picked.length) return pointers(picked.sort((a, b) => bi(b) - bi(a)).slice(0, max))
    // Two notes ahead of all others are worth both titles. More than two are a crowd.
    const pair = !isLong && !small && !candidates.length && s1 >= 0.555 && at(1) >= 0.535 && at(1) - med >= 0.13 &&
      at(1) - (ranked[2] ? at(2) : med) >= 0.045
    return { chosen: pair ? ranked.slice(0, Math.min(2, max)).map((r) => r.n) : [], weak: true }
  }
})()
