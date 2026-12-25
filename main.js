const { Plugin, Setting, App, PluginSettingTab, TFolder } = require("obsidian");

class DynamicNodeSizePlugin extends Plugin {
    async onload() {
        const graphs = new Map();
        this.graphs = graphs;
        await this.loadSettings();
        if (this.graphs !== graphs) return;

        this.addSettingTab(new DynamicNodeSizeSettingTab(this.app, this));
        const sync = () => this.syncGraphs();
        this.registerEvent(this.app.workspace.on("layout-change", sync));
        this.app.workspace.onLayoutReady(sync);
    }

    syncGraphs() {
        // The layout-ready callback may arrive after the plugin is disabled.
        if (!this.graphs) return;
        const views = new Set(this.app.workspace.getLeavesOfType("graph").map(leaf => leaf.view));
        for (const view of this.graphs.keys()) {
            if (!views.has(view)) this.stopGraph(view);
        }
        for (const view of views) {
            if (!view || this.graphs.has(view)) continue;
            const timer = setInterval(() => this.updateNodeSizes(view), 1000);
            this.graphs.set(view, { timer, weights: new Map() });
            this.updateNodeSizes(view);
        }
    }

    stopGraph(view) {
        const { timer, weights } = this.graphs.get(view);
        clearInterval(timer);
        for (const [node, saved] of weights) this.restoreWeight(node, saved);
        this.graphs.delete(view);
    }

    restoreWeight(node, saved) {
        // Do not undo a subsequent edit made by the renderer or a different plugin.
        if (node.weight !== saved.applied) return;
        if (saved.hadWeight) node.weight = saved.original;
        else delete node.weight;
    }

    onunload() {
        if (!this.graphs) return;
        for (const view of this.graphs.keys()) this.stopGraph(view);
        this.graphs = null;
    }

    // Helper to check if a file should be excluded
    isExcluded(file) {
        if (!file) return false;
        const { excludeFolders = [], excludeTitles = [], excludeTags = [] } = this.settings || {};
        // Folder exclusion
        if (excludeFolders.length > 0) {
            for (const folder of excludeFolders) {
                if (file.path.startsWith(folder.endsWith('/') ? folder : folder + '/')) {
                    return true;
                }
            }
        }
        // Title exclusion (filename without extension)
        if (excludeTitles.length > 0) {
            const basename = file.basename;
            for (const title of excludeTitles) {
                if (title.startsWith('/') && title.endsWith('/')) {
                    // Settings refresh on each keystroke, including incomplete patterns.
                    if (title.length === 1) continue;
                    try {
                        if (new RegExp(title.slice(1, -1)).test(basename)) return true;
                    } catch (error) {
                        if (!(error instanceof SyntaxError)) throw error;
                    }
                } else {
                    if (basename === title) return true;
                }
            }
        }
        // Tag exclusion (frontmatter tags only)
        if (excludeTags.length > 0) {
            const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
            if (!frontmatter) return false;
            const normalize = tag => typeof tag === 'string' ? tag.trim().replace(/^#/, '') : '';
            const tags = new Set();
            if (Array.isArray(frontmatter.tags)) {
                for (const tag of frontmatter.tags) tags.add(normalize(tag));
            } else if (typeof frontmatter.tags === 'string') {
                for (const tag of frontmatter.tags.split(/[, ]+/)) tags.add(normalize(tag));
            }
            for (const [key, value] of Object.entries(frontmatter)) {
                if (key === 'tags' || key === 'tag') continue;
                if (typeof value === 'string' && value.startsWith('#')) tags.add(normalize(value));
            }
            tags.delete('');
            return excludeTags.some(tag => tags.has(normalize(tag)));
        }
        return false;
    }

    // Visit each file at its shortest distance, independent of link order.
    calculateTotalConnectedNodes(nodeId, visited = new Set(), currentDepth = 0) {
        if (visited.has(nodeId)) return 0;
        visited.add(nodeId);
        const maxDepth = this.settings?.maxDepth || 3;
        let totalConnected = 0;
        let frontier = [nodeId];

        while (frontier.length) {
            const next = [];
            for (const path of frontier) {
                const file = this.app.vault.getFileByPath(path);
                if (!file || this.isExcluded(file)) continue;
                totalConnected++;
                if (currentDepth >= maxDepth) continue;

                const links = this.app.metadataCache.resolvedLinks[file.path] || {};
                for (const linkedPath of Object.keys(links)) {
                    if (visited.has(linkedPath)) continue;
                    visited.add(linkedPath);
                    next.push(linkedPath);
                }
            }
            frontier = next;
            currentDepth++;
        }
        return totalConnected;
    }

    updateNodeSizes(view) {
        const graph = this.graphs?.get(view);
        if (!graph) return;
        const { sizeMultiplier, multiplierScale, maxSize } = this.settings;
        const next = new Map();

        view.renderer?.nodes?.forEach(node => {
            const file = this.app.vault.getFileByPath(node.id);
            if (!file || this.isExcluded(file)) return;

            const manual = this.app.metadataCache.getFileCache(file)?.frontmatter?.node_size;
            const requested = typeof manual === 'string' ? Number(manual) : manual;
            const weight = Number.isFinite(requested) && requested > 0
                ? requested
                : Math.max(1, Math.min(this.calculateTotalConnectedNodes(node.id)
                    * sizeMultiplier * multiplierScale, maxSize));

            // If Obsidian recalculated the weight, keep its latest value for restoration.
            let saved = graph.weights.get(node);
            if (!saved || node.weight !== saved.applied) {
                saved = { original: node.weight, hadWeight: Object.prototype.hasOwnProperty.call(node, 'weight') };
            }
            saved.applied = weight;
            next.set(node, saved);
            if (node.weight !== weight) node.weight = weight;
        });

        for (const [node, saved] of graph.weights) {
            if (!next.has(node)) this.restoreWeight(node, saved);
        }
        graph.weights = next;
    }

    async loadSettings() {
        this.settings = Object.assign({}, {
            sizeMultiplier: 2,
            multiplierScale: 1,
            maxSize: 50,
            maxDepth: 3,
            excludeFolders: [],
            excludeTitles: [],
            excludeTags: []
        }, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }
}

class DynamicNodeSizeSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();

        // Node Size Controls section
        containerEl.createEl('h2', { text: 'Dynamic Node Size Settings' });
        containerEl.createEl('h3', { text: 'Node Size Controls' });

        new Setting(containerEl)
            .setName('Size Multiplier')
            .setDesc('Multiplier for calculating node size based on connected nodes. Higher values make nodes larger. (default: 2)')
            .addText(text => text
                .setPlaceholder('2')
                .setValue(this.plugin.settings?.sizeMultiplier?.toString() || '2')
                .onChange(async (value) => {
                    const numValue = parseInt(value);
                    if (!isNaN(numValue) && numValue >= 1 && numValue <= 10) {
                        this.plugin.settings.sizeMultiplier = numValue;
                        await this.plugin.saveSettings();
                        refreshAllGraphViews(this.plugin);
                    }
                }));

        new Setting(containerEl)
            .setName('Multiplier Scale')
            .setDesc('Additional scale factor applied to the calculated node size for fine-tuning. (default: 1)')
            .addText(text => text
                .setPlaceholder('1')
                .setValue(this.plugin.settings?.multiplierScale?.toString() || '1')
                .onChange(async (value) => {
                    const numValue = parseInt(value);
                    if (!isNaN(numValue) && numValue >= 1 && numValue <= 5) {
                        this.plugin.settings.multiplierScale = numValue;
                        await this.plugin.saveSettings();
                        refreshAllGraphViews(this.plugin);
                    }
                }));

        new Setting(containerEl)
            .setName('Maximum Node Size')
            .setDesc('Maximum size a node can reach to prevent extremely large nodes. (default: 50)')
            .addText(text => text
                .setPlaceholder('50')
                .setValue(this.plugin.settings?.maxSize?.toString() || '50')
                .onChange(async (value) => {
                    const numValue = parseInt(value);
                    if (!isNaN(numValue) && numValue >= 10 && numValue <= 200) {
                        this.plugin.settings.maxSize = numValue;
                        await this.plugin.saveSettings();
                        refreshAllGraphViews(this.plugin);
                    }
                }));

        new Setting(containerEl)
            .setName('Maximum Depth')
            .setDesc('Maximum depth to traverse when calculating connected nodes. Lower values improve performance and focus on direct connections. (default: 3)')
            .addText(text => text
                .setPlaceholder('3')
                .setValue(this.plugin.settings?.maxDepth?.toString() || '3')
                .onChange(async (value) => {
                    const numValue = parseInt(value);
                    if (!isNaN(numValue) && numValue >= 1 && numValue <= 20) {
                        this.plugin.settings.maxDepth = numValue;
                        await this.plugin.saveSettings();
                        refreshAllGraphViews(this.plugin);
                    }
                }));

        // Restore to Default button (number inputs)
        const restoreBtn = containerEl.createEl('button', { text: 'Restore to Default' });
        restoreBtn.style.marginTop = '1em';
        restoreBtn.onclick = async () => {
            this.plugin.settings.sizeMultiplier = 2;
            this.plugin.settings.multiplierScale = 1;
            this.plugin.settings.maxSize = 50;
            this.plugin.settings.maxDepth = 3;
            await this.plugin.saveSettings();
            this.display(); // Refresh UI
            refreshAllGraphViews(this.plugin);
        };

        // Exclusions section
        containerEl.createEl('h3', { text: 'Exclusions' });

        // Exclude Folders (better layout)
        new Setting(containerEl)
            .setName('Exclude Folders')
            .setDesc('Add folders to exclude from dynamic sizing.')
            .addButton(btn => {
                btn.setButtonText('+ Add Folder');
                btn.onClick(() => {
                    if (!this.plugin.settings.excludeFolders) {
                        this.plugin.settings.excludeFolders = [];
                    }
                    this.plugin.settings.excludeFolders.push('');
                    this.plugin.saveSettings().then(() => this.display());
                    refreshAllGraphViews(this.plugin);
                });
            });
        // List folders
        if ((this.plugin.settings.excludeFolders || []).length > 0) {
            this.plugin.settings.excludeFolders.forEach((folder, idx) => {
                const s = new Setting(containerEl)
                    .addSearch((cb) => {
                        new FolderSuggest(this.app, cb.inputEl);
                        cb.setPlaceholder('Folder')
                          .setValue(folder)
                          .onChange(async (newFolder) => {
                              this.plugin.settings.excludeFolders[idx] = newFolder.trim();
                              await this.plugin.saveSettings();
                              refreshAllGraphViews(this.plugin);
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('up-chevron-glyph')
                          .setTooltip('Move up')
                          .onClick(async () => {
                              if (idx > 0) {
                                  const temp = this.plugin.settings.excludeFolders[idx];
                                  this.plugin.settings.excludeFolders[idx] = this.plugin.settings.excludeFolders[idx - 1];
                                  this.plugin.settings.excludeFolders[idx - 1] = temp;
                                  await this.plugin.saveSettings();
                                  this.display();
                                  refreshAllGraphViews(this.plugin);
                              }
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('down-chevron-glyph')
                          .setTooltip('Move down')
                          .onClick(async () => {
                              if (idx < this.plugin.settings.excludeFolders.length - 1) {
                                  const temp = this.plugin.settings.excludeFolders[idx];
                                  this.plugin.settings.excludeFolders[idx] = this.plugin.settings.excludeFolders[idx + 1];
                                  this.plugin.settings.excludeFolders[idx + 1] = temp;
                                  await this.plugin.saveSettings();
                                  this.display();
                                  refreshAllGraphViews(this.plugin);
                              }
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('cross')
                          .setTooltip('Delete')
                          .onClick(async () => {
                              this.plugin.settings.excludeFolders.splice(idx, 1);
                              await this.plugin.saveSettings();
                              this.display();
                              refreshAllGraphViews(this.plugin);
                          });
                    });
                s.infoEl.remove();
            });
        }

        // Exclude Page Titles (text area)
        new Setting(containerEl)
            .setName('Exclude Page Titles')
            .setDesc('One page title or regex per line. Matching nodes will be excluded.')
            .addTextArea(text => text
                .setValue((this.plugin.settings?.excludeTitles || []).join('\n'))
                .onChange(async (value) => {
                    this.plugin.settings.excludeTitles = value.split('\n').map(s => s.trim()).filter(Boolean);
                    await this.plugin.saveSettings();
                    refreshAllGraphViews(this.plugin);
                })
                .inputEl.setAttr('rows', 2)
            );

        // Exclude Tags (better layout)
        new Setting(containerEl)
            .setName('Exclude Tags')
            .setDesc('Add tags to exclude from dynamic sizing.')
            .addButton(btn => {
                btn.setButtonText('+ Add Tag');
                btn.onClick(() => {
                    if (!this.plugin.settings.excludeTags) {
                        this.plugin.settings.excludeTags = [];
                    }
                    this.plugin.settings.excludeTags.push('');
                    this.plugin.saveSettings().then(() => this.display());
                    refreshAllGraphViews(this.plugin);
                });
            });
        // List tags
        if ((this.plugin.settings.excludeTags || []).length > 0) {
            this.plugin.settings.excludeTags.forEach((tag, idx) => {
                const s = new Setting(containerEl)
                    .addSearch((cb) => {
                        new TagSuggest(this.app, cb.inputEl);
                        cb.setPlaceholder('Tag')
                          .setValue(tag)
                          .onChange(async (newTag) => {
                              this.plugin.settings.excludeTags[idx] = newTag.trim();
                              await this.plugin.saveSettings();
                              refreshAllGraphViews(this.plugin);
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('up-chevron-glyph')
                          .setTooltip('Move up')
                          .onClick(async () => {
                              if (idx > 0) {
                                  const temp = this.plugin.settings.excludeTags[idx];
                                  this.plugin.settings.excludeTags[idx] = this.plugin.settings.excludeTags[idx - 1];
                                  this.plugin.settings.excludeTags[idx - 1] = temp;
                                  await this.plugin.saveSettings();
                                  this.display();
                                  refreshAllGraphViews(this.plugin);
                              }
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('down-chevron-glyph')
                          .setTooltip('Move down')
                          .onClick(async () => {
                              if (idx < this.plugin.settings.excludeTags.length - 1) {
                                  const temp = this.plugin.settings.excludeTags[idx];
                                  this.plugin.settings.excludeTags[idx] = this.plugin.settings.excludeTags[idx + 1];
                                  this.plugin.settings.excludeTags[idx + 1] = temp;
                                  await this.plugin.saveSettings();
                                  this.display();
                                  refreshAllGraphViews(this.plugin);
                              }
                          });
                    })
                    .addExtraButton((cb) => {
                        cb.setIcon('cross')
                          .setTooltip('Delete')
                          .onClick(async () => {
                              this.plugin.settings.excludeTags.splice(idx, 1);
                              await this.plugin.saveSettings();
                              this.display();
                              refreshAllGraphViews(this.plugin);
                          });
                    });
                s.infoEl.remove();
            });
        }
    }
}

// Helper to refresh all graph views
function refreshAllGraphViews(plugin) {
    const graphLeaves = plugin.app.workspace.getLeavesOfType("graph");
    for (const leaf of graphLeaves) {
        const view = leaf.view;
        if (view && view.renderer) {
            plugin.updateNodeSizes(view);
        }
    }
}

// Suggestion classes based on auto.js implementation
class TextInputSuggest {
    constructor(app, inputEl) {
        this.app = app;
        this.inputEl = inputEl;
        this.scope = new (require('obsidian')).Scope();
        this.suggestEl = createDiv('suggestion-container');
        const suggestion = this.suggestEl.createDiv('suggestion');
        this.suggest = new Suggest(this, suggestion, this.scope);
        this.scope.register([], 'Escape', this.close.bind(this));
        this.inputEl.addEventListener('input', this.onInputChanged.bind(this));
        this.inputEl.addEventListener('focus', this.onInputChanged.bind(this));
        this.inputEl.addEventListener('blur', () => setTimeout(() => this.close(), 200));
        this.suggestEl.on('mousedown', '.suggestion-container', (event) => {
            event.preventDefault();
        });
    }

    onInputChanged() {
        const inputStr = this.inputEl.value;
        const suggestions = this.getSuggestions(inputStr);
        if (suggestions.length > 0) {
            this.suggest.setSuggestions(suggestions);
            this.open(this.app.dom.appContainerEl, this.inputEl);
        }
    }

    open(container, inputEl) {
        // Manual positioning
        const rect = inputEl.getBoundingClientRect();
        this.suggestEl.style.position = 'absolute';
        this.suggestEl.style.left = `${rect.left + window.scrollX}px`;
        this.suggestEl.style.top = `${rect.bottom + window.scrollY}px`;
        this.suggestEl.style.width = `${rect.width}px`;
        this.suggestEl.style.zIndex = 1000;
        container.appendChild(this.suggestEl);
    }

    close() {
        this.app.keymap.popScope(this.scope);
        this.suggest.setSuggestions([]);
        if (this.popper) {
            this.popper.destroy();
        }
        this.suggestEl.detach();
    }

    getSuggestions(inputStr) {
        return [];
    }

    renderSuggestion(value, el) {
        el.setText(value);
    }

    selectSuggestion(value) {
        this.inputEl.value = value;
        if (this.inputEl.trigger) {
            this.inputEl.trigger('input');
        } else {
            // Fallback for when trigger is not available
            this.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.close();
    }
}

class FolderSuggest extends TextInputSuggest {
    getSuggestions(inputStr) {
        const abstractFiles = this.app.vault.getAllLoadedFiles();
        const folders = [];
        const lowerCaseInputStr = inputStr.toLowerCase();
        abstractFiles.forEach((folder) => {
            if (folder instanceof TFolder && folder.path.toLowerCase().includes(lowerCaseInputStr)) {
                folders.push(folder);
            }
        });
        return folders;
    }

    renderSuggestion(file, el) {
        el.setText(file.path);
    }

    selectSuggestion(file) {
        this.inputEl.value = file.path;
        if (this.inputEl.trigger) {
            this.inputEl.trigger('input');
        } else {
            // Fallback for when trigger is not available
            this.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.close();
    }
}

class TagSuggest extends TextInputSuggest {
    getSuggestions(inputStr) {
        const files = this.app.vault.getMarkdownFiles();
        const tags = new Set();
        for (const file of files) {
            const cache = this.app.metadataCache.getFileCache(file);
            if (cache?.tags) {
                for (const tagObj of cache.tags) {
                    tags.add(tagObj.tag.replace(/^#/, ''));
                }
            }
            if (cache?.frontmatter?.tags) {
                if (Array.isArray(cache.frontmatter.tags)) {
                    for (const t of cache.frontmatter.tags) tags.add(t.replace(/^#/, ''));
                } else if (typeof cache.frontmatter.tags === 'string') {
                    for (const t of cache.frontmatter.tags.split(/[, ]+/)) tags.add(t.replace(/^#/, ''));
                }
            }
        }
        const tagList = Array.from(tags);
        const tagMatch = [];
        const lowerCaseInputStr = inputStr.toLowerCase();
        tagList.forEach((tag) => {
            if (tag.toLowerCase().includes(lowerCaseInputStr)) {
                tagMatch.push(tag);
            }
        });
        return tagMatch;
    }

    renderSuggestion(tag, el) {
        el.setText(tag);
    }

    selectSuggestion(tag) {
        this.inputEl.value = tag;
        if (this.inputEl.trigger) {
            this.inputEl.trigger('input');
        } else {
            // Fallback for when trigger is not available
            this.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.close();
    }
}

class Suggest {
    constructor(owner, containerEl, scope) {
        this.owner = owner;
        this.containerEl = containerEl;
        containerEl.on('click', '.suggestion-item', this.onSuggestionClick.bind(this));
        containerEl.on('mousemove', '.suggestion-item', this.onSuggestionMouseover.bind(this));
        scope.register([], 'ArrowUp', (event) => {
            if (!event.isComposing) {
                this.setSelectedItem(this.selectedItem - 1, true);
                return false;
            }
        });
        scope.register([], 'ArrowDown', (event) => {
            if (!event.isComposing) {
                this.setSelectedItem(this.selectedItem + 1, true);
                return false;
            }
        });
        scope.register([], 'Enter', (event) => {
            if (!event.isComposing) {
                this.useSelectedItem(event);
                return false;
            }
        });
    }

    onSuggestionClick(event, el) {
        event.preventDefault();
        const item = this.suggestions.indexOf(el);
        this.setSelectedItem(item, false);
        this.useSelectedItem(event);
    }

    onSuggestionMouseover(_event, el) {
        const item = this.suggestions.indexOf(el);
        this.setSelectedItem(item, false);
    }

    setSuggestions(values) {
        this.containerEl.empty();
        const suggestionEls = [];
        values.forEach((value) => {
            const suggestionEl = this.containerEl.createDiv('suggestion-item');
            this.owner.renderSuggestion(value, suggestionEl);
            suggestionEls.push(suggestionEl);
        });
        this.values = values;
        this.suggestions = suggestionEls;
        this.setSelectedItem(0, false);
    }

    useSelectedItem(event) {
        const currentValue = this.values[this.selectedItem];
        if (currentValue) {
            this.owner.selectSuggestion(currentValue, event);
        }
    }

    setSelectedItem(selectedIndex, scrollIntoView) {
        const normalizedIndex = (selectedIndex % this.suggestions.length + this.suggestions.length) % this.suggestions.length;
        const prevSelectedSuggestion = this.suggestions[this.selectedItem];
        const selectedSuggestion = this.suggestions[normalizedIndex];
        if (prevSelectedSuggestion) prevSelectedSuggestion.removeClass('is-selected');
        if (selectedSuggestion) selectedSuggestion.addClass('is-selected');
        this.selectedItem = normalizedIndex;
        if (scrollIntoView) {
            selectedSuggestion.scrollIntoView(false);
        }
    }
}

// Simple popper implementation for suggestions
function createPopper(reference, popper, options) {
    return {
        destroy: () => {
            if (popper.parentNode) {
                popper.parentNode.removeChild(popper);
            }
        },
        update: () => {}
    };
}

// Helper function to create div elements
function createDiv(className) {
    const div = document.createElement('div');
    if (className) {
        div.className = className;
    }
    // Add createDiv method to the div for suggestion elements
    div.createDiv = function(cls) {
        const childDiv = document.createElement('div');
        if (cls) {
            childDiv.className = cls;
        }
        this.appendChild(childDiv);
        return childDiv;
    };
    // Add event handling methods
    div.on = function(event, selector, callback) {
        if (selector && callback) {
            // Event delegation
            this.addEventListener(event, (e) => {
                if (e.target.matches(selector)) {
                    callback(e, e.target);
                }
            });
        } else {
            // Direct event binding
            this.addEventListener(event, selector);
        }
    };
    div.removeClass = function(cls) {
        this.classList.remove(cls);
    };
    div.addClass = function(cls) {
        this.classList.add(cls);
    };
    div.detach = function() {
        if (this.parentNode) {
            this.parentNode.removeChild(this);
        }
    };
    div.setText = function(text) {
        this.textContent = text;
    };
    return div;
}

module.exports = DynamicNodeSizePlugin;
