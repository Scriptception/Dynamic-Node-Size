// Provide the two Obsidian base classes the plugin extends. No vault is opened.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const filename = join(__dirname, '..', 'main.js');
runInNewContext(readFileSync(filename, 'utf8'), {
    module,
    console,
    setInterval: (...args) => setInterval(...args),
    clearInterval: id => clearInterval(id),
    require(id) {
        if (id === 'obsidian') return { Plugin: class {}, PluginSettingTab: class {} };
        throw new Error('Unexpected dependency ' + id);
    }
}, { filename });
