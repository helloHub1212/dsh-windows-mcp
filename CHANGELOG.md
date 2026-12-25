# Changelog

## [Unreleased]

### Added

- A sidebar shortcut for the integrated SkillPie plugin index: a **精选插件 /
  Featured plugins** entry is registered under **Plugins** (and above a
  third-party plugin market entry) and opens the official **Plugins → Discover**
  tab. It is only a sidebar entry — no custom page, tab or panel is added — and
  it registers only once the official Plugins page and its Discover tab exist.
  The host-side plugin index integration is unchanged.

## [0.2.25] - 2026-12-25

### Changed

- Replaced the old inline `dsh-featured` Featured-tab entry with the new SkillPie
  plugin-index integration. The host half now enables the official custom plugin
  index bundle and idempotently adds the third-party SkillPie index source
  (`https://skillpie.cn/api/plugins/index.json`); it adds no custom tab and
  leaves the existing third-party market setup in place once integrated.

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.24] - 2026-12-16

### Added

- **Computer Use subagent.** The main model can delegate a whole Windows
  desktop task through `windows_computer_use` to a dedicated subagent with its
  own prompt, and receives its final report. The settings page adds a switch
  for the subagent entry and a provider/model selector for new subagents
  (default: follow the main model).
- **Desktop control panel sidebar entry.** The Desktop page now also appears in
  the main sidebar as a top-level panel. It reuses the existing settings page,
  so dependency, bridge, update, subagent, and tool-exposure controls are
  reachable directly from the sidebar without opening Settings.

## [0.2.23] - 2026-12-14

### Fixed

- **The reveal tool finds the bridged tools when the scoped listing still shows
  other tools.** On a real host the scoped listing carries every non-bridged
  tool (`bash`, `pwsh`, the reveal entry itself), so it is never empty while the
  gate masks the bridged ones. `desktopCatalog()` only fell back when the
  listing was empty, then filtered for `mcp__windows__*` and came up with
  nothing, so `windows_desktop` answered `Known capabilities:` with nothing
  under it and lazy mode was unusable. It now falls back to the unscoped listing
  whenever the bridged-name filter yields no capability.

## [0.2.22] - 2026-12-12

### Fixed

- **The tool gate stops flipping once per step on DSH 0.15.x.** `names(scope)`
  answers `{ restrictable, known }` on that build, not a name array. `asList()`
  returned `null` for it, the probe fell through to `getAll(scope)` — a view that
  already has this gate's own deny applied — and the gate fed on its own output:
  mask on → no bridged name visible → deny empty → mask lifted; mask off → 18
  names visible → deny again. Every step rewrote the tool block at the head of the
  prompt, so the whole prefix was re-prefilled and prompt caching never hit. The
  probe now reads the object shape, and `desktopCatalog()` falls back to the
  unscoped listing when the gate has hidden everything — otherwise the reveal tool
  could never enumerate what it exists to reveal.

## [0.2.21] - 2026-12-11

### Fixed

- **Hand-edited bridge values survive an install.** The profile patch row
  replaces the whole `config`, so every reinstall used to restate this package's
  defaults over whatever the user had typed — a `toolCallTimeoutMs` of their own
  quietly dropped to the shipped value, which then showed up as randomly timing
  out `Move`/`Click`/`Type`. The writer now reads the row already in the file
  first and keeps its values, removes the old row instead of stacking a second
  copy, and only overrides them when the settings page saves them.

- **The tool gate keeps working on hosts that dropped `view()`.** DSH 0.15.0
  reduced the tool registry to `getAll(scope)`/`names(scope)`; the listing probe
  only knew `definitions()`/`schemas()`, answered "cannot see", and the reveal
  tool returned nothing while the gate hid every bridged tool. The probe now
  accepts those listings (and scoped calls), falls back to names for the deny
  list, and the reveal tool asks with the calling agent's scope.

## [0.2.20] - 2026-12-07

### Fixed

- **Disabling the plugin gives the agents back their tools.** The per-agent
  `tools.restrict({ deny })` handles live on the agents' scopes, not on this
  plugin's fiber, so nothing released them when the plugin was disabled or
  uninstalled. A same-named tool registered afterwards stayed invisible, and
  re-enabling stacked a second mask that no instance owned. The gate now
  registers its own cleanup: it stops applying, releases every handle and then
  ignores the `tools/change` echo that disposing a restriction emits.

## [0.2.19] - 2026-12-05

### Fixed

- **Lazy tools hides the bridged schemas again on DSH 0.2.3.** The tool
  registry dropped `schemas()` from its public surface; the gate read names
  through that call, so a missing method turned into an empty deny list and all
  eighteen `mcp__windows__*` definitions were sent with the first request. The
  deny list now comes from `view(scope).restrictableNames` — the same view
  `restrict()` validates against — with `definitions()`/`schemas()` as fallbacks,
  so old and new builds are both gated.
- **`doctor` and `windows_desktop` survive the same rename.** The registry probe
  moved into one helper; the tool count and the capability dump no longer read
  as zero when a build stops exposing `schemas()`, and a runtime that offers
  neither spelling says so instead of reporting nothing registered.

## [0.2.18] - 2026-12-05

### Changed

- **`doctor` explains a skipped profile layer.** When the profile patch has no
  machine-written marker (or is missing), the report now says which file it
  looked at and why the carrier rows are what it printed, instead of silently
  pointing at the package copy. A hand-written bridge row outside the marker
  block is also called out, with the exact markers to wrap it in.
- **`doctor` recognises a bridge row that cannot start.** `-m stdio` in `args`
  is flagged: `windows-mcp serve` only accepts `--transport stdio`, and the
  child exits in under a second, which otherwise reads exactly like a row that
  was never merged.

### Documentation

- Troubleshooting entries for the Tk-based consent overlay (embeddable Python
  has no `tkinter`), the `key-value` placeholder package versus
  `py-key-value-aio`, and input injection failing while read-only tools work.

## [0.2.17] - 2026-12-05

### Fixed

- **The composer pill follows the language picked in DSH.** Switching DSH to
  English now turns the pill, its tooltip and its accessible name English (and
  back), instead of staying on the language the browser reports. The locale
  service is re-checked when it arrives after startup and the pill repaints as
  soon as the host changes language.

## [0.2.16] - 2026-12-04

### Fixed

- **The Settings page no longer claims a restart is pending forever.** Bridge
  values are compared against the profile patch DSH actually merges, not the
  inert carrier patch shipped in the package, and a pending restart is
  recognised from the values the running bridge booted with — the banner clears
  after the restart that applies them.
- **`doctor` prints the rows that are in effect.** The "effective rows" section
  now quotes the profile layer (or says plainly that the carrier defaults are
  what it found), and calls out a bridge row that is still `disabled: true`
  instead of leaving a silent "0 bridged".

## [0.2.15] - 2026-11-30

### Fixed

- **The welcome dialog no longer comes back on a phone.** Dismissing it now
  also records the acknowledgement in the profile settings, and the page asks
  the host before it covers the screen, so clearing browser storage, opening a
  private tab, or using mobile Safari after its storage eviction keeps it
  closed. The Settings page can show the welcome again on demand.

## [0.2.14] - 2026-11-29

### Fixed

- **Rewriting the machine block no longer deletes other plugins' entries.** The
  profile patch writer now removes only its own `windows-mcp-bridge` row and
  carries every other row inside its markers over untouched — including a row a
  later settings change appended there — so `llm-pi-ai` providers, `mnemon`
  entries, and anything else that landed in the interval survive a bridge
  rewrite. A broken marker pair no longer drops the rows below it either.

## [0.2.13] - 2026-11-26

### Fixed

- **Disabling the plugin releases its routes.** The six HTTP routes are now tied
  to the plugin lifecycle, so a disabled plugin stops answering immediately and
  enabling it again registers them normally instead of failing with a duplicate
  route until the host restarts.
- **A managed update no longer collides with the bridge it is running.** Each
  version now keeps its console script inside its own tool directory instead of
  the shared `~/.local/bin`, so installing an update writes a new executable and
  never touches the file the running bridge holds open. Existing installations
  keep resolving their `Scripts/windows-mcp.exe`.

## [0.2.12] - 2026-11-23

### Added

- A **Featured plugins** tab on the Plugins page, via the community
  [dsh-featured](https://github.com/skillpie/dsh-plugins/tree/main/dsh-plugins-plugin)
  integration: a lightweight entry that recommends community-featured plugins and
  installs the full `dsh-featured` plugin in one click — opening the tab installs
  nothing by itself, the full plugin starts only after the button is pressed (the
  full version then takes over the tab; the inline entry yields automatically so
  the tab never doubles). The integration provides the entry only — being listed
  in the featured catalog is decided by skillpie.cn's curation process.

## [0.2.11] - 2026-11-15

### Changed

- **The Computer Use switch belongs to one conversation.** Turning it on in one
  chat no longer hands the desktop to every other session and its subagents, and
  turning it off in one no longer hides a second chat’s tools while a task is
  running. A subagent inherits its parent conversation’s grant; a forked or
  resumed conversation starts from the default. The grant lives in the host’s
  memory and clears on restart — no file on disk can pre-authorize a session,
  and the old `dsh-windows-mcp.state.json` is no longer read, so upgrading starts
  every session off until it is switched on again.
- **New setting: Grant new sessions by default** (Settings → Desktop → Tool
  exposure, off). A conversation that has never touched the pill starts with the
  desktop granted; the pill still overrides it for that session in either
  direction. Changing the default applies to running sessions immediately.
- The state route now states its scope: a read answers `enabled: null` when no
  session is named, and a write without a session id is refused instead of
  silently moving every window.

### Fixed

- A desktop tool call that names no session is refused rather than inheriting
  another conversation’s grant.

## [0.2.10] - 2026-11-13

### Fixed

- **Reinstalling the version the bridge is running no longer breaks it.**
  Windows locks the running `windows-mcp.exe`, so an in-place reinstall deleted
  part of the environment and then failed, leaving an install that could not
  start. The installer now detects that the target version is in use, refuses
  before uv starts, and names the directory and process; switching to another
  installed version (or disabling the bridge), restarting DSH, then installing
  works as expected. The refusal is shown on the Dependency card like any other
  install failure.
- **A locked directory is not blamed on the mirror.** When uv cannot remove a
  directory because a file is in use, the reasons that are identical on every
  mirror now stop the mirror walk instead of trying all seven and reporting
  "mirror failed".

### Changed

- Docs: Screenshot downscaling and `USER_CONTROL` refusals are explained in the
  troubleshooting tables (Chinese and English).

## [0.2.9] - 2026-11-12

### Fixed

- **Installing without uv no longer looks like nothing happened.** When uv is
  missing, the Dependency card now says so, shows the command that installs it,
  and links to the instructions. Pressing "Download and install" reports the
  refusal together with the host's own reason instead of leaving the page on
  idle with no loading, no log and no error.

### Changed

- A refused install request answers with its reason, and the refusal is part of
  the install state — every view of the page sees it, not only the one that
  clicked.

## [0.2.8] - 2026-11-11

### Fixed

- **A dead UI Automation tree is diagnosed instead of guessed at.**
  `windows_mcp_doctor` now measures the live desktop: how many top-level windows
  UI Automation can enumerate, how many window handles exist, and the display
  scale. When UI Automation sees a single window while more exist — Snapshot
  prints "No windows found", and Move/Click/Type report success without doing
  anything — the report names upstream CursorTouch/Windows-MCP#607 and states
  that the installation is fine. On high-DPI displays it also explains why
  absolute coordinates drift. The probe is read-only and bounded, and prints
  "not measured" when PowerShell is unavailable.

### Changed

- Settings → Desktop and both READMEs point at the same upstream report when a
  screenshot works but the desktop tools do nothing.

## [0.2.7] - 2026-11-11

### Fixed

- **Sessions start again.** Computer Use no longer takes over the host's step
  chain, so a message gets an answer instead of failing before the first step
  with `Cannot read properties of undefined (reading 'kind')`.
- **The switch turns back on.** A changed decision now releases the previous
  restriction before applying the new one, so switching Computer Use off and on
  again — or calling the reveal tool — brings the desktop tools straight back
  without restarting DSH.
- **A gate failure can no longer end a turn.** Errors inside the tool gate are
  contained; the step still runs with the model's normal tool list.

## [0.2.6] - 2026-11-11

### Fixed

- **Desktop tools that are hidden are really gone from the request.** With
  Computer Use off — or with lazy tools on and nothing revealed yet — the 18
  `mcp__windows__*` schemas no longer reach the model: each agent's tool scope
  loses them, so a closed switch saves about 4,000 tokens on every turn instead
  of only refusing the call.
- **A failed install now names its cause instead of blaming every mirror.**
  When a dependency has no wheel for the chosen Python (PyYAML on Python 3.15)
  the page shows uv's own error; the installer no longer walks all seven
  mirrors for a failure no mirror can fix. Installs also ask uv for Python 3.14,
  so a machine whose newest interpreter is 3.15 gets a working install instead
  of a compiler error.
- **The settings page saves itself, and a failed save is visible.** Changes are
  written a moment after editing; a failed write shows the reason and "Restore
  defaults" asks before resetting.
- **The screenshot flash checkbox means what it says.** A ticked box now turns
  the border on, instead of storing the opposite of what the label described.
- **"Update available" appears only when an update is really available.** A
  host running the global `uv tool` install no longer reports an update forever.
- **The composer switch matches the composer's own controls** in height, type,
  radius and hover colour, and a reloaded bundle replaces its stylesheet instead
  of leaving new markup on old rules.

### Changed

- **The pill's Chinese copy was tightened.** The tooltip no longer lists a
  capability summary that does not match the exposed tools; it says what the
  switch does, adds "点击重试" only on failure, and keeps the safety note while
  something is exposed. The settings header now carries GitHub, npm and the
  version, and the separate About card and star prompt are gone.
- **README:** `Scrape` is described as fetching a web page, and `Notification`
  as sending a Windows toast.

## [0.2.5] - 2026-11-10

### Changed

- **The composer switch and its tooltip speak the DSH language.** With a
  Chinese DSH the pill reads **AI 控制电脑**; its status line, tooltip and
  accessible name are Chinese too (“AI 正在控制这台电脑 · 6 个桌面工具可用”,
  “AI 未获得控制权 · 桌面工具对模型隐藏，调用会被拒绝”). The wording follows
  DSH's own language setting, so switching the language inside DSH updates the
  pill at once instead of on the next poll. Every other language keeps the
  English copy, and when DSH exposes no language the browser language decides.

## [0.2.4] - 2026-11-08

### Fixed

- **The lazy desktop tools switch stays where you put it.** Turning it off
  keeps it off after saving and after the page reloads, instead of flipping
  back to on while the host already had the change stored.
- **The Desktop entry in the settings rail shows only its own glyph again.**
  The entry carries just its desktop-with-cursor icon; the shell default gear
  no longer appears beside it.

## [0.2.3] - 2026-11-03

### Added

- **Lazy desktop tools (on by default).** The model is offered a single
  `windows_desktop` entry instead of the eighteen `mcp__windows__*` schemas.
  Calling it reveals the capabilities for that session — all of them, or a
  keyword/name subset — and the revealed definitions join the tool table on the
  next step. A hidden tool that gets called anyway is refused with a pointer to
  the entry. Turning the setting off restores the old behaviour: every schema on
  every step.
- The settings page has a **Tool exposure** card for that switch, the doctor
  report prints whether lazy tools are on, and `/state` reports
  `desktopTools: { lazy, revealTool }` for diagnostics.
- **A welcome dialog when the bundle is enabled.** It states the plugin name,
  points at where the dependency and the parameters live (Settings → Desktop)
  and at the composer switch, and offers a prominent *Star on GitHub* button.
  It shows on every explicit enable (the activation card) and once per browser
  otherwise. The dialog is portalled onto `document.body` (so no slot ancestor
  can clip it) as a frosted sheet over a blurred scrim, traps focus, closes on
  Escape/backdrop/button, sizes *Got it* and *Star* identically, and never
  blocks the plugin when the DOM is unavailable.

### Changed

- With Computer Use off, `windows_desktop` is hidden along with every other
  desktop tool, so the entry cannot be used to bypass the switch.

## [0.2.2] - 2026-11-01

### Security

- **Mutating routes require the GUI session cookie.** `/state`, `/prepare`,
  `/prepare/cancel`, `/bridge`, `/update` and `/settings` now refuse a `POST`
  that does not carry the signed cookie the DSH window gets from the
  launch-token exchange (`401`, "this change has to come from the DSH window").
  Until now anything that could reach the loopback port — including a model
  through its own shell — could flip the Computer Use switch for itself.
- `/state` reports `"gate": {"cookie": "enforced" | "unobservable"}` so a
  composition without the `connection` service is visible instead of silent.
- The compositor switch now re-reads the host flag every four seconds and on
  window focus, so it cannot sit on a stale value after the flag changed
  elsewhere.


### Fixed

- **A fresh install can no longer hang DSH's startup.** The bridge row used to
  start as `uvx windows-mcp@0.8.8`, which resolves the entire Python dependency
  tree from the package index on first launch. Behind a slow or blocked network
  that resolve sat inside the host's plugin boot for minutes — the window stayed
  on “Loading plugins…” and DSH logged a crash. The bundle patch now ships the
  bridge row with `disabled: true`, so boot never runs `uvx` or touches the
  network; the dependency is installed from **Settings → Desktop**, which
  rewrites the row with `disabled: false` and an absolute `command:` and asks for
  one restart.
- The machine-written profile block now restates `disabled: false`. Without it
  the block would override `config` while the bundle layer's `disabled: true`
  stayed in effect, leaving a profile with no Windows tools at all.
- `windows_mcp_doctor` and the startup audit now explain this sequence, and the
  boot warnings no longer claim `uv`/`uvx` is needed to *start* the bridge (it is
  only needed to install the dependency).

- **The Computer Use switch no longer freezes at its first render.** The pill
  used to read `/state` once on mount, so a flag changed elsewhere (the
  settings page, an installer run, another window) left the switch showing a
  position the host no longer had. It now re-reads the host every 4 seconds and
  whenever the window regains focus, and stays quiet while its own write is in
  flight.

### Changed

- **The dependency UI moved into the settings page.** Install / reinstall /
  update / roll back / “Point the bridge at it”, the live installer log and the
  patch target now live in the **Dependency** card of **Settings → Desktop**,
  next to the bridge knobs they affect. The plugin's own card keeps a one-line
  status that points there; the activation prompt shown after enabling the
  bundle still offers the install button.

### Added

- README (EN/zh): “boot is never blocked by the dependency”, how the two-step
  install works, and a `uv.toml` mirror snippet for restricted networks.

## [0.2.1] - 2026-10-29

### Added

- **Settings page** (`lib/settings.js`, the `settings.section` slot): a new
  **Settings → Desktop** entry whose page groups the knobs into
  **Bridge** (`toolCallTimeoutMs`, screenshot scale/backend, flash overlay,
  the excludable tools), **Updates** (check on boot, preferred mirror) and
  **About** (version, repository, a **Star** button). Values are validated and
  clamped, stored atomically in `$DSH_HOME/dsh-windows-mcp.settings.json`, and
  bridge changes are written into the profile's bridge row with a backup; the
  page reports when a restart is needed.
- `preferredMirror`: the update check can pin a mirror while `auto` keeps the
  measured ranking.
- The settings entry now wears a monitor-and-cursor glyph instead of the
  shell's gear: the `settings.section` slot has no icon field, so the icon is
  painted as a `currentColor` mask on the settings nav row, matched by the
  entry's own localized label.

### Fixed

- Reading the bridge row now treats a missing `WINDOWS_MCP_DISABLE_FLASH`
  inside the machine-written block as "flash enabled", not as unknown.
- `mirrorOrder` had a stray spacing glitch on its declaration line.
## [0.2.0] - 2026-10-24

### Added

- **Windows-MCP version management** (`lib/updater.js`, `lib/installs.js`): the
  plugin checks the mirrors for the newest stable `windows-mcp`, installs a
  version **side by side** under `$DSH_HOME/dsh-windows-mcp/toolchain/<version>`
  (each version its own `UV_TOOL_DIR`, so nothing is overwritten), rewrites the
  bridge row to the freshly installed executable, and keeps the replaced version
  so **Roll back** switches back to it without downloading anything. The check
  result, active/previous version and the install history are persisted in
  `$DSH_HOME/dsh-windows-mcp.versions.json`. Checks run on boot and are cached
  for six hours.
- **Fast-mirror selection for the Python dependency** (`lib/mirrors.js`,
  `lib/pypi.js`): PyPI plus the USTC, Aliyun, Tencent Cloud, Huawei Cloud,
  Nanjing University and TUNA mirrors are probed with a 96 KiB ranged read and
  ranked by measured throughput; the install uses the fastest working mirror and
  falls back to the next candidate on failure.
- On the plugin page: running version, newest version, kept versions, the
  measured mirror speed, and **Check for updates** / **Update to vX** / **Roll
  back to vPrev** actions, with the streamed `uv` log.
- `tools/update-e2e.mjs`, a maintainer harness that runs the real check, install,
  activation and rollback against this machine's profile (never published).

### Changed

- `createPrepare` / the prepare route now install into the managed tool root
  through `UV_TOOL_DIR`, support a chosen `--default-index` mirror, and resolve
  the executable from the version that was installed.
- `uv` installs set `UV_CONCURRENT_DOWNLOADS=4`, `UV_HTTP_RETRIES=3` and
  `UV_HTTP_TIMEOUT=600`: at uv's default of eight parallel downloads the mirrors
  answer HTTP 429 and the install fails.
- The bridge-row writer, the doctor report and the `/state` payload all report
  which side is live (`managed` vs the global `uv-tool` install).

### Fixed

- The PyPI index parser dropped files whose link carried a `#sha256=…` fragment
  (every wheel on a real mirror), so the newest version looked missing.
- The version pin regex stopped at YAML punctuation but not at the backtick used
  in the written block's prose comment.

## [0.1.0] - 2026-10-11

### Added

- Carrier bundle that mounts the official in-box MCP client bridge
  (`@deepseek-ai/dsh-mcp-client`) against CursorTouch/Windows-MCP over stdio,
  exposing Windows desktop automation to DeepSeek Harness as
  `mcp__windows__*` tools (screenshot, snapshot, click, type, scroll, move,
  shortcut, wait, wait-for, scrape, multi-select, multi-edit, clipboard,
  process, notification, registry, display inventory, control status).
- Curated defaults: `App`, `PowerShell` and `FileSystem` excluded (DSH already
  ships shell and file tools, and upstream only supports the App tool reliably
  on English Windows), telemetry disabled, screenshot flash disabled,
  screenshots downscaled to 0.75, 120 s per-call timeout, reconnect enabled.
- Host half (`lib/index.js`) with a `windows_mcp_doctor` diagnostic tool and a
  single-warning startup audit (missing patch row, missing `uv`/`uvx`).
- Zero runtime dependencies; `js-yaml` is a dev dependency used only by tests
  to parse the patch file for real.
- A **Computer Use** switch in the composer tool row (client half,
  `lib/client.js`): renders the number of bridged desktop tools and persists the
  choice in `~/.dsh/dsh-windows-mcp.state.json`. It is **off by default** —
  desktop control is opt-in, so a fresh install does not hand the agent the
  machine until the switch is turned on.
- Hard enforcement of that switch (host half): while it is off, every
  `mcp__windows__*` tool is filtered out of the prompt assembly the model sees
  and refused by a plain-context `tools.guard()` at dispatch — for every session
  and subagent, live, without a restart. `tools.restrict()` is deliberately not
  used: it requires a per-agent scoped context and throws for tools the bridge
  has not registered yet.
- An in-app dependency installer (`lib/dependency.js`, plus the
  `plugins.bundle.config` and `plugins.bundle.activation` client slots — the same
  two the official experimental bundles use): dependency state, one install
  button, streamed `uv tool install` output with cancel, and — after a
  successful install — an automatic, backed-up, idempotently marked rewrite of
  the bridge row in the profile's `cordis.patch.yml` that points it at the
  installed executable.
- Profile targeting for that rewrite, shown in the page as **Patch target**: the
  plugin resolves the profile the host booted (from `DSH_WINDOWS_MCP_PROFILE`,
  `DSH_PROFILE_DIR`, `DSH_PROFILE`, a `--profile` argument or the working
  directory) so an install in a `dsh --profile <name>` host edits *that* profile.
  When several profiles carry the package and the host reports none of them, it
  writes nothing and points at `DSH_WINDOWS_MCP_PROFILE` instead of guessing.
- GitHub Actions CI running the test suite on Windows and Linux, Node 22 and 24.
