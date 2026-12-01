// Run the real plugin lifecycle with a two-note vault and count its reads.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const noop = () => {};
class TFile {
  constructor(path, text) { Object.assign(this, { path, text, extension: "md" }); }
}
class ItemView {
  constructor(leaf) { Object.assign(this, { leaf, app: leaf.app, contentEl: leaf.el }); }
  registerEvent() {}
  registerDomEvent(el, event, fn) { el[event] = fn; }
}
const obsidian = {
  Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, ItemView, TFile,
  debounce: (fn) => fn,
};
const { outputFiles } = await build({
  entryPoints: ["src/main.ts"], bundle: true, platform: "node", format: "cjs",
  write: false, external: ["obsidian", "@codemirror/*"],
});
const module = { exports: {} };
const require = createRequire(import.meta.url);
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, window: { setTimeout },
  require: (id) => id === "obsidian" ? obsidian : require(id),
});
const Plugin = module.exports.default;

async function fixture({ settings = {}, restoreOverview = false } = {}) {
  const notes = [new TFile("one.md", "{++one++}"), new TFile("two.md", "plain")];
  const reads = [], scans = [], commands = new Map(), events = new Map(), layoutHooks = [];
  let overview;
  const activation = { isActive: false };
  const plugin = new Plugin();
  const leaf = { el: { addClass: noop, querySelectorAll: () => [], win: { navigator: { userActivation: activation } } } };
  const workspace = {
    layoutReady: false, onLayoutReady: (fn) => layoutHooks.push(fn),
    on: (event, fn) => events.set(event, fn), getActiveFile: () => null,
    getLeavesOfType: () => overview ? [leaf] : [], getLeftLeaf: () => leaf, revealLeaf: async () => {},
  };
  leaf.app = plugin.app = { workspace, vault: {
    on: (event, fn) => events.set(event, fn),
    getMarkdownFiles: () => { scans.push(true); return notes; },
    cachedRead: async (file) => { reads.push(file.path); return file.text; },
  } };
  Object.assign(plugin, {
    loadData: async () => settings, applyColors: noop, makeDecorationExtension: noop,
    registerView: noop, registerEvent: noop, registerEditorExtension: noop,
    registerMarkdownPostProcessor: noop, addRibbonIcon: noop, addSettingTab: noop,
    addCommand: (cmd) => commands.set(cmd.id, cmd.callback),
    addStatusBarItem: () => ({ addClass: noop, addEventListener: noop, hide: noop, show: noop, setText: noop, setAttr: noop }),
  });
  await plugin.onload();
  leaf.setViewState = async () => {
    overview = plugin.makeOverviewView(leaf);
    overview.render = noop;
    await overview.onOpen();
  };
  if (restoreOverview) await leaf.setViewState();
  workspace.layoutReady = true;
  layoutHooks.forEach((fn) => fn());
  const index = plugin.index;
  async function settled() {
    if (!index.scanning) return;
    await new Promise((resolve) => {
      const off = index.onChange(() => {
        if (!index.scanning) { off(); resolve(); }
      });
    });
  }
  return { activation, commands, events, index, leaf, notes, reads, scans, settled };
}

const f = await fixture();
for (const file of f.notes) f.events.get("create")(file);
f.events.get("modify")(f.notes[0]);
assert.equal(f.scans.length, 0);
assert.deepEqual(f.reads, []);

await f.commands.get("open-pending-overview")();
await f.settled();
assert.deepEqual(f.reads, ["one.md", "two.md"]);
assert.equal(f.index.rows().length, 1);
await f.commands.get("open-pending-overview")();
assert.equal(f.scans.length, 1);

const updated = new Promise((resolve) => {
  const off = f.index.onChange(() => { off(); resolve(); });
});
f.notes[1].text = "{++two++}";
f.events.get("modify")(f.notes[1]);
await updated;
assert.equal(f.index.rows().length, 2);
assert.deepEqual(f.reads, ["one.md", "two.md", "two.md"]);
await f.commands.get("rescan-pending-changes")();
await f.settled();
assert.equal(f.scans.length, 2);

// Restoring an overview and focusing it as part of layout restoration should
// leave the index idle. Several ways of selecting it should share one scan.
const restored = await fixture({ restoreOverview: true });
restored.events.get("active-leaf-change")(restored.leaf);
assert.deepEqual(restored.reads, []);
restored.activation.isActive = true;
restored.events.get("active-leaf-change")(restored.leaf);
restored.leaf.el.click();
await restored.commands.get("open-pending-overview")();
await restored.settled();
assert.equal(restored.scans.length, 1);
assert.deepEqual(restored.reads, ["one.md", "two.md"]);

const eager = await fixture({ settings: { indexOnStartup: true } });
await eager.settled();
assert.deepEqual(eager.reads, ["one.md", "two.md"]);
assert.equal(eager.index.ready, true);
console.log("vault-index.test.mjs: ok");
