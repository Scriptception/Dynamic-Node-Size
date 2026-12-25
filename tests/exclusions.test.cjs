const assert = require('node:assert/strict');
const test = require('node:test');
const Plugin = require('./load-plugin.cjs');

const file = { path: 'Notes/Example.md', basename: 'Example' };

function pluginFor(frontmatter, settings) {
    const plugin = new Plugin();
    plugin.app = { metadataCache: { getFileCache: () => ({ frontmatter }) } };
    plugin.settings = settings;
    return plugin;
}

test('repeated exclusions leave cached frontmatter tags unchanged', () => {
    const frontmatter = { tags: ['work'], category: '#draft' };
    const plugin = pluginFor(frontmatter, { excludeTags: ['draft'] });
    assert.equal(plugin.isExcluded(file), true);
    assert.equal(plugin.isExcluded(file), true);
    assert.deepEqual(frontmatter.tags, ['work']);
});

test('tag exclusions accept an optional hash and still match whole tags only', () => {
    for (const tags of [['#work', null], 'other, #work', ['work']]) {
        const plugin = pluginFor({ tags }, { excludeTags: ['work'] });
        assert.equal(plugin.isExcluded(file), true);
        plugin.settings.excludeTags = ['#work'];
        assert.equal(plugin.isExcluded(file), true);
        plugin.settings.excludeTags = ['wor', ''];
        assert.equal(plugin.isExcluded(file), false);
    }
});

test('incomplete or invalid patterns do not interrupt later title exclusions', () => {
    const plugin = pluginFor({}, { excludeTitles: ['/[/'] });
    assert.equal(plugin.isExcluded(file), false);
    plugin.settings.excludeTitles = ['/'];
    assert.equal(plugin.isExcluded(file), false);
    plugin.settings.excludeTitles = ['/[/', '/^Ex/'];
    assert.equal(plugin.isExcluded(file), true);
    plugin.settings.excludeTitles = ['/[/', 'Example'];
    assert.equal(plugin.isExcluded(file), true);
});
