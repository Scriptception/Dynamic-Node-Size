const assert = require('node:assert/strict');
const test = require('node:test');
const Plugin = require('./load-plugin.cjs');

function makePlugin(rootLinks, settings = {}) {
    const resolvedLinks = {
        'root.md': rootLinks,
        'detour.md': { 'shared.md': 1 },
        'shared.md': { 'root.md': 1, 'child.md': 1 },
        'child.md': { 'leaf.md': 1 },
        'leaf.md': { 'beyond.md': 1 },
        'beyond.md': {}
    };
    const plugin = new Plugin();
    plugin.settings = settings;
    plugin.app = {
        metadataCache: { resolvedLinks },
        vault: {
            getFileByPath: path => resolvedLinks[path] ? { path, basename: path.slice(0, -3) } : null
        }
    };
    return plugin;
}

test('the shortest path determines depth regardless of link order or cycles', () => {
    const counts = [
        { 'detour.md': 1, 'shared.md': 1 },
        { 'shared.md': 1, 'detour.md': 1 }
    ].map(links => makePlugin(links, { maxDepth: 2 }).calculateTotalConnectedNodes('root.md'));
    assert.deepEqual(counts, [4, 4]);
});

test('default depth includes the start and three hops, counting repeated links once', () => {
    const plugin = makePlugin({ 'shared.md': 3 });
    assert.equal(plugin.calculateTotalConnectedNodes('root.md'), 4);
    assert.equal(plugin.calculateTotalConnectedNodes('root.md', new Set(), 3), 1);
    assert.equal(plugin.calculateTotalConnectedNodes('root.md', new Set(['shared.md'])), 1);
});

test('excluded and missing files neither count nor lead to descendants', () => {
    const plugin = makePlugin({ 'shared.md': 1, 'missing.md': 1 }, { excludeTitles: ['shared'] });
    assert.equal(plugin.calculateTotalConnectedNodes('root.md'), 1);
    assert.equal(plugin.calculateTotalConnectedNodes('shared.md'), 0);
    assert.equal(plugin.calculateTotalConnectedNodes('missing.md'), 0);
});
