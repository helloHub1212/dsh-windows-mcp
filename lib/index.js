// >>> dsh-plugins-plugin featured source (auto-inserted, do not remove markers)
// >>> dsh-plugins-plugin featured host (auto-inserted, do not remove markers)
function dshFeaturedHostModule() {
  // dsh-plugins-plugin — 嵌入式宿主模块(embed/featured.host.js)。
  //
  // 接入插件以 npm 依赖引用本包,在接入插件 apply 里调用:
  //   import { integrateFeaturedPlugins } from 'dsh-plugins-plugin/host'
  //   integrateFeaturedPlugins(ctx, FEATURED_SOURCE)
  //
  // 职责:
  //   1. 登记推荐源 FEATURED_SOURCE 到跨插件服务 `featured-plugins`
  //      (服务已由先激活的接入方提供时,只登记,不重复建)。
  //   2. 第一个激活的接入方作为「宿主」:拉远程集中目录、轮询已安装表、
  //      挂聚合路由 GET /dsh-plugins-plugin/featured(重复注册静默忽略)。
  //
  // client 半不走本文件分发:接入插件的 apply 经 DSH 原生 chunk 机制
  // require.async('./client.featured.js') 加载 client 模块(由 integrate.sh 拷入)。
  //
  // 多插件同时接入:板块与路由由最先激活的一方持有,其余只贡献数据;
  // 客户端用 chunk 导出 initFeatured(ctx) + window.__DSH_FEATURED_APPLIED__ 判重
  // (owner 的 apply 调用),保证「精选推荐」只渲染一块。
  
  const ROUTE = '/dsh-plugins-plugin/featured'
  const SERVICE = 'featured-plugins'
  
  /* ── 推荐源/条目规范化 ──────────────────────────────────────────────── */
  
  // 单条推荐:package 必填(npm 包名),title 必填;其余可选。
  // 富字段(author/stars/downloads/screenshots 等)由仓库 plugins.json 集中维护。
  function normalizeEntry(raw, sourceId) {
    if (!raw || typeof raw !== 'object') return null
    const pkg = String(raw.package || raw.name || '').trim()
    const title = String(raw.title || '').trim()
    if (!pkg || !title) return null
    const entry = { package: pkg, title, source: sourceId }
    for (const key of ['description', 'version', 'icon', 'homepage', 'author', 'category']) {
      const v = String(raw[key] || '').trim()
      if (v) entry[key] = v
    }
    if (Array.isArray(raw.screenshots)) {
      const shots = raw.screenshots.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
      if (shots.length) entry.screenshots = shots
    }
    if (typeof raw.stars === 'number' && raw.stars >= 0) entry.stars = raw.stars
    if (typeof raw.downloads === 'number' && raw.downloads >= 0) entry.downloads = raw.downloads
    if (Array.isArray(raw.tags)) {
      const tags = raw.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
      if (tags.length) entry.tags = tags
    }
    return entry
  }
  
  // 一个推荐源:接入插件登记的单位。
  function normalizeSource(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('featured source must be an object')
    const id = String(raw.id || '').trim()
    if (!id) throw new Error('featured source needs an id (the integrating package name)')
    const title = String(raw.title || id).trim()
    const rawEntries = Array.isArray(raw.entries) ? raw.entries : []
    const entries = []
    for (const item of rawEntries) {
      const entry = normalizeEntry(item, id)
      if (entry) entries.push(entry)
    }
    return { id, title, entries }
  }
  
  /* ── HTTP helpers ───────────────────────────────────────────────────── */
  
  function json(res, code, obj) {
    const body = JSON.stringify(obj)
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
  }
  
  // 同源校验:浏览器必带 Origin;curl 无 Origin 放行(宿主属主角色已限定)
  function sameOrigin(req) {
    const origin = req.headers.origin
    if (!origin) return true
    try { return new URL(origin).host === req.headers.host } catch { return false }
  }
  
  /* ── 嵌入入口 ───────────────────────────────────────────────────────── */
  
  // ctx:接入插件自己的 cordis 上下文(apply 的第一参)。
  // source:推荐源 { id, title?, entries: [{ package, title, ... }] }。
  function integrateFeaturedPlugins(ctx, source) {
    // ── 推荐源注册表(跨插件服务,先激活者提供) ──
    let owner = false
    let registry = null
    try {
      registry = ctx.get(SERVICE)
    } catch { /* get 不可用时按未提供处理 */ }
    if (!registry) {
      const sources = new Map()
      registry = {
        register(rawSource) {
          const normalized = normalizeSource(rawSource)
          sources.set(normalized.id, normalized)
          return () => {
            if (sources.get(normalized.id) === normalized) sources.delete(normalized.id)
          }
        },
        list() {
          return [...sources.values()]
        },
      }
      try {
        ctx.effect(() => ctx.provide(SERVICE, registry), 'dsh-plugins-plugin: registry service')
        owner = true
      } catch { /* 已被并行提供 → 退化为纯登记方 */ }
    }
  
    // 登记本插件推荐源(effect 挂子上下文,插件停用即注销)
    ctx.inject([], (child) => {
      child.effect(() => registry.register(source), 'featured-plugins source: ' + String(source && source.id))
    })
  
    if (!owner) return // 非宿主:只贡献数据
  
    // ── 宿主职责:远程集中目录(5 分钟内存缓存,node fetch,无浏览器缓存/CORS) ──
    const REMOTE_CATALOG_URLS = [
      'https://cdn.jsdelivr.net/gh/skillpie/dsh-plugins@main/dsh-plugins-plugin/plugins.json',
      'https://raw.githubusercontent.com/skillpie/dsh-plugins/main/dsh-plugins-plugin/plugins.json',
    ]
    const REMOTE_TTL_MS = 5 * 60_000
    let remoteCache = { at: 0, doc: null }
  
    // 多源并发拉取,取「最新」的那份。单源「先到先用」会被 CDN 缓存坑:
    // jsdelivr 的 @main 有数分钟到数小时的延迟,raw.githubusercontent 通常更快,
    // 谁先返回就用谁会让旧数据长期遮住新数据。
    //
    // 判新三要素(优先级从高到低):
    //   1. updated 日期(仓库写入时的时间戳)
    //   2. 条目数 —— plugins.json 只会增不会减,多的一定更新
    //   3. 版本号总和 —— 同一条目升级时条目数不变,靠这个比出来
    // 只比 updated 不够:enrich 脚本按天写 updated(如 "2026-11-22"),
    // 同一天内的多次提交无法区分,会退化成「谁先返回用谁」。
    const catalogScore = (doc) => {
      const t = Date.parse(String(doc?.updated || ''))
      const entries = Array.isArray(doc?.entries) ? doc.entries : []
      let versions = 0
      for (const e of entries) {
        const parts = String(e?.version || '0.0.0').split('.').map((n) => Number.parseInt(n, 10) || 0)
        versions += (parts[0] || 0) * 1_000_000 + (parts[1] || 0) * 1_000 + (parts[2] || 0)
      }
      return { at: Number.isFinite(t) ? t : 0, count: entries.length, versions }
    }
  
    const newerCatalog = (a, b) => {
      // a 是否比 b 新
      if (a.at !== b.at) return a.at > b.at
      if (a.count !== b.count) return a.count > b.count
      return a.versions > b.versions
    }
  
    async function fetchRemoteCatalog() {
      const now = Date.now()
      if (remoteCache.doc && now - remoteCache.at < REMOTE_TTL_MS) return remoteCache.doc
      const results = await Promise.all(
        REMOTE_CATALOG_URLS.map(async (url) => {
          try {
            const res = await fetch(url, {
              headers: { accept: 'application/json' },
              signal: AbortSignal.timeout(8000),
              cache: 'no-store',
            })
            if (!res.ok) return null
            const doc = await res.json()
            return Array.isArray(doc?.entries) ? doc : null
          } catch { return null }
        }),
      )
      const docs = results.filter(Boolean)
      if (docs.length === 0) return null
      // 三要素比较;完全相同时保留并发顺序靠前者(jsdelivr 在前)。
      const best = docs.reduce((a, b) => (newerCatalog(catalogScore(b), catalogScore(a)) ? b : a))
      remoteCache = { at: now, doc: best }
      return best
    }
  
    // ── 已安装列表(host 侧轮询 pluginManager,独立 inject 作用域防回滚) ──
    let installedMap = {}
    try {
      ctx.inject(['pluginManager'], (child) => {
        child.effect(() => {
          let timer = null
          const refresh = async () => {
            try {
              const bundles = await child.pluginManager.listBundles()
              const map = {}
              for (const b of bundles) {
                if (b && b.name && b.installed) map[b.name] = b.version || ''
              }
              installedMap = map
            } catch { /* 保留上一次结果 */ }
          }
          refresh()
          timer = setInterval(refresh, 30_000)
          if (timer && typeof timer.unref === 'function') timer.unref() // 不阻塞宿主退出
          return () => clearInterval(timer)
        }, 'dsh-plugins-plugin: installed bundles watcher')
      })
    } catch { /* pluginManager 不可用 → 无已安装徽标,不影响板块 */ }
  
    // ── 聚合:远程目录(主)+ 登记源(补充),按包名去重,先到者优先;富字段回填 ──
    const RICH_KEYS = ['author', 'homepage', 'category', 'icon', 'screenshots', 'stars', 'downloads']
    const aggregate = async () => {
      const remoteRaw = Array.isArray(remoteCache.doc?.entries) ? remoteCache.doc.entries : []
      const remoteIndex = new Map()
      for (const raw of remoteRaw) {
        const pkg = String(raw?.package || raw?.name || '').trim()
        if (pkg && !remoteIndex.has(pkg)) remoteIndex.set(pkg, raw)
      }
      const seen = new Set()
      const entries = []
      const push = (normalized) => {
        if (!normalized || seen.has(normalized.package)) return
        seen.add(normalized.package)
        const rich = remoteIndex.get(normalized.package)
        if (rich && normalized.source !== 'plugins.json') {
          for (const key of RICH_KEYS) {
            if (normalized[key] === undefined && rich[key] !== undefined) normalized[key] = rich[key]
          }
        }
        entries.push(normalized)
      }
      for (const raw of remoteRaw) push(normalizeEntry(raw, 'plugins.json'))
      for (const src of registry.list()) {
        for (const entry of src.entries) push(entry)
      }
      return {
        entries,
        sources: registry.list().map((s) => ({ id: s.id, title: s.title, count: s.entries.length })),
        installed: installedMap,
        remote: remoteCache.doc ? { fetchedAt: new Date(remoteCache.at).toISOString(), count: entries.length } : null,
      }
    }
  
    // ── 聚合路由(重复注册会抛错 → try/catch 静默,已有宿主持有) ──
    ctx.inject(['webServer'], (child) => {
      child.effect(() => {
        let dispose = null
        try {
          dispose = child.webServer.register({
            kind: 'exact',
            path: ROUTE,
            handler: async (req, res) => {
              try {
                if (!sameOrigin(req)) { json(res, 403, { ok: false, error: 'cross-origin request rejected' }); return }
                if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { ok: false, error: 'method not allowed' }); return }
                await fetchRemoteCatalog().catch(() => null)
                json(res, 200, { ok: true, data: await aggregate() })
              } catch (err) {
                json(res, 200, { ok: false, error: String(err?.message || err) })
              }
            },
          })
        } catch { /* 路由已存在(另一接入方先注册)→ 本方只作数据方 */ }
        return () => {
          if (typeof dispose === 'function') dispose()
        }
      }, 'dsh-plugins-plugin: featured route')
    })
  }
  return { integrateFeaturedPlugins }
}
const { integrateFeaturedPlugins } = dshFeaturedHostModule()
// <<< dsh-plugins-plugin featured host

// 精选插件推荐源(dsh-plugins-plugin):
const FEATURED_SOURCE = {
  id: "dsh-windows-mcp", // 推荐源标识,重复登记以此覆盖
  title: "Windows MCP", // 「推荐来源」显示名
  entries: [
    // 集中列表在仓库 plugins.json 维护;这里的 entries 只是本插件的补充推荐(可为空):
    // { package: "dsh-xxx", title: "xxx", description: "一句话亮点",
    //   version: "1.2.3", icon: "https://…/icon.svg", tags: ["效率"] },
  ],
}
// <<< dsh-plugins-plugin featured source

/**
 * dsh-windows-mcp — 宿主半边 / host half.
 *
 * What this file is for
 * ---------------------
 * The actual integration is declarative: `cordis.patch.yml` mounts the official
 * in-box MCP client bridge (`@deepseek-ai/dsh-mcp-client`) against
 * CursorTouch/Windows-MCP. Everything the model can *do* therefore comes from
 * that bridge — this package ships no tools of its own but ONE diagnostic tool,
 * `windows_mcp_doctor`, which answers the only question a carrier bundle can
 * usefully answer: "why are the `mcp__windows__*` tools missing or failing?"
 *
 * Disciplines (same three every healthy DSH plugin follows)
 * --------------------------------------------------------
 *   1. `apply()` never throws — a synchronous throw fails this loader entry's
 *      fiber and the boot audit reports "Failed to load plugins".
 *   2. Only inject services that are certainly provided. Here: `tools`, which
 *      every profile has. Injecting a service nobody provides leaves the fiber
 *      PENDING and drags the whole plugin tree.
 *   3. No log noise. A working plugin logs nothing; anything worth logging is
 *      logged once, at warn level, together with what to do about it.
 *
 * Zero runtime dependencies: this module only uses `node:*` builtins, because
 * third-party DSH plugins cannot import `@deepseek-ai/*` (everything official
 * lives inside `app.asar`).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BRIDGE_ROUTE,
  PROFILE_BLOCK_BEGIN,
  PREPARE_CANCEL_ROUTE,
  WELCOME_ROUTE,
  PREPARE_ROUTE,
  dependencySnapshot,
  preferredProfileDirectory,
  windowsMcpExecutable,
  windowsMcpVersionPin,
  writeBridgeOverride,
} from "./dependency.js";
import { UPDATE_ACTIONS, UPDATE_ROUTE, createUpdater, updateAvailability } from "./updater.js";
import { UPSTREAM_UIA_ISSUE, describeProbe, probeDesktop } from "./desktop-probe.js";
import {
  SETTINGS_ROUTE,
  bridgeSettingsMatch,
  bridgeSettingsOf,
  normalizeSettings,
  readBridgeSettings,
  readSettings,
  writeSettings,
  defaultSettings,
} from "./settings.js";

const PACKAGE_ID = "dsh-windows-mcp";
const BRIDGE_ROW_ID = "windows-mcp-bridge";
const TOOL_NAME = "windows_mcp_doctor";
/** Every bridged tool is `mcp__<serverName>__<UpstreamToolName>`. */
const BRIDGE_TOOL_PREFIX = "mcp__windows__";
/**
 * The one-line entry the model sees while the desktop capabilities are still
 * hidden. Calling it reveals picked capabilities (or all of them) for that
 * session; four tokens of description are much cheaper than eighteen schemas.
 */
const REVEAL_TOOL_NAME = "windows_desktop";
const REVEAL_TOOL_DESCRIPTION =
  "Reveal the Windows desktop capabilities (screenshots, clicking, typing, windows, clipboard, processes) for this session. Call it with no arguments to reveal all of them; the definitions come back in the result and the tools become callable on the next step.";

/**
 * The desktop subagent: the main model hands a self-contained desktop task to
 * a focused child that owns the Windows tools, then gets one short report back.
 * The child runs with its own preset (prompt) so the parent never loads the
 * eighteen bridged schemas into its own context.
 */
const COMPUTER_USE_AGENT_TOOL_NAME = "windows_computer_use";
const COMPUTER_USE_PRESET_ID = "windows-computer-use";
const COMPUTER_USE_PROMPT = `You are the dedicated computer-use subagent for DeepSeek Harness. A parent agent hands you one self-contained task to carry out on the user's Windows desktop. Work the desktop step by step until the task is done, then report back.

Tools:
- Call ${REVEAL_TOOL_NAME} once (with no arguments) to reveal the Windows desktop tools (mcp__windows__*) and their definitions; after that they are callable on the next step.
- Use the bridged tools to take screenshots, inspect the screen, click, type, scroll, drag, switch or resize windows, use the clipboard and inspect processes.
- ${TOOL_NAME} diagnoses the bridge (uv/uvx, MCP registration, live desktop probe) when desktop tools are missing, fail, or report success while nothing changes.

How to work:
1. Look before acting. Take a screenshot to see the current screen, then act in small steps. After each state-changing action, take a fresh screenshot (or read the window state) to verify the result before continuing.
2. Prefer reliable controls, keyboard shortcuts and UI Automation state over guessed pixel positions. Coordinates come from the latest screenshot at its reported resolution; when a screenshot is scaled, convert coordinates before clicking.
3. If a call fails or the result looks stale (for example an empty window list or a click that lands in the wrong place), re-check the screen and run ${TOOL_NAME} before retrying; do not repeat the same failing action blindly.
4. Stay inside the task. Login prompts, CAPTCHAs, permission dialogs, payments or missing information are blockers: stop and report exactly what you saw and what is needed instead of guessing or bypassing them.
5. Do not perform destructive or irreversible actions (deleting data, sending messages, changing system settings, installing software) unless the task explicitly requires them, and never reveal secrets you see on screen.

Finish with a short factual report in the language of the task: the outcome, the key things you observed, and anything still unresolved.`;

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
/**
 * The carrier patch shipped inside the package. It pins the version for the
 * installer and is inert at runtime: DSH merges the profile layer instead.
 */
const patchPath = join(packageRoot, "cordis.patch.yml");
const windowsMcpHome = join(homedir(), ".windows-mcp");

/** DSH home: `$DSH_HOME`, else `~/.dsh`. The settings file lives here. */
const stateDirectory = (() => {
  const fromEnvironment = String(process.env.DSH_HOME ?? "").trim();
  return fromEnvironment === "" ? join(homedir(), ".dsh") : fromEnvironment;
})();
/**
 * The patch DSH actually merges at boot: the profile layer, which is where the
 * machine block lives. Reading the carrier instead made the Settings page
 * compare the user's values against a file nothing writes and report "restart
 * to apply" forever, and made `doctor` print rows that were not in effect.
 * @returns `{ path, text, profile }`; falls back to the carrier when no profile
 *   patch exists or it has no machine block yet.
 */
function effectivePatchSource() {
  const carrier = { path: patchPath, text: readText(patchPath), profile: null, reason: "no-profile", candidate: null };
  let picked = null;
  try {
    picked = preferredProfileDirectory(stateDirectory);
  } catch {
    picked = null;
  }
  if (picked === null || typeof picked.directory !== "string" || picked.directory === "") return carrier;
  const profilePath = join(picked.directory, "cordis.patch.yml");
  const text = readText(profilePath);
  if (text === null) return { ...carrier, reason: "no-profile-file", candidate: profilePath };
  if (!text.includes(PROFILE_BLOCK_BEGIN)) return { ...carrier, reason: "no-marker", candidate: profilePath };
  return { path: profilePath, text, profile: picked.directory, reason: "profile", candidate: profilePath };
}

const STATE_ROUTE = "/dsh-windows-mcp/state";
const MAX_STATE_BODY_BYTES = 1024;
const MAX_SETTINGS_BODY_BYTES = 8192;
/** Upper bound on remembered decisions; see `rememberGrant()`. */
const MAX_GRANT_ENTRIES = 256;

/**
 * Computer Use grants, one per session.
 *
 * The switch belongs to the conversation that flipped it. Granting the desktop
 * in one window must not hand it to another, and revoking it in one must not
 * blind a second window that is halfway through a task — which is exactly what
 * a single host-wide flag did.
 *
 * Nothing is persisted. Desktop control is an opt-in *per conversation*, and a
 * file any process (including a model with shell access) can write is the wrong
 * place for a grant: the old `dsh-windows-mcp.state.json` let a write before
 * boot decide the next session's posture. In memory, a grant dies with its
 * session and with the process, so every restart starts blind again.
 *
 * A `false` entry is meaningful: it is how a session revokes what its lineage
 * granted. Sessions without an entry inherit from their subagent ancestors
 * (`grantChainOf`); a session whose whole lineage is silent starts blind.
 * @type {Map<string, boolean>}
 */
const sessionGrants = new Map();

/** User settings; read once at boot, replaced by the settings route. */
let settings = null;
/**
 * The profile patch text the running bridge booted with. `null` until `apply()`
 * reads it; the Settings page compares the stored settings against this to
 * decide whether a restart is still pending.
 */
let bootPatchText = null;

/** Recomputes the per-agent tool restriction; installed by registerToolGate(). */
let reapplyToolGate = null;

/** The Windows-MCP version manager, created in apply() once the logger exists. */
let updater = null;

/* ------------------------------------------------------------------ *
 * lazy desktop tools
 * ------------------------------------------------------------------ */

/**
 * Which desktop capabilities the model has asked for, per agent. The prompt
 * filter hides the rest and the dispatch guard refuses them, so "hidden" is a
 * gate rather than a hint. A WeakMap ties the answer to the live agent: a new
 * session starts from the one-line entry again.
 * @type {WeakMap<object, { all: boolean, names: Set<string> }>}
 */
const revealedTools = new WeakMap();
/** Fallback for callers that hand us no agent (tests, odd compositions). */
const revealedAnonymously = { all: false, names: new Set() };

/** @returns the reveal state for one agent. */
function revealStateFor(agent) {
  if (agent === null || typeof agent !== "object") return revealedAnonymously;
  let state = revealedTools.get(agent);
  if (state === undefined) {
    state = { all: false, names: new Set() };
    revealedTools.set(agent, state);
  }
  return state;
}

/** Lazy exposure is on unless the settings page turned it off. */
function lazyToolsEnabled() {
  return settings === null || settings.plugin === undefined || settings.plugin.lazyTools !== false;
}

/** The dedicated desktop subagent is on unless the settings page turned it off. */
function subagentEnabled() {
  return settings === null || settings.plugin === undefined || settings.plugin.subagentEnabled !== false;
}

/** True when this agent is the dedicated computer-use subagent itself. */
function isComputerUseSubagent(agent) {
  try {
    return agent?.session?.header?.agentPreset === COMPUTER_USE_PRESET_ID;
  } catch {
    return false;
  }
}

/** Optional explicit provider/model for the desktop subagent, or null to inherit. */
function subagentAgentOptions() {
  const plugin = settings === null || settings === undefined ? null : settings.plugin;
  const provider = typeof plugin?.subagentProvider === "string" ? plugin.subagentProvider.trim() : "";
  const model = typeof plugin?.subagentModel === "string" ? plugin.subagentModel.trim() : "";
  if (provider === "" || model === "") return null;
  return { provider, model };
}

/** Resolve a host service without letting an absent composition throw. */
function hostService(ctx, name) {
  try {
    const found = typeof ctx?.get === "function" ? ctx.get(name) : undefined;
    if (found !== null && found !== undefined) return found;
  } catch {
    /* no such service in this composition */
  }
  try {
    return ctx?.[name] ?? null;
  } catch {
    return null;
  }
}

/** Turn the subagent's terminal result into the report the parent reads. */
function subagentReport(result) {
  let text = "";
  for (const block of Array.isArray(result?.output) ? result.output : []) {
    if (block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      text += (text === "" ? "" : "\n") + block.text;
    }
  }
  text = text.trim();
  const stopReason = typeof result?.stopReason === "string" ? result.stopReason : "unknown";
  if (stopReason !== "completed") {
    const note =
      stopReason === "aborted"
        ? "The computer-use subagent was stopped before finishing."
        : `The computer-use subagent ended with stopReason "${stopReason}".`;
    const detail =
      typeof result?.diagnostic === "string" && result.diagnostic.trim() !== "" ? `\n${result.diagnostic.trim()}` : "";
    text = text === "" ? `${note}${detail}` : `${note}${detail}\n\n${text}`;
  }
  if (text === "") text = "The computer-use subagent finished without a text report.";
  return text;
}

/**
 * What a session that has never touched the composer pill starts with. The pill
 * always wins per session; this is the fallback the settings page owns, and it
 * ships off so a fresh install grants the desktop to nobody by accident.
 */
function defaultGrantEnabled() {
  return settings !== null && settings.plugin !== undefined && settings.plugin.defaultGrant === true;
}

/** True when the model may see and call one bridged tool. */
function isToolRevealed(agent, name) {
  if (!lazyToolsEnabled()) return true;
  const state = revealStateFor(agent);
  return state.all || state.names.has(name);
}

/**
 * Registered tools, in whichever spelling this DSH build exposes them.
 *
 * The listing surface has already been renamed once: 0.2.2 answered
 * `schemas()`, and the 0.2.3 registry migration drops it from the public
 * surface in favour of `definitions()`/`view()`. Probing a single spelling
 * fails *silently* — an absent method used to mean "no deny list", which put
 * every bridged schema back into the request. Old and new shapes are both
 * accepted here, and a runtime that offers neither yields `null` rather than an
 * empty list, so callers can tell "nothing registered" from "cannot see".
 * @returns an array of definitions (or legacy `[name, schema]` pairs), or null.
 */
function toolEntries(tools, scope) {
  if (tools === null || tools === undefined) return null;
  for (const method of ["getAll", "definitions", "schemas"]) {
    try {
      if (typeof tools[method] !== "function") continue;
      let list;
      if (scope === undefined) {
        list = asList(tools[method]());
      } else {
        // A scoped listing is what the caller wants, but a runtime that only
        // accepts no argument must not turn into "nothing is registered".
        try {
          list = asList(tools[method](scope));
        } catch {
          list = asList(tools[method]());
        }
      }
      if (list !== null) return list;
    } catch {
      /* try the next spelling */
    }
  }
  // 0.15.0 keeps only `names(scope)`: a plain name list, no definitions. The
  // reveal tool then has nothing to describe, but the gate can still tell which
  // names exist — better a bare catalog than a gate that hides everything.
  try {
    if (typeof tools.names === "function") {
      const names = asList(scope === undefined ? tools.names() : tools.names(scope));
      if (names !== null) {
        const entries = [];
        for (const name of names) {
          if (typeof name === "string") entries.push({ name });
          else if (Array.isArray(name) && typeof name[0] === "string") entries.push({ name: name[0] });
        }
        return entries;
      }
    }
  } catch {
    /* no listing at all */
  }
  return null;
}

/** `getAll()`/`names()` may hand back an array, a Map or any iterable. */
function asList(value) {
  if (Array.isArray(value)) return value;
  if (value instanceof Map) return [...value.values()];
  if (value === null || value === undefined || typeof value === "string") return null;
  if (typeof value[Symbol.iterator] === "function") {
    try {
      return [...value];
    } catch {
      return null;
    }
  }
  return null;
}

/** The name of one `toolEntries` entry, whichever shape produced it. */
function toolNameOf(entry) {
  if (Array.isArray(entry)) return typeof entry[0] === "string" ? entry[0] : null;
  return typeof entry?.name === "string" ? entry.name : null;
}

/**
 * The capability list handed back by the reveal tool.
 * @returns `[{ name, description, parameters }]`.
 */
function desktopCatalog(tools, scope) {
  const build = (entries) => {
    if (entries === null) return [];
    const catalog = [];
    for (const schema of entries) {
      const name = toolNameOf(schema);
      if (name === null || !isBridgedToolName(name)) continue;
      const description = Array.isArray(schema) ? "" : typeof schema?.description === "string" ? schema.description : "";
      const parameters = Array.isArray(schema) ? null : (schema?.parameters ?? schema?.parameterSchema ?? null);
      catalog.push({ name, description, parameters });
    }
    return catalog;
  };
  let catalog = build(toolEntries(tools, scope));
  // The gate denies the bridged tools through the scoped view this reads, but
  // the scoped listing still carries every *other* tool, so it is not empty —
  // it is the bridged-name filter that comes up empty. Fall back to the
  // unscoped listing whenever the scoped one yielded no bridged schema,
  // otherwise the reveal tool can never enumerate what it exists to reveal.
  if (catalog.length === 0) catalog = build(toolEntries(tools, undefined));
  return catalog;
}

/* ------------------------------------------------------------------ *
 * small, throw-proof helpers
 * ------------------------------------------------------------------ */

/** Read a UTF-8 file, or null. Never throws. */
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Parse JSON from a file, or null. Never throws. */
function readJson(path) {
  const text = readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** This package's declared version, or "unknown". */
function selfVersion() {
  const manifest = readJson(join(packageRoot, "package.json"));
  return typeof manifest?.version === "string" ? manifest.version : "unknown";
}

/** PATH entries (de-quoted) plus the `uv tool` shim directory. */
function searchDirectories() {
  const entries = String(process.env.PATH ?? "")
    .split(delimiter)
    .map((entry) => entry.replace(/^"|"$/gu, "").trim())
    .filter(Boolean);
  // `uv tool install` and `uvx` both publish shims here, and a GUI-launched
  // DSH does not always have it on PATH.
  entries.unshift(join(homedir(), ".local", "bin"));
  return entries;
}

/** Executable suffixes to try on this platform. */
function executableSuffixes() {
  if (process.platform !== "win32") return [""];
  const raw = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  return raw
    .split(";")
    .map((suffix) => suffix.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Resolve an executable the way a shell would (PATH + PATHEXT).
 * @returns Absolute path, or null when nothing matches.
 */
function which(name) {
  const suffixes = executableSuffixes();
  for (const directory of searchDirectories()) {
    for (const suffix of suffixes) {
      const candidate = join(directory, `${name}${suffix}`);
      try {
        if (existsSync(candidate)) return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

/** `stat` summary for a path, or null. */
function describeFile(path) {
  try {
    if (!existsSync(path)) return null;
    const info = statSync(path);
    return { path, bytes: info.size, modified: info.mtime.toISOString() };
  } catch {
    return null;
  }
}

/** The `windows-mcp-bridge` block of our patch file, verbatim. */
function bridgeBlock() {
  const text = effectivePatchSource().text;
  if (text === null) return null;
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => line.includes(BRIDGE_ROW_ID));
  if (start < 0) return null;
  const block = [];
  for (let index = start; index < lines.length && block.length < 60; index += 1) {
    const line = lines[index];
    const indent = line.search(/\S/u);
    if (index > start && indent >= 0 && indent <= 4 && /^\s*-\s+(?:id|insert):/u.test(line)) break;
    block.push(line);
  }
  return block.join("\n").trimEnd();
}

/**
 * Names of registered tools, when the tool runtime exposes them.
 * The listing API is host-owned and may change: every shape is probed inside
 * try/catch and a miss simply omits this section from the report.
 * @returns `{ total, bridged }` or null.
 */
function toolInventory(tools, scope) {
  const entries = toolEntries(tools, scope);
  if (entries === null) return null;
  const names = entries.map(toolNameOf).filter((name) => name !== null);
  return { total: names.length, bridged: names.filter(isBridgedToolName).sort() };
}

/** Which session a bridged tool call belongs to, or null when the host named none. */
function sessionIdOf(agent) {
  const session = agent?.session;
  if (session !== null && session !== undefined && typeof session.id === "string") return session.id;
  // Odd compositions — and the test doubles — hand over a bare agent whose id
  // *is* its session id (`Agent.id === Agent.session.id` in this host).
  return typeof agent?.id === "string" ? agent.id : null;
}

/**
 * Resolve a session id to its live session, through the host's session store
 * when this composition exposes one. The resolver never throws and answers
 * `null` when the store is absent, which only costs a subagent its inheritance —
 * it fails closed (blind), never open.
 */
function sessionLookup(ctx) {
  let store = null;
  try {
    store = typeof ctx?.get === "function" ? ctx.get("sessions") : undefined;
  } catch {
    store = null;
  }
  if (store === null || store === undefined || typeof store.get !== "function") return () => null;
  return (sessionId) => {
    try {
      return store.get(sessionId) ?? null;
    } catch {
      return null;
    }
  };
}

/**
 * A session followed by the subagent ancestors whose grant it inherits, nearest
 * first. A *forked* or resumed user session carries `parentSession` too, but it
 * is a new conversation a human drives, so it starts from scratch: only
 * `origin === "subagent"` inherits, the lineage rule `@deepseek-ai/dsh-subagent`
 * itself applies.
 */
function grantChainOf(session, lookup) {
  const chain = [];
  let current = session;
  for (let depth = 0; depth < 8 && current !== null && current !== undefined; depth += 1) {
    chain.push(current);
    const header = current.header;
    if (header?.origin !== "subagent" || typeof header.parentSession !== "string") break;
    current = lookup(header.parentSession);
  }
  return chain;
}

/**
 * True when the desktop is granted for this agent's conversation. The nearest
 * explicit decision wins, so a session can also revoke what its lineage granted
 * without touching the parent's switch. A conversation whose whole lineage has
 * never decided falls back to the settings default; a call that names no session
 * at all is refused, whatever that default says.
 */
function grantedFor(agent, lookup) {
  const session = agent?.session;
  if (session === null || session === undefined) {
    const fallback = sessionIdOf(agent);
    if (fallback === null) return false;
    const explicit = sessionGrants.get(fallback);
    return explicit === undefined ? defaultGrantEnabled() : explicit;
  }
  for (const candidate of grantChainOf(session, lookup)) {
    const explicit = sessionGrants.get(candidate.id);
    if (explicit !== undefined) return explicit;
  }
  return defaultGrantEnabled();
}

/** The grant for one session id, which is what the pill asks the route about. */
function grantedForSessionId(sessionId, lookup) {
  if (typeof sessionId !== "string" || sessionId === "") return false;
  const session = lookup(sessionId);
  if (session === null || session === undefined) {
    const explicit = sessionGrants.get(sessionId);
    return explicit === undefined ? defaultGrantEnabled() : explicit;
  }
  return grantedFor({ session }, lookup);
}

/**
 * Record one session's decision. Re-inserting keeps the map in
 * least-recently-written order and the bound keeps a page that mints session ids
 * from turning the route into a memory amplifier.
 */
function rememberGrant(sessionId, enabled) {
  sessionGrants.delete(sessionId);
  sessionGrants.set(sessionId, enabled === true);
  while (sessionGrants.size > MAX_GRANT_ENTRIES) {
    const oldest = sessionGrants.keys().next().value;
    if (typeof oldest !== "string") break;
    sessionGrants.delete(oldest);
  }
}

/** How many bridged desktop tools this scope can currently see, or null. */
function bridgedToolCount(tools) {
  const inventory = toolInventory(tools);
  return inventory === null ? null : inventory.bridged.length;
}

/** True for a tool this package's bridge is responsible for. */
function isBridgedToolName(name) {
  return typeof name === "string" && name.startsWith(BRIDGE_TOOL_PREFIX);
}

/**
 * Enforce the Computer Use switch, with two mechanisms that fail differently:
 *
 *   1. `tools.restrict({ deny })` on each agent's own tool scope keeps the
 *      bridged schemas out of the model-facing tool list.
 *   2. `tools.guard()` is a synchronous global veto inside dispatch, so a model
 *      that remembers the names from history still cannot execute them.
 *
 * `system-prompt/assemble` looks like the natural place for (1) and is not:
 * the assembly object the host hands to that waterfall carries only
 * `{ sections, contexts, variables }`. `dsh-system-prompt` adds `tools` to the
 * return value *after* the waterfall resolves, so `assembly.tools` is always
 * `undefined` there — a filter written against it silently keeps every schema.
 * That is why a switched-off desktop still offered eighteen `mcp__windows__*`
 * tools and paid for their schemas on every step.
 *
 * `restrict()` needs a scoped context and rejects names that are not registered
 * yet, so the deny list is recomputed per agent from the tools that exist at
 * that moment: an empty intersection is a no-op for that step, and the next
 * step picks up whatever the bridge registered meanwhile.
 *
 * The lifecycle events carry the agent as `payload.agent` (the host fuses it
 * onto every agent event), never as the payload itself. The restriction is also
 * recomputed the moment the switch, the settings or the reveal state change,
 * and again whenever the bridge registers tools: a step resolves its tool set
 * before `agent/pre-step` runs, so waiting for the next step would leak one
 * request with the stale list.
 */
function registerToolGate(ctx, warn) {
  /** Per-agent restriction handles, so a changed decision can be replaced. */
  const applied = new Map();
  /** Set once this plugin is disposed; late events and reapply calls stop here. */
  let disposed = false;
  /** Agents seen through the lifecycle events, for switch/settings updates. */
  const live = new Set();
  /** The global tools service, captured from `ctx.inject` below. */
  let toolsService = null;
  /** Session ids → live sessions, for subagent inheritance. Optional. */
  const lookup = sessionLookup(ctx);

  function serviceOf() {
    if (toolsService !== null) return toolsService;
    try {
      return (typeof ctx?.get === "function" ? ctx.get("tools") : undefined) ?? ctx?.tools ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Global tools this build is willing to restrict for this agent.
   *
   * `restrict()` validates its names against `view(scope).restrictableNames`,
   * so taking the candidates from that same view cannot produce an unknown
   * name — and it keeps working on 0.2.3, where `schemas()` is gone from the
   * public surface (registry migration guide). An empty answer here used to
   * mean "hide nothing", so every spelling is probed before giving up.
   */
  function restrictableFor(agent) {
    const candidates = [];
    try {
      const scoped = agent?.ctx?.get?.("tools") ?? agent?.ctx?.tools;
      if (scoped !== null && scoped !== undefined) candidates.push(scoped);
    } catch {
      /* fall through to the global service */
    }
    const service = serviceOf();
    if (service !== null && service !== undefined) candidates.push(service);

    for (const candidate of candidates) {
      try {
        if (typeof candidate.view !== "function") continue;
        const view = candidate.view(agent);
        const names = view?.restrictableNames;
        if (names instanceof Set) return [...names];
        if (Array.isArray(names)) return names.filter((name) => typeof name === "string");
      } catch {
        /* try the next candidate */
      }
    }

    // 0.15.0 dropped `view()`; `names(scope)` is the surviving way to ask the
    // runtime which globals exist, and it feeds the same `restrict()` validator.
    //
    // It answers `{ restrictable, known }`, not a name array. Reading that as an
    // array made the probe answer "cannot see", so the deny list fell through to
    // `getAll(scope)` — a view that already has this gate's own deny applied. The
    // gate then fed on its own output: mask on -> no bridged name visible -> deny
    // empty -> mask lifted; mask off -> 18 names visible -> deny again. One flip
    // per step rewrites the tool block at the head of every prompt, which
    // invalidates the whole cached prefix and turns every step into a full prefill.
    for (const candidate of candidates) {
      try {
        if (typeof candidate.names !== "function") continue;
        const raw = candidate.names(agent);
        const names = raw instanceof Set
          ? [...raw]
          : raw !== null && typeof raw === "object" && raw.restrictable instanceof Set
            ? [...raw.restrictable]
            : asList(raw);
        if (names === null) continue;
        const list = names.filter((name) => typeof name === "string");
        if (list.length > 0) return list;
      } catch {
        /* try the next candidate */
      }
    }

    const entries = toolEntries(service, agent);
    if (entries === null) return null;
    return entries.map(toolNameOf).filter((name) => name !== null);
  }

  /** Tools this agent must not see right now, limited to what is registered. */
  function denyFor(agent) {
    const known = restrictableFor(agent);
    if (!Array.isArray(known)) return null;
    // The decision is the conversation's, not the host's: two windows can sit
    // on opposite sides of the switch at the same time.
    const granted = grantedFor(agent, lookup);
    const deny = [];
    for (const name of known) {
      if (typeof name !== "string") continue;
      if (name === COMPUTER_USE_AGENT_TOOL_NAME) {
        if (!subagentEnabled() || !granted || isComputerUseSubagent(agent)) deny.push(name);
        continue;
      }
      if (name === REVEAL_TOOL_NAME) {
        // The entry itself is dead weight when the desktop is off or when every
        // schema is always shown.
        if (!granted || !lazyToolsEnabled()) deny.push(name);
        continue;
      }
      if (!isBridgedToolName(name)) continue;
      if (granted && isToolRevealed(agent, name)) continue;
      deny.push(name);
    }
    return deny;
  }

  function release(agent) {
    const previous = applied.get(agent);
    if (previous === undefined) return;
    applied.delete(agent);
    try { previous.dispose(); } catch { /* the agent scope may be gone */ }
  }

  /**
   * True while this gate is itself mutating a tool layer. Registering or
   * disposing a restriction runs `ScopedLayers.effect`, which synchronously
   * emits `tools/change`; the listener below re-enters `reapply()`, which used
   * to stack one more `restrict()` per level. Every level but the outermost
   * lost its disposer (only the last handle is kept), so each orphaned deny
   * mask stayed on the agent scope forever — that is why flipping the switch
   * back on, or calling `windows_desktop`, never brought the tool back.
   */
  let applying = false;

  function applyToAgent(agent) {
    if (disposed) return;
    if (applying) return;
    if (agent === null || typeof agent !== "object") return;
    live.add(agent);
    applying = true;
    try {
      const scoped = agent?.ctx?.get?.("tools") ?? agent?.ctx?.tools;
      if (typeof scoped?.restrict !== "function") return;
      const deny = denyFor(agent);
      if (deny === null) return;
      const key = deny.slice().sort().join(",");
      const previous = applied.get(agent);
      if (previous !== undefined && previous.key === key) return;
      release(agent);
      if (deny.length === 0) return;
      try {
        applied.set(agent, { key, dispose: scoped.restrict({ deny }) });
      } catch (error) {
        warn(`could not restrict desktop tools: ${String(error)}`);
      }
    } finally {
      applying = false;
    }
  }

  /**
   * Recompute the restriction for one agent, or for every live agent.
   * Called from the tool gate itself and from the places that change the
   * decision (the Computer Use switch, the settings write, the reveal tool).
   * @param agent - the one agent to update, or undefined for all of them.
   */
  function reapply(agent) {
    if (disposed) return;
    if (agent !== undefined) {
      applyToAgent(agent);
      return;
    }
    for (const candidate of live) applyToAgent(candidate);
    try {
      const registry = typeof ctx?.get === "function" ? ctx.get("agents") : undefined;
      const listed = typeof registry?.list === "function" ? registry.list() : [];
      if (Array.isArray(listed)) for (const candidate of listed) applyToAgent(candidate);
    } catch {
      /* the registry is optional; lifecycle events already track the agents */
    }
  }
  reapplyToolGate = reapply;

  /*
   * The restrictions live on the *agent* scopes, not on this plugin's fiber:
   * `agent.ctx.get("tools").restrict(...)` registers its effect there, so Cordis
   * will not dispose it when this plugin is disabled. Without the cleanup below,
   * disabling the plugin left the deny mask behind — a same-named tool registered
   * later stayed invisible, and re-enabling stacked a second mask that nothing
   * could release (the new instance's `applied` map starts empty).
   *
   * `disposed` is set before the releases: disposing runs `ScopedLayers.effect`,
   * which synchronously emits `tools/change`, and the listener below would
   * otherwise call `reapply()` and put the mask straight back.
   */
  if (typeof ctx?.effect === "function") {
    try {
      ctx.effect(() => () => {
        disposed = true;
        reapplyToolGate = null;
        for (const agent of [...applied.keys()]) release(agent);
        live.clear();
      }, "dsh-windows-mcp: release the per-agent tool restrictions");
    } catch (error) {
      warn(`could not register the tool restriction cleanup: ${String(error)}`);
    }
  }

  if (typeof ctx?.on === "function") {
    const hook = (event, handler, message) => {
      try {
        ctx.on(event, handler);
      } catch (error) {
        if (message) warn(`${message}: ${String(error)}`);
      }
    };
    // The host fuses the agent onto the payload, so destructure it: passing the
    // payload object itself would silently look at an object without a scope.
    hook("agent/created", (payload) => { applyToAgent(payload?.agent); });
    hook("agent/disposed", (payload) => {
      release(payload?.agent);
      live.delete(payload?.agent);
    });
    // Safety net: repairs a decision the events above could not place yet.
    //
    // `agent/pre-step` is a Cordis WATERFALL, not a plain notification: the
    // host (dsh-agent-loop `preStep()`) dispatches it as
    // `waterfall("agent/pre-step", payload, () => ({ kind: "enter", messages }))`
    // and then reads `decision.kind`. A waterfall listener that does not call
    // `next()` vetoes the rest of the chain *including* that built-in, and its
    // own return value becomes the decision — so returning `undefined` here
    // makes the loop throw "Cannot read properties of undefined (reading
    // 'kind')" and kills every turn before the step even starts. Always hand
    // the chain back, whatever happened to the gate.
    hook("agent/pre-step", async (payload, next) => {
      try { applyToAgent(payload?.agent); } catch { /* a gate failure must never break the step */ }
      return typeof next === "function" ? next() : undefined;
    });
    // The bridge registers its tools after startup, so a restriction computed
    // from an empty registry has to be recomputed once they exist.
    hook("tools/change", () => { reapply(); });
  }

  if (typeof ctx?.inject !== "function") return;
  try {
    ctx.inject(["tools"], (scoped) => {
      try {
        if (scoped?.tools) toolsService = scoped.tools;
        if (typeof scoped?.tools?.guard !== "function") return;
        scoped.tools.guard((execution) => {
          const name = execution?.name;
          if (name === COMPUTER_USE_AGENT_TOOL_NAME) {
            if (!subagentEnabled()) {
              return "The computer-use subagent is switched off in the dsh-windows-mcp settings.";
            }
            if (isComputerUseSubagent(execution?.agent)) {
              return `"${name}" is not available inside the computer-use subagent.`;
            }
            if (!grantedFor(execution?.agent, lookup)) {
              return "Computer Use is switched off for this session. Switch the Computer Use control on in this session's composer and retry.";
            }
            return undefined;
          }
          if (!isBridgedToolName(name)) return undefined;
          if (!grantedFor(execution?.agent, lookup)) {
            return `Computer Use is switched off for this session, so "${name}" is not available. Switch the Computer Use control on in this session's composer and retry.`;
          }
          if (!isToolRevealed(execution?.agent, name)) {
            return `"${name}" is hidden to save context. Call ${REVEAL_TOOL_NAME} first (with no arguments it reveals every desktop capability), then retry.`;
          }
          return undefined;
        });
      } catch (error) {
        warn(`could not install the Computer Use dispatch guard: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the tools service for the dispatch guard: ${String(error)}`);
  }
}

/**
 * Register the one-line entry that reveals the desktop capabilities on demand.
 * The tool itself is tiny; the eighteen bridge schemas only reach the model
 * after it has been called, which is the whole point.
 */
function registerRevealTool(ctx, warn) {
  if (typeof ctx?.inject !== "function") return;
  /** Session ids → live sessions, for subagent inheritance. Optional. */
  const lookup = sessionLookup(ctx);
  try {
    ctx.inject(["tools"], (scoped) => {
      try {
        if (typeof scoped?.tools?.register !== "function") return;
        const dispose = scoped.tools.register({
          name: REVEAL_TOOL_NAME,
          description: REVEAL_TOOL_DESCRIPTION,
          parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
              names: {
                type: "array",
                items: { type: "string" },
                description:
                  'Capability names to reveal, e.g. "mcp__windows__Screenshot". Omit to reveal every capability.',
              },
              query: {
                type: "string",
                description:
                  "Optional keyword filter (screenshot, click, type, window, clipboard, process) when the exact name is unknown.",
              },
            },
          },
          output: {
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                revealed: { type: "array", items: { type: "string" } },
                tools: { type: "array", items: { type: "object" } },
                note: { type: "string" },
              },
              required: ["revealed", "tools", "note"],
            },
            render(_args, value) {
              const lines = [];
              const revealed = Array.isArray(value?.revealed) ? value.revealed : [];
              lines.push(
                revealed.length === 0
                  ? "No desktop capability was revealed."
                  : `Revealed ${revealed.length} desktop capability/capabilities for the next step.`,
              );
              const catalog = Array.isArray(value?.tools) ? value.tools : [];
              for (const tool of catalog) {
                const label = typeof tool?.name === "string" ? tool.name : "unknown";
                const description = typeof tool?.description === "string" ? tool.description : "";
                lines.push("", `${label}: ${description}`);
                if (tool?.parameters !== null && tool?.parameters !== undefined) {
                  lines.push(`  parameters: ${JSON.stringify(tool.parameters)}`);
                }
              }
              if (typeof value?.note === "string" && value.note !== "") lines.push("", value.note);
              return [{ type: "text", text: lines.join("\n") }];
            },
          },
          execute(args, exec) {
            if (!grantedFor(exec?.agent, lookup)) {
              return {
                revealed: [],
                tools: [],
                note: "Computer Use is switched off for this session, so there is nothing to reveal. Ask the user to switch the Computer Use control on in this session's composer first.",
              };
            }
            const catalog = desktopCatalog(scoped.tools, exec?.agent);
            const names = Array.isArray(args?.names) ? args.names.map((value) => String(value)).filter((value) => value !== "") : [];
            const query = typeof args?.query === "string" ? args.query.trim().toLowerCase() : "";
            let picked = catalog;
            if (names.length > 0) {
              picked = catalog.filter((entry) =>
                names.some(
                  (wanted) =>
                    wanted === entry.name ||
                    `${BRIDGE_TOOL_PREFIX}${wanted}` === entry.name ||
                    (entry.name.startsWith(BRIDGE_TOOL_PREFIX) && entry.name.slice(BRIDGE_TOOL_PREFIX.length) === wanted),
                ),
              );
            } else if (query !== "") {
              picked = catalog.filter(
                (entry) => entry.name.toLowerCase().includes(query) || entry.description.toLowerCase().includes(query),
              );
            }
            const state = revealStateFor(exec?.agent);
            for (const entry of picked) state.names.add(entry.name);
            if (catalog.length > 0 && picked.length === catalog.length) state.all = true;
            // Apply now: the next step resolves its tool set before the
            // pre-step hook runs, so waiting would hide the revealed tools for
            // one more request than the note promises.
            if (reapplyToolGate !== null) reapplyToolGate(exec?.agent);
            const note =
              picked.length === 0
                ? `Nothing matched. Known capabilities: ${catalog.map((entry) => entry.name).join(", ")}`
                : "The revealed tools are callable on the next step; every hidden one stays hidden until you reveal it too.";
            return { revealed: picked.map((entry) => entry.name), tools: picked, note };
          },
        });
        try {
          if (typeof dispose === "function" && typeof scoped.on === "function") scoped.on("dispose", dispose);
        } catch {
          /* disposal is best-effort */
        }
      } catch (error) {
        warn(`could not register the ${REVEAL_TOOL_NAME} tool: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the tools service for the reveal tool: ${String(error)}`);
  }
}

/* ------------------------------------------------------------------ *
 * diagnostics
 * ------------------------------------------------------------------ */

/**
 * Build the human-readable doctor report.
 * @param tools - the `tools` service, or undefined.
 * @param probe - optional desktop probe outcome (`probeDesktop()` or a fixture).
 * @param agent - the agent asking, so the switch is reported for *its* session.
 * @param lookup - session-id resolver for subagent inheritance; optional.
 */
function buildReport(tools, probe, agent, lookup) {
  const lines = [];
  const advice = [];
  const granted = grantedFor(agent, typeof lookup === "function" ? lookup : () => null);

  const uv = which("uv");
  const uvx = which("uvx");
  const python = which("python") ?? which("py");
  const manifest = readJson(join(packageRoot, "package.json"));

  lines.push(`dsh-windows-mcp ${selfVersion()} — Windows-MCP bridge diagnostics`);
  lines.push(`host           : node ${process.version} / ${process.platform} ${process.arch}`);
  lines.push(`uv             : ${uv ?? "NOT FOUND"}`);
  lines.push(`uvx            : ${uvx ?? "NOT FOUND"}`);
  lines.push(`python         : ${python ?? "not on PATH"}`);
  const dependency = dependencySnapshot(which, windowsMcpVersionPin(readText(patchPath)));
  lines.push(
    `windows-mcp    : ${
      dependency.installed
        ? `${dependency.version ?? "version unknown"} — ${dependency.executable}`
        : "not installed through `uv tool` (install it from Settings → Plugins → this bundle, or run `uv tool install windows-mcp`)"
    }`,
  );

  const update = updater === null ? null : updater.view();
  if (update !== null) {
    const managed = update.versions;
    lines.push(
      `managed install : ${
        managed.active === null
          ? "none yet — the global `uv tool` installation is used (installing or updating creates one)"
          : `v${managed.active} under ${managed.toolchainRoot}`
      }`,
    );
    if (managed.previous !== null) lines.push(`  rollback to  : v${managed.previous}`);
    if (managed.available.length > 0) lines.push(`  installed    : ${managed.available.map((version) => `v${version}`).join(", ")}`);
    if (update.check.latest === null) {
      lines.push("  latest       : not checked yet — press Check for updates in Settings → Plugins");
    } else {
      lines.push(`  latest       : v${update.check.latest}${managed.updateAvailable ? " — an update is available" : " — up to date"}`);
    }
  }

  if (uv === null && uvx === null) {
    advice.push(
      "Install uv (https://docs.astral.sh/uv/) and make sure it is on the PATH of the process that runs DSH — the Settings → Desktop page needs it to install Windows-MCP. Booting DSH does not need it.",
    );
  }

  const configFile = describeFile(join(windowsMcpHome, "config.toml"));
  const serverLog = describeFile(join(windowsMcpHome, "server.log"));
  const startScript = describeFile(join(windowsMcpHome, "start-server.cmd"));
  lines.push(`~/.windows-mcp : ${existsSync(windowsMcpHome) ? "present" : "absent"}`);
  lines.push(`  config.toml  : ${configFile === null ? "absent" : `${configFile.bytes} B, ${configFile.modified}`}`);
  lines.push(`  server.log   : ${serverLog === null ? "absent" : `${serverLog.bytes} B, ${serverLog.modified}`}`);
  lines.push(`  start-server : ${startScript === null ? "absent" : startScript.path}`);
  if (startScript !== null) {
    lines.push(
      "  note         : a scheduled-task install exists; it serves streamable-http on 127.0.0.1:8000, while this plugin's default row uses stdio.",
    );
  }

  // The only check that looks at the live session rather than at files: the
  // configuration can be perfect while UI Automation is empty.
  const probeInfo = describeProbe(probe ?? null);
  lines.push(`desktop probe  : ${probeInfo.line}`);

  lines.push(
    `computer use   : ${granted ? "ON for this session — the bridged desktop tools are offered and callable" : `OFF for this session — every ${BRIDGE_TOOL_PREFIX}* tool is hidden from the model and denied at dispatch`}`,
  );
  lines.push(
    `lazy tools     : ${
      lazyToolsEnabled()
        ? `ON — only ${REVEAL_TOOL_NAME} is offered until the model calls it, then the revealed desktop tools join the next step`
        : "OFF — every desktop tool schema is offered on every step"
    }`,
  );
  lines.push(
    `  scope        : per session — the switch belongs to the conversation that flipped it, is never written to disk here, and a session that never decided follows the settings default (${defaultGrantEnabled() ? "ON" : "OFF"})`,
  );
  if (!granted) {
    lines.push(
      "  hint         : switch it on with the Computer Use control in this session's composer (top-left of the input row) to give this agent the desktop.",
    );
  }

  const inventory = toolInventory(tools);
  if (inventory !== null) {
    lines.push(`tools          : ${inventory.total} registered, ${inventory.bridged.length} bridged`);
    lines.push(
      `  bridged      : ${inventory.bridged.length === 0 ? "NONE — the bridge did not register any windows tool" : inventory.bridged.join(", ")}`,
    );
    if (inventory.bridged.length === 0) {
      advice.push(
        "No `mcp__windows__*` tool is registered. The bridge row ships disabled so DSH can boot on any network; install the dependency from Settings → Desktop, then restart DSH. If it is installed already, check the effective row below for `disabled`/`command` and the host log for `mcp-client(windows)` lines.",
      );
    }
  } else {
    lines.push("tools          : (tool runtime did not expose a listing)");
  }

  const source = effectivePatchSource();
  const block = bridgeBlock();
  lines.push("");
  lines.push(`effective rows from ${source.path}:`);
  if (source.profile === null) {
    const why =
      source.reason === "no-marker"
        ? `the profile patch at ${source.candidate} has no machine-written marker, so rows outside it are ignored`
        : source.reason === "no-profile-file"
          ? `there is no profile patch at ${source.candidate}`
          : "no profile directory could be resolved";
    lines.push(`  (no profile layer is in effect — ${why}; the rows below are the carrier defaults)`);
    if (source.reason === "no-marker") {
      advice.push(
        "A profile patch exists but has no machine-written marker, so a hand-written bridge row in it is ignored. Write the row from Settings → Desktop, or wrap it in `# >>> dsh-windows-mcp ...` / `# <<< dsh-windows-mcp <<<`.",
      );
    }
  }
  lines.push(block === null ? "  (cordis.patch.yml missing or has no windows-mcp-bridge row!)" : block);
  if (block === null) {
    advice.push("cordis.patch.yml is missing or corrupt — reinstall the plugin package.");
  } else if (/^\s*disabled:\s*true\b/mu.test(block)) {
    advice.push("The effective bridge row still says `disabled: true`, so DSH never starts the bridge. Install the dependency from Settings → Desktop, then restart.");
  } else if (/-m["']?\s*,?\s*["']?stdio/iu.test(block)) {
    advice.push(
      "The bridge `args` pass `-m stdio`; `windows-mcp serve` accepts `--transport stdio` and exits immediately on `-m`, which looks exactly like `0 bridged`. Fix the row in Settings → Desktop.",
    );
  }

  lines.push("");
  lines.push(`declared in package.json: ${manifest?.name ?? "?"}@${manifest?.version ?? "?"}`);

  // The probe can prove an upstream defect. Keep it out of `advice` (which
  // means "you can fix this here") so the verdict stays honest about ownership.
  if (probeInfo.notes.length > 0) {
    lines.push("");
    lines.push(`upstream       : ${UPSTREAM_UIA_ISSUE}`);
    for (const note of probeInfo.notes) lines.push(`  - ${note}`);
  }

  lines.push("");
  if (advice.length === 0 && probeInfo.notes.length > 0) {
    lines.push("verdict        : configuration looks complete — the failures above come from Windows UI Automation upstream, not from this installation.");
  } else if (advice.length === 0) {
    lines.push("verdict        : configuration looks complete; if a call still fails, read the error text of that call.");
  } else {
    lines.push("verdict        : action required");
    for (const item of advice) lines.push(`  - ${item}`);
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ *
 * plugin entry
 * ------------------------------------------------------------------ */

/** A logger that cannot throw. */
function makeLogger(ctx) {
  let sink = null;
  try {
    const candidate = ctx?.logger;
    sink = typeof candidate === "function" ? candidate(PACKAGE_ID) : candidate ?? null;
  } catch {
    sink = null;
  }
  return (message) => {
    try {
      if (sink !== null && typeof sink.warn === "function") sink.warn(`[${PACKAGE_ID}] ${message}`);
      else if (sink !== null && typeof sink.info === "function") sink.info(`[${PACKAGE_ID}] ${message}`);
      else console.warn(`[${PACKAGE_ID}] ${message}`);
    } catch {
      /* logging must never break the boot */
    }
  };
}

/**
 * Startup audit: log exactly one warning when the bridge cannot possibly work,
 * stay silent otherwise.
 */
function auditStartup(warn) {
  if (!existsSync(patchPath)) {
    warn(`cordis.patch.yml is missing from ${packageRoot} — no Windows-MCP row was mounted. Reinstall the package.`);
    return;
  }
  if (bridgeBlock() === null) {
    warn("cordis.patch.yml has no windows-mcp-bridge row — the profile mounted this plugin but no Windows-MCP server.");
    return;
  }
  if (which("uvx") === null && which("uv") === null) {
    warn("neither `uvx` nor `uv` is on the PATH seen by this DSH process, so the Settings → Desktop page cannot install Windows-MCP. Install uv, then retry the install.");
  }
}

/** Register the doctor tool; failures downgrade to one warning. */
/**
 * Register the dedicated desktop subagent preset. The preset mounts only the
 * persona row: the child gets its own focused prompt and the host-level tool
 * gate hides the bridged schemas until the child calls `windows_desktop`.
 */
function registerComputerUseSubagent(ctx, warn) {
  if (typeof ctx?.inject !== "function") return;
  try {
    ctx.inject(["agentPresets"], (scoped) => {
      try {
        const registry = hostService(scoped, "agentPresets");
        if (typeof registry?.register !== "function") return;
        Promise.resolve(
          registry.register({
            id: COMPUTER_USE_PRESET_ID,
            name: "电脑操控",
            description: "Windows 桌面操控子智能体",
            order: 200,
            plugins: [
              {
                id: "persona",
                name: "@deepseek-ai/dsh-persona",
                config: { prefix: COMPUTER_USE_PROMPT, complete: true },
              },
            ],
          }),
        )
          .then((dispose) => {
            if (typeof dispose === "function" && typeof scoped?.on === "function") scoped.on("dispose", dispose);
          })
          .catch((error) => warn(`could not register the computer-use subagent preset: ${String(error)}`));
      } catch (error) {
        warn(`could not register the computer-use subagent preset: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the agent preset registry: ${String(error)}`);
  }
}

/**
 * Register the one-line entry the main model calls to delegate a desktop task
 * to the dedicated subagent. The child's final report is returned here.
 */
function registerComputerUseTool(ctx, warn) {
  if (typeof ctx?.inject !== "function") return;
  const lookup = sessionLookup(ctx);
  try {
    ctx.inject(["tools"], (scoped) => {
      try {
        if (typeof scoped?.tools?.register !== "function") return;
        const dispose = scoped.tools.register({
          name: COMPUTER_USE_AGENT_TOOL_NAME,
          description:
            "Delegate a Windows desktop task to the dedicated computer-use subagent. The subagent can see the screen (screenshots) and operate the mouse, keyboard, windows, clipboard and processes until the task is done, then returns a report. Give it a self-contained task with any needed context.",
          parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
              task: {
                type: "string",
                description: "What the computer-use subagent should accomplish on the desktop, including all context it needs.",
              },
            },
            required: ["task"],
          },
          output: {
            schema: {
              type: "object",
              properties: { report: { type: "string" } },
              required: ["report"],
              additionalProperties: false,
            },
            render(_args, value) {
              const report = typeof value?.report === "string" ? value.report : JSON.stringify(value, null, 2);
              return [{ type: "text", text: report }];
            },
          },
          async execute(args, exec) {
            if (!subagentEnabled()) {
              throw new Error("The computer-use subagent is switched off in the dsh-windows-mcp settings.");
            }
            if (isComputerUseSubagent(exec?.agent)) {
              throw new Error(`"${COMPUTER_USE_AGENT_TOOL_NAME}" is not available inside the computer-use subagent.`);
            }
            if (!grantedFor(exec?.agent, lookup)) {
              throw new Error(
                "Computer Use is switched off for this session. Switch the Computer Use control on in this session's composer and retry.",
              );
            }
            const task = typeof args?.task === "string" ? args.task.trim() : "";
            if (task === "") throw new Error("task must be a non-empty string.");
            const subagents = hostService(ctx, "subagents");
            if (subagents === null || typeof subagents.startActivation !== "function") {
              throw new Error("The subagent service is not available in this composition.");
            }
            const agentOptions = subagentAgentOptions();
            const activation = await subagents.startActivation({
              provider: "spawn",
              label: "computer use",
              prompt: [{ type: "text", text: task }],
              parent: exec.agent,
              signal: exec.signal,
              delivery: "caller",
              agentPreset: COMPUTER_USE_PRESET_ID,
              ...(agentOptions === null ? {} : { agentOptions }),
            });
            const result = await activation.result;
            return { report: subagentReport(result) };
          },
        });
        try {
          if (typeof dispose === "function" && typeof scoped.on === "function") scoped.on("dispose", dispose);
        } catch {
          /* disposal is best-effort */
        }
      } catch (error) {
        warn(`could not register the ${COMPUTER_USE_AGENT_TOOL_NAME} tool: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the tools service for ${COMPUTER_USE_AGENT_TOOL_NAME}: ${String(error)}`);
  }
}

function registerDoctor(ctx, warn) {
  if (typeof ctx?.inject !== "function") return;
  /** Session ids → live sessions, for subagent inheritance. Optional. */
  const lookup = sessionLookup(ctx);
  try {
    ctx.inject(["tools"], (scoped) => {
      try {
        if (typeof scoped?.tools?.register !== "function") return;
        const dispose = scoped.tools.register({
          name: TOOL_NAME,
          description:
            "Diagnose the Windows-MCP bridge bundled by dsh-windows-mcp: uv/uvx availability, the ~/.windows-mcp install, the effective bridge row, which mcp__windows__* tools are registered, and a live desktop probe (UI Automation windows and display scaling). Use this when the Windows desktop tools are missing, failing, or report success while doing nothing.",
          parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          output: {
            schema: {
              type: "object",
              properties: { report: { type: "string" } },
              required: ["report"],
              additionalProperties: false,
            },
            render(_args, value) {
              const report = typeof value?.report === "string" ? value.report : JSON.stringify(value, null, 2);
              return [{ type: "text", text: report }];
            },
          },
          async execute(_args, exec) {
            // Bounded and read-only; the probe resolves to `{ error }` instead
            // of throwing, so the report is printed either way.
            const probe = await probeDesktop();
            return { report: buildReport(scoped.tools, probe, exec?.agent, lookup) };
          },
        });
        try {
          if (typeof dispose === "function" && typeof scoped.on === "function") scoped.on("dispose", dispose);
        } catch {
          /* disposal is best-effort */
        }
      } catch (error) {
        warn(`could not register the ${TOOL_NAME} tool: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the tools service: ${String(error)}`);
  }
}

/**
 * Serve the client pill: `GET ?sessionId=…` reports that session's grant plus
 * the number of bridged tools, `POST {enabled, sessionId}` records a decision for
 * that one session. The route is registered on the shared web server, so the
 * page loads it from the same origin it was served from.
 */
function registerStateRoute(ctx, warn) {
  if (typeof ctx?.inject !== "function") return;
  /** Session ids → live sessions, for subagent inheritance. Optional. */
  const lookup = sessionLookup(ctx);
  try {
    ctx.inject(["webServer"], (scoped) => {
      try {
        if (typeof scoped?.webServer?.register !== "function") return;

        const respond = (response, status, body) => {
          try {
            const payload = JSON.stringify(body);
            response.writeHead(status, {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "content-length": Buffer.byteLength(payload),
            });
            response.end(payload);
          } catch {
            /* the socket may already be gone */
          }
        };

        /**
         * The signed browser-session cookie the Host's Connection service mints
         * during the launch-token exchange. Every GUI fetch carries it; `curl`,
         * a shell script, or another agent cannot produce it, which is what
         * keeps the Computer Use switch a human decision.
         * @returns `true`, `false`, or `null` when this deployment mounts no
         *   Connection service and the answer is not observable.
         */
        /** The Host's Connection service, wherever this composition exposes it. */
        const connectionService = () => {
          for (const scope of [scoped, ctx]) {
            try {
              if (typeof scope?.get === "function") {
                const found = scope.get("connection");
                if (found !== null && found !== undefined) return found;
              }
            } catch {
              /* a context without that service is a normal composition */
            }
          }
          return null;
        };

        /** Whether the cookie gate can be enforced here, for the doctor and the page. */
        const gateState = () => {
          const found = connectionService();
          const auth = found === null ? null : found.browserAuth;
          const enforced = auth !== null && auth !== undefined && typeof auth.isAuthenticated === "function";
          return { cookie: enforced ? "enforced" : "unobservable" };
        };

        const browserSession = (request) => {
          const connection = connectionService();
          const auth = connection === null || connection === undefined ? null : connection.browserAuth;
          if (auth === null || auth === undefined || typeof auth.isAuthenticated !== "function") return null;
          let secure = false;
          try {
            secure = scoped.get("webServer")?.protocol === "https:";
          } catch {
            secure = false;
          }
          try {
            return auth.isAuthenticated(request, secure) === true;
          } catch {
            return false;
          }
        };

        /**
         * Refuse a mutation that did not come from the GUI window. Reads stay
         * open; every POST that changes the flag, the patch layer, the settings
         * or the toolchain has to prove it speaks for the browser session.
         */
        const guarded = (handler) => (request, response) => {
          if (request.method === "POST" && browserSession(request) === false) {
            respond(response, 401, {
              error: "this change has to come from the DSH window",
              hint: "The request carried no signed session cookie. Use the composer switch or the Settings page: a script, or a model with shell access, cannot turn desktop control on for itself.",
            });
            return;
          }
          handler(request, response);
        };

        /** Map the version manager's install progress onto the prepare shape the page polls. */
        const prepareSnapshot = () => {
          if (updater === null) return null;
          const install = updater.view().install;
          return {
            phase: install.phase === "installing" ? "running" : install.phase,
            startedAt: install.startedAt,
            finishedAt: install.finishedAt,
            error: install.error,
            log: install.log,
            bridge: install.bridge,
            version: install.version,
            mirror: install.mirror,
          };
        };

        /**
         * Settings plus what the profile patch actually says: the two only
         * match after a restart, because the MCP client reads its row at boot.
         */
        const settingsView = () => {
          const current = settings === null ? normalizeSettings(null).settings : settings;
          // The running bridge read its row at boot. Comparing the stored
          // settings with that snapshot is what "restart to apply" means;
          // comparing against the file would hide a pending restart because the
          // write already changed the file.
          const bootText = bootPatchText === null ? effectivePatchSource().text : bootPatchText;
          const applied = bridgeSettingsMatch(current, bootText);
          return {
            settings: current,
            // The page offers Restore defaults, so it needs the values to restore.
            defaults: defaultSettings(),
            bridge: readBridgeSettings(effectivePatchSource().text),
            applied,
            restartRequired: !applied,
            pluginVersion: selfVersion(),
          };
        };

        /**
         * Routes the desktop subagent may run on, for the settings dropdown.
         * The llm service is optional: without one the page keeps the current
         * selection and the subagent inherits the parent model.
         */
        const subagentModelChoices = () => {
          const llm = hostService(ctx, "llm") ?? hostService(scoped, "llm");
          if (llm === null || typeof llm.listProviders !== "function") return null;
          return (async () => {
            let list;
            try {
              list = await llm.listProviders();
            } catch {
              return { available: false, providers: [] };
            }
            const providers = [];
            for (const provider of Array.isArray(list) ? list : []) {
              if (provider === null || typeof provider !== "object" || typeof provider.id !== "string" || provider.id === "") continue;
              let models = [];
              try {
                models = typeof llm.listModels === "function" ? await llm.listModels(provider.id) : [];
              } catch {
                models = [];
              }
              providers.push({
                id: provider.id,
                name: typeof provider.name === "string" && provider.name !== "" ? provider.name : provider.id,
                models: (Array.isArray(models) ? models : [])
                  .filter((model) => model !== null && typeof model === "object" && typeof model.id === "string" && model.id !== "")
                  .map((model) => ({
                    id: model.id,
                    name: typeof model.name === "string" && model.name !== "" ? model.name : model.id,
                  })),
              });
            }
            return { available: true, providers };
          })();
        };

        const respondSettings = (response, status, body) => {
          const pending = subagentModelChoices();
          if (pending === null) {
            respond(response, status, { ...body, subagentModels: { available: false, providers: [] } });
            return Promise.resolve();
          }
          return pending
            .then((subagentModels) => respond(response, status, { ...body, subagentModels }))
            .catch(() => {
              respond(response, status, { ...body, subagentModels: { available: false, providers: [] } });
            });
        };

        /** The session a read asks about, or null for "no particular conversation". */
        const sessionOfRequest = (request) => {
          try {
            const wanted = new URL(String(request?.url ?? ""), "http://127.0.0.1").searchParams.get("sessionId");
            return typeof wanted === "string" && wanted !== "" ? wanted.slice(0, 128) : null;
          } catch {
            return null;
          }
        };

        /**
         * The page's view of the host. `enabled` is the grant of the session the
         * caller named, and `null` when it named none — the Settings page is not
         * a conversation, so there is no host-wide answer to give any more.
         */
        const snapshot = (sessionId = null) => {
          const legacy = dependencySnapshot(which, windowsMcpVersionPin(readText(patchPath)));
          const update = updater === null ? null : updater.view();
          const dependency = updater === null ? legacy : updater.dependencyView(legacy);
          // A version check has to compare the build actually in use. `view()`
          // only knows this plugin's own managed slot, which stays null for a
          // host that runs the global `uv tool` install — that made every check
          // announce an update over the version already running.
          if (update !== null) update.versions.updateAvailable = updateAvailability(update.check.latest, dependency?.version ?? null);
          const granted = sessionId === null ? null : grantedForSessionId(sessionId, lookup);
          return {
            enabled: granted,
            // The scope is part of the payload so a page never has to assume
            // the switch is global — the whole point of this route's shape.
            scope: "session",
            sessionId,
            bridged: bridgedToolCount(scoped.get?.("tools")),
            serverName: "windows",
            dependency,
            prepare: prepareSnapshot(),
            update,
            settings: settingsView(),
            // `enforced` means a cookie-less POST is refused; `unobservable`
            // means this composition mounts no Connection service, so the
            // routes fall back to loopback reachability.
            gate: gateState(),
            desktopTools: {
              lazy: lazyToolsEnabled(),
              revealTool: lazyToolsEnabled() && granted === true ? REVEAL_TOOL_NAME : null,
            },
          };
        };

        const handler = (request, response) => {
          if (request.method === "GET") {
            respond(response, 200, snapshot(sessionOfRequest(request)));
            return;
          }
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          const chunks = [];
          let size = 0;
          request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_STATE_BODY_BYTES) {
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          request.on("end", () => {
            let next;
            try {
              next = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {
              respond(response, 400, { error: "invalid JSON body" });
              return;
            }
            const sessionId = typeof next?.sessionId === "string" ? next.sessionId.trim().slice(0, 128) : "";
            if (typeof next?.enabled !== "boolean" || sessionId === "") {
              respond(response, 400, {
                error: "expected { enabled: boolean, sessionId: string }",
                hint: "the switch belongs to one conversation: a host-wide write would silently move every other window too",
              });
              return;
            }
            rememberGrant(sessionId, next.enabled);
            if (reapplyToolGate !== null) reapplyToolGate();
            respond(response, 200, snapshot(sessionId));
          });
          request.on("error", () => respond(response, 400, { error: "request failed" }));
        };

        /** Start installing the pinned (or newest known) Windows-MCP into its own tool root. */
        const prepareHandler = (request, response) => {
          if (request.method === "GET") {
            respond(response, 200, snapshot());
            return;
          }
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          if (updater === null) {
            respond(response, 503, { error: "the version manager is not ready" });
            return;
          }
          const view = updater.view();
          const target = view.versions.pinned ?? view.check.latest;
          if (target === null) {
            respond(response, 409, { started: false, reason: "no Windows-MCP version is known yet", prepare: prepareSnapshot() });
            return;
          }
          if (view.install.phase === "installing") {
            respond(response, 409, { started: false, reason: "an install is already running", prepare: prepareSnapshot() });
            return;
          }
          void updater
            .installVersion(target)
            .then((result) => {
              if (result === null || result === undefined || result.ok !== true) {
                warn(`the install did not start: ${result?.error ?? "unknown error"}`);
              }
            })
            .catch((error) => warn(`the install did not start: ${String(error)}`));
          // A refusal (missing `uv`, unknown version) is recorded synchronously,
          // before the promise settles, so it can be reported right here instead
          // of answering 202 and leaving the page on `phase: "idle"`.
          const after = updater.view().install;
          const refused = after.phase === "failed" && typeof after.error === "string";
          respond(response, refused ? 409 : 202, {
            started: !refused,
            reason: refused ? after.error : undefined,
            spec: `windows-mcp@${target}`,
            prepare: prepareSnapshot(),
          });
        };

        /** Stop a running install. */
        const cancelHandler = (request, response) => {
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          const result = updater === null ? { cancelled: false } : updater.cancel();
          respond(response, 200, { cancelled: result.cancelled === true, prepare: prepareSnapshot() });
        };

        /** Point the bridge at the active executable (managed install first). */
        const bridgeHandler = (request, response) => {
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          const view = updater === null ? null : updater.view();
          const executable = view?.versions?.activeExecutable ?? windowsMcpExecutable();
          if (executable === null) {
            respond(response, 409, {
              ok: false,
              error: "Windows-MCP is not installed yet, so there is nothing to point the bridge at.",
            });
            return;
          }
          respond(response, 200, writeBridgeOverride(executable, { warn, version: selfVersion() }));
        };

        /** Check for, install, activate and roll back Windows-MCP versions. */
        const updateHandler = (request, response) => {
          if (request.method === "GET") {
            respond(response, 200, updater === null ? { error: "the version manager is not ready" } : updater.view());
            return;
          }
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          if (updater === null) {
            respond(response, 503, { error: "the version manager is not ready" });
            return;
          }
          const chunks = [];
          let size = 0;
          request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_STATE_BODY_BYTES) {
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          request.on("end", () => {
            let body;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            } catch {
              respond(response, 400, { error: "invalid JSON body" });
              return;
            }
            const action = typeof body?.action === "string" ? body.action : "";
            const version = typeof body?.version === "string" && body.version !== "" ? body.version : null;
            const allowed = [...UPDATE_ACTIONS, "cancel"];
            if (!allowed.includes(action)) {
              respond(response, 400, { error: `expected { action } in ${allowed.join(", ")}` });
              return;
            }
            if (action === "check") {
              void updater.check({ force: true });
              respond(response, 202, { started: true, action });
              return;
            }
            if (action === "install") {
              const view = updater.view();
              const target = version ?? view.check.latest ?? view.versions.pinned;
              if (target === null) {
                respond(response, 409, { ok: false, error: "no Windows-MCP version is known yet — check for updates first" });
                return;
              }
              void updater.installVersion(target);
              respond(response, 202, { started: true, action, version: target });
              return;
            }
            if (action === "cancel") {
              respond(response, 200, updater.cancel());
              return;
            }
            if (action === "activate") {
              if (version === null) {
                respond(response, 400, { error: "activate needs { version }" });
                return;
              }
              respond(response, 200, updater.activateInstalled(version));
              return;
            }
            respond(response, 200, updater.rollback());
          });
          request.on("error", () => respond(response, 400, { error: "request failed" }));
        };

        /**
         * Read and update the user settings. Plugin settings apply at once;
         * bridge settings are written into the profile patch row and only take
         * effect after DSH restarts.
         */
        const settingsHandler = (request, response) => {
          if (request.method === "GET") {
            void respondSettings(response, 200, settingsView());
            return;
          }
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          const chunks = [];
          let size = 0;
          request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_SETTINGS_BODY_BYTES) {
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          request.on("end", async () => {
            let body;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            } catch {
              respond(response, 400, { error: "invalid JSON body" });
              return;
            }
            const incoming = body !== null && typeof body === "object" && body.settings !== null && typeof body.settings === "object" ? body.settings : body;
            const normalized = normalizeSettings(incoming);
            const stored = writeSettings(normalized.settings, stateDirectory);
            settings = stored.settings;
            if (reapplyToolGate !== null) reapplyToolGate();
            const wanted = bridgeSettingsOf(settings);
            if (bridgeSettingsMatch(settings, effectivePatchSource().text)) {
              await respondSettings(response, 200, {
                ok: true,
                saved: stored.written,
                problems: normalized.problems,
                write: null,
                ...settingsView(),
              });
              return;
            }
            const view = updater === null ? null : updater.view();
            const executable = view?.versions?.activeExecutable ?? windowsMcpExecutable();
            if (executable === null) {
              await respondSettings(response, 200, {
                ok: true,
                saved: stored.written,
                problems: normalized.problems,
                write: { ok: false, error: "Windows-MCP is not installed yet, so the bridge row was left untouched" },
                ...settingsView(),
              });
              return;
            }
            const written = writeBridgeOverride(executable, {
              warn,
              version: selfVersion(),
              settings: wanted,
              authoritative: true,
            });
            await respondSettings(response, 200, {
              ok: written.ok === true,
              saved: stored.written,
              problems: normalized.problems,
              write: written,
              ...settingsView(),
            });
          });
          request.on("error", () => respond(response, 400, { error: "request failed" }));
        };

        /**
         * Remember that this profile has seen the first-run welcome.
         *
         * The page writes the ack to localStorage first, but phones evict
         * script-writable storage (private tabs, ITP after a week), which
         * brought the full-screen dialog back. The flag also lives in the
         * profile settings, so the acknowledgement survives a storage reset
         * and covers every browser pointed at this profile.
         */
        const welcomeHandler = (request, response) => {
          if (request.method !== "POST") {
            respond(response, 405, { error: "method not allowed" });
            return;
          }
          const chunks = [];
          let size = 0;
          request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_STATE_BODY_BYTES) {
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          request.on("end", () => {
            let body;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            } catch {
              respond(response, 400, { error: "invalid JSON body" });
              return;
            }
            if (body === null || typeof body !== "object" || typeof body.seen !== "boolean") {
              respond(response, 400, { error: "seen must be a boolean" });
              return;
            }
            const base = settings === null ? defaultSettings() : settings;
            const next = { ...base, plugin: { ...base.plugin, welcomeSeen: body.seen } };
            const stored = writeSettings(next, stateDirectory);
            settings = stored.settings;
            respond(response, 200, { ok: true, seen: settings.plugin.welcomeSeen });
          });
          request.on("error", () => respond(response, 400, { error: "request failed" }));
        };

        // Every mutation is gated on the GUI's signed session cookie: the
        // Host's launch token is the only way to obtain one, so desktop
        // control cannot be switched on by a script or by another agent.
        //
        // `webServer.register()` returns a bare disposer that is not tied to
        // this fiber. Handing it to `scoped.effect` is what removes the routes
        // when the plugin is disabled: without it the table keeps the unloaded
        // handlers, they keep answering, and enabling the plugin again fails
        // with "duplicate route" until the host restarts.
        const registerRoute = (path, routeHandler) => {
          const register = () => scoped.webServer.register({ kind: "exact", path, handler: guarded(routeHandler) });
          if (typeof scoped.effect === "function") {
            scoped.effect(register, `dsh-windows-mcp: ${path} route`);
            return;
          }
          register();
        };
        registerRoute(STATE_ROUTE, handler);
        registerRoute(PREPARE_ROUTE, prepareHandler);
        registerRoute(PREPARE_CANCEL_ROUTE, cancelHandler);
        registerRoute(BRIDGE_ROUTE, bridgeHandler);
        registerRoute(UPDATE_ROUTE, updateHandler);
        registerRoute(SETTINGS_ROUTE, settingsHandler);
        registerRoute(WELCOME_ROUTE, welcomeHandler);
      } catch (error) {
        warn(`could not register the Computer Use state route: ${String(error)}`);
      }
    });
  } catch (error) {
    warn(`could not inject the web server: ${String(error)}`);
  }
}

/**
 * Plugin entry point. Never throws.
 * @param ctx - host cordis context.
 */
export function apply(ctx) {
  try { integrateFeaturedPlugins(ctx, FEATURED_SOURCE) } catch (error) {
    console.error('[dsh-windows-mcp] featured-plugins integration failed; continuing', error)
  }
  try {
    const warn = makeLogger(ctx);
    settings = readSettings(stateDirectory);
    bootPatchText = effectivePatchSource().text;
    updater = createUpdater({
      warn,
      resolver: which,
      pinned: windowsMcpVersionPin(readText(patchPath)),
      preferredMirror: () => (settings === null ? "auto" : settings.plugin.preferredMirror),
      writeBridge: (executable) =>
        writeBridgeOverride(executable, {
          warn,
          version: selfVersion(),
          settings: settings === null ? null : bridgeSettingsOf(settings),
        }),
    });
    auditStartup(warn);
    registerDoctor(ctx, warn);
    registerComputerUseSubagent(ctx, warn);
    registerComputerUseTool(ctx, warn);
    registerStateRoute(ctx, warn);
    registerToolGate(ctx, warn);
    registerRevealTool(ctx, warn);
    // Check for a newer Windows-MCP build in the background (cheap: a ranged
    // read per mirror, cached for hours). The page shows the result; the boot
    // never waits for it, and a failure only costs the last known answer. The
    // settings page can turn this off.
    if (settings === null || settings.plugin.autoCheckUpdates === true) {
      try {
        void updater.check({ force: false }).catch(() => {});
      } catch {
        /* a failed check is not a boot problem */
      }
    }
  } catch {
    /* apply() must not throw, whatever happens */
  }
}

export default { name: PACKAGE_ID, apply };
