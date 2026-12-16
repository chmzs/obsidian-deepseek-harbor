// DSH 0.3.0 契约适配回归（v0.7.16）：模型目录/切换、权限预设、模型检索过滤
// 用法：node scripts/feature-regress.mjs
//
// 求值真 main.js，用假 v012Request 记录调用端点与参数，验证：
//  1) session.models → models/catalog（0.3.0 改名），404 时回退旧 session/modelCatalog；
//  2) 权限预设 → permissionPresets/catalog；切换 → permissionPresets/set {request:{sessionId,preset}}，
//     404 时回退 /permission 命令（commands/execute）；
//  3) filterModelEntries 检索过滤（名称 / provider / model，大小写不敏感）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require2 = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(here, "..", "main.js");

function obsidianStub() {
    class Plugin { constructor(app, manifest) { this.app = app; this.manifest = manifest; } async loadData() { return {}; } async saveData() {} }
    class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
    class Setting { setName() { return this; } setDesc() { return this; } addText() { return this; } addToggle() { return this; } addDropdown() { return this; } addButton() { return this; } addTextArea() { return this; } addSlider() { return this; } }
    class ItemView { constructor(leaf) { this.leaf = leaf; } }
    class Notice { constructor() {} }
    class Component { load() {} unload() {} }
    class Modal { constructor(app) { this.app = app; } }
    class MarkdownView {}
    class Menu {}
    function requestUrl() { return Promise.reject(new Error("stub")); }
    return { Plugin, PluginSettingTab, Setting, ItemView, Notice, MarkdownRenderer: {}, Component, Modal, MarkdownView, Menu, requestUrl };
}

let T;
let mainSrc = "";
try {
    const src = fs.readFileSync(MAIN, "utf8");
    mainSrc = src;
    const mod = { exports: {} };
    const req = (id) => (id === "obsidian" ? obsidianStub() : require2(/^node:/.test(id) ? id.slice(5) : id));
    new Function("require", "module", "exports", "__filename", "__dirname",
        src + "\n;module.exports.__T = { DshApi, filterModelEntries, foldExtractUserPayload, patchCordisWikilink, installDshWikilinkPlugin, uninstallDshWikilinkPlugin, buildDshWikilinkIndexMjs, dshWikilinkClientBoot, outlineTitleOf, contextOccupancyLine, sessionStatsLine, modelDisplayName, splitMarkdownParagraphs, splitAssistantLiveBlocks };\n",
    )(req, mod, mod.exports, MAIN, path.dirname(MAIN));
    T = mod.exports.__T;
} catch (e) {
    console.log("FAIL 求值真 main.js 失败：" + ((e && e.message) || e));
    process.exit(1);
}

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " -> " + detail : ""}`);
    ok ? pass++ : fail++;
};

const mkApi = (handler) => {
    const calls = [];
    const api = new T.DshApi("https://example.test:3080");
    api.setFlavor("v012");
    api.v012Request = async (ep, args) => {
        calls.push({ ep, args });
        return handler(ep, args);
    };
    return { api, calls };
};

// ---- 1. 模型目录：models/catalog ----
{
    const { api, calls } = mkApi(async (ep) => {
        if (ep === "models/catalog") return { default: { provider: "p", model: "m" }, groups: [{ id: "p", name: "P", models: [{ id: "m", name: "M" }] }] };
        throw new Error("unexpected " + ep);
    });
    const r = await api.call("session.models", { sessionId: "s1" });
    check("session.models → models/catalog（0.3.0 端点）", calls.length === 1 && calls[0].ep === "models/catalog" && calls[0].args && Object.keys(calls[0].args).length === 0, JSON.stringify(calls));
    check("返回 current(=default) 与 groups", r.current && r.current.model === "m" && r.groups.length === 1);
}

// ---- 2. 模型目录：404 回退旧端点 ----
{
    const { api, calls } = mkApi(async (ep) => {
        if (ep === "models/catalog") throw new Error("DSH RPC models/catalog HTTP 404 (https://example.test:3080/api/models/catalog)");
        if (ep === "session/modelCatalog") return { default: { provider: "p2", model: "m2" }, groups: [] };
        throw new Error("unexpected " + ep);
    });
    const r = await api.call("session.models", {});
    check("models/catalog 404 → 回退 session/modelCatalog", calls.map((c) => c.ep).join(",") === "models/catalog,session/modelCatalog" && r.current.model === "m2", calls.map((c) => c.ep).join(","));
}

// ---- 3. 权限目录：permissionPresets/catalog ----
{
    const { api, calls } = mkApi(async (ep) => {
        if (ep === "permissionPresets/catalog") {
            return {
                options: [{ value: "read-only", name: "read-only" }, { value: "workspace-write", name: "workspace-write" }, { value: "danger-full-access", name: "danger-full-access" }, { value: "auto", name: "auto" }],
                defaultPreset: "danger-full-access",
            };
        }
        throw new Error("unexpected " + ep);
    });
    const r = await api.getPermissionPreset();
    check("getPermissionPreset 走 permissionPresets/catalog", calls[0] && calls[0].ep === "permissionPresets/catalog");
    check("presets 映射为 {id,label} 且含 auto", r.presets.length === 4 && r.presets[0].id === "read-only" && r.presets[3].id === "auto", JSON.stringify(r.presets));
}

// ---- 4. 权限切换：permissionPresets/set {request:{sessionId,preset}} ----
{
    const { api, calls } = mkApi(async (ep, args) => {
        if (ep === "permissionPresets/set") return { currentValue: args.request.preset };
        throw new Error("unexpected " + ep);
    });
    const r = await api.setSessionPermission("sess-1", "read-only");
    check("setSessionPermission 调 permissionPresets/set", calls.length === 1 && calls[0].ep === "permissionPresets/set", JSON.stringify(calls));
    check("参数形状 {request:{sessionId,preset}}", JSON.stringify(calls[0].args) === JSON.stringify({ request: { sessionId: "sess-1", preset: "read-only" } }), JSON.stringify(calls[0].args));
    check("返回当前选择 {currentValue:'read-only'}", r && r.currentValue === "read-only");
}

// ---- 5. 权限切换：404 回退 /permission 命令 ----
{
    const { api, calls } = mkApi(async (ep, args) => {
        if (ep === "permissionPresets/set") throw new Error("DSH RPC permissionPresets/set HTTP 404");
        if (ep === "commands/execute") return { commandId: "c1", result: { kind: "success", text: "ok" } };
        throw new Error("unexpected " + ep);
    });
    const r = await api.setSessionPermission("sess-2", "workspace-write");
    const cmdCall = calls.find((c) => c.ep === "commands/execute");
    check("permissionPresets/set 404 → 回退 commands/execute", !!cmdCall && cmdCall.args.agentId === "sess-2" && cmdCall.args.line === "/permission workspace-write" && Array.isArray(cmdCall.args.submittedAttachments), JSON.stringify(calls));
    check("回退命令回执透传", r && r.result && r.result.kind === "success");
}

// ---- 6. filterModelEntries 检索过滤 ----
{
    const entries = [
        { label: "easy-cliproxyapi/DeepSeek-V4-Flash", provider: "easy-cliproxyapi", model: "workbuddycn-deepseek-v4-flash" },
        { label: "opencode-go/Qwen3.8 Flash", provider: "opencode-go", model: "qwen3.8-flash" },
        { label: "deepseek-official/DeepSeek-V4.1-Flash", provider: "deepseek-official", model: "deepseek-flash" },
    ];
    check("空查询返回全部（副本）", T.filterModelEntries(entries, "").length === 3 && T.filterModelEntries(entries, "") !== entries);
    check("按模型名大小写不敏感匹配", T.filterModelEntries(entries, "flash").length === 3);
    check("按 provider 过滤", T.filterModelEntries(entries, "OPENCODE").length === 1 && T.filterModelEntries(entries, "OPENCODE")[0].provider === "opencode-go");
    check("按规范 model id 过滤", T.filterModelEntries(entries, "qwen3.8").length === 1);
    check("无匹配返回空数组", T.filterModelEntries(entries, "no-such-model").length === 0);
}

// ---- 7. session/attachment：DSH 0.3.0 需要完整 attachment 引用 ----
{
    const { api, calls } = mkApi(async (ep, args) => {
        if (ep === "session/attachment") return { attachment: args.request.attachment, data: "iVBORw0KGgo=" };
        throw new Error("unexpected " + ep);
    });
    const ref = { attachmentId: "sha256:abc", mediaType: "image/png", bytes: 10, width: 2, height: 2, name: "a.png" };
    const r = await api.getAttachment("sess-img", ref);
    check("getAttachment 调 session/attachment 且带完整 attachment 引用",
        calls.length === 1 && calls[0].ep === "session/attachment" &&
        calls[0].args.request.sessionId === "sess-img" &&
        calls[0].args.request.attachment && calls[0].args.request.attachment.attachmentId === "sha256:abc" &&
        calls[0].args.request.attachment.width === 2,
        JSON.stringify(calls));
    check("getAttachment 返回 data（base64）", r && r.data === "iVBORw0KGgo=");
}

// ---- 8. 图片内容块解析保留完整 attachment 引用 ----
{
    const payload = T.foldExtractUserPayload({
        source: { kind: "user" },
        content: [
            { type: "text", text: "看这张图" },
            { type: "image", attachment: { attachmentId: "sha256:def", mediaType: "image/png", bytes: 20, width: 4, height: 3, name: "shot.png" } },
        ],
    });
    check("foldExtractUserPayload 保留图片 attachment 全字段",
        payload.images.length === 1 && payload.images[0].attachment && payload.images[0].attachment.attachmentId === "sha256:def" &&
        payload.images[0].attachment.mediaType === "image/png" && payload.images[0].attachment.width === 4,
        JSON.stringify(payload.images));
    check("文本与图片并存解析", payload.text === "看这张图");
}

// ---- 9. 鲸鱼图标与长对话节流接线 ----
{
    check("鲸鱼图标注册（addIcon dsh-whale + DSH_WHALE_SVG）",
        /addIcon\("dsh-whale", DSH_WHALE_SVG\)/.test(mainSrc) && /const DSH_WHALE_SVG = '<svg/.test(mainSrc));
    check("面板 getIcon 与 ribbon 均为 dsh-whale（无 bot 回退）",
        /getIcon\(\)\s*\{\s*return "dsh-whale";/.test(mainSrc) && /addRibbonIcon\("dsh-whale"/.test(mainSrc) && !/getIcon\(\)\s*\{\s*return "bot"/.test(mainSrc));
    check("流式渲染节流 + 相同签名跳过重渲染",
        /const delay = this\._turnDone \? 16 : 150;/.test(mainSrc) && /this\._lastRenderSig === sig/.test(mainSrc));
}

// ---- 10. DSH Web 双链增强 profile 插件（v0.7.19）----
{
    const patch0 = "[]\n";
    const p1 = T.patchCordisWikilink(patch0, true);
    check("patchCordisWikilink 启用：插入 insert 条目",
        p1.includes("- id: dsh-obsidian-wikilink") && p1.includes("name: dsh-obsidian-wikilink"), JSON.stringify(p1));
    const p2 = T.patchCordisWikilink(p1, true);
    check("重复启用幂等（只出现一次）", (p2.match(/dsh-obsidian-wikilink/g) || []).length === 2, JSON.stringify(p2));
    const p3 = T.patchCordisWikilink(p2, false);
    check("停用：移除条目且保留原内容", !p3.includes("dsh-obsidian-wikilink") && p3.includes("[]"), JSON.stringify(p3));
    const crlfPatch = T.patchCordisWikilink("- id: other\r\n", true);
    check("保留 CRLF 换行风格", crlfPatch.includes("\r\n") && !/[^\r]\n/.test(crlfPatch));
}

// ---- 11. install/uninstall 真文件系统夹具 ----
{
    const fsMod = await import("node:fs");
    const osMod = await import("node:os");
    const pathMod = await import("node:path");
    const tmp = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), "dsh-owl-regress-"));
    try {
        const profileDir = pathMod.join(tmp, "profile");
        const vaultRoot = pathMod.join(tmp, "vault");
        fsMod.mkdirSync(profileDir, { recursive: true });
        fsMod.mkdirSync(pathMod.join(vaultRoot, "sub"), { recursive: true });
        fsMod.writeFileSync(pathMod.join(vaultRoot, "a.md"), "# a", "utf8");
        fsMod.writeFileSync(pathMod.join(vaultRoot, "sub", "b.md"), "# b", "utf8");
        fsMod.writeFileSync(pathMod.join(profileDir, "cordis.patch.yml"), "- id: other\n", "utf8");
        fsMod.writeFileSync(pathMod.join(profileDir, "package.json"), JSON.stringify({ name: "dsh-profile-web", private: true, dependencies: { "dsh-ops": "0.5.8" } }, null, 2) + "\n", "utf8");
        const r = T.installDshWikilinkPlugin(profileDir, vaultRoot, "PaperBell");
        const pluginDir = pathMod.join(profileDir, "dsh-obsidian-wikilink");
        const linkPath = pathMod.join(profileDir, "node_modules", "dsh-obsidian-wikilink");
        check("安装写入 package.json / index.mjs / config.json",
            r.ok && fsMod.existsSync(pathMod.join(pluginDir, "package.json")) &&
            fsMod.existsSync(pathMod.join(pluginDir, "index.mjs")) &&
            fsMod.existsSync(pathMod.join(pluginDir, "config.json")), JSON.stringify(r));
        check("node_modules 可解析（链接或复制）", fsMod.existsSync(pathMod.join(linkPath, "index.mjs")));
        check("cordis.patch.yml 含 insert 条目",
            fsMod.readFileSync(pathMod.join(profileDir, "cordis.patch.yml"), "utf8").includes("dsh-obsidian-wikilink"));
        const pkgAfter = JSON.parse(fsMod.readFileSync(pathMod.join(profileDir, "package.json"), "utf8"));
        check("profile package.json 声明 link 依赖且保留原有依赖",
            pkgAfter.dependencies["dsh-obsidian-wikilink"] === "link:./dsh-obsidian-wikilink" && pkgAfter.dependencies["dsh-ops"] === "0.5.8", JSON.stringify(pkgAfter.dependencies));
        // 用假 ctx 调生成的 apply，检查 tapIndex 注入内容
        const mod = await import("file:///" + pathMod.join(pluginDir, "index.mjs").replace(/\\/g, "/"));
        let tap = null;
        mod.apply({ inject(_deps, cb) { cb({ effect(fn) { fn(); }, webServer: { tapIndex(fn) { tap = fn; } } }); } });
        const html = tap ? tap("<head></head>") : "";
        check("apply 注册 tapIndex 并注入脚本标记", html.includes('data-dsh-obsidian-wikilink="1"'), html.slice(0, 120));
        check("注入内容含 vault 与笔记列表（a.md / sub/b.md）",
            html.includes("PaperBell") && html.includes("a.md") && html.includes("sub/b.md"), html.slice(0, 400));
        const r2 = T.uninstallDshWikilinkPlugin(profileDir);
        check("卸载移除插件目录/链接/patch 条目",
            r2.ok && !fsMod.existsSync(pluginDir) && !fsMod.existsSync(linkPath) &&
            !fsMod.readFileSync(pathMod.join(profileDir, "cordis.patch.yml"), "utf8").includes("dsh-obsidian-wikilink"));
        const pkgUn = JSON.parse(fsMod.readFileSync(pathMod.join(profileDir, "package.json"), "utf8"));
        check("卸载同时移除 profile package.json 的 wikilink 依赖",
            !Object.prototype.hasOwnProperty.call(pkgUn.dependencies, "dsh-obsidian-wikilink") && pkgUn.dependencies["dsh-ops"] === "0.5.8", JSON.stringify(pkgUn.dependencies));
    } finally {
        fsMod.rmSync(tmp, { recursive: true, force: true });
    }
}

// ---- 12. 客户端脚本要点（别名/无别名、断链黄色、obsidian:// 打开）----
{
    const boot = T.dshWikilinkClientBoot.toString();
    check("客户端正则同时覆盖别名与无别名", boot.includes("WIKILINK_RE = /") && boot.includes("(?:\\|("), "");
    check("断链黄色 #d9b156 + is-unresolved", boot.includes("#d9b156") && boot.includes("is-unresolved"));
    check("点击走 obsidian://open 与 obsidian://new", boot.includes("obsidian://open?vault=") && boot.includes("obsidian://new?vault="));
    check("面板断链样式同样用黄色", /a\.internal-link\.is-unresolved\s*\{[^}]*#d9b156/.test(await (await import("node:fs")).promises.readFile(new URL("../styles.css", import.meta.url), "utf8")));
}

// ---- 13. 会话目录标题 + 上下文窗口占比（v0.7.21）----
{
    check("outlineTitleOf 优先 Markdown 标题", T.outlineTitleOf("# 一级标题\n正文") === "一级标题" && T.outlineTitleOf("### 小节 ###") === "小节");
    check("outlineTitleOf 无标题取首行前 40 字", T.outlineTitleOf("\n  第一行正文很长很长\n第二行") === "第一行正文很长很长");
    check("outlineTitleOf 空文本返回空串", T.outlineTitleOf("   \n") === "");
    check("contextOccupancyLine 用 projectedTokens/contextWindow 算百分比", T.contextOccupancyLine({ projectedTokens: 669128, pressureTokens: 667894, contextWindow: 1000000 }) === "67%", T.contextOccupancyLine({ projectedTokens: 669128, pressureTokens: 667894, contextWindow: 1000000 }));
    check("contextOccupancyLine 缺 projectedTokens 回退 pressureTokens", T.contextOccupancyLine({ pressureTokens: 250, contextWindow: 1000 }) === "25%");
    check("contextOccupancyLine 缺字段/空返回空，且上限 100%", T.contextOccupancyLine(null) === "" && T.contextOccupancyLine({ projectedTokens: 100 }) === "" && T.contextOccupancyLine({ projectedTokens: 5000, contextWindow: 1000 }) === "100%");
    check("会话目录接线：按钮 + sheet + scrollIntoView + data-turn-no",
        /this\.tocBtn\.addEventListener\("click", \(\) => this\.openTocSheet\(\)\)/.test(mainSrc) &&
        /_renderTocBody\(body\)/.test(mainSrc) && /scrollIntoView\(\{ behavior: "smooth", block: "start" \}\)/.test(mainSrc) &&
        /bubble\.dataset\.turnNo/.test(mainSrc));
    check("contextPressure 投影接线（实时 + 历史快照 + 底栏）", /p\.key === "contextPressure"/.test(mainSrc) && /contextOccupancyLine\(this\._contextPressure\)/.test(mainSrc) && /values\.contextPressure/.test(mainSrc));
    check("sessionStatsLine 对齐 DSH composer-meta 格式", T.sessionStatsLine({ turns: 11, steps: 323, decodeTokens: 254063, decodeMs: 1343105 }) === "11 轮 · 323 步 · 189 tok/s", T.sessionStatsLine({ turns: 11, steps: 323, decodeTokens: 254063, decodeMs: 1343105 }));
    check("sessionStats 接线（实时 + 历史快照 + 底栏）", /p\.key === "sessionStats"/.test(mainSrc) && /sessionStatsLine\(this\._sessionStats\)/.test(mainSrc) && /values\.sessionStats/.test(mainSrc));
}

// ---- 14. 历史贴底 + 弹窗 Tab 接线（v0.7.22）----
{
    check("loadHistory 等待异步渲染后贴底（settleScrollToBottom）",
        /await Promise\.all\(recent\.map\(\(it\) => this\._renderHistoryItem\(it, false\)\)\)/.test(mainSrc) &&
        /settleScrollToBottom\(\)/.test(mainSrc) &&
        /async renderStaticTurn\(/.test(mainSrc) && /await this\.renderFoldSegments\(content, turn\)/.test(mainSrc));
    check("弹窗仅 Tab 选中：window capture + 吞 Enter 不发送",
        /window\.addEventListener\("keydown", wrapped, true\)/.test(mainSrc) &&
        /e\.stopImmediatePropagation\(\)/.test(mainSrc) &&
        /if \(e\.key === "Tab"\) \{/.test(mainSrc) &&
        !/e\.key === "Enter" \|\| e\.key === "Tab"/.test(mainSrc) &&
        /仅 Tab 选中；Enter 在弹窗可见时吞掉/.test(mainSrc));
}

// ---- 15. v0.7.24：模型显示名 / 头部收拢 / 滚动重置 / IME 守卫 ----
{
    check("modelDisplayName 与 DSH Web 一致保留原始模型名（不剥渠道前缀）",
        T.modelDisplayName("easy-cliproxyapi", "workbuddycn-deepseek-v4.1-flash", "workbuddycn-deepseek-v4.1-flash") === "workbuddycn-deepseek-v4.1-flash" &&
        T.modelDisplayName("deepseek-official", "deepseek-flash", "DeepSeek-V4.1-Flash") === "DeepSeek-V4.1-Flash" &&
        T.modelDisplayName("opencode-go", "qwen3.8-flash", "Qwen3.8 Flash") === "Qwen3.8 Flash" &&
        T.modelDisplayName("easy-cliproxyapi", "traecn-kimi-k3.1-pro", "traecn-kimi-k3.1-pro") === "traecn-kimi-k3.1-pro");
    check("头部布局：子代理/后台任务/工作区在外，服务器设置/时间线/导出/轨迹进 ⋯ 菜单，浏览器打开在底栏",
        /this\.moreBtn = headerTop\.createEl/.test(mainSrc) && /openHeaderMoreMenu\(e\)/.test(mainSrc) &&
        !/this\.subsBtn\.style\.display = "none"/.test(mainSrc) && !/this\.jobsBtn\.style\.display = "none"/.test(mainSrc) &&
        !/this\.wsBtn\.style\.display = "none"/.test(mainSrc) &&
        /this\.srvBtn\.style\.display = "none"/.test(mainSrc) &&
        /add\("服务器设置", "settings", \(\) => this\.openSettingsSheet\(\)\)/.test(mainSrc) &&
        /add\("时间线", "clock", \(\) => this\.openTimelineSheet\(\)\)/.test(mainSrc) &&
        /add\("导出会话为 Markdown", "download", \(\) => this\.exportSessionMarkdown\(\)\)/.test(mainSrc) &&
        /add\("事件轨迹", "compass", \(\) => this\.openTrajSheet\(\)\)/.test(mainSrc) &&
        /add\("在浏览器打开 DSH", "external-link", \(\) => this\.plugin\.openDshInBrowser\(\)\)/.test(mainSrc) &&
        !/composerMetaOpenBtn/.test(mainSrc));
    check("切换会话重置 _autoScroll + 历史加载守卫 loadOlder",
        /this\._autoScroll = true;[\s\S]{0,120}this\._oldestSeq = null;/.test(mainSrc) && /this\._settling = true;/.test(mainSrc) && /this\._loadingOlder \|\| this\._loadingHistory \|\| this\._settling/.test(mainSrc) &&
        /if \(!beforeSeq\) \{ this\._autoScroll = true; this\._loadingHistory = true; \}/.test(mainSrc) &&
        /this\._loadingOlder \|\| this\._loadingHistory/.test(mainSrc) &&
        /this\._autoScroll = true;[\s\S]{0,240}await this\.loadHistory\(this\.sessionId\);/.test(mainSrc));
    check("IME 组合态守卫（isComposing）", /if \(e\.isComposing \|\| e\.keyCode === 229\) return;/.test(mainSrc));
    check("设置说明不再提及 dsh-harness", !/dsh-obsidian-wikilink：DSH Web 页面里的[^"]*dsh-harness/.test(mainSrc));
}

// ---- 16. v0.7.26：折叠懒渲染 / 流式块冻结 / 回到底部按钮 ----
{
    const ps = T.splitMarkdownParagraphs("第一段\n\n第二段\n\n```py\na = 1\n\nprint(a)\n```\n\n第三段");
    check("splitMarkdownParagraphs 按空行切段且围栏内不切",
        ps.length === 4 && ps[0] === "第一段" && ps[1] === "第二段" && ps[2].includes("```py") && ps[2].includes("print(a)") && ps[3] === "第三段",
        JSON.stringify(ps));
    const ol = T.splitMarkdownParagraphs("1. a\n\n2. b\n\n正文");
    check("有序列表空行不拆块", ol.length === 2 && ol[0].includes("1. a") && ol[0].includes("2. b") && ol[1] === "正文", JSON.stringify(ol));
    const tb = T.splitMarkdownParagraphs("| a | b |\n|---|---|\n| 1 | 2 |\n\n后文");
    check("表格与后文分开但表格自身完整", tb.length === 2 && tb[0].startsWith("| a | b |") && tb[0].includes("| 1 | 2 |"), JSON.stringify(tb));
    const lb = T.splitAssistantLiveBlocks("前文\n\n```dsh-ui\n{\"items\":[]}\n```\n\n后文");
    check("splitAssistantLiveBlocks 把 dsh-ui 围栏单独成块", lb.length === 3 && lb[0].kind === "text" && lb[1].kind === "fence" && lb[2].kind === "text", JSON.stringify(lb.map(b=>b.kind)));
    check("思考折叠懒渲染接线（toggle 才 MarkdownRenderer，不再预先 render）",
        /createLazyThinking\(parent, cleanText, done\)/.test(mainSrc) &&
        /det\.addEventListener\("toggle", \(\) => \{ if \(det\.open\) void render\(\); \}\)/.test(mainSrc) &&
        /if \(cleanThinking\.trim\(\)\) this\.createLazyThinking\(contentEl, cleanThinking, done\);/.test(mainSrc) &&
        /this\.createLazyThinking\(contentEl, clean, true\);/.test(mainSrc));
    check("工具活动参数/结果懒构建（fill on first open）",
        /let built = false;/.test(mainSrc) && /if \(open\) fill\(\);/.test(mainSrc));
    check("流式块冻结接线（_dshLive blocks + 串行队列 + 复用已渲染块）",
        /renderLiveAssistant\(contentEl, md, thinking, done\)/.test(mainSrc) &&
        /contentEl\._dshLive = ui/.test(mainSrc) &&
        /_liveRenderQueue = \(this\._liveRenderQueue \|\| Promise\.resolve\(\)\)/.test(mainSrc) &&
        /while \(i < ui\.blocks\.length && i < want\.length && ui\.blocks\[i\]\.key === keyOf\(want\[i\]\)\) i\+\+;/.test(mainSrc) &&
        !/await this\.renderThinkingAndText\(this\.assistantContent/.test(mainSrc));
    check("回到底部按钮接线（scrollBtn + updateScrollBottomBtn + 62 阈值）",
        /this\.scrollBtn = root\.createEl\("button", \{ cls: "dsh-scroll-bottom-btn"/.test(mainSrc) &&
        /updateScrollBottomBtn\(\) \{/.test(mainSrc) &&
        /const atBottom = distFromBottom < 60;/.test(mainSrc) &&
        /this\._autoScroll = false; this\.updateScrollBottomBtn\(\);/.test(mainSrc));
}

// ---- 17. v0.7.27：归档 stopActivity / 时间线 / 导出 Markdown / 图标 ----
{
    check("archiveSession 带 stopActivity:true（运行中会话可归档）",
        /return await this\.call\("workspace\.archiveSession", \{ \.\.\.base, stopActivity: true \}\)/.test(mainSrc) &&
        /payload && typeof payload\.stopActivity === "boolean" \? \{ stopActivity: payload\.stopActivity \} : \{\}/.test(mainSrc));
    check("会话行图标改用 lucide setIcon（git-fork/archive/pencil）",
        /setIcon\(forkBtn, "git-fork"\)/.test(mainSrc) && /setIcon\(arc, "archive"\)/.test(mainSrc) && /setIcon\(ren, "pencil"\)/.test(mainSrc));
    check("时间线：投影捕获 + sheet 渲染任务树/报告",
        /p\.key === "timeline"/.test(mainSrc) && /values\.timeline/.test(mainSrc) &&
        /openTimelineSheet\(\)/.test(mainSrc) && /_renderTimelineBody\(body\)/.test(mainSrc) &&
        /dsh-tl-report-head/.test(mainSrc) && /sum\.progress/.test(mainSrc) && /dsh-tl-card/.test(mainSrc));
    check("导出 Markdown：API + 保存到 vault DSH导出/",
        /async getSessionMarkdown\(sessionId\)/.test(mainSrc) && /\/api\/session\.markdown\?sessionId=/.test(mainSrc) &&
        /async exportSessionMarkdown\(\)/.test(mainSrc) && /exportFolder/.test(mainSrc) && /vault\.create\(path, md\)/.test(mainSrc));
    check("浏览器打开修复：view 调 plugin.openDshInBrowser，window.open 优先+electron/系统命令兜底",
        /this\.plugin\.openDshInBrowser\(\)/.test(mainSrc) && /const w = window\.open\(url, "_blank"\);/.test(mainSrc) &&
        /electron\.shell\.openExternal\(url\)/.test(mainSrc) && /execFile\("cmd", \["\/c", "start", "", url\]\)/.test(mainSrc));
    check("DSH 0.3.0 session/list 标题从 projections.values.title 抬起",
        /const title = \(typeof i\.title === "string" && i\.title\) \? i\.title : \(typeof vals\.title === "string" \? vals\.title : ""\)/.test(mainSrc));
    check("文件附件走 fileUploads/upload + prompt 只发 {type:file,receiptId}",
        /async uploadFile\(sessionId, base64, name\)/.test(mainSrc) && /this\.v012Request\("fileUploads\/upload"/.test(mainSrc) &&
        /parts\.push\(\{ type: "file", receiptId \}\)/.test(mainSrc) && /this\.api\.uploadFile\(this\.sessionId/.test(mainSrc) &&
        !/parts\.push\(\{ type: "file", path: abs, rel: f\.path \}\);(?![\s\S]{0,80}else)/.test(mainSrc));
    check("userQuestions 投影 continued 提问 + userQuestions/answer",
        /p\.key === "userQuestions"/.test(mainSrc) && /state === "continued"/.test(mainSrc) &&
        /async answerContinuedQuestion\(callId, answer\)/.test(mainSrc) && /v012Request\("userQuestions\/answer", \{ agentId: sessionId, callId, answer \}\)/.test(mainSrc));
    check("会话列表行内改名 + 头部改名按钮/旧改名栏移除",
        /startInlineRename\(row, title, id\)/.test(mainSrc) && /dsh-session-rename-input/.test(mainSrc) &&
        /async renameSession\(sid, v\)/.test(mainSrc) && !/this\.renameIcon = headerTop\.createEl/.test(mainSrc) && !/openRenameBar\(/.test(mainSrc));
}

// ---- 18. v0.7.28：ribbon 打开在右侧栏新建分栏 ----
{
    check("activateView 在右侧栏最上方 tab 组打开（createLeafInParent 追加 tab / split before 兜底）",
        /closest\("\.mod-right-split"\)/.test(mainSrc) &&
        /ws\.createLeafInParent\(parent, \(parent\.children \|\| \[\]\)\.length\)/.test(mainSrc) &&
        /top\.split\("vertical", true\)/.test(mainSrc) &&
        !/let leaf = workspace\.getLeavesOfType\(VIEW_TYPE\)\[0\];/.test(mainSrc));
}

// ---- 19. v0.7.29：preset 下移 / 归档过滤 / token 种子 ----
{
    check("presetSlot 在新会话时显示于头部（非空白隐藏），引用按钮移到控制条",
        /this\.presetSlot = headerTop\.createSpan\("dsh-preset-slot"\)/.test(mainSrc) &&
        !/this\.controlsBar\.createSpan\("dsh-preset-slot"\)/.test(mainSrc) &&
        /if \(list\.length === 0 \|\| !s \|\| !s\.blank\) \{/.test(mainSrc) &&
        /this\.controlsBar\.createEl\("button", \{\s*cls: "dsh-chip-btn dsh-native-refbtn"/.test(mainSrc) &&
        /this\.presetSlot\.style\.display = "none";/.test(mainSrc));
    check("workspacesOnce / workspace.list 保留 archivedSessionIds（归档会话不进列表）",
        /archivedSessionIds: \(value\.value && value\.value\.archivedSessionIds\) \|\| \[\]/.test(mainSrc) &&
        /return \{ items: res\.items \|\| \[\], archivedSessionIds: res\.archivedSessionIds \|\| \[\] \}/.test(mainSrc) &&
        /openSessionsSheet\(\)[\s\S]{0,260}this\.refreshSessions\(\)/.test(mainSrc));
    check("历史快照种 tokenUsage + 底栏无浏览器按钮（恢复图三格式）",
        /this\.diagTokens = tokenLineOf\(tkReal\)/.test(mainSrc) && !/composerMetaOpenBtn/.test(mainSrc) &&
        /add\("在浏览器打开 DSH", "external-link", \(\) => this\.plugin\.openDshInBrowser\(\)\)/.test(mainSrc));
}

// ---- 20. v0.7.30：导出 Markdown 目录偏好 ----
{
    check("导出目录偏好：DEFAULT_SETTINGS.exportFolder + 设置项 + 路径清洗与逐级建目录",
        /exportFolder: "DSH导出"/.test(mainSrc) &&
        /setName\("导出 Markdown 保存位置"\)/.test(mainSrc) &&
        /settings\.exportFolder = v\.trim\(\)/.test(mainSrc) &&
        /filter\(\(x\) => x && x !== "\." && x !== "\.\."\)\.join\("\/"\) \|\| "DSH导出"/.test(mainSrc) &&
        /for \(const part of folder\.split\("\/"\)\) \{/.test(mainSrc));
}

// ---- 21. v0.7.31：标题宽度 + 控制条单行 ----
{
    const stylesSrc = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    check("头部去掉 spacer（标题吃满）+ 控制条 nowrap",
        !/headerSpacer/.test(mainSrc) &&
        /\.dsh-native-controls \{[\s\S]{0,120}flex-wrap: nowrap;/.test(stylesSrc) &&
        /\.dsh-native-header-top \.dsh-title-btn \{ flex: 1 1 auto; min-width: 0; max-width: none; \}/.test(stylesSrc));
}

// ---- 22. v0.7.34：新建会话即时反馈 / preset 仅新会话 / 引用下放 / 输入框加高 ----
{
    const st = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    check("newSession 即时反馈：忙碌按钮 + Notice + 复用 blank 会话",
        /btn\.textContent = "…"/.test(mainSrc) && /new Notice\("正在新建会话…", 0\)/.test(mainSrc) &&
        /const blank = \(this\.sessions \|\| \[\]\)\.find\(\(x\) => x\.blank/.test(mainSrc) &&
        /cur\.blank\) \{ new Notice\("当前已是新会话"\)/.test(mainSrc));
    check("首条消息后 blank=false 隐藏 preset；输入框 min-height 46px；引用按钮 margin-left:auto",
        /if \(cs\) cs\.blank = false; this\.renderPresetPicker\(\)/.test(mainSrc) &&
        /\.dsh-native-input \{ min-height: 46px;/.test(st) &&
        /\.dsh-native-controls \.dsh-native-refbtn \{[\s\S]{0,120}margin-left: auto;/.test(st));
}

// ---- 23. v0.7.35：头部 title/preset 纯文字风格统一 + 模型名与 DSH Web 一致 ----
{
    const st = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    check("titleBtn/presetSelect 内联 important 去按钮框；CSS 高优先级规则存在",
        /tb\.style\.setProperty\("border", "none", "important"\)/.test(mainSrc) &&
        /sel\.style\.setProperty\("background", "transparent", "important"\)/.test(mainSrc) &&
        /\.dsh-native-container \.dsh-native-header \.dsh-native-header-top button\.dsh-title-btn/.test(st));
    check("模型目录条目直接用 name（与 DSH Web 一致，不折叠渠道前缀）",
        /modelDisplayName\(provider, model, m\.name \|\| model\)/.test(mainSrc) &&
        /function modelDisplayName\(provider, model, name\) \{\s*return String\(name \|\| model \|\| ""\)\.trim\(\);/.test(mainSrc));
}

// ---- 24. v0.7.36：custom HTTPS 离线时手动「启动 DSH」按钮 ----
{
    check("ServiceManager.probe 支持 probeHost；自定义离线显示手动启动按钮（不自动拉起）",
        /tcpProbe\(this\.opts\.port, 3000, this\.opts\.probeHost \|\| "127\.0\.0\.1"\)/.test(mainSrc) &&
        /async startCustomDsh\(\)/.test(mainSrc) &&
        /probeHost: host,\s*instanceKind: "custom"/.test(mainSrc) &&
        /startBtn\.textContent = "启动 DSH"/.test(mainSrc) &&
        /if \(kind === "custom" && !\(off && off\.alive\)\)/.test(mainSrc));
    const sc = (await import("node:fs")).readFileSync(new URL("../main.js", import.meta.url), "utf8");
    const ensureIdx = sc.indexOf("async ensureServiceOnline()");
    const customIdx = sc.indexOf('if (picked.kind === "custom")', ensureIdx);
    check("custom 分支保持不自动启动（仅提示），手动 startCustomDsh 单独走启动命令",
        customIdx > 0 && /自定义服务器不归插件管/.test(sc.slice(customIdx, customIdx + 300)));
}

// ---- 25. v0.7.37：⋯ 菜单重启按钮 + 本机 custom 服务器可重启 ----
{
    check("⋯ 菜单加入「重启 DSH 服务」；本机自定义服务器重启（killPort + startCustomDsh）；远程只重连",
        /add\("重启 DSH 服务", "refresh-cw", \(\) => this\.plugin\.restartService\(\)\)/.test(mainSrc) &&
        /function isLocalServerHost\(host\)/.test(mainSrc) &&
        /if \(!isLocalServerHost\(host\)\)/.test(mainSrc) &&
        /await killPort\(port\);[\s\S]{0,360}const r = await this\.startCustomDsh\(\)/.test(mainSrc));
    check("设置页说明补充：CA 只需 rootCA、cert/key 由 profile 提供、启动命令供手动启动/重启使用",
        /只需 CA 根证书，不需要填服务端 cert\.pem\/key\.pem/.test(mainSrc) &&
        /自定义服务器的「启动 DSH」按钮与「重启 DSH 服务」也使用此命令/.test(mainSrc));
}

// ---- 26. v0.7.38：启动命令 {port} 替换修复 ----
{
    check("ServiceManager.start 将 {port} 替换为实际端口后再 tokenize/spawn",
        /String\(resolved\.command \|\| ""\)\.replace\(\/\\\{port\\\}\/g, String\(this\.opts\.port\)\)/.test(mainSrc) &&
        /tokenizeCommand\(cmdLine\)/.test(mainSrc));
}

// ---- 27. v0.7.39：--no-open + 启动期 service-unavailable 重试 ----
{
    check("dsh web 自动命令含 --no-open；ServiceManager.start 对旧命令也补 --no-open",
        /startupCommand: "dsh web --no-open --port \{port\}"/.test(mainSrc) &&
        /node \$\{quoted\} web --no-open --port \{port\}/.test(mainSrc) &&
        /if \(wi >= 0 && !args\.includes\("--no-open"\)/.test(mainSrc) &&
        /args\.splice\(wi \+ 1, 0, "--no-open"\)/.test(mainSrc));
    check("gateway/service-unavailable 启动期重试（最多 40 次 × 500ms）",
        /unavailableTries < 40/.test(mainSrc) &&
        /return this\.v012Request\(endpoint, args, isRetry, unavailableTries \+ 1\);/.test(mainSrc));
    check("启动期鉴权就绪门禁：连接期 waitForAuthReady 轮询，请求期 401 只重铸一次快速失败",
        /async waitForAuthReady\(/.test(mainSrc) &&
        /const authReady = await this\.waitForAuthReady\(base\)/.test(mainSrc) &&
        /detected, authReady: false/.test(mainSrc) &&
        /if \(this\.auth && !isRetry\)/.test(mainSrc) &&
        /return this\.v012Request\(endpoint, args, true, unavailableTries\)/.test(mainSrc) &&
        !/authTries/.test(mainSrc));
}

// ---- 28. v0.7.40：手动停止 DSH 服务 ----
{
    check("stopService 仅停止本机（custom 远程/desktop 拒绝）；⋯ 菜单与设置页有停止按钮",
        /async stopService\(\)/.test(mainSrc) &&
        /远程自定义服务器.*插件不会关闭它/.test(mainSrc) &&
        /桌面版 App 不由插件关闭/.test(mainSrc) &&
        /add\("停止 DSH 服务", "square", \(\) => this\.plugin\.stopService\(\)\)/.test(mainSrc) &&
        /setName\("停止 DSH 服务"\)/.test(mainSrc) &&
        /await killPort\(port\);[\s\S]{0,200}已停止 DSH 服务/.test(mainSrc));
}

// ---- 29. v0.7.43：空 effort 隐藏 / 底栏文案 / 滚动按钮重定位 / 发送键图标 ----
{
    const st = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const chipRule = /\.dsh-native-container \.dsh-native-controls \.dsh-chip-btn \{[\s\S]*?\n\}/.exec(st);
    check("hidden effortSelect 不被通用 chip CSS 强行显示（通用规则无 display:inline-flex !important，且有隐藏兜底）",
        !!chipRule && !/display:\s*inline-flex\s*!important/.test(chipRule[0]) &&
        /\.dsh-chip-btn\[style\*="display: none"\][\s\S]{0,240}display:\s*none/.test(st));
    check("滚动按钮随消息区/输入区尺寸变化重定位，并有 ResizeObserver 清理",
        /new ResizeObserver\(\(\) => this\.updateScrollBottomBtn\(\)\)/.test(mainSrc) &&
        /this\._scrollBtnRO\.observe\(this\.messagesEl\)/.test(mainSrc) &&
        /this\._scrollBtnRO\.disconnect\(\)/.test(mainSrc));
    check("发送键使用 Lucide 图标（arrow-up / square）且保留字形降级；meta 行改为分项图标 DOM",
        /setIcon\(this\._sendIcon, name\)/.test(mainSrc) &&
        /this\._setSendIcon\("arrow-up", "↑"\)/.test(mainSrc) &&
        /this\._setSendIcon\("square", "■"\)/.test(mainSrc) &&
        /return `\$\{Math\.min\(100/.test(mainSrc) &&
        /items\.push\(\{ icon: "whole-word", text: tp\.output, title:/.test(mainSrc) &&
        /items\.push\(\{ icon: "gauge"/.test(mainSrc) &&
        /items\.push\(\{ icon: "target"/.test(mainSrc) &&
        /items\.push\(\{ icon: "database"/.test(mainSrc) &&
        /items\.push\(\{ icon: "book-open-text"/.test(mainSrc) && !/◎/.test(mainSrc));
}

// ---- 30. v0.7.45：代码块复制按钮定位 + 分叉线 Lucide 图标统一 ----
{
    const st = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const preRule = /\.dsh-native-messages pre \{[\s\S]*?\n\}/.exec(st);
    check("消息内 pre 建立定位上下文，Obsidian copy-code-button 绝对定位到右上角且 hover 才显示",
        /\.dsh-native-messages pre \{[\s\S]{0,200}position:\s*relative/.test(st) &&
        !!preRule && /white-space:\s*pre/.test(preRule[0]) && !/pre-wrap/.test(preRule[0]) &&
        /\.dsh-native-messages pre > button\.copy-code-button \{[\s\S]{0,260}position:\s*absolute/.test(st) &&
        /top:\s*6px/.test(st) &&
        /pre:hover > button\.copy-code-button[\s\S]{0,80}opacity:\s*1/.test(st));
    check("回合分叉线按钮与会话列表统一用 Lucide git-fork 图标（无 ⑂ 字符）",
        /setIcon\(fkIcon, "git-fork"\)/.test(mainSrc) &&
        /dsh-fork-label/.test(mainSrc) &&
        !/⑂/.test(mainSrc));
}

// ---- 31. v0.8.2：头部/底栏图标统一为 Lucide ----
{
    const st = (await import("node:fs")).readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    check("头部按钮：新会话 message-circle-plus / 目录 table-of-contents / 子代理 bot / 后台任务 list-todo / 工作区 folder-kanban",
        /dshSetIcon\(this\.newBtn, "message-circle-plus", "＋"\)/.test(mainSrc) &&
        /dshSetIcon\(this\.tocBtn, "table-of-contents", "📑"\)/.test(mainSrc) &&
        /dshSetIcon\(this\.subsBtn, "bot", "👥"\)/.test(mainSrc) &&
        /dshSetIcon\(this\.jobsBtn, "list-todo", "🧾"\)/.test(mainSrc) &&
        /dshSetIcon\(this\.wsBtn, "folder-kanban", "▤"\)/.test(mainSrc) &&
        !/DSH_CUSTOM_ICONS/.test(mainSrc));
    check("底栏指标分项渲染：gauge/target/database/book-open-text 图标 + 文本 span；tokenPartsOf 结构化",
        /function tokenPartsOf\(/.test(mainSrc) && /this\._tokenParts = tokenPartsOf\(/.test(mainSrc) &&
        /\.dsh-composer-meta \.dsh-meta-item/.test(st) && /\.dsh-composer-meta \.dsh-meta-icon svg/.test(st) &&
        /\.dsh-native-header-top \.dsh-icon-btn svg/.test(st));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
