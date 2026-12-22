/**
 * i18n 防遗漏扫描的**非界面文案**白名单。
 *
 * test/run.mjs 会扫描 script.js 和所有 modules 下的字符串/模板，任何含中文、
 * 又不在 messages.js 里的字面量都会失败。这里的条目逐字来源于「确认过用户看不到」
 * 的内部字符串；新增 UI 文案请改走 messages.js + t()，不要往这里加。
 *
 * 键是仓库相对路径，值是该文件里允许出现的字面量文本（与 scanner 返回的 text 一致）。
 */
export const ALLOWED_NON_UI_LITERALS = {
    // 仅拼进 console.warn 的日志文本（卡片脚本报错）（1 条）
    "modules/Renderer.js": [
        "`[苹果专研渲染] 卡片脚本报错：${String(data.message || '').slice(0, 300)}${data.line ? ` (line ${data.line})` : ''}`",
    ],
    // 用于匹配酒馆原生中文/繁体界面标签的原文（只比较，不显示）（2 条）
    "modules/TavernOptimize.js": [
        "'要加载 # 条消息'",
        "'每頁載入的訊息數'",
    ],
    // 「未选」是分组设置的内部存储键，不显示（1 条）
    "modules/WorldInfoGroups.js": [
        "'(未选)'",
    ],
    // 生成的 CSS 里的注释与模式名注释，不会显示给用户（3 条）
    "modules/scrollbar/style.js": [
        "'对话界面自绘 + 其他界面上色系统条'",
        "'全部自绘'",
        "`/* 小美化集 · 滚动条（自绘模式：${onlyChat ? '对话界面自绘 + 其他界面上色系统条' : '全部自绘'}） */ ${nativeRules} /* 阻断滚动链：滚到底后动量不要再传给 document，否则滑块会在两套映射间跳 */ ${clipTargets} { overscroll-behavior: contain !important; /* 贴边时滑块会伸进 padding 区，WebKit 会把它算成可滚动溢出 → 容器能左右拖。 这里直接禁掉横向滚动：视觉不影响（本来也是垂直滚动条），体感更像原生。 */ overflow-x: clip !important; } #${this.OVERLAY_ID} { position: fixed; pointer-events: none; z-index: 3000; opacity: 0; transition: opacity .18s ease; contain: layout paint; /* 不用 strict：固定定位上的 size containment 会让刚创建的浮层迟迟不进入正常滚动合成状态 */ } #${this.OVERLAY_ID}.stmd-visible { opacity: 1; } `",
    ],
    // runModule 计时名（只写 __stmdBoot 和 console 日志）、卡片搜索关键词元数据（data-stmd-search / search）、以及仅用于 console.error 的日志文本（72 条）
    "script.js": [
        "'启动测速'",
        "'卡顿日志'",
        "'后台生成恢复'",
        "'保存压缩'",
        "'设置复用'",
        "'后端能力发现'",
        "'苹果渲染器'",
        "'打码模式'",
        "'模型显示'",
        "'输入框'",
        "'世界书显示优化'",
        "'世界书拖拽'",
        "'世界书工具栏'",
        "'世界书折叠'",
        "'世界书分组'",
        "'世界书文件夹'",
        "'世界书移动端防溢出'",
        "'预设分组'",
        "'预设安全'",
        "'酒馆助手优化迁移'",
        "'删除角色提示世界书'",
        "'预设附加能力'",
        "'全局查找'",
        "'查看提示词'",
        "'音频播放器'",
        "'预设折叠'",
        "'预设拖拽'",
        "'正则拖拽'",
        "'正则分组'",
        "'长聊天离屏渲染'",
        "'聊天图片离屏卸载'",
        "'翻设备·玩家设备内容'",
        "'翻聊天记录'",
        "'全局字体'",
        "'标语注入'",
        "'主页分组'",
        "'壁纸取色'",
        "'滚动条'",
        "'昼夜模式'",
        "'人设分支'",
        "'折叠框收起'",
        "'模型 名称 显示 model name 图标 映射'",
        "'输入框 文字 替换 标语 占位 placeholder 文案'",
        "'音频 bgm 环境音 音乐 播放 播放列表 ambient music playlist audio'",
        "'折叠框 收起 折叠 消息 details fold'",
        "'翻设备 设备 手机 终端 通讯器 通讯录 联系人 应用 助手 模拟器 工具 社交 角色卡 聊天记录 聊天历史 翻聊天记录 查看记录 偷看 偷窥 查记录 chat history records log device terminal content tool'",
        "'人设 分支 同位异构体 persona branch 角色'",
        "'滚动条 美化 scrollbar 色条 图片 svg'",
        "'字体 全局 font 字体文件'",
        "'壁纸 取色 主色 重点色 theme color 颜色'",
        "'昼夜 模式 日夜 壁纸 主题 day night'",
        "'打码 隐私 名字 头像 屏蔽 privacy mask'",
        "'主页 最近聊天 分组 文件夹 recent'",
        "` <div class=\"stmd-panel-head\"> <div class=\"version-row\"> <i id=\"misc_quick_refresh_btn\" class=\"fa-solid fa-arrows-rotate\" title=\"${t('script.panel.reloadTitle')}\" role=\"button\" tabindex=\"0\" ></i> <span class=\"version-indicator\" id=\"model_display_version_indicator\" ></span> <i id=\"misc_update_btn\" class=\"fa-solid fa-cloud-arrow-down\" title=\"${t('script.panel.checkUpdatesTitle')}\" role=\"button\" tabindex=\"0\" ></i> <i id=\"stmd_global_search_open\" class=\"fa-solid fa-magnifying-glass\" title=\"${t('script.panel.globalSearchTitle')}\" role=\"button\" tabindex=\"0\" ></i> </div> <div class=\"stmd-panel-tabs\" role=\"tablist\" aria-label=\"${t('script.panel.categoryLabel')}\"> <div class=\"stmd-panel-tab on\" data-stmd-tab=\"common\" role=\"tab\" tabindex=\"0\" aria-selected=\"true\">${t('script.tab.common')}</div> <div class=\"stmd-panel-tab\" data-stmd-tab=\"chat\" role=\"tab\" tabindex=\"0\" aria-selected=\"false\">${t('script.tab.chat')}</div> <div class=\"stmd-panel-tab\" data-stmd-tab=\"roles\" role=\"tab\" tabindex=\"0\" aria-selected=\"false\">${t('script.tab.roles')}</div> <div class=\"stmd-panel-tab\" data-stmd-tab=\"appearance\" role=\"tab\" tabindex=\"0\" aria-selected=\"false\">${t('script.tab.appearance')}</div> <div class=\"stmd-panel-tab\" data-stmd-tab=\"privacy\" role=\"tab\" tabindex=\"0\" aria-selected=\"false\">${t('script.tab.privacy')}</div> <div class=\"stmd-panel-tab\" data-stmd-tab=\"advanced\" role=\"tab\" tabindex=\"0\" aria-selected=\"false\">${t('script.tab.advanced')}</div> </div> <div class=\"stmd-search-row\"> <input type=\"search\" id=\"stmd_settings_search\" class=\"text_pole\" placeholder=\"${t('script.panel.searchPlaceholder')}\" autocomplete=\"off\" > <label class=\"stmd-only-on\" title=\"${t('script.panel.onlyEnabledTitle')}\"> <input type=\"checkbox\" id=\"stmd_only_enabled\"> <span>${t('script.panel.onlyEnabled')}</span> </label> </div> </div> <!-- 渲染器保留原来的分组头：它是主打功能，运行状态有专门的视觉 --> <div class=\"stmd-group\" data-group=\"render\" data-stmd-tabs=\"common advanced\" data-stmd-search=\"渲染器 apple ios webkit 前端卡 html renderer\"> <div class=\"stmd-group-head\" role=\"button\" tabindex=\"0\" aria-expanded=\"false\"> <span>${t('script.renderer.groupTitle')}</span> <span class=\"stmd-group-state\" id=\"stmd_render_group_state\"></span> <i class=\"fa-solid fa-chevron-down stmd-group-chevron\"></i> </div> <div class=\"stmd-group-body\"> ${RendererModule.renderSettingsHtml()} </div> </div> ${renderFeatureCard({ key: 'model', title: t('script.card.model.title'), search: '模型 名称 显示 model name 图标 映射', tabs: 'common chat', checked: ModelDisplayModule.getSettings().enabled, toggleId: 'misc_model_display_toggle', panelId: 'model_display_settings_panel', panelHtml: ModelDisplayModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'placeholder', title: t('script.card.placeholder.title'), search: '输入框 文字 替换 标语 占位 placeholder 文案', tabs: 'common chat', checked: PlaceholderModule.getSettings().enabled, toggleId: 'misc_placeholder_toggle', panelId: 'placeholder_settings_panel', panelHtml: PlaceholderModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'tavernAudio', title: t('script.card.tavernAudio.title'), search: '音频 bgm 环境音 音乐 播放 播放列表 ambient music playlist audio', tabs: 'common chat', checked: TavernAudio.isEnabled(), toggleId: 'misc_tavern_audio_toggle', panelId: 'tavern_audio_settings_panel', panelHtml: TavernAudio.renderSettingsHtml({ showGlobal: false }), })} ${renderFeatureCard({ key: 'detailsFold', title: t('script.card.detailsFold.title'), search: '折叠框 收起 折叠 消息 details fold', tabs: 'chat', checked: detailsFoldEnabled, toggleId: 'misc_details_fold_toggle', panelId: 'details_fold_settings_panel', note: t('script.card.detailsFold.note'), })} ${renderFeatureCard({ key: 'phoneContacts', title: t('script.card.phoneContacts.title'), search: '翻设备 设备 手机 终端 通讯器 通讯录 联系人 应用 助手 模拟器 工具 社交 角色卡 聊天记录 聊天历史 翻聊天记录 查看记录 偷看 偷窥 查记录 chat history records log device terminal content tool', tabs: 'chat', checked: PhoneContactsModule.getSettings().enabled, toggleId: 'misc_phone_contacts_toggle', panelId: 'phone_contacts_settings_panel', panelHtml: PhoneContactsModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'personaBranch', title: t('script.card.personaBranch.title'), search: '人设 分支 同位异构体 persona branch 角色', tabs: 'common roles', checked: PersonaBranchModule.getSettings().enabled, toggleId: 'misc_persona_branch_toggle', panelId: 'persona_branch_settings_panel', note: t('script.card.personaBranch.note'), })} ${renderFeatureCard({ key: 'scrollbar', title: t('script.card.scrollbar.title'), search: '滚动条 美化 scrollbar 色条 图片 svg', tabs: 'appearance', checked: ScrollbarModule.getSettings().featureEnabled, toggleId: 'misc_scrollbar_toggle', panelId: 'scrollbar_settings_panel', panelHtml: ScrollbarModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'font', title: t('script.card.font.title'), search: '字体 全局 font 字体文件', tabs: 'appearance', checked: GlobalFontModule.getSettings().enabled, toggleId: 'misc_global_font_toggle', panelId: 'global_font_settings_panel', panelHtml: GlobalFontModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'themeColor', title: t('script.card.themeColor.title'), search: '壁纸 取色 主色 重点色 theme color 颜色', tabs: 'appearance', checked: ThemeColorModule.getSettings().enabled !== false, toggleId: 'misc_theme_color_toggle', panelId: 'theme_color_settings_panel', panelHtml: ThemeColorModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'dayNight', title: t('script.card.dayNight.title'), search: '昼夜 模式 日夜 壁纸 主题 day night', tabs: 'common appearance', checked: DayNightModule.getSettings().enabled, toggleId: 'misc_day_night_toggle', panelId: 'day_night_settings_panel', panelHtml: DayNightModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'privacy', title: t('script.card.privacy.title'), search: '打码 隐私 名字 头像 屏蔽 privacy mask', tabs: 'common privacy', checked: PrivacyMaskModule.getSettings().enabled, toggleId: 'misc_privacy_mask_toggle', panelId: 'privacy_mask_settings_panel', panelHtml: PrivacyMaskModule.renderSettingsHtml(), })} ${renderFeatureCard({ key: 'recent', title: t('script.card.recent.title'), search: '主页 最近聊天 分组 文件夹 recent', tabs: 'roles', checked: RecentFoldersModule.getSettings().enabled, toggleId: 'misc_recent_folders_toggle', panelId: 'recent_folders_settings_panel', panelHtml: RecentFoldersModule.renderSettingsHtml(), })} <!-- 测试中：依赖自建后端。没有后端的用户看到的是一整块灰的说明， 不发请求、不报错；展开这一组才会探测一次。 --> <div class=\"stmd-beta-wrap\" data-stmd-tabs=\"advanced\" data-stmd-search=\"测试 后端 小优化集 去重 头像优化 背景压缩 beta backend\"> ${BetaModule.renderSettingsHtml()} </div> <div class=\"stmd-advanced\" data-stmd-tabs=\"advanced\" data-stmd-search=\"调试 日志 debug\"> <div class=\"stmd-section-label\">${t('script.advanced.label')}</div> <label class=\"checkbox_label\" title=\"${t('script.advanced.debugLogTitle')}\"> <input type=\"checkbox\" id=\"misc_debug_log\" ${extension_settings.misc_beautify?.debug ? 'checked' : ''}> <span>${t('script.advanced.debugLog')}</span> </label> </div> <div id=\"stmd_search_empty\" class=\"stmd-search-empty\" style=\"display: none;\">${t('script.search.empty')}</div> `",
        "'模型显示设置'",
        "'输入框设置'",
        "'全局字体设置'",
        "'壁纸取色设置'",
        "'昼夜模式设置'",
        "'滚动条设置'",
        "'渲染器设置'",
        "'测试中设置'",
        "'打码设置'",
        "'主页分组设置'",
        "'翻设备设置'",
        "'翻聊天记录设置'",
        "'模型版本号'",
        "'昼夜模式面板'",
        "'滚动条面板'",
        "'渲染器面板'",
        "'卡顿日志面板'",
        "'[小美化集] 找不到 #extensions_settings，设置面板未插入'",
    ],
};
