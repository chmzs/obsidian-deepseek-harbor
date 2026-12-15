// 工作区切换 / 记忆回归（v0.7.13）
// 用法：node scripts/workspace-regress.mjs
//
// 求值真 main.js，验证：
//  1) 首次（lastWorkspaceId 为空）默认用 Obsidian 仓库对应工作区，并写入 lastWorkspaceId；
//  2) 上次切换过的工作区仍存在 → 启动直接恢复；
//  3) 记住的工作区已删除 → 回退 Obsidian 仓库工作区；
//  4) switchWorkspace：切 this.workspace、持久化 lastWorkspaceId、重置会话并重拉列表；
//  5) 工作区面板存在「切换」按钮接线。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require2 = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(here, "..", "main.js");

const notices = [];
function obsidianStub() {
    class Plugin { constructor(app, manifest) { this.app = app; this.manifest = manifest; } async loadData() { return {}; } async saveData() {} }
    class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
    class Setting { setName() { return this; } setDesc() { return this; } addText() { return this; } addToggle() { return this; } addDropdown() { return this; } addButton() { return this; } addTextArea() { return this; } addSlider() { return this; } }
    class ItemView { constructor(leaf) { this.leaf = leaf; } }
    class Notice { constructor(msg) { notices.push(String(msg)); } }
    class Component { load() {} unload() {} }
    class Modal { constructor(app) { this.app = app; } }
    class MarkdownView {}
    function requestUrl() { return Promise.reject(new Error("stub")); }
    return { Plugin, PluginSettingTab, Setting, ItemView, Notice, MarkdownRenderer: {}, Component, Modal, MarkdownView, requestUrl };
}

let mainSrc = "";
let T;
try {
    mainSrc = fs.readFileSync(MAIN, "utf8");
    const mod = { exports: {} };
    const req = (id) => (id === "obsidian" ? obsidianStub() : require2(/^node:/.test(id) ? id.slice(5) : id));
    new Function("require", "module", "exports", "__filename", "__dirname",
        mainSrc + "\n;module.exports.__T = { DshNativeView, DshNativePlugin };\n",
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

const VAULT_WS = { workspaceId: "ws-vault", title: "PaperBell", path: "D:/Users/chmzs/Documents/PaperBell" };
const OTHER_WS = { workspaceId: "ws-other", title: "other", path: "D:/project/other" };

function makeView({ lastWorkspaceId = "", items = [VAULT_WS, OTHER_WS] } = {}) {
    const v = Object.create(T.DshNativeView.prototype);
    v.calls = { ensureWorkspace: [], saveSettings: 0, loadSessions: 0, closeSheet: 0, updateWorkspaceButton: 0 };
    v.plugin = {
        settings: { lastWorkspaceId },
        getVaultPath: () => VAULT_WS.path,
        saveSettings: async function () { v.calls.saveSettings++; },
    };
    v.api = {
        listWorkspaces: async () => ({ items }),
        ensureWorkspace: async (p) => { v.calls.ensureWorkspace.push(p); return VAULT_WS; },
    };
    v.loadSessions = async () => { v.calls.loadSessions++; };
    v.closeSheet = () => { v.calls.closeSheet++; };
    v.updateWorkspaceButton = () => { v.calls.updateWorkspaceButton++; };
    return v;
}

// 1. 首次：无 lastWorkspaceId → 用 Obsidian 仓库工作区并记住
{
    const v = makeView();
    const ws = await v.resolveInitialWorkspace();
    check("首次默认使用 Obsidian 仓库工作区", ws.workspaceId === "ws-vault" && v.calls.ensureWorkspace[0] === VAULT_WS.path, JSON.stringify(v.calls.ensureWorkspace));
    check("首次把 vault 工作区写入 lastWorkspaceId", v.plugin.settings.lastWorkspaceId === "ws-vault" && v.calls.saveSettings === 1);
}

// 2. 上次切换过别的工作区 → 启动仍默认 Obsidian 仓库工作区（PaperBell）
{
    const v = makeView({ lastWorkspaceId: "ws-other" });
    const ws = await v.resolveInitialWorkspace();
    check("启动始终用 Obsidian 仓库工作区（不因 lastWorkspaceId 跑到别处）", ws.workspaceId === "ws-vault" && v.calls.ensureWorkspace.length === 1, JSON.stringify(v.calls.ensureWorkspace));
    check("启动把 vault 工作区记回 lastWorkspaceId", v.plugin.settings.lastWorkspaceId === "ws-vault");
}

// 3. lastWorkspaceId 指向已删除工作区 → 仍用 vault 工作区
{
    const v = makeView({ lastWorkspaceId: "ws-gone" });
    const ws = await v.resolveInitialWorkspace();
    check("失效 lastWorkspaceId → 仍用 vault 工作区", ws.workspaceId === "ws-vault" && v.calls.ensureWorkspace.length === 1);
}

// 4. switchWorkspace：切当前、持久化、重置会话并重拉
{
    const v = makeView({ lastWorkspaceId: "ws-vault" });
    v.openTabs = ["old-tab"];
    v.sessionId = "old-session";
    v.sessions = [{ sessionId: "old-session" }];
    notices.length = 0;
    await v.switchWorkspace(OTHER_WS);
    check("switchWorkspace 设置当前工作区", v.workspace && v.workspace.workspaceId === "ws-other");
    check("switchWorkspace 仅本次会话生效（不改 lastWorkspaceId/不写盘）", v.plugin.settings.lastWorkspaceId === "ws-vault" && v.calls.saveSettings === 0);
    check("switchWorkspace 重置旧会话并重拉列表", v.openTabs.length === 0 && v.sessionId === null && v.calls.loadSessions === 1);
    check("switchWorkspace 关闭面板并提示", v.calls.closeSheet === 1 && notices.some((n) => n.includes("已切换到工作区")), JSON.stringify(notices));
}

// 5. 无 workspaceId 的调用直接忽略
{
    const v = makeView();
    await v.switchWorkspace(null);
    check("空工作区忽略", v.calls.saveSettings === 0 && v.calls.loadSessions === 0);
}

// 6. 面板接线：非当前行有「切换」按钮，点击调 switchWorkspace
{
    const wired = /cls: "dsh-btn dsh-ws-switch", text: "切换"/.test(mainSrc) && /addEventListener\("click", \(e\) => \{ e\.stopPropagation\(\); void this\.switchWorkspace\(ws\); \}\)/.test(mainSrc);
    check("工作区行有「切换」按钮接线", wired);
    check("启动改用 resolveInitialWorkspace（不再写死 ensureWorkspace）", /this\.workspace = await this\.resolveInitialWorkspace\(\);/.test(mainSrc));
}

// 7. vaultPath 校验：失效路径（如旧版写入的 Obsidian 安装目录）回退真实 vault 根目录
{
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-ws-regress-"));
    try {
        const invalidDir = path.join(tmp, "not-a-vault");
        fs.mkdirSync(invalidDir);
        const validDir = path.join(tmp, "real-vault");
        fs.mkdirSync(path.join(validDir, ".obsidian"), { recursive: true });
        const mkPlugin = (vaultPath) => {
            const p = Object.create(T.DshNativePlugin.prototype);
            p.settings = { vaultPath };
            p.app = { vault: { adapter: { basePath: validDir } } };
            return p;
        };
        check("vaultPath 失效（无 .obsidian）→ 回退当前 vault 根目录",
            mkPlugin(invalidDir).getVaultPath() === validDir, mkPlugin(invalidDir).getVaultPath());
        check("vaultPath 为空 → 当前 vault 根目录", mkPlugin("").getVaultPath() === validDir);
        check("vaultPath 指向有效 vault → 尊重显式设置", mkPlugin(validDir).getVaultPath() === validDir);
        const pLoad = Object.create(T.DshNativePlugin.prototype);
        pLoad.loadData = async () => ({ vaultPath: invalidDir });
        await pLoad.loadSettings();
        check("loadSettings 迁移：清掉失效 vaultPath", pLoad.settings.vaultPath === "", JSON.stringify(pLoad.settings.vaultPath));
        const pLoad2 = Object.create(T.DshNativePlugin.prototype);
        pLoad2.loadData = async () => ({ vaultPath: validDir });
        await pLoad2.loadSettings();
        check("loadSettings 保留有效 vaultPath", pLoad2.settings.vaultPath === validDir, pLoad2.settings.vaultPath);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
