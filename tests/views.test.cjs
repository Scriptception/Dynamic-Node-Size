const assert = require('node:assert/strict');
const test = require('node:test');
const Plugin = require('./load-plugin.cjs');

async function setup(t, ready = true) {
    const timers = new Set();
    t.mock.method(globalThis, 'setInterval', callback => { timers.add(callback); return callback; });
    t.mock.method(globalThis, 'clearInterval', timer => timers.delete(timer));
    const node = {id: 'note.md', weight: 3};
    const view = {renderer: {nodes: [node]}};
    const leaves = [{view}];
    const handlers = {};
    const plugin = new Plugin();
    const meta = {frontmatter: {node_size: 8}};
    plugin.loadData = async () => ({});
    plugin.registerEvent = plugin.addSettingTab = () => {};
    plugin.app = {
        workspace: {
            getLeavesOfType: () => leaves,
            onLayoutReady(fn) { handlers.ready = fn; if (ready) fn(); },
            on(name, fn) { handlers[name] = fn; },
        },
        vault: { getFileByPath: path => ({path, basename: 'note'}) },
        metadataCache: {getFileCache: () => meta, resolvedLinks: {}},
    };
    await plugin.onload();
    return {plugin, timers, node, view, leaves, meta, handlers, tick: () => timers.forEach(fn => fn())};
}

test('the graph already open at startup is sized immediately and tracked once', async t => {
    const {plugin, node, timers, handlers, leaves} = await setup(t);
    assert.equal(node.weight, 8);
    handlers['layout-change']();
    assert.equal(timers.size, 1);
    leaves.length = 0;
    handlers['layout-change']();
    assert.equal(timers.size, 0);
    assert.equal(node.weight, 3);
    plugin.onunload();
});

test('exclusion and unloading restore the latest native size without clobbering later writes', async t => {
    const {plugin, node, timers, handlers, tick} = await setup(t);
    handlers['layout-change']();
    tick();
    node.weight = 4;
    tick();
    assert.equal(node.weight, 8);
    plugin.settings.excludeTitles = ['note'];
    tick();
    assert.equal(node.weight, 4);
    plugin.settings.excludeTitles = [];
    tick();
    assert.equal(node.weight, 8);
    node.weight = 6;
    plugin.onunload();
    assert.equal(node.weight, 6);
    assert.equal(timers.size, 0);
});

test('replacing nodes drops old overrides and restores an originally absent weight', async t => {
    const {plugin, view, node, handlers, tick} = await setup(t);
    handlers['layout-change']();
    tick();
    const next = {id: 'note.md'};
    view.renderer.nodes = [next];
    tick();
    assert.equal(node.weight, 3);
    assert.equal(next.weight, 8);
    plugin.onunload();
    assert.equal(Object.hasOwn(next, 'weight'), false);
});

test('a late layout-ready callback cannot restart a disabled plugin', async t => {
    const {plugin, handlers, timers, node} = await setup(t, false);
    plugin.onunload();
    handlers.ready();
    assert.equal(timers.size, 0);
    assert.equal(node.weight, 3);
});

test('only a positive finite manual size overrides the calculated size', async t => {
    const {plugin, meta, node, tick} = await setup(t);
    for (const value of [0, -4, NaN, Infinity, '3px', '', true, null, [8]]) {
        meta.frontmatter.node_size = value;
        tick();
        assert.equal(node.weight, 2);
    }
    meta.frontmatter.node_size = '57.5';
    tick();
    assert.equal(node.weight, 57.5);
    plugin.onunload();
    assert.equal(node.weight, 3);
});

test('disabling while settings load prevents late workspace listeners', async () => {
    const plugin = new Plugin();
    let finish;
    plugin.loadData = () => new Promise(resolve => { finish = resolve; });
    plugin.addSettingTab = () => assert.fail('settings tab registered after unload');
    const loading = plugin.onload();
    plugin.onunload();
    finish({});
    await loading;
});
