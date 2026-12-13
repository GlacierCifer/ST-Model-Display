const fs = require("fs");
{
  const p = "D:/AI/Work/st-model-display/ST-Model-Display/script.js";
  let s = fs.readFileSync(p, "utf8");
  s = s.replace("    runModule('设置跨会话复用面板', () => SettingsPersist.bind());\n", "");
  fs.writeFileSync(p, s, { encoding: "utf8" });
}
{
  const p = "D:/AI/Work/st-model-display/ST-Model-Display/modules/SaveGzip.js";
  let s = fs.readFileSync(p, "utf8");
  s = s.replace("    setEnabled(on) {\n        try { localStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* ignore */ }\n    },",
                "    setEnabled(on) {\n        try { localStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* ignore */ }\n        if (on) this.init();\n    },");
  fs.writeFileSync(p, s, { encoding: "utf8" });
}
console.log("cleanup ok");
