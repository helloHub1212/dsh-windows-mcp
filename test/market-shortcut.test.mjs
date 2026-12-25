/**
 * SkillPie「精选插件」侧栏快捷入口（内联在 lib/client.js 的 integrateMarketShortcut）
 * 的冒烟：用模块加载桩载入真实 client bundle，模拟官方插件页 main entry
 * （key "plugins"）与 plugins.tab 的 "discover" entry，验证注册条件、点击顺序、
 * 幂等、官方页晚到时的等待，以及官方 store 形状不对时的 DOM 兜底点击。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const clientSource = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const SHORTCUT = "skillpie-featured";
const NS = "dsh-windows-mcp:featured-shortcut";

/** 载入真实 client bundle，带一棵能记录注册的假槽位树。 */
function createHarness({ plugins = true, discover = true, tabStore = true, subscribe = true } = {}) {
  const calls = [];
  const registrations = [];
  const entries = new Map();
  const listeners = new Map();
  const dicts = {};

  const notify = (name) => {
    for (const listener of [...(listeners.get(name) || [])]) listener();
  };
  const add = (name, entry) => {
    const list = entries.get(name) || [];
    list.push(entry);
    entries.set(name, list);
    notify(name);
  };
  const push = (name, entry) => add(name, entry);

  // 官方「插件」页在 main 槽的 entry：store.create().actions.setTab("discover")
  if (plugins) {
    push("main", {
      options: { key: "plugins" },
      store: tabStore
        ? {
            create() {
              return { actions: { setTab(id) { calls.push(["tab", id]); } } };
            },
          }
        : undefined,
    });
  }
  if (discover) push("plugins.tab", { options: { id: "discover" } });

  const slots = {
    inject(_owner, callback) { return callback(); },
    register(meta, component) {
      registrations.push({ meta, component });
      add(meta.name, { options: meta, component });
      return () => {};
    },
    entries(name) { return entries.get(name) || []; },
    entriesOfSlot(name) { return entries.get(name) || []; },
  };
  if (subscribe) {
    slots.subscribe = (name, listener) => {
      const set = listeners.get(name) || new Set();
      set.add(listener);
      listeners.set(name, set);
      return () => set.delete(listener);
    };
  }

  const locale = {
    register(namespace, dictionaries) { dicts[namespace] = dictionaries; return () => {}; },
    bind(namespace) {
      return (key) => (dicts[namespace] && (dicts[namespace].zh[key] ?? dicts[namespace].en[key])) ?? key;
    },
    getLocale() { return { active: "zh-CN" }; },
    subscribe() { return () => {}; },
  };

  const ctx = {
    effect(effect) { return effect(); },
    get(name) { return name === "locale" ? locale : undefined; },
    inject() {},
    locale,
    slots,
    layout: { selectPanel(id) { calls.push(["panel", id]); } },
  };

  const reactStub = {
    createElement(type, props, ...children) {
      const flat = [];
      const collect = (value) => {
        if (Array.isArray(value)) { for (const item of value) collect(item); return; }
        if (value === null || value === undefined || value === false || value === true) return;
        flat.push(value);
      };
      for (const child of children) collect(child);
      return { type, props: props ?? {}, children: flat };
    },
    useRef(initial) { return { current: initial }; },
    useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
    useEffect(effect) { effect(); return () => {}; },
    useCallback(callback) { return callback; },
  };

  let spec = null;
  const windowStub = {
    __ModuleLoader__: { load(candidate) { spec = candidate; } },
    navigator: { language: "zh-CN" },
  };
  // eslint-disable-next-line no-new-func -- 该 bundle 是普通 CJS 工厂
  new Function("window", clientSource)(windowStub);
  assert.ok(spec, "the bundle must call __ModuleLoader__.load");
  const exportsObject = spec.factory((name) => {
    if (name === "react") return reactStub;
    throw new Error(`unexpected require: ${name}`);
  });

  const sidebarEntries = () =>
    registrations.filter((item) => item.meta.name === "sidebar.panellist" && item.meta.id === SHORTCUT);
  const mainEntries = () =>
    registrations.filter((item) => item.meta.name === "main" && item.meta.key === SHORTCUT);

  const harness = {
    ctx, slots, locale, calls, registrations, dicts, sidebarEntries, mainEntries, push,
    apply() { exportsObject.apply(ctx); },
    exportsObject,
    clickShortcut() {
      const main = mainEntries()[0];
      assert.ok(main, "the zero-content main key must be registered");
      main.component({});
    },
  };
  return harness;
}

test("client bundle still declares the slot-only inject list", () => {
  const harness = createHarness();
  assert.deepEqual(harness.exportsObject.inject, ["slots"], "the shortcut reads locale lazily; no inject change");
});

test("the shortcut registers under 插件 and its click switches to Discover", () => {
  const harness = createHarness({ subscribe: false });
  harness.apply();

  const sidebar = harness.sidebarEntries();
  assert.equal(sidebar.length, 1, "one sidebar entry is registered when the Plugins page is ready");
  const meta = sidebar[0].meta;
  assert.equal(meta.order, 0.01, "it renders right below official Plugins (order 0) and above 插件市场 (order 1)");
  assert.equal(meta.locale, NS, "copy lives in its own namespace, not the host's");
  assert.equal(typeof meta.label, "function");
  assert.equal(meta.label(), "精选插件", "the thunk reads through locale.bind");
  assert.equal(harness.dicts[NS].en.sidebarLabel, "Featured plugins");
  assert.equal(harness.dicts[NS].zh.sidebarLabel, "精选插件");

  const icon = sidebar[0].component({ size: 20, active: true });
  assert.equal(icon.type, "svg");
  assert.equal(icon.props.width, 20);
  assert.equal(icon.props["aria-hidden"], "true");
  const path = icon.children.find((child) => child.type === "path");
  assert.ok(path, "the star is drawn with a path");
  assert.equal(path.props.fill, "currentColor", "the active icon is filled");
  assert.equal(path.props.stroke, "currentColor", "currentColor follows the theme token");
  assert.equal(sidebar[0].component({ size: 16, active: false }).children[0].props.fill, "none");

  assert.equal(harness.mainEntries().length, 1, "the zero-content main key is registered first");
  harness.clickShortcut();
  assert.deepEqual(harness.calls, [["tab", "discover"], ["panel", "plugins"]],
    "set the Plugins tab to Discover, then select the Plugins panel");

  harness.apply();
  assert.equal(harness.sidebarEntries().length, 1, "a second apply does not duplicate the sidebar entry");
  assert.equal(harness.mainEntries().length, 1, "nor the main entry");
});

test("no shortcut without the official plugin page or its Discover tab", () => {
  const noPage = createHarness({ plugins: false, subscribe: false });
  noPage.apply();
  assert.equal(noPage.sidebarEntries().length, 0, "official plugin page missing -> no dead entry");
  assert.equal(noPage.mainEntries().length, 0);

  const noDiscover = createHarness({ discover: false, subscribe: false });
  noDiscover.apply();
  assert.equal(noDiscover.sidebarEntries().length, 0, "official Discover tab missing -> no dead entry");
});

test("the shortcut appears when the official page activates later", () => {
  const harness = createHarness({ plugins: false, discover: false });
  harness.apply();
  assert.equal(harness.sidebarEntries().length, 0, "not ready at plugin activation");

  harness.push("main", {
    options: { key: "plugins" },
    store: { create() { return { actions: { setTab(id) { harness.calls.push(["tab", id]); } } }; } },
  });
  assert.equal(harness.sidebarEntries().length, 0, "the main entry alone is not enough");

  harness.push("plugins.tab", { options: { id: "discover" } });
  assert.equal(harness.sidebarEntries().length, 1, "the slot subscription registers the shortcut once ready");

  harness.clickShortcut();
  assert.deepEqual(harness.calls, [["tab", "discover"], ["panel", "plugins"]]);
});

test("the DOM fallback clicks the -discover tab when the official store has no setTab", async () => {
  const harness = createHarness({ tabStore: false });
  harness.apply();

  const clicks = [];
  const previousDocument = globalThis.document;
  globalThis.document = {
    querySelectorAll(selector) {
      if (selector !== '[role="tab"]') return [];
      return [
        { id: "tabs-other", click() { clicks.push("other"); } },
        { id: "r1-discover", click() { clicks.push("discover"); } },
      ];
    },
  };
  try {
    harness.clickShortcut();
    assert.deepEqual(harness.calls, [["panel", "plugins"]], "panel selected first");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(clicks, ["discover"], "the role=tab element whose id ends with -discover is clicked");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("without the layout service the shortcut still opens the Plugins panel when available", () => {
  // 不能丢异常：layout.selectPanel 抛错时 helper 自己吞掉，且 store 切 tab 先发生
  const harness = createHarness({ tabStore: false, subscribe: false });
  harness.ctx.layout = { selectPanel() { throw new Error("panel not registered"); } };
  harness.apply();
  assert.equal(harness.sidebarEntries().length, 1);
  assert.doesNotThrow(() => harness.clickShortcut());
});
