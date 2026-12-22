/**
 * 内部历史数据标识（不是界面文案）：PerfLog 旧记录存的是中文 feature/detail，用来兼容旧数据。
 * 文案本身只在 modules/messages/<locale>/ 里维护；这里仅是存储值。
 */
export const PERF_LOG_LEGACY_IDS = {
    "perfLog.bucket.backgrounds": "背景列表",
    "perfLog.bucket.modelApi": "模型接口",
    "perfLog.bucket.otherRequests": "其他请求",
    "perfLog.bucket.pluginBackend": "插件后端",
    "perfLog.bucket.recentChats": "最近聊天",
    "perfLog.bucket.settings": "设置加载",
    "perfLog.bucket.thumbnails": "头像/缩略图",
    "perfLog.detail.appReady": "到 APP_READY",
    "perfLog.feature.backgrounds": "背景设置",
    "perfLog.feature.characterEdit": "角色编辑",
    "perfLog.feature.characters": "角色列表",
    "perfLog.feature.chat": "聊天",
    "perfLog.feature.extensions": "扩展设置",
    "perfLog.feature.input": "输入框",
    "perfLog.feature.other": "其他",
    "perfLog.feature.personaManagement": "人设管理",
    "perfLog.feature.personas": "人设列表",
    "perfLog.feature.rightPanel": "右侧面板",
    "perfLog.feature.startup": "启动",
    "perfLog.feature.topMenu": "顶部菜单",
    "perfLog.feature.worldInfo": "世界书",
};

/** 旧版世界书「输入框」条目名，仅用于识别用户已有数据，不显示。 */
export const PLACEHOLDER_WORLDBOOK_LEGACY_LABELS = ['输入框'];

/** 后端 /maintenance/extensions 的 scope 字段仍是历史中文值；只用于选择对应文案 key，不直接显示。 */
export const EXTENSION_SCOPE_TEXT_KEYS = {
    '全局': 'betaPanels.ext.scopeGlobal',
    '用户': 'betaPanels.ext.scopeUser',
};
