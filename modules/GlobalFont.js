import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { escapeHtml, debug } from './util.js';
import { t } from './shared/messages.js';

// Font payloads live outside settings.json.
//
// SillyTavern rewrites settings.json on every save, so keeping a 12 MB base64
// font inside it made every save slow and every automatic backup 15 MB. The
// payload now has two homes:
//   - IndexedDB, so it loads instantly on the device that imported it;
//   - the server's user/files folder, so other devices can pull it on demand.
// Only the metadata (id / name / source tag / file reference) stays in settings.
const FONT_DB = 'stmd-fonts';
const FONT_STORE = 'fonts';
const cssQuoted = (value) => String(value ?? '').replaceAll('\\', '\\\\').replaceAll('"', '\\"').replace(/[\r\n\f]/g, ' ');
const FONT_SOURCE = 'stmd'; // entries without this tag are never deleted

const FontStore = {
    _db: null,

    open() {
        if (this._db) return Promise.resolve(this._db);
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(FONT_DB, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(FONT_STORE)) {
                    db.createObjectStore(FONT_STORE, { keyPath: 'id' });
                }
            };
            request.onsuccess = () => {
                this._db = request.result;
                resolve(this._db);
            };
            request.onerror = () => reject(request.error);
        });
    },

    _store(mode) {
        return this.open().then(db => db.transaction(FONT_STORE, mode).objectStore(FONT_STORE));
    },

    put(record) {
        return this._store('readwrite').then(store => new Promise((resolve, reject) => {
            const request = store.put(record);
            request.onsuccess = () => resolve(true);
            request.onerror = () => reject(request.error);
        }));
    },

    remove(id) {
        return this._store('readwrite').then(store => new Promise((resolve, reject) => {
            const request = store.delete(id);
            request.onsuccess = () => resolve(true);
            request.onerror = () => reject(request.error);
        }));
    },

    get(id) {
        return this._store('readonly').then(store => new Promise((resolve, reject) => {
            const request = store.get(id);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error);
        }));
    },

    all() {
        return this._store('readonly').then(store => new Promise((resolve, reject) => {
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        }));
    },
};

/** Cross-device copy, kept in SillyTavern's own user/files folder. */
const FontSync = {
    requestHeaders() {
        try {
            if (typeof script.getRequestHeaders === 'function') {
                return script.getRequestHeaders();
            }
        } catch (e) { /* fall through */ }
        return { 'Content-Type': 'application/json' };
    },

    async upload(fileName, base64) {
        const response = await fetch('/api/files/upload', {
            method: 'POST',
            headers: this.requestHeaders(),
            body: JSON.stringify({ name: fileName, data: base64 }),
        });
        if (!response.ok) {
            throw new Error(`upload failed: ${response.status}`);
        }
        return (await response.json()).path;
    },

    async fetchText(fileName) {
        const response = await fetch(`/user/files/${encodeURIComponent(fileName)}`);
        if (!response.ok) return null;
        return await response.text();
    },

    async fetchBase64(fileName) {
        const response = await fetch(`/user/files/${encodeURIComponent(fileName)}`);
        if (!response.ok) return null;
        const buffer = await response.arrayBuffer();
        let binary = '';
        const bytes = new Uint8Array(buffer);
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    },

    async remove(path) {
        await fetch('/api/files/delete', {
            method: 'POST',
            headers: this.requestHeaders(),
            body: JSON.stringify({ path }),
        });
    },
};

export const GlobalFontModule = {
    name: 'global_font',
    STYLE_ID: 'global_font_style_tag',
    FAUX_BOLD_STYLE_ID: 'faux_bold_style_tag',
    docContext: null,
    pendingFileData: null,
    _cssNameUpdateTimeout: null,
    rulesCache: new Map(),
    ready: false,

    defaultSettings: Object.freeze({
        enabled: false,
        storedFonts: [],
        activeFontId: 'default',
        fauxBold: {
            enabled: false,
            width: 0.0,
        },
    }),

    getActiveFontName() {
        const settings = this.getSettings();
        if (!settings.enabled || settings.activeFontId === 'default') return null;
        const activeFont = settings.storedFonts.find(f => f.id === settings.activeFontId);
        if (!activeFont) return null;
        return activeFont.name || this.extractFontName(this.rulesCache.get(activeFont.id));
    },

    init() {
        try {
            this.docContext = (window.parent && window.parent.document !== document) ? window.parent.document : document;
        } catch (e) {
            this.docContext = document;
        }
        this.applyAllStyles();
        this.loadFonts().then(() => {
            this.ready = true;
            this.applyAllStyles();
        }).catch(e => console.warn('[模块-全局字体] 字体库加载失败:', e));
        debug('[模块-全局字体] 初始化成功。');
    },

    /** Loads payloads from IndexedDB, pulling missing ones from the server. */
    async loadFonts() {
        const settings = this.getSettings();
        const records = await FontStore.all();
        const byId = new Map();
        for (const record of records) {
            if (record && record.source === FONT_SOURCE && record.rules) {
                byId.set(record.id, record);
                this.rulesCache.set(record.id, record.rules);
            }
        }

        let migrated = 0;
        for (const font of settings.storedFonts || []) {
            if (font.rules) {
                // Old format: the @font-face text (with the base64 payload) is
                // still inline. Move it out and keep only the metadata.
                await FontStore.put({
                    id: font.id,
                    name: font.name,
                    rules: font.rules,
                    source: FONT_SOURCE,
                    savedAt: Date.now(),
                });
                this.rulesCache.set(font.id, font.rules);
                delete font.rules;
                font.source = FONT_SOURCE;
                migrated += 1;
            } else if (font.source === FONT_SOURCE) {
                const cached = byId.get(font.id)?.rules;
                if (cached) this.rulesCache.set(font.id, cached);
            }
        }

        await this.backfillSync({ onlyActive: true });

        // Pull only the font that is actually in use. People collect dozens of
        // them; downloading everything on first load would be tens of
        // megabytes for fonts that may never be selected.
        const active = (settings.storedFonts || []).find(f => f.id === settings.activeFontId);
        if (active && !this.rulesCache.get(active.id) && active.fileName) {
            const rules = await this.ensureRules(active);
            if (rules) {
                debug(`[模块-全局字体] 已从服务器拉取当前字体：“${active.name}”`);
                this.applyAllStyles();
            }
        }
        if (migrated > 0) {
            debug(`[模块-全局字体] 已迁移 ${migrated} 个字体到本地数据库。`);
            this.saveSettings();
        }
    },

    /**
     * Uploads payloads that were migrated before sync existed.
     * With onlyActive (the default at startup) just the font in use is sent,
     * so users with dozens of imported fonts do not upload all of them at once.
     */
    async backfillSync({ onlyActive = true } = {}) {
        const settings = this.getSettings();
        let changed = 0;
        for (const font of settings.storedFonts || []) {
            if (font.source !== FONT_SOURCE || font.fileName) continue;
            if (onlyActive && font.id !== settings.activeFontId) continue;
            const rules = this.rulesCache.get(font.id);
            if (!rules) continue;
            try {
                const match = rules.match(/url\(data:font\/([^;]+);base64,([^)]+)\)/i);
                if (match) {
                    const rawFormat = match[1].toLowerCase();
                    const extension = rawFormat === 'truetype' ? 'ttf' : rawFormat === 'opentype' ? 'otf' : rawFormat;
                    const fileName = `stmd-font-${font.id}.${extension}`;
                    await FontSync.upload(fileName, match[2]);
                    Object.assign(font, { fileName, kind: 'binary', format: rawFormat });
                } else {
                    const fileName = `stmd-font-${font.id}.css`;
                    await FontSync.upload(fileName, btoa(unescape(encodeURIComponent(rules))));
                    Object.assign(font, { fileName, kind: 'css' });
                }
                changed += 1;
            } catch (e) {
                console.warn('[模块-全局字体] 回填上传失败:', font.name, e);
            }
        }
        if (changed > 0) {
            debug(`[模块-全局字体] 已上传 ${changed} 个字体供其他设备同步。`);
            this.saveSettings();
        }
    },

    /** Resolves a font's rules: memory cache, IndexedDB, then the server. */
    async ensureRules(font) {
        if (!font) return null;
        const cached = this.rulesCache.get(font.id);
        if (cached) return cached;

        let rules = null;
        try {
            const record = await FontStore.get(font.id);
            if (record && record.rules) rules = record.rules;
        } catch (e) { /* keep going */ }

        if (!rules && font.fileName) {
            try {
                rules = await this.fetchRemoteRules(font);
            } catch (e) {
                console.warn('[模块-全局字体] 远程字体拉取失败:', font.name, e);
            }
            if (rules) {
                FontStore.put({
                    id: font.id,
                    name: font.name,
                    rules,
                    source: FONT_SOURCE,
                    savedAt: Date.now(),
                }).catch(() => {});
            }
        }

        if (rules) this.rulesCache.set(font.id, rules);
        return rules;
    },

    async fetchRemoteRules(font) {
        if (font.kind === 'css') {
            return await FontSync.fetchText(font.fileName);
        }
        const base64 = await FontSync.fetchBase64(font.fileName);
        if (!base64) return null;
        const format = String(font.format || 'woff2').replace(/[^a-z0-9]/gi, '') || 'woff2';
        return `@font-face {\n    font-family: "${cssQuoted(font.name)}";\n    src: url(data:font/${format};base64,${base64}) format("${cssQuoted(format)}");\n}`;
    },

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = JSON.parse(JSON.stringify(this.defaultSettings));
        }
        const settings = extension_settings[this.name];
        if (settings.fauxBold === undefined) {
            settings.fauxBold = { ...this.defaultSettings.fauxBold };
        }
        return settings;
    },

    saveSettings(rerender = false) {
        script.saveSettingsDebounced();
        this.applyAllStyles();
        if (rerender) {
            const panel = $('#global_font_settings_panel');
            if (panel.is(':visible')) {
                panel.html(this.renderSettingsHtml());
            }
        }
    },

    applyAllStyles() {
        if (!this.docContext) this.init();

        const settings = this.getSettings();

        if (!settings.enabled) {
            this.cleanup();
            return;
        }

        const fontName = this.getActiveFontName();
        if (fontName) {
            this.applyFontStyles(fontName);
        } else {
            const fontStyleEl = this.docContext.getElementById(this.STYLE_ID);
            if (fontStyleEl) fontStyleEl.textContent = '';
            this.docContext.documentElement.style.removeProperty('--mainFontFamily');
            this.docContext.documentElement.style.removeProperty('--monoFontFamily');
        }

        this.applyFauxBoldStyles();
    },

    cleanup() {
        if (!this.docContext) return;

        const fontStyleEl = this.docContext.getElementById(this.STYLE_ID);
        if (fontStyleEl) fontStyleEl.textContent = '';
        this.docContext.documentElement.style.removeProperty('--mainFontFamily');
        this.docContext.documentElement.style.removeProperty('--monoFontFamily');

        const fauxBoldStyleEl = this.docContext.getElementById(this.FAUX_BOLD_STYLE_ID);
        if (fauxBoldStyleEl) fauxBoldStyleEl.remove();

        debug('[模块-全局字体] 已禁用并清理所有样式，恢复主题默认。');
    },

    applyFontStyles(fontName) {
        let styleEl = this.docContext.getElementById(this.STYLE_ID);
        if (!styleEl) {
            styleEl = this.docContext.createElement('style');
            styleEl.id = this.STYLE_ID;
            this.docContext.body.appendChild(styleEl);
        }
        const settings = this.getSettings();
        const activeFont = settings.storedFonts.find(f => f.id === settings.activeFontId);
        const baseRules = this.rulesCache.get(settings.activeFontId) || '';

        // Only the selected font is loaded; the rest stay as metadata.
        if (!baseRules && activeFont && activeFont.source === FONT_SOURCE) {
            if (this._pendingRuleLoad !== activeFont.id) {
                this._pendingRuleLoad = activeFont.id;
                this.ensureRules(activeFont).then(rules => {
                    this._pendingRuleLoad = null;
                    if (rules) this.applyAllStyles();
                }).catch(() => { this._pendingRuleLoad = null; });
            }
        }

        // overrideRule 里的 `body *` 已经覆盖全部元素（含之后新建的），
        // 不需要再靠 MutationObserver 给输入框打标（那套每次 DOM 变动都要全文档扫一遍）。
        const safeName = cssQuoted(fontName);
        const overrideRule = `:root { --mainFontFamily: "${safeName}" !important; --monoFontFamily: "${safeName}" !important; } body, body *:not([class*="fa-"]):not([class*="icon"]):not([class*="material-symbols"]) { font-family: var(--mainFontFamily, "${safeName}") !important; }`;
        styleEl.textContent = `${baseRules}\n\n${overrideRule}`;
    },

    applyFauxBoldStyles() {
        if (!this.docContext) return;
        let styleEl = this.docContext.getElementById(this.FAUX_BOLD_STYLE_ID);
        const settings = this.getSettings();

        if (!settings.enabled || !settings.fauxBold?.enabled || !settings.fauxBold.width || settings.fauxBold.width == 0) {
            if (styleEl) styleEl.remove();
            return;
        }

        if (!styleEl) {
            styleEl = this.docContext.createElement('style');
            styleEl.id = this.FAUX_BOLD_STYLE_ID;
            this.docContext.body.appendChild(styleEl);
        }
        const width = settings.fauxBold.width;
        let styleRule = '';
        if (width > 0) {
            styleRule = `-webkit-text-stroke: ${width}px currentColor !important; text-shadow: none !important;`;
        } else if (width < 0) {
            const shadowWidth = Math.abs(width) * 0.7;
            styleRule = `-webkit-text-stroke: 0 !important; text-shadow: 0 0 ${shadowWidth}px var(--chat_bg, #333) !important;`;
        }
        styleEl.textContent = `body, body *:not([class*="fa-"]):not([class*="icon"]):not([class*="material-symbols"]) { ${styleRule} }`;
    },

    extractFontName(cssRules) {
        if (!cssRules) return null;
        let match = cssRules.match(/font-family:\s*["']?([^;"'!]+)/);
        return match && match[1] ? match[1].trim() : null;
    },

    renderSettingsHtml() {
        const s = this.getSettings();
        const fontOptions = s.storedFonts.map(font => {
            const base = font.name || this.extractFontName(this.rulesCache.get(font.id)) || t('globalFont.unknownFont');
            const label = base + (this.rulesCache.get(font.id) ? '' : t('globalFont.notCached'));
            return `<option value="${escapeHtml(font.id)}" ${s.activeFontId === font.id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');

        return `
            <div id="global_font_options_wrapper">
                <h3 class="sub-header">${t('globalFont.title')}</h3>
                <div class="form-group" style="display: flex; align-items: center; gap: 10px;">
                    <select id="global_font_select" class="text_pole" style="flex-grow: 1;">
                        <option value="default">${t('globalFont.defaultOption')}</option>
                        ${fontOptions}
                    </select>
                    <button id="global_font_delete_btn" class="menu_button fa-solid fa-trash-can" title="${t('globalFont.deleteTitle')}" style="flex-shrink: 0;"></button>
                    <button id="global_font_sync_btn" class="menu_button fa-solid fa-cloud-arrow-up" title="${t('globalFont.syncTitle')}" style="flex-shrink: 0;"></button>
                </div>
                <div id="faux_bold_section"><hr><h4 class="sub-header" style="margin-top: 10px;">${t('globalFont.weightTitle')}</h4><label class="checkbox_label"><input type="checkbox" id="faux_bold_toggle" ${s.fauxBold.enabled ? 'checked' : ''}><span>${t('globalFont.enableOutline')}</span></label><div id="faux_bold_controls" class="form-group" style="padding-left: 5px; ${s.fauxBold.enabled ? '' : 'display: none;'}"><label for="faux_bold_input">${t('globalFont.outlineWidth')}</label><input type="number" id="faux_bold_input" class="text_pole" value="${s.fauxBold.width.toFixed(1)}" step="0.1" placeholder="${t('globalFont.outlinePlaceholder')}"></div></div>
                <div id="add_new_font_section" style="margin-top: 15px; border: 1px solid var(--border_color); padding: 10px; border-radius: 5px;">
                     <h4 class="sub-header" style="margin-top: 0;">${t('globalFont.addFont')}</h4>
                     <div class="form-group" style="border-bottom: 1px dashed var(--border_color); padding-bottom: 10px; margin-bottom: 10px;">
                        <label>${t('globalFont.optionA')}</label>
                        <div style="display: flex; align-items: center; gap: 10px; margin-top: 5px;">
                            <button id="font_file_trigger_btn" class="menu_button" style="width: auto; flex-grow: 0;">${t('globalFont.chooseFile')}</button>
                            <span id="font_file_display" style="font-style: italic; color: var(--text_color_acc); font-size: 0.9em;">${t('globalFont.noFileSelected')}</span>
                        </div>
                        <input type="file" id="import_font_file_input" accept=".ttf,.otf,.woff,.woff2" style="display: none;">
                    </div>
                    <div class="form-group">
                        <label for="new_font_css_rules">${t('globalFont.optionB')}</label>
                        <textarea id="new_font_css_rules" class="text_pole" rows="4" placeholder="${t('globalFont.cssPlaceholder')}"></textarea>
                    </div>
                    <div class="form-group" style="margin-top: 10px;">
                        <label for="new_font_name_input">${t('globalFont.fontName')}</label>
                        <input type="text" id="new_font_name_input" class="text_pole" placeholder="${t('globalFont.fontNamePlaceholder')}">
                    </div>
                    <div style="display: flex; align-items: center; gap: 10px; margin-top: 10px;">
                        <button id="global_font_add_btn" class="menu_button" style="width: 100%;">${t('globalFont.addAndApply')}</button>
                    </div>
                </div>
                <hr>
            </div>`;
    },

    bindSettingsEvents() {

        if (this._settingsBound) return;

        this._settingsBound = true;
        $(document).off('change.globalFont click.globalFont input.globalFont');

        $(document).on('change.globalFont', '#global_font_select', async e => {
            const settings = this.getSettings();
            settings.activeFontId = $(e.currentTarget).val();
            const picked = settings.storedFonts.find(f => f.id === settings.activeFontId);
            if (picked) {
                await this.ensureRules(picked);
            }
            this.saveSettings();
        });

        $(document).on('click.globalFont', '#global_font_delete_btn', async () => {
            const settings = this.getSettings();
            const selectedId = $('#global_font_select').val();
            if (selectedId === 'default' || !selectedId) return alert(t('globalFont.cannotDeleteDefault'));
            const target = settings.storedFonts.find(font => font.id === selectedId);
            if (!confirm(t('globalFont.deleteConfirm', { name: $('#global_font_select option:selected').text() }))) return;

            settings.storedFonts = settings.storedFonts.filter(font => font.id !== selectedId);
            if (settings.activeFontId === selectedId) settings.activeFontId = 'default';
            this.rulesCache.delete(selectedId);

            // Only touch payloads this extension wrote itself.
            if (target && target.source === FONT_SOURCE) {
                try {
                    await FontStore.remove(selectedId);
                } catch (e) {
                    console.warn('[模块-全局字体] 数据库删除失败:', e);
                }
                if (target.fileName) {
                    try {
                        await FontSync.remove(`user/files/${target.fileName}`);
                    } catch (e) {
                        console.warn('[模块-全局字体] 服务器文件删除失败:', e);
                    }
                }
            }
            this.saveSettings(true);
        });

        $(document).on('click.globalFont', '#global_font_sync_btn', async () => {
            const settings = this.getSettings();
            const missing = (settings.storedFonts || []).filter(f => f.source === FONT_SOURCE && !f.fileName);
            if (missing.length === 0) {
                return alert(t('globalFont.allSynced'));
            }
            const button = document.getElementById('global_font_sync_btn');
            if (button) button.classList.add('disabled');
            await this.backfillSync({ onlyActive: false });
            if (button) button.classList.remove('disabled');
            const left = (this.getSettings().storedFonts || []).filter(f => f.source === FONT_SOURCE && !f.fileName);
            alert(left.length === 0 ? t('globalFont.syncDone') : t('globalFont.syncPartialFailed'));
        });

        $(document).on('change.globalFont', '#faux_bold_toggle', e => {
            const settings = this.getSettings();
            settings.fauxBold.enabled = $(e.currentTarget).is(':checked');
            $('#faux_bold_controls').toggle(settings.fauxBold.enabled);
            this.saveSettings();
        });

        $(document).on('input.globalFont', '#faux_bold_input', e => {
            const settings = this.getSettings();
            const newWidth = parseFloat($(e.currentTarget).val());
            if (!isNaN(newWidth)) {
                settings.fauxBold.width = newWidth;
                this.saveSettings();
            }
        });

        $(document).on('click.globalFont', '#font_file_trigger_btn', () => $('#import_font_file_input').click());

        $(document).on('change.globalFont', '#import_font_file_input', e => {
            const file = e.target.files[0];
            if (!file) {
                this.pendingFileData = null;
                $('#font_file_display').text(t('globalFont.noFileSelected'));
                return;
            }
            $('#new_font_css_rules').val('');
            $('#new_font_name_input').val('');
            $('#font_file_display').text(t('globalFont.fileSelected', { name: file.name }));
            const reader = new FileReader();
            reader.onload = (event) => {
                const dataUrl = event.target.result;
                const fontFormatMap = { 'ttf': 'truetype', 'otf': 'opentype', 'woff': 'woff', 'woff2': 'woff2' };
                const extension = file.name.split('.').pop().toLowerCase();
                const format = fontFormatMap[extension] || '';
                const fontName = file.name.substring(0, file.name.lastIndexOf('.')) || file.name;
                if (!format) {
                    alert(t('globalFont.unsupportedFormat'));
                    this.pendingFileData = null;
                    $('#font_file_display').text(t('globalFont.fileFormatError'));
                    $('#new_font_name_input').val('');
                    return;
                }
                $('#new_font_name_input').val(fontName);
                const base64 = String(dataUrl).split(',')[1] || '';
                this.pendingFileData = { dataUrl, format, extension, base64 };
            };
            reader.readAsDataURL(file);
            e.target.value = '';
        });

        $(document).on('input.globalFont', '#new_font_css_rules', e => {
            clearTimeout(this._cssNameUpdateTimeout);
            const cssText = $(e.currentTarget).val().trim();
            if (cssText) {
                this.pendingFileData = null;
                $('#font_file_display').text(t('globalFont.noFileSelected'));
                $('#import_font_file_input').val('');
                this._cssNameUpdateTimeout = setTimeout(() => {
                    const extractedName = this.extractFontName(cssText);
                    if (extractedName) {
                        $('#new_font_name_input').val(extractedName);
                    }
                }, 300);
            }
        });

        $(document).on('click.globalFont', '#global_font_add_btn', async () => {
            let rules = '';
            let name = $('#new_font_name_input').val().trim();
            let fileName = '';
            let kind = '';
            let format = '';
            const cssContent = $('#new_font_css_rules').val().trim();
            const id = Date.now().toString();

            if (this.pendingFileData) {
                if (!name) { return alert(t('globalFont.needName')); }
                const { dataUrl, format: fileFormat, extension } = this.pendingFileData;
                rules = `@font-face {\n    font-family: "${name}";\n    src: url(${dataUrl}) format("${fileFormat}");\n}`;
                format = fileFormat;
                kind = 'binary';
                fileName = `stmd-font-${id}.${extension}`;
            } else if (cssContent) {
                rules = cssContent;
                if (!name) {
                    const extractedName = this.extractFontName(rules);
                    if (extractedName) {
                        name = extractedName;
                    } else {
                        name = `CustomFont_${Date.now()}`;
                        alert(t('globalFont.autoNamed', { name }));
                    }
                    $('#new_font_name_input').val(name);
                }
                kind = 'css';
                fileName = `stmd-font-${id}.css`;
            } else {
                return alert(t('globalFont.chooseFileOrCss'));
            }

            const settings = this.getSettings();
            if (settings.storedFonts.some(font => font.name === name)) {
                return alert(t('globalFont.fontExists', { name }));
            }

            // Cache locally first so the font works even if the upload fails.
            await FontStore.put({
                id,
                name,
                rules,
                source: FONT_SOURCE,
                savedAt: Date.now(),
            });
            this.rulesCache.set(id, rules);

            // Upload for the other devices; a failure only costs sync, not use.
            try {
                if (kind === 'css') {
                    await FontSync.upload(fileName, btoa(unescape(encodeURIComponent(rules))));
                } else if (this.pendingFileData?.base64) {
                    await FontSync.upload(fileName, this.pendingFileData.base64);
                }
            } catch (e) {
                console.warn('[模块-全局字体] 字体上传失败，仅保存在本机:', e);
            }

            settings.storedFonts.push({
                id,
                name,
                source: FONT_SOURCE,
                ...(fileName ? { fileName, kind, format } : {}),
            });
            settings.activeFontId = id;
            this.saveSettings(true);
            this.pendingFileData = null;
            $('#font_file_display').text(t('globalFont.noFileSelected'));
            $('#new_font_css_rules').val('');
            $('#new_font_name_input').val('');
        });
    }
};
