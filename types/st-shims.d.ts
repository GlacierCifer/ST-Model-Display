// 酒馆本体的模块占位声明。
//
// 为什么不给真类型：这些文件属于 SillyTavern，不在我们的仓库里，CI 也拿不到。
// 这里用「简写环境模块」把整包当 any：import 能解析，成员随便取。
// 想收紧时再逐个抄签名——别一次性造一堆没人维护的 Type。
//
// 注意：TypeScript 的通配符环境模块只认**一个** `*`，`'*/scripts/*.js'` 里的第二个 `*`
// 会被当成普通字符（匹配的是字面量 ".../scripts/*.js"），所以 scripts/ 下的模块要逐个写。
declare module '*/script.js';
declare module '*/extensions.js';
declare module '*/popup.js';
declare module '*/scripts/world-info.js';
declare module '*/scripts/openai.js';
declare module '*/scripts/power-user.js';
declare module '*/scripts/personas.js';
declare module '*/scripts/filters.js';
declare module '*/scripts/group-chats.js';
declare module '*/scripts/tags.js';
declare module '*/scripts/welcome-screen.js';
declare module '*/scripts/extensions/regex/engine.js';
