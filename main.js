/*
 * DeepSeek Harbor — DeepSeek-Harness (DSH) 原生 Obsidian 侧边栏客户端
 *
 * 架构（第一性原理）：
 * DSH(`@deepseek-ai/dsh`) 是完整 agent harness。它起一个本地 Web 服务，暴露：
 *   - REST 命令： POST /api/<method>  {type:"client-request", rpcId, method, payload}
 *   - 事件流（WebSocket）： ws://127.0.0.1:{port}/api/events.mux （upgrade 端点；普通 GET 返回 426；session/event、projection、approval/*、question/*）
 * 本插件不再裸嵌 DSH GUI（那会重复显示文件列表），而是用 Obsidian 原生 UI 直连这套 API：
 * 工作区自动绑定 vault 并固定、完全 Obsidian 主题化、无冗余文件列表。
 *
 * 协议已实测（参考 dsh-vsc 与现场抓包）：
 *   workspace.list / workspace.create{path}
 *   session.list / session.create{workspaceId} / session.prompt{sessionId,mode,content:[{type:"text",text}]}
 *   session.cancel / respond(rpcId, {ok, value})  // 审批/提问
 *   session/event: turn/start, step/start, assistant/chunk{chunk:{type:text|reasoning|block|usage|final,text}}, assistant/message, step/end, turn/end
 *   session/projection: title, sessionStats, tokenUsage, contextPressure ...
 *   approval/requested{approvalId,toolName,reason?} -> respond {sessionId, approvalId, outcome}
 *   question/requested{questions:[{id,question,header?,detail?,options:[{label,description?}],multiSelect?}]}
 *                                                -> respond {sessionId, answer:{answers:[{id,selected:[label…],custom?}]}}
 *
 * 0.1.5 事件形状变更（v0.7.2/.3 适配，实测抓包）：
 *   - 助手正文：assistant/message.data.message.content = [{type:"text"|"reasoning"|"tool-call",text}]（**数组**，
 *     旧版是整段字符串）；且该轮不再有 assistant/chunk 流式帧。
 *   - 一个回合可有多个 step，每步一条 assistant/message → 逐块收，并按 turn:step 与流式 delta 去重。
 *   - 事件次序：turn/start → user/message(kind=user) → 注入帧 → assistant/message → turn/end。
 *     即人类消息落在 turn/start **之后**——不能再用 user 项当回合边界（会把正文丢掉、turn/end 漏标）。
 *
 * v0.7.4 会话分组修正（真机实测，tmp-plugin-debug/wsgroup.mjs）：
 *   - DSH 的 session/create 只认 workspaceId 或 cwd 之一，**只有 workspaceId 会把会话 attach 进工作区**；
 *     只给 cwd 时服务器照建会话但不登记分组 → DSH 本体显示「未分组」（VSCode 插件一直传 workspaceId，故正常）。
 *   - workspace/create 回执是 {workspace:{...}}，ensureWorkspace 必须解包，否则拿不到 workspaceId/path。
 *
 * v0.7.3 对齐 VSCode 0.1.5 后的三处调整（MODEL-PURE / STATS-PURE 为新增纯函数块）：
 *   - 模型说真话：会话模型只认宿主 modelSelection 投影（next ?? lastUsed）/ selectModel 回执；
 *     session/modelCatalog 的 default 是全局默认，只能当未知时的兜底显示，且永不写进工作区记忆。
 *   - 底栏 token：输入=cacheRead+uncached、缓存命中%=cacheRead/总输入、K/M 缩写、零值不显示。
 *   - 多步回合正文：见上。
 */

const {
    Plugin,
    PluginSettingTab,
    Setting,
    ItemView,
    Notice,
    MarkdownRenderer,
    Component,
    Modal,
    MarkdownView,
    Menu,
    addIcon,
    setIcon,
    requestUrl,
} = require("obsidian");

// 鲸鱼图标（取自 PaperBell 旧 dsh-harness 插件 DSH_LOGO_SVG，v0.7.18）
const DSH_WHALE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path transform="translate(1.5726 2.9422) scale(0.7805)" d="M26.5174 3.39471C26.235 3.2567 26.1137 3.52006 25.9487 3.65346C25.8923 3.69659 25.8446 3.75294 25.7969 3.80469C25.3846 4.24516 24.9027 4.53439 24.2737 4.49989C23.3536 4.44814 22.5682 4.73737 21.8735 5.44119C21.7258 4.57349 21.2353 4.0554 20.4889 3.72304C20.0985 3.55054 19.7034 3.37746 19.4297 3.00197C19.2388 2.73459 19.1865 2.43673 19.091 2.14289C19.0301 1.96579 18.9697 1.78466 18.7656 1.75418C18.5442 1.71968 18.4574 1.90541 18.3705 2.06067C18.0232 2.69549 17.8887 3.39471 17.9019 4.10313C17.9324 5.6965 18.6051 6.96556 19.9421 7.86834C20.0939 7.97184 20.133 8.07535 20.0852 8.22658C19.9938 8.53766 19.8857 8.83955 19.7903 9.15063C19.7293 9.34901 19.6384 9.39271 19.4257 9.30588C18.692 8.9994 18.0583 8.54571 17.4982 7.99772C16.5477 7.07827 15.6881 6.06336 14.6162 5.26869C14.3644 5.08296 14.1125 4.91045 13.8521 4.746C12.7584 3.68394 13.9952 2.81164 14.2816 2.70814C14.5812 2.60003 14.3857 2.22857 13.4179 2.23317C12.4502 2.2372 11.5646 2.56151 10.4359 2.99335C10.2708 3.05832 10.0972 3.10547 9.91951 3.14457C8.8954 2.95022 7.83162 2.90709 6.72069 3.03245C4.62877 3.26533 2.95777 4.25436 1.72954 5.94261C0.254043 7.97184 -0.0932678 10.2777 0.33167 12.6824C0.778458 15.2171 2.07225 17.3153 4.06008 18.9558C6.12152 20.6567 8.49577 21.4905 11.2047 21.3306C12.8498 21.2358 14.6812 21.0155 16.7473 19.2669C17.2682 19.5262 17.8151 19.6297 18.7219 19.7074C19.4205 19.7723 20.0933 19.6729 20.6143 19.5648C21.4302 19.3923 21.3739 18.6367 21.0789 18.4981C18.6874 17.3843 19.2124 17.8374 18.7351 17.4706C19.9501 16.033 21.8063 13.4776 22.379 9.99821C22.4353 9.61409 22.5072 9.073 22.4986 8.76192C22.494 8.57216 22.5377 8.49856 22.7545 8.47671C23.3536 8.40771 23.935 8.24383 24.4692 7.94999C26.0188 7.10357 26.6439 5.71318 26.7911 4.04678C26.8129 3.79204 26.7865 3.52869 26.5174 3.39471ZM13.0143 18.3946C10.6964 16.5724 9.5722 15.9726 9.10816 15.9985C8.67402 16.0244 8.75222 16.5212 8.84768 16.8449C8.94773 17.1646 9.07768 17.3849 9.25996 17.6655C9.38589 17.8512 9.47272 18.1272 9.13404 18.3348C8.38766 18.7965 7.08985 18.1796 7.0289 18.1491C5.51833 17.2595 4.25559 16.0853 3.36546 14.4793C2.50581 12.9337 2.0067 11.2753 1.92447 9.50542C1.90262 9.07818 2.02855 8.92695 2.45406 8.84932C3.01413 8.74582 3.59144 8.72397 4.15093 8.80619C6.51656 9.15178 8.53027 10.2092 10.2185 11.8848C11.1822 12.8388 11.9114 13.979 12.6623 15.0929C13.461 16.2757 14.3201 17.4027 15.4144 18.3268C15.8008 18.6505 16.109 18.8966 16.404 19.0783C15.5144 19.1778 14.0297 19.1991 13.0143 18.3958V18.3946ZM14.1252 11.2489C14.1252 11.0591 14.277 10.9079 14.4679 10.9079C14.511 10.9079 14.5501 10.9165 14.5852 10.9292C14.6329 10.9464 14.6766 10.9723 14.7111 11.0114C14.7721 11.0718 14.8066 11.158 14.8066 11.2489C14.8066 11.4386 14.6548 11.5899 14.4639 11.5899C14.273 11.5899 14.1252 11.4386 14.1252 11.2489ZM17.5759 13.0188C17.3545 13.1096 17.1331 13.1873 16.9203 13.1959C16.5903 13.2131 16.2303 13.0791 16.0348 12.9153C15.7312 12.6605 15.5139 12.5179 15.423 12.0734C15.3839 11.8837 15.4057 11.5899 15.4402 11.4214C15.5185 11.0585 15.4316 10.8257 15.1757 10.614C14.9676 10.4415 14.7025 10.3938 14.4115 10.3938C14.3029 10.3938 14.2034 10.3461 14.1292 10.3076C14.0079 10.2472 13.9078 10.096 14.0033 9.91023C14.0338 9.84985 14.1815 9.70322 14.216 9.67734C14.6111 9.45251 15.0665 9.52612 15.488 9.6946C15.8784 9.85445 16.174 10.1477 16.5989 10.5623C17.033 11.0631 17.1112 11.2011 17.3585 11.5772C17.554 11.871 17.7317 12.1729 17.8536 12.5185C17.9272 12.7341 17.8317 12.9107 17.5759 13.0188Z"/></svg>';
function dshSetIcon(el, name, fallback) {
    if (!el) return;
    try { el.textContent = ""; setIcon(el, name); }
    catch (_e) { el.textContent = fallback || ""; }
}
const net = require("net");
const child_process = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const crypto = require("crypto");

const VIEW_TYPE = "dsh-native-view";
/** v0.8.0 全量改名前的旧插件 id（设置迁移读取旧目录 data.json 用；README 写明的兼容来源）。 */
const LEGACY_PLUGIN_ID = "deepseek-harness-native";

const DEFAULT_DSH_REPO_URL = "https://github.com/deepseek-ai/deepseek-harness.git";

/** 0.7.4 及更早版本内置过的启动命令：写死了作者机器的绝对路径（含用户名）。
 *  读到这个值一律当作「未设置」→ 交给自动探测（换机/改用户名后它必然失效）。 */
const LEGACY_STARTUP_COMMANDS = [
    'node "C:\\Users\\wurui\\deepseek-harness\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" web --port {port}',
];

const DEFAULT_SETTINGS = {
    port: 3080,
    // 可选：完整服务器地址（如 https://100.64.0.10:3080）。非空时优先于本机实例发现，
    // 支持非回环地址与 https/wss；留空保持原有本机自动发现逻辑。
    serverUrl: "",
    // 可选：私有 CA 证书 PEM 文件路径（如 mkcert 根证书）。仅对 https/wss 生效；
    // 留空回退系统默认信任库（Node 默认 CA）。
    caCertPath: "",
    // v0.7.7（对齐 dsh-vscode §3.5）：连哪个 DSH 实例。
    //   "auto"    自动——运行时发现桌面版 App 端口（0.2.1+ 每次启动都变），其次旧版 dsh web（port）
    //   "desktop" 只连桌面版 App（端口运行时发现；≤0.2.0 兼容端口 19387）
    //   "legacy"  只连旧版 dsh web（端口见 port）
    // 老配置迁移见 loadSettings：没写过 instance 且 port 是默认 3080 ⇒ auto（旧默认=没表态）；
    // 自定义端口 ⇒ legacy（尊重用户的显式设置，绝不被原型探测悄悄改掉）。
    instance: "auto",
    // 桌面版没在跑时自动打开 App（对齐 dsh-vscode 的 autoStart 语义，但插件不接管它的生命周期）
    openDesktopWhenMissing: true,
    // 留空 = 自动探测本机 DSH 安装（见 detectDsh）。**不要**在这里写死任何机器专属路径：
    // 那正是「一键启动永远 120s 超时」的根因（VSCode 插件 0.18.5 同款事故）。
    startupCommand: "",
    autoStart: true,
    detached: true,
    vaultPath: "", // 空 = 用 app.vault.adapter.basePath
    pollIntervalMs: 5000,
    readyTimeoutMs: 120000,
    mode: "queue", // session.prompt 的 mode: "queue" | "steer"
    installDir: "", // 一键安装目标目录（默认 ~\\deepseek-harness）
    installUrl: DEFAULT_DSH_REPO_URL, // 克隆地址（国内可换 gh-proxy 镜像）
    openPanelOnSend: false, // 发送后自动打开/聚焦 DSH 面板
    manualTitles: {}, // 会话手动重命名覆盖表：{ [sessionId]: 自定义标题 }，持久化以跨重启保留
    autoTitles: {}, // DSH 自动命名的缓存（session.list 不带 title，探测 history 尾页投影后缓存，跨重启保留）
    modelMemory: {}, // 按工作区记忆默认模型（v0.5.2 对齐）：{ [workspaceId]: {provider, model} }，新会话只继承本项目的
    authToken: "", // v012 鉴权兜底：手动填启动 token（正常留空——铸 cookie 自动搞定）
    lastWorkspaceId: "", // 上次切换的工作区 id（首次为空 ⇒ 默认用 Obsidian 仓库对应工作区）
    dshWebWikilink: false, // 是否安装极简 DSH Web 双链增强 profile 插件（dsh-obsidian-wikilink）
    exportFolder: "DSH导出", // 导出会话 Markdown 的 vault 相对目录（可改如 "05_工具/Ob进阶用法"）
};

/* ====================================================================
 * DSH 安装检测 + 一键安装（从 dsh-harness 旧插件移植，简化版）
 * ================================================================== */
const INSTALL_TIMEOUT_MS = 600000; // git clone / pnpm install 单步上限

function isDshRepo(dir) {
    const fs = require("fs");
    const path = require("path");
    if (!dir) return false;
    try {
        if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return true;
        const pkgPath = path.join(dir, "package.json");
        if (!fs.existsSync(pkgPath)) return false;
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkg.name && typeof pkg.name === "string" && pkg.name.includes("deepseek-harness")) return true;
        return Boolean(pkg.scripts && typeof pkg.scripts.dsh === "string");
    } catch (_e) { return false; }
}
function defaultDshCandidates(homeDir, cwd) {
    const os = require("os");
    const path = require("path");
    homeDir = homeDir || os.homedir();
    cwd = cwd || process.cwd();
    const winPaths = process.platform === "win32" ? ["D:\\deepseek-harness", "C:\\deepseek-harness"] : [];
    const posixPaths = process.platform === "darwin" ? ["/opt/deepseek-harness", "/usr/local/deepseek-harness"] : [];
    // ~/dsh 是 npm 部署形态（本机真实布局）；具体布局排在宽泛路径之前
    return [...new Set([
        cwd,
        path.join(homeDir, "dsh"),
        path.join(homeDir, "deepseek-harness"),
        ...posixPaths,
        ...winPaths,
    ].filter(Boolean))];
}
function hasBin(name) {
    const cp = require("child_process");
    const probe = process.platform === "win32" ? "where" : "which";
    try { cp.execFileSync(probe, [name], { stdio: "ignore" }); return true; }
    catch (_e) { return false; }
}
/** npm 部署形态判定：<dir>/node_modules/@deepseek-ai/dsh/lib/bin.js。
 *  本机 ~/dsh 就是这种（无 .git、package.json 既无 name 也无 scripts）——isDshRepo 那套
 *  「仓库特征」判定认不出它，所以「装没装 dsh」必须按结构问，不能按仓库特征猜。 */
function dshBinInDir(dir) {
    const fs = require("fs");
    const path = require("path");
    if (!dir) return null;
    const bin = path.join(dir, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
    try { return fs.existsSync(bin) ? bin : null; } catch (_e) { return null; }
}
/** 派生启动命令。node 用裸名交给 shell 解析（Electron 的 process.execPath 是 Obsidian.exe，不能用） */
function nodeCommandFor(binPath) {
    const quoted = /\s/.test(binPath) ? '"' + binPath + '"' : binPath;
    return `node ${quoted} web --no-open --port {port}`;
}
/** 命令里显式引用的脚本是否存在（只查绝对路径形态的 *.js，不碰 PATH 上的裸命令） */
function missingScriptOf(command) {
    const fs = require("fs");
    const tk = tokenizeCommand(command);                 // { command, args }
    const tokens = [tk.command, ...(tk.args || [])].filter(Boolean);
    for (const t of tokens.slice(0, 3)) {
        if (!/\.(js|cjs|mjs)$/i.test(t)) continue;
        if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(t)) continue;
        try { if (!fs.existsSync(t)) return t; } catch (_e) { /* ignore */ }
    }
    return null;
}
/** 启动命令解析：设置里的显式命令优先；但**升级遗留 / 换机后失效**的显式路径会被
 *  报出并绕过，回退到自动探测——不能让陈旧配置变成「120 秒无声超时」。
 *  （对齐 VSCode 插件 v0.18.5：stale explicit path 要 reported AND bypassed） */
function resolveStartupCommand(configured, homeDir, cwd) {
    const raw = String(configured || "").trim();
    const isLegacy = LEGACY_STARTUP_COMMANDS.includes(raw);
    if (raw && !isLegacy) {
        const miss = missingScriptOf(raw);
        if (!miss) return { command: raw, source: "设置里的启动命令", warning: "" };
        const d = detectDsh(homeDir, cwd);
        return {
            command: d.found ? d.startupCommand : raw,
            source: d.found ? "自动探测（设置里的命令已失效）" : "设置里的启动命令（引用的文件不存在）",
            warning: "设置里的启动命令引用的文件不存在：" + miss +
                (d.found ? "；已改用自动探测到的命令：" + d.startupCommand
                    : "；自动探测也没找到 DSH，启动大概率仍会失败"),
        };
    }
    const d = detectDsh(homeDir, cwd);
    if (!d.found) return { command: "", source: "未探测到 DSH", warning: d.message };
    return {
        command: d.startupCommand,
        source: "自动探测：" + d.message,
        warning: isLegacy ? "设置里的启动命令来自 0.7.4 内置的机器专属默认值，已忽略并改用自动探测" : "",
    };
}
function detectDsh(homeDir, cwd) {
    // 1) PATH 里有没有 dsh
    if (hasBin("dsh")) {
        return {
            found: true,
            kind: "path",
            dir: "",
            startupCommand: "dsh web --no-open --port {port}",
            startupCwd: cwd || process.cwd(),
            message: "已在 PATH 中找到 dsh（直接用 `dsh web` 启动）",
        };
    }
    const probed = defaultDshCandidates(homeDir, cwd);
    // 2) npm 部署形态（结构判定，本机 ~/dsh 走这条）
    for (const dir of probed) {
        const bin = dshBinInDir(dir);
        if (bin) {
            return {
                found: true,
                kind: "install",
                dir,
                startupCommand: nodeCommandFor(bin),
                startupCwd: dir,
                message: "已找到 DSH 部署：" + dir,
            };
        }
    }
    // 3) 源码仓库形态（有 pnpm-workspace.yaml / package.json 带 dsh script）
    const fs = require("fs");
    for (const dir of probed) {
        if (fs.existsSync(dir) && isDshRepo(dir)) {
            const cmd = hasBin("pnpm") ? "pnpm dsh web --no-open --port {port}" : "npm run dsh -- web --no-open --port {port}";
            return {
                found: true,
                kind: "repo",
                dir,
                startupCommand: cmd,
                startupCwd: dir,
                message: "已找到 DSH 仓库：" + dir,
            };
        }
    }
    return {
        found: false, kind: "none", dir: "", startupCommand: "", startupCwd: "", probed,
        message: "未检测到 DSH 安装（PATH 里没有 dsh，已探测：" + probed.join("、") + "）",
    };
}
/** 用 spawn 跑一条命令并实时把进度通过 onStep 回调上抛（避免长任务阻塞 UI） */
function spawnStep(cmd, args, opts, onStep) {
    const cp = require("child_process");
    return new Promise((resolve) => {
        let child;
        try { child = cp.spawn(cmd, args, { windowsHide: true, ...opts }); }
        catch (e) { resolve({ ok: false, out: "", err: "spawn 失败：" + (e && e.message || String(e)) }); return; }
        let out = "", err = "";
        let killed = false;
        const killTimer = setTimeout(() => {
            killed = true;
            try { child.kill(); } catch (_e) {}
            resolve({ ok: false, out, err: (err || "（超时，已终止）") + " [timeout " + (opts && opts.timeout || INSTALL_TIMEOUT_MS) + "ms]" });
        }, (opts && opts.timeout) || INSTALL_TIMEOUT_MS);
        child.stdout.on("data", (b) => {
            const s = b.toString(); out += s;
            if (onStep) onStep({ stream: "stdout", text: s });
        });
        child.stderr.on("data", (b) => {
            const s = b.toString(); err += s;
            if (onStep) onStep({ stream: "stderr", text: s });
        });
        child.on("error", (e) => { clearTimeout(killTimer); resolve({ ok: false, out, err: "spawn error: " + (e.message || String(e)) }); });
        child.on("close", (code) => {
            clearTimeout(killTimer);
            if (killed) return;
            if (code === 0) resolve({ ok: true, out, err });
            else resolve({ ok: false, out, err: (err || "exit " + code) });
        });
    });
}
async function installDsh(targetDir, onStep, repoUrl) {
    const fs = require("fs");
    const path = require("path");
    if (!targetDir) return { ok: false, message: "目标目录为空" };
    if (fs.existsSync(targetDir) && isDshRepo(targetDir)) {
        return { ok: true, message: "目录已是 DSH 仓库：" + targetDir, dir: targetDir };
    }
    if (fs.existsSync(targetDir)) {
        // 非空且不是 DSH 仓库——不动用户的目录，告知手动
        return { ok: false, message: "目标目录已存在且不是 DSH 仓库，请先清空或换一个目录：" + targetDir };
    }
    // 依赖检查
    if (!hasBin("git")) return { ok: false, message: "缺少依赖：git（请先安装 git）" };
    if (!hasBin("node")) return { ok: false, message: "缺少依赖：node（请先安装 Node.js）" };
    const stepNotify = (msg) => { if (onStep) onStep({ phase: msg }); };
    // 1) git clone
    stepNotify("正在 clone DSH 仓库（首次可能较慢）…");
    const r1 = await spawnStep("git", [
        "clone", "--depth", "1",
        "--config", "http.postBuffer=524288000",
        "--config", "http.lowSpeedLimit=1000",
        "--config", "http.lowSpeedTime=30",
        repoUrl || DEFAULT_DSH_REPO_URL, targetDir,
    ], { timeout: INSTALL_TIMEOUT_MS });
    if (!r1.ok) return { ok: false, message: "git clone 失败：" + (r1.err || r1.out).slice(0, 300) };
    if (!fs.existsSync(targetDir) || !isDshRepo(targetDir)) {
        return { ok: false, message: "clone 完成但目录不是 DSH 仓库，请检查网络或目录权限" };
    }
    // 2) pnpm install（有 pnpm 用 pnpm，否则 npm install）
    if (hasBin("pnpm")) {
        stepNotify("正在 pnpm install（首次较慢，可能数分钟）…");
        const r2 = await spawnStep("pnpm", ["-C", targetDir, "install"], { timeout: INSTALL_TIMEOUT_MS });
        if (!r2.ok) {
            return { ok: true, message: "clone 成功，但 pnpm install 失败：\n" + (r2.err || r2.out).slice(0, 500) + "\n\n请手动到 " + targetDir + " 跑 `pnpm install`", dir: targetDir };
        }
    } else {
        stepNotify("未检测到 pnpm，跳过 install（请手动跑 npm install）…");
    }
    return { ok: true, message: "DSH 安装完成：" + targetDir, dir: targetDir };
}

/* ====================================================================
 * 服务生命周期（启动 / 探活 / 停止 dsh web）—— 沿用已验证机制
 * ================================================================== */
function tokenizeCommand(template) {
    const trimmed = (template || "").trim();
    if (!trimmed) return { command: "", args: [] };
    const tokens = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
        } else if (/\s/.test(ch) && !inQuotes) {
            if (cur) {
                tokens.push(cur);
                cur = "";
            }
        } else {
            cur += ch;
        }
    }
    if (cur) tokens.push(cur);
    return { command: tokens[0] || "", args: tokens.slice(1) };
}

function tcpProbe(port, timeoutMs, host) {
    return new Promise((resolve) => {
        const socket = net.connect({ host: host || "127.0.0.1", port });
        const timer = setTimeout(() => {
            socket.destroy();
            resolve(false);
        }, timeoutMs);
        socket.once("connect", () => {
            clearTimeout(timer);
            socket.destroy();
            resolve(true);
        });
        socket.once("error", () => {
            clearTimeout(timer);
            resolve(false);
        });
    });
}

function winQuote(part) {
    return /\s/.test(part) ? '"' + part + '"' : part;
}

function winSpawnHidden(command, args, cwd, detached) {
    const cmdLine = [winQuote(command), ...args.map(winQuote)].join(" ");
    const vbsPath = path.join(os.tmpdir(), `dsh-launch-${process.pid}-${Date.now()}.vbs`);
    const body =
        'Set sh = CreateObject("WScript.Shell")\r\n' +
        "On Error Resume Next\r\n" +
        `Set ex = sh.Run("cmd.exe /d /s /c ${cmdLine.replaceAll('"', '""')}", 0, True)\r\n` +
        "If Err.Number = 0 And Not ex Is Nothing Then WScript.Quit ex.ExitCode\r\n";
    fs.writeFileSync(vbsPath, "﻿" + body, "utf16le");
    const child = child_process.spawn("wscript.exe", ["//nologo", "//b", vbsPath], {
        cwd,
        detached,
        stdio: "ignore",
        windowsHide: true,
    });
    const cleanup = () => {
        try {
            fs.unlinkSync(vbsPath);
        } catch (e) {
            /* ignore */
        }
    };
    child.once("exit", cleanup);
    child.once("error", cleanup);
    return child;
}

function spawnLaunch(command, args, cwd, detached) {
    if (process.platform === "win32") return winSpawnHidden(command, args, cwd, detached);
    return child_process.spawn(command, args, { cwd, detached: true, stdio: "ignore", windowsHide: true });
}

/** 判断自定义服务器 host 是否属于本机（localhost / 回环 / 本机任意网卡地址，含 Tailscale IP）。 */
function isLocalServerHost(host) {
    try {
        const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/gu, "");
        if (!h) return false;
        if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0.0.0.0" || h === "::") return true;
        const os = require("os");
        const nets = os.networkInterfaces() || {};
        for (const list of Object.values(nets)) {
            for (const a of (list || [])) {
                if (a && String(a.address || "").toLowerCase() === h) return true;
            }
        }
        return false;
    } catch (_e) { return false; }
}

function killPort(port) {
    return new Promise((resolve) => {
        if (process.platform !== "win32") return resolve(false);
        const ps = `try { $p = (Get-NetTCPConnection -LocalPort ${port} -ErrorAction Stop).OwningProcess | Sort-Object -Unique; foreach ($id in $p) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } } catch { }`;
        const child = child_process.spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
            stdio: "ignore",
            windowsHide: true,
        });
        child.once("exit", () => resolve(true));
        child.once("error", () => resolve(false));
    });
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

class ServiceManager {
    constructor(opts) {
        this.opts = opts;
        this.child = null;
        this.spawned = false;
        this.spawnError = null;
        this.disposed = false;
    }
    async probe() {
        return tcpProbe(this.opts.port, 3000, this.opts.probeHost || "127.0.0.1");
    }
    describeOffline() {
        // 桌面版实例的 offline 说明必须指向"打开 App"，不能是"填启动命令"——
        // 那正是 2026-10-08 用户被误导的原因（插件在找已经不存在的旧 CLI）。
        if (this.opts.instanceKind === "desktop") {
            const exe = desktopAppExe();
            return "桌面版 App 没在运行（端口每次启动自动发现）" +
                (exe ? "；可在插件设置里点「打开桌面版 App」，或直接用桌面图标启动它"
                     : "；也没找到桌面版安装（%LOCALAPPDATA%\\Programs\\DeepSeek Harness）");
        }
        if (this.spawnError) return this.spawnError;
        const where = `${this.opts.probeHost || "127.0.0.1"}:${this.opts.port}`;
        if (!this.opts.autoStart) return `${where} 无服务，且自动启动已关闭`;
        if (this.spawned) return `DSH 服务已停止（进程退出或端口 ${this.opts.port} 无响应）`;
        return `${where} 无服务`;
    }
    async ensureOnline() {
        if (await this.probe()) return { kind: "online" };
        // 桌面版实例：**不由插件拉起**（不跑旧版启动命令、更不 kill 它的端口），
        // 也不在这里等固定端口——0.2.1 起端口每次启动都变，由插件上层
        // ensureServiceOnline() 打开 App 后**重新发现**端口再探活（见 waitForDesktopInstance）。
        if (this.opts.instanceKind === "desktop") {
            return { kind: "failed", message: this.describeOffline() + "（端口由插件运行时自动发现）" };
        }
        if (!this.opts.autoStart) return { kind: "failed", message: this.describeOffline() };
        this.start();
        const deadline = Date.now() + this.opts.readyTimeoutMs;
        while (Date.now() < deadline) {
            if (this.disposed) return { kind: "failed", message: "插件已卸载" };
            if (this.spawnError) return { kind: "failed", message: "启动失败：" + this.spawnError };
            await delay(this.opts.pollIntervalMs);
            if (await this.probe()) return { kind: "online" };
        }
        return { kind: "failed", message: `等待服务就绪超时（${Math.ceil(this.opts.readyTimeoutMs / 1000)}s）` };
    }
    start() {
        if (this.disposed || this.child) return;
        // 显式配置优先；但失效的显式路径会被报出并绕过 → 回退自动探测（见 resolveStartupCommand）
        const resolved = resolveStartupCommand(this.opts.startupCommand, this.opts.home, this.opts.startupCwd);
        if (resolved.warning) console.warn("[dsh-native] " + resolved.warning);
        this.startupSource = resolved.source;
        // 关键：{port} 必须替换成实际端口（之前漏了替换，dsh 收到字面量 "{port}" 不启动 → 等满 120s 超时）
        const cmdLine = String(resolved.command || "").replace(/\{port\}/g, String(this.opts.port));
        const parsed = tokenizeCommand(cmdLine);
        const command = parsed.command;
        const args = parsed.args.slice();
        if (!command) {
            this.spawnError = "启动命令为空，且未自动探测到 DSH 安装；请在设置里填启动命令，或用「一键检测并填入」";
            return;
        }
        // dsh web 默认会 open 系统浏览器；插件拉起的实例加 --no-open（用户手填的旧命令同样补齐）
        const wi = args.indexOf("web");
        if (wi >= 0 && !args.includes("--no-open") && /dsh/i.test(command + " " + args.join(" "))) args.splice(wi + 1, 0, "--no-open");
        const child = spawnLaunch(command, args, this.opts.startupCwd, this.opts.detached);
        this.child = child;
        this.spawned = true;
        child.on("exit", (code) => {
            this.child = null;
            if (code !== 0 && code !== null) this.spawnError = this.spawnError || `进程退出，代码 ${code}`;
        });
        child.on("error", (err) => {
            this.spawnError = err.message;
            this.child = null;
        });
    }
    dispose() {
        this.disposed = true;
        if (this.child && !this.opts.detached) {
            const pid = this.child.pid;
            if (pid && process.platform === "win32") {
                try {
                    child_process.execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
                } catch (e) {
                    /* ignore */
                }
            } else if (pid) {
                try {
                    process.kill(-pid, "SIGTERM");
                } catch (e) {
                    /* ignore */
                }
            } else {
                this.child.kill();
            }
            this.child = null;
        }
    }
    reset() {
        this.child = null;
        this.disposed = false;
        this.spawnError = null;
        this.spawned = false;
    }
}

/* ====================================================================
 * DSH REST API 客户端
 * ================================================================== */
function rpcId() {
    return typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : "id-" + Math.random().toString(36).slice(2);
}
/** vaultPath 设置是否指向一个可用的 Obsidian vault（目录存在且含 .obsidian）。 */
function isUsableVaultPath(dir) {
    try {
        const p = String(dir || "").trim();
        if (!p || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) return false;
        return fs.existsSync(path.join(p, ".obsidian"));
    } catch (_e) {
        return false;
    }
}

function normPath(p) {
    // 两种分隔符都归一成 "/"，并去掉首尾空白与尾部分隔符，避免 DSH 返回的反斜杠与
    // Obsidian basePath 的正斜杠比对失败（曾导致误判"无匹配 workspace"而去重复创建/报错）。
    return (p || "")
        .replace(/[\\/]+/g, "/")
        .replace(/^\s+|\s+$/g, "")
        .replace(/\/+$/, "")
        .toLowerCase();
}

/* ====================================================================
 * dsh-ui 富卡片渲染器
 * 搬运自 VSCode DSH 扩展 dsh-ui-inject.js（community patch 2026-08-17），
 * 逻辑保持一致；类名沿用 dui-*，配色在 styles.css 里用 Obsidian 变量接管。
 * 调用方：把 ```dsh-ui 围栏块（Obsidian 渲染成 <pre><code class="language-dsh-ui">）
 * 解析 JSON spec 后替换成卡片。
 * ================================================================== */
function dshUiEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// ====================================================================
// Phase I：mermaid / plot 自研 SVG 渲染（移植自 VSCode dshui.tsx / mermaid.tsx）
// 不依赖 mermaid.js；mermaid 仅支持 flowchart 子集（graph TD/LR），plot 仅接受白名单数学表达式。
// 解析失败一律降级为代码块，绝不崩。
// ====================================================================

// 白名单编译 plot 表达式 f(x)：手写词法/递归下降解析，只允许数字、x、常量与白名单数学函数。
// 不做动态代码求值（Obsidian 审核要求可静态分析，也杜绝任何代码执行面）。
const DSH_EXPR_FUNCS = Object.freeze({
    sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
    sqrt: Math.sqrt, cbrt: Math.cbrt, exp: Math.exp, log: Math.log, ln: Math.log, abs: Math.abs,
    floor: Math.floor, ceil: Math.ceil, round: Math.round, min: Math.min, max: Math.max, pow: Math.pow,
});
const DSH_EXPR_CONSTS = Object.freeze({ pi: Math.PI, tau: Math.PI * 2, e: Math.E });
function dshUiCompileExpr(expr) {
    const src = String(expr == null ? "" : expr).trim();
    if (!src || src.length > 200) return null;
    if (!/^[A-Za-z0-9_+\-*/%(),.\s]+$/.test(src)) return null;
    let pos = 0;
    const fail = () => { throw new Error("expr"); };
    const skip = () => { while (pos < src.length && /\s/.test(src[pos])) pos++; };
    const peek = () => { skip(); return src[pos]; };
    const eat = (ch) => { if (peek() === ch) { pos++; return true; } return false; };
    const expect = (ch) => { if (!eat(ch)) fail(); };
    const parseNumber = () => {
        skip();
        const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(pos));
        if (!m) fail();
        pos += m[0].length;
        const v = Number(m[0]);
        return () => v;
    };
    const parseIdent = () => {
        skip();
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(pos));
        if (!m) fail();
        pos += m[0].length;
        const name = m[0];
        if (eat("(")) {
            const args = [];
            if (peek() === ")") { pos++; } else {
                for (;;) { args.push(parseExpr()); if (eat(")")) break; expect(","); }
            }
            const fn = DSH_EXPR_FUNCS[name];
            if (!fn) fail();
            if (name === "pow") { if (args.length !== 2) fail(); }
            else if (name === "min" || name === "max") { if (args.length < 1) fail(); }
            else if (args.length !== 1) fail();
            return (x) => fn(...args.map((a) => a(x)));
        }
        if (name === "x") return (x) => x;
        if (Object.prototype.hasOwnProperty.call(DSH_EXPR_CONSTS, name)) { const c = DSH_EXPR_CONSTS[name]; return () => c; }
        fail();
    };
    const parsePrimary = () => {
        if (eat("(")) { const inner = parseExpr(); expect(")"); return inner; }
        const c = peek();
        if (c === undefined) fail();
        if (/[0-9.]/.test(c)) return parseNumber();
        if (/[A-Za-z_]/.test(c)) return parseIdent();
        fail();
    };
    const parseUnary = () => {
        if (eat("+")) return parseUnary();
        if (eat("-")) { const inner = parseUnary(); return (x) => -inner(x); }
        return parsePrimary();
    };
    const parseTerm = () => {
        let left = parseUnary();
        for (;;) {
            const op = peek();
            if (op !== "*" && op !== "/" && op !== "%") return left;
            pos++;
            const right = parseUnary();
            const l = left;
            left = op === "*" ? (x) => l(x) * right(x) : op === "/" ? (x) => l(x) / right(x) : (x) => l(x) % right(x);
        }
    };
    const parseExpr = () => {
        let left = parseTerm();
        for (;;) {
            const op = peek();
            if (op !== "+" && op !== "-") return left;
            pos++;
            const right = parseTerm();
            const l = left;
            left = op === "+" ? (x) => l(x) + right(x) : (x) => l(x) - right(x);
        }
    };
    try {
        const f = parseExpr();
        skip();
        if (pos !== src.length) return null;
        if (typeof f(1) !== "number") return null;
        return f;
    } catch (_e) { return null; }
}

// mermaid flowchart 子集 → SVG 字符串；无法解析返回 null
function dshUiMermaidSvg(code) {
    const lines = String(code == null ? "" : code).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
    if (!lines.length) return null;
    const m = /^(?:graph|flowchart)\s+(TD|TB|LR|RL)/i.exec(lines[0]);
    if (!m) return null;
    const lr = /^(LR|RL)$/i.test(m[1]);
    const nodes = new Map();
    const edges = [];
    const edgeRe = /^([\w-]+)\s*(\[[^\]]*\]|\([^)]*\)|\{[^}]*\})?\s*(-{2,3}>|-\.->)\s*([\w-]+)\s*(\[[^\]]*\]|\([^)]*\)|\{[^}]*\})?(?:\s*\|([^|]+)\|)?$/;
    const plainRe = /^([\w-]+)\s*(\[\[.*\]\]|\[.*\]|\(.*\)|\{.*\})$/;
    const labelRe = /^([\w-]+)\s*(-{2,3}>|-\.->)\s*\|([^|]+)\|\s*([\w-]+)\s*(\[[^\]]*\]|\([^)]*\))?$/;
    const labelOf = (raw) => {
        if (!raw) return { text: "", shape: "rect" };
        if (raw.startsWith("[[") && raw.endsWith("]]")) return { text: raw.slice(2, -2), shape: "rect" };
        if (raw.startsWith("[") && raw.endsWith("]")) return { text: raw.slice(1, -1), shape: "round" };
        if (raw.startsWith("(") && raw.endsWith(")")) return { text: raw.slice(1, -1), shape: "stadium" };
        return { text: raw.slice(1, -1), shape: "rect" };
    };
    const upsert = (id, raw) => {
        const info = labelOf(raw);
        const ex = nodes.get(id);
        if (!ex) nodes.set(id, { id, label: info.text || id, shape: info.shape });
        else if (info.text) ex.label = info.text;
    };
    for (const line of lines.slice(1)) {
        const em = edgeRe.exec(line);
        if (em) { upsert(em[1], em[2]); upsert(em[4], em[5]); edges.push({ from: em[1], to: em[4], label: em[6] ? em[6].trim() : undefined, dashed: em[3].indexOf(".") >= 0 }); continue; }
        const pm = plainRe.exec(line);
        if (pm) { upsert(pm[1], pm[2]); continue; }
        const lm = labelRe.exec(line);
        if (lm) { upsert(lm[1]); upsert(lm[4], lm[5]); edges.push({ from: lm[1], to: lm[4], label: lm[3] ? lm[3].trim() : undefined, dashed: lm[2].indexOf(".") >= 0 }); }
    }
    if (nodes.size === 0) return null;
    // 最长路径分层布局（容忍环）
    const NODE_W = 150, NODE_H = 44, GAP_Y = 76, GAP_X = 190;
    const depth = new Map();
    const byId = new Map([...nodes.values()].map((nn) => [nn.id, nn]));
    const setDepth = (id, d, seen) => {
        if (seen.has(id)) return;
        seen.add(id);
        const cur = depth.get(id) || 0;
        depth.set(id, Math.max(cur, d));
        for (const e of edges.filter((x) => x.from === id)) if (byId.has(e.to)) setDepth(e.to, d + 1, seen);
    };
    const targets = new Set(edges.map((e) => e.to));
    for (const nn of nodes.values()) if (!targets.has(nn.id)) setDepth(nn.id, 0, new Set());
    for (const nn of nodes.values()) if (depth.get(nn.id) === undefined) depth.set(nn.id, 0);
    const layers = new Map();
    for (const nn of nodes.values()) {
        const d = depth.get(nn.id) || 0;
        const arr = layers.get(d) || [];
        arr.push(nn.id);
        layers.set(d, arr);
    }
    const pos = new Map();
    for (const [d, ids] of layers) {
        ids.forEach((id, i) => {
            const lane = i - (ids.length - 1) / 2;
            pos.set(id, { x: lr ? d * GAP_X : lane * GAP_X, y: lr ? lane * GAP_Y : d * GAP_Y });
        });
    }
    const xs = [...pos.values()].map((p) => p.x), ys = [...pos.values()].map((p) => p.y);
    const minX = Math.min(...xs) - NODE_W / 2 - 20, maxX = Math.max(...xs) + NODE_W / 2 + 20;
    const minY = Math.min(...ys) - NODE_H / 2 - 20, maxY = Math.max(...ys) + NODE_H / 2 + (edges.some((e) => e.label) ? 30 : 20);
    const w = maxX - minX, h = maxY - minY;
    const edgePath = (from, to) => {
        const a = pos.get(from), b = pos.get(to);
        if (!a || !b) return "";
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (lr) return "M " + (a.x + NODE_W / 2) + " " + a.y + " C " + mx + " " + a.y + ", " + mx + " " + b.y + ", " + (b.x - NODE_W / 2) + " " + b.y;
        return "M " + a.x + " " + (a.y + NODE_H / 2) + " C " + a.x + " " + my + ", " + b.x + " " + my + ", " + b.x + " " + (b.y - NODE_H / 2);
    };
    let svg = '<div class="dui-mermaid-wrap"><svg viewBox="' + minX + " " + minY + " " + w + " " + h + '" width="100%" style="max-height:420">';
    svg += '<defs><marker id="dui-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor"/></marker></defs>';
    for (const e of edges) {
        const d = edgePath(e.from, e.to);
        if (!d) continue;
        svg += '<path d="' + d + '" fill="none" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.4"' + (e.dashed ? ' stroke-dasharray="5 4"' : "") + ' marker-end="url(#dui-arrow)"/>';
        if (e.label) {
            const a = pos.get(e.from), b = pos.get(e.to);
            svg += '<text x="' + ((a.x + b.x) / 2) + '" y="' + ((a.y + b.y) / 2 - 6) + '" text-anchor="middle" class="dui-edge-label">' + dshUiEsc(e.label) + "</text>";
        }
    }
    for (const nn of nodes.values()) {
        const p = pos.get(nn.id);
        const rx = nn.shape === "stadium" ? NODE_H / 2 : nn.shape === "round" ? 10 : 4;
        const lbl = nn.label.length > 16 ? nn.label.slice(0, 15) + "…" : nn.label;
        svg += '<g transform="translate(' + (p.x - NODE_W / 2) + "," + (p.y - NODE_H / 2) + ')"><rect width="' + NODE_W + '" height="' + NODE_H + '" rx="' + rx + '" class="dui-mnode"/><text x="' + (NODE_W / 2) + '" y="' + (NODE_H / 2 + 4) + '" text-anchor="middle" class="dui-mnode-label">' + dshUiEsc(lbl) + "</text></g>";
    }
    svg += "</svg></div>";
    return svg;
}

// plot 函数图 → SVG 字符串；无有效序列返回 null
function dshUiPlotSvg(node) {
    const width = 460, height = 240, pad = 28;
    const xMin = typeof node.xMin === "number" ? node.xMin : -5;
    const xMax = typeof node.xMax === "number" ? node.xMax : 5;
    const PALETTE = ["#3794ff", "#3fb950", "#d29922", "#f47067", "#bc8cff", "#39c5cf"];
    const series = Array.isArray(node.series) ? node.series : [];
    const compiled = [];
    for (const s of series) {
        const expr = String(s && s.expr != null ? s.expr : "");
        const f = dshUiCompileExpr(expr);
        if (f) compiled.push({ f, expr, label: s && s.label });
    }
    if (!compiled.length) return null;
    let lo = Infinity, hi = -Infinity;
    for (const s of compiled) for (let i = 0; i <= 200; i++) {
        const v = s.f(xMin + ((xMax - xMin) * i) / 200);
        if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) { const mid = Number.isFinite(lo) ? lo : 0; lo = mid - 1; hi = mid + 1; }
    else { const margin = (hi - lo) * 0.08; lo -= margin; hi += margin; }
    const sx = (x) => pad + ((x - xMin) / (xMax - xMin)) * (width - 2 * pad);
    const sy = (y) => height - pad - ((y - lo) / (hi - lo)) * (height - 2 * pad);
    let svg = '<div class="dui-plot-wrap">';
    if (node.title) svg += '<div class="dui-text dui-text-h3">' + dshUiEsc(String(node.title)) + "</div>";
    svg += '<svg viewBox="0 0 ' + width + " " + height + '" width="100%">';
    svg += '<rect x="' + pad + '" y="' + pad + '" width="' + (width - 2 * pad) + '" height="' + (height - 2 * pad) + '" fill="none" stroke="currentColor" stroke-opacity="0.2" rx="6"/>';
    if (lo < 0 && hi > 0) svg += '<line x1="' + pad + '" x2="' + (width - pad) + '" y1="' + sy(0) + '" y2="' + sy(0) + '" stroke="currentColor" stroke-opacity="0.25"/>';
    if (xMin < 0 && xMax > 0) svg += '<line x1="' + sx(0) + '" x2="' + sx(0) + '" y1="' + pad + '" y2="' + (height - pad) + '" stroke="currentColor" stroke-opacity="0.25"/>';
    compiled.forEach((s, i) => {
        const pts = [];
        for (let k = 0; k <= 200; k++) {
            const x = xMin + ((xMax - xMin) * k) / 200;
            const y = s.f(x);
            if (Number.isFinite(y)) pts.push(sx(x) + "," + sy(y));
        }
        svg += '<polyline points="' + pts.join(" ") + '" fill="none" stroke="' + PALETTE[i % PALETTE.length] + '" stroke-width="1.8"/>';
    });
    svg += "</svg>";
    svg += '<div class="dui-plot-legend">';
    compiled.forEach((s, i) => { svg += '<span class="dui-dot" style="background:' + PALETTE[i % PALETTE.length] + '"></span>' + dshUiEsc(s.label ? String(s.label) : s.expr); });
    svg += "</div></div>";
    return svg;
}

function dshUiRenderNode(n, deep) {
    if (n == null) return "";
    const t = n.type || "";
    switch (t) {
        case "text": {
            const size = n.size || "body";
            const cls = "dui-t-" + size + (n.center ? " dui-center" : "");
            return '<div class="' + cls + '">' + dshUiEsc(n.content) + "</div>";
        }
        case "callout": {
            const tone = n.tone || "info";
            const title = n.title ? '<div class="dui-callout-title">' + dshUiEsc(n.title) + "</div>" : "";
            return '<div class="dui-callout dui-co-' + dshUiEsc(tone) + '">' + title + '<div class="dui-callout-content">' + dshUiEsc(n.content) + "</div></div>";
        }
        case "badge": {
            const b = n.tone ? " dui-bd-" + dshUiEsc(n.tone) : "";
            const icon = n.icon ? dshUiEsc(n.icon) + " " : "";
            return '<span class="dui-badge' + b + '">' + icon + dshUiEsc(n.label) + "</span>";
        }
        case "stat": {
            const delta = n.delta ? '<span class="dui-stat-delta ' + (String(n.delta).startsWith("-") ? "dui-delta-down" : "dui-delta-up") + '">' + dshUiEsc(n.delta) + "</span>" : "";
            return '<div class="dui-stat"><span class="dui-stat-label">' + dshUiEsc(n.label) + '</span><span class="dui-stat-value">' + dshUiEsc(n.value) + "</span>" + delta + "</div>";
        }
        case "progress": {
            const v = Math.max(0, Math.min(100, Number(n.value) || 0));
            const vl = n.valueLabel != null ? dshUiEsc(n.valueLabel) : v + "%";
            return '<div class="dui-progress"><div class="dui-progress-label"><span>' + dshUiEsc(n.label || "") + "</span><span>" + vl + '</span></div><div class="dui-progress-bar"><div class="dui-progress-fill" style="width:' + v + '%"></div></div></div>';
        }
        case "table": {
            const cols = (n.columns || []).map((c) => "<th>" + dshUiEsc(c) + "</th>").join("");
            const rows = (n.rows || []).map((r) => "<tr>" + (Array.isArray(r) ? r : []).map((c) => "<td>" + dshUiEsc(c) + "</td>").join("") + "</tr>").join("");
            return '<table class="dui-table"><thead><tr>' + cols + "</tr></thead><tbody>" + rows + "</tbody></table>";
        }
        case "list": {
            const items = Array.isArray(n.items) ? n.items.map((it) => {
                if (typeof it === "string") return "<li>" + dshUiEsc(it) + "</li>";
                if (it && typeof it === "object") {
                    const tt = it.title ? '<div class="dui-list-item-title">' + dshUiEsc(it.title) + "</div>" : "";
                    const dd = it.desc ? '<div class="dui-list-item-desc">' + dshUiEsc(it.desc) + "</div>" : "";
                    return "<li>" + tt + dd + "</li>";
                }
                return "<li>" + dshUiEsc(it) + "</li>";
            }).join("") : "";
            return '<ul class="dui-list">' + items + "</ul>";
        }
        case "keyvalue": {
            const rows = (n.pairs || []).map((p) => "<tr><td>" + dshUiEsc(p.key) + "</td><td>" + dshUiEsc(p.value) + "</td></tr>").join("");
            return '<table class="dui-kv">' + rows + "</table>";
        }
        case "steps": {
            const cur = Number(n.current) || 0;
            const steps = (n.steps || []).map((s, i) => '<div class="dui-step' + (i === cur ? " current" : "") + '"><span class="dui-step-num">' + (i + 1) + '</span><div><div class="dui-step-title">' + dshUiEsc(s.title) + '</div>' + (s.desc ? '<div class="dui-step-desc">' + dshUiEsc(s.desc) + "</div>" : "") + "</div></div>").join("");
            return '<div class="dui-steps">' + steps + "</div>";
        }
        case "divider":
            return '<hr class="dui-divider">';
        case "spacer":
            return '<div class="dui-spacer" style="height:' + (Number(n.size) || 10) + 'px"></div>';
        case "grid": {
            const cols = Math.max(1, Number(n.cols) || 1);
            const inner = (n.items || []).map((i) => "<div>" + dshUiRenderNode(i, deep + 1) + "</div>").join("");
            return '<div class="dui-grid" style="grid-template-columns:repeat(' + cols + ',minmax(0,1fr))">' + inner + "</div>";
        }
        case "row":
            return '<div class="dui-row">' + (n.items || []).map((i) => "<div>" + dshUiRenderNode(i, deep + 1) + "</div>").join("") + "</div>";
        case "col":
            return '<div class="dui-col">' + (n.items || []).map((i) => dshUiRenderNode(i, deep + 1)).join("") + "</div>";
        case "card": {
            const title = n.title ? '<div class="dui-card-title">' + dshUiEsc(n.title) + "</div>" : "";
            return '<div class="dui-card">' + title + (n.items || []).map((i) => dshUiRenderNode(i, deep + 1)).join("") + "</div>";
        }
        case "link":
            return n.href ? '<a class="dui-link" href="' + dshUiEsc(n.href) + '" target="_blank" rel="noreferrer">' + dshUiEsc(n.label || n.href) + "</a>" : "<span>" + dshUiEsc(n.label || "") + "</span>";
        case "json":
            return '<div class="dui-json">' + dshUiEsc(typeof n.value === "string" ? n.value : JSON.stringify(n.value, null, 2)) + "</div>";
        case "code":
            return '<div class="dui-codeblock">' + dshUiEsc(n.code) + "</div>";
        case "copy": {
            const label = n.label || "复制";
            return '<span class="dui-copy" data-copy="' + dshUiEsc(n.text || "") + '" data-label="' + dshUiEsc(label) + '" title="点击复制">' + dshUiEsc(label) + " 📋</span>";
        }
        case "tabs": {
            const tabs = n.tabs || [];
            const heads = tabs.map((tb, i) => '<span class="dui-tab' + (i === 0 ? " active" : "") + '" data-idx="' + i + '">' + dshUiEsc(tb.label) + "</span>").join("");
            const bodies = tabs.map((tb, i) => '<div class="dui-tab-panel" data-idx="' + i + '" style="' + (i === 0 ? "" : "display:none") + '">' + (tb.items || []).map((x) => dshUiRenderNode(x, deep + 1)).join("") + "</div>").join("");
            return '<div class="dui-tabs"><div class="dui-tab-head">' + heads + "</div>" + bodies + "</div>";
        }
        case "accordion": {
            const items = (n.items || []).map((a) => "<details><summary>" + dshUiEsc(a.title) + '</summary><div class="dui-acc-body">' + (a.items || []).map((i) => dshUiRenderNode(i, deep + 1)).join("") + "</div></details>").join("");
            return '<div class="dui-acc">' + items + "</div>";
        }
        case "timeline": {
            const items = (n.items || []).map((it) => '<div class="dui-tl-item"><span class="dui-tl-dot"></span><div><span class="dui-tl-title">' + dshUiEsc(it.title) + "</span>" + (it.time ? '<span class="dui-tl-time">' + dshUiEsc(it.time) + "</span>" : "") + (it.desc ? '<div class="dui-tl-desc">' + dshUiEsc(it.desc) + "</div>" : "") + "</div></div>").join("");
            return '<div class="dui-timeline">' + items + "</div>";
        }
        case "chart": {
            const data = n.data || [];
            const max = Math.max(1, ...data.map((d) => Math.abs(Number(d.value) || 0)));
            const bars = data.map((d) => {
                const v = Number(d.value) || 0;
                const w = Math.max(2, Math.round((Math.abs(v) / max) * 100));
                const color = d.color || "";
                return '<div class="dui-bar-row"><span class="dui-bar-label">' + dshUiEsc(d.label) + '</span><div class="dui-bar-track"><div class="dui-bar-fill" style="width:' + w + "%;" + (color ? "background:" + dshUiEsc(color) : "") + '"></div></div><span class="dui-bar-val">' + v + "</span></div>";
            }).join("");
            return '<div class="dui-chart">' + bars + "</div>";
        }
        case "button":
        case "input":
        case "textarea":
        case "select":
        case "checkbox":
        case "switch":
        case "slider":
        case "radio":
        case "submit":
        case "quiz": {
            const label = n.label || n.title || n.question || "";
            const extra = n.content ? " — " + n.content : "";
            return '<span class="dui-ro-input">🔒 ' + dshUiEsc(label) + dshUiEsc(extra) + "</span>";
        }
        case "mermaid": {
            const svg = dshUiMermaidSvg(n.code);
            return svg || '<div class="dui-callout dui-co-info"><div class="dui-callout-title">Mermaid 图</div><div class="dui-callout-content">' + dshUiEsc(n.code || "") + "</div></div>";
        }
        case "plot": {
            const svg = dshUiPlotSvg(n);
            return svg || '<div class="dui-callout dui-co-info"><div class="dui-callout-title">函数图</div><div class="dui-callout-content">该组件无法在本地渲染（表达式不支持或超出白名单）。</div></div>';
        }
        case "scene3d":
            return '<div class="dui-callout dui-co-info"><div class="dui-callout-title">3D 场景</div><div class="dui-callout-content">该组件仅在网页版渲染。</div></div>';
        case "avatar":
            return '<span class="dui-badge">👤 ' + dshUiEsc(n.name || "") + "</span>";
        case "breadcrumb":
            return '<div class="dui-note">' + (n.items || []).map((i) => dshUiEsc(i)).join(" › ") + "</div>";
        case "file-tree": {
            const renderTree = (items) => '<ul class="dui-list">' + (items || []).map((it) => "<li>" + (it.type === "dir" ? "📁" : "📄") + " " + dshUiEsc(it.name) + (it.children ? renderTree(it.children) : "") + "</li>").join("") + "</ul>";
            return renderTree(n.items);
        }
        default:
            return '<div class="dui-json">' + dshUiEsc(JSON.stringify(n, null, 2)) + "</div>";
    }
}
function dshUiRenderSpec(spec) {
    const title = spec.title ? '<div class="dui-title">' + dshUiEsc(spec.title) + "</div>" : "";
    const gap = Number(spec.gap) || 10;
    const items = (spec.items || []).map((i) => dshUiRenderNode(i, 0)).join("");
    return '<div class="dui-wrap" style="gap:' + gap + 'px">' + title + items + "</div>";
}

/* ====================================================================
 * V012 协议层（对齐 dsh-vscode src/connection/{browser-auth,auth,client,remote}.ts）
 * —— 双协议：legacy(0.1.1-rc.x) 与 v012(0.1.2-alpha.4+) 自动探测切换。
 * 规约：v012 = /api/<ns>/<method> 斜杠端点 + payload={args} 信封 + 鉴权 cookie；
 *       WS 走 /api/remote.mux 帧协议（open/cancel ↔ item/end/error）。
 * ================================================================== */

/* ==== AUTH-PURE-BEGIN — v012 铸 cookie 纯函数区（回归：node scripts/auth-regress.mjs） ==== */
const AUTH_COOKIE_PREFIX = "dsh-auth-";
const AUTH_SECRET_RECORD = /browser-session:[\s\S]*?secret:\s*([A-Za-z0-9_-]+)/;
const AUTH_COOKIE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000; // 远低于服务器 30 天上限
const AUTH_SECRET_BYTES = 32;

function authB64u(buf) { return Buffer.from(buf).toString("base64url"); }

/** cookie 权威串（audience）：DSH 0.3+ 按协议区分——https 用 origin（如 https://host:port），
 *  http 保留 authority（host:port）；cookie 名与 payload.authority 都用它。 */
function authAuthorityOf(baseUrl) {
    const u = new URL(baseUrl);
    return u.protocol === "https:" ? u.origin : u.host;
}

/** 从 credentials.yaml 解析 browser-session 32B 签名密钥 */
function authReadSecret(credentialsPath) {
    let text;
    try { text = require("fs").readFileSync(credentialsPath, "utf8"); } catch (_e) { return undefined; }
    const m = AUTH_SECRET_RECORD.exec(text);
    if (!m) return undefined;
    const secret = Buffer.from(m[1], "base64url");
    return secret.byteLength === AUTH_SECRET_BYTES ? secret : undefined;
}

/** 铸签名 cookie：name = "dsh-auth-"+b64u(sha256(authority))；value = v1.<payload>.<hmac> */
function authMintCookie(authority, secret) {
    const name = AUTH_COOKIE_PREFIX + authB64u(crypto.createHash("sha256").update(authority).digest());
    const issuedAt = Date.now() - 1000; // 容忍时钟偏移（issuedAt <= now）
    const body = authB64u(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + AUTH_COOKIE_LIFETIME_MS })));
    const value = `v1.${body}.${authB64u(crypto.createHmac("sha256", secret).update(body).digest())}`;
    return { name, value };
}

/** 完整路径：credentials → secret → "name=value" 串 */
function authMintFromCredentials(baseUrl, credentialsPath) {
    const secret = authReadSecret(credentialsPath);
    if (!secret) return undefined;
    const minted = authMintCookie(authAuthorityOf(baseUrl), secret);
    return `${minted.name}=${minted.value}`;
}
/* ==== AUTH-PURE-END ==== */

/** 鉴权链：手动 token(设置项) → 铸 cookie(credentials 持久密钥) → 日志捞启动 token 兑换。 */
class DshAuth {
    constructor(opts) {
        this.opts = opts || {}; // { getManualToken, home }
        this.cookie = undefined; // undefined=未获取; ""=无鉴权服务器
        this.inFlight = null;
    }
    get hasCookie() { return this.cookie !== undefined; }
    cookieHeader() { return this.cookie ? { cookie: this.cookie } : {}; }
    invalidate() { this.cookie = undefined; }
    /** GET /?token= → set-cookie（旧服务器无鉴权则置空串） */
    async exchange(baseUrl, token) {
        try {
            const u = new URL("/", new URL(baseUrl));
            u.searchParams.set("token", token);
            const res = await dshRequest({ url: u.toString(), method: "GET", throw: false }, this.opts.ca);
            const sc = res.headers && (res.headers["set-cookie"] || res.headers["Set-Cookie"]);
            if (sc) { this.cookie = String(sc).split(";")[0].trim(); return true; }
            if (res.status === 200 || res.status === 302) { this.cookie = ""; return true; }
            return false;
        } catch (_e) { return false; }
    }
    /** 日志尾捞启动 token（自家服务 / ~/.dsh / 安装目录下的最新 .log）。
     *  两个实测坑：①只扫 ~/.dsh 会漏掉启动器写的 <安装目录>/logs（本机就在 ~/dsh/logs）；
     *  ②一个文件里可能有多轮启动的 token，取第一个往往已过期 → 取**最后**一个。 */
    async discoverToken() {
        const fs = require("fs");
        const path = require("path");
        const home = this.opts.home || "";
        const dirs = [
            path.join(home, ".dsh", "logs"),
            path.join(home, ".dsh"),
            path.join(home, "dsh", "logs"),                 // 本机部署形态（启动器每轮日志写这里）
            path.join(home, "dsh"),
            path.join(home, "deepseek-harness", "logs"),
            path.join(home, "deepseek-harness"),
        ];
        const candidates = [];
        for (const dir of dirs) {
            try {
                for (const n of fs.readdirSync(dir)) {
                    if (!n.endsWith(".log")) continue;
                    const p = path.join(dir, n);
                    candidates.push({ path: p, mtime: fs.statSync(p).mtimeMs });
                }
            } catch (_e) { /* best effort */ }
        }
        candidates.sort((a, b) => b.mtime - a.mtime);
        for (const cand of candidates) {
            const file = cand.path;
            try {
                const st = fs.statSync(file);
                const fh = fs.openSync(file, "r");
                const start = Math.max(0, st.size - 262144);
                const buf = Buffer.alloc(st.size - start);
                fs.readSync(fh, buf, 0, buf.length, start);
                fs.closeSync(fh);
                const ms = [...buf.toString("utf8").matchAll(/token=([A-Za-z0-9_-]+)/g)];
                if (ms.length) return ms[ms.length - 1][1];
            } catch (_e) { /* next */ }
        }
        return undefined;
    }
    /** 确保拿到 cookie（并发去重）。false=所有来源都失败。 */
    ensureCookie(baseUrl) {
        if (this.cookie !== undefined) return Promise.resolve(true);
        if (this.inFlight) return this.inFlight;
        this.inFlight = (async () => {
            // 1. 手动 token（显式用户意图优先）
            const manual = (this.opts.getManualToken ? this.opts.getManualToken() : "") || "";
            if (manual && (await this.exchange(baseUrl, manual.trim()))) return true;
            // 2. 铸 cookie：零配置、跨服务器重启有效（alpha.5 主通道）
            const minted = authMintFromCredentials(baseUrl, require("path").join(this.opts.home || "", ".dsh", ".credentials.yaml"));
            if (minted) { this.cookie = minted; return true; }
            // 3. 日志 token 兑换（pre-alpha.5 / 异机启动）
            const token = await this.discoverToken();
            if (token && (await this.exchange(baseUrl, token))) return true;
            return false;
        })().finally(() => { this.inFlight = null; });
        return this.inFlight;
    }
}

/** v012 能力探测（对齐 dsh-vscode protocol.ts detectFlavor）：
 *  v012 探针 = session/list + {args}；401/403 也证明是 v012（要先鉴权）。
 *  不中再探 legacy 点端点；host.describe 兜底极老版本。 */
async function detectFlavor(baseUrl, timeoutMs = 3000, ca) {
    const probe = async (method, envelope) => {
        try {
            const res = await withTimeout(dshRequest({
                url: `${baseUrl}/api/${method}`,
                method: "POST",
                contentType: "application/json",
                body: JSON.stringify(envelope),
                throw: false,
                headers: { accept: "application/json" },
            }, ca), timeoutMs);
            let json = null;
            try { json = typeof res.json === "function" ? res.json : JSON.parse(res.text || "null"); } catch (_e) { /* 非 JSON 也算探测信息 */ }
            return { status: res.status, json };
        } catch (_e) { return null; }
    };
    const p1 = await probe("session/list", { type: "client-request", rpcId: rpcId(), method: "session/list", payload: { args: {} } });
    if (p1) {
        if (p1.status === 401 || p1.status === 403) return { flavor: "v012", needsAuth: true };
        if (p1.status === 200 && p1.json && p1.json.type === "server-response") return { flavor: "v012", needsAuth: false };
    }
    const p2 = await probe("session.list", { type: "client-request", rpcId: rpcId(), method: "session.list", payload: {} });
    if (p2 && p2.status === 200 && p2.json && p2.json.type === "server-response") return { flavor: "legacy", needsAuth: false };
    const p3 = await probe("host.describe", { type: "client-request", rpcId: rpcId(), method: "host.describe", payload: {} });
    if (p3 && p3.status === 200 && p3.json && p3.json.type === "server-response") return { flavor: "legacy", needsAuth: false };
    return undefined; // 服务不在 / 不是 DSH
}

/** 竞速超时包装（requestUrl 无原生超时） */
function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_res, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

/* ==== TRANSPORT-PURE-BEGIN — 自定义服务器地址 / HTTPS / 私有 CA（回归：node scripts/transport-regress.mjs） ==== */
/** 规范化用户填写的服务器地址：去空白/尾部斜杠；无协议时补 http://；非法返回 ""。 */
function normalizeServerUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "http://" + s;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        if (!u.hostname) return "";
        return (u.protocol + "//" + u.host + u.pathname.replace(/\/+$/u, "")).replace(/\/+$/u, "");
    } catch (_e) {
        return "";
    }
}

/** 是否使用 Node 原生 http/https 通道：https、私有 CA、或非回环自定义地址。
 *  默认本机 http://127.0.0.1 仍走 Obsidian requestUrl（既有行为与回归桩不变）。 */
function shouldUseNodeHttp(url, ca) {
    if (ca) return true;
    const s = String(url || "");
    if (/^https:/i.test(s)) return true;
    return !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(s);
}

/** Node http/https 请求（支持 ca；默认严格校验证书，不关闭 rejectUnauthorized）。 */
function nodeHttpRequest(opts, ca) {
    return new Promise((resolve, reject) => {
        const u = new URL(String(opts.url || ""));
        const isHttps = u.protocol === "https:";
        const lib = isHttps ? https : http;
        const method = opts.method || "GET";
        const headers = { ...(opts.headers || {}) };
        const body = opts.body != null ? String(opts.body) : undefined;
        if (opts.contentType) headers["content-type"] = opts.contentType;
        if (body !== undefined) headers["content-length"] = Buffer.byteLength(body);
        const reqOpts = {
            hostname: u.hostname.replace(/^\[|\]$/gu, ""),
            port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
            path: u.pathname + u.search,
            method,
            headers,
        };
        if (isHttps && ca) reqOpts.ca = ca;
        const req = lib.request(reqOpts, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let parsed;
                let parsedOnce = false;
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    text,
                    // 与 Obsidian requestUrl 同形：json 是已解析的值（非函数）；非法 JSON 时为 undefined
                    get json() {
                        if (!parsedOnce) {
                            parsedOnce = true;
                            try { parsed = JSON.parse(text); } catch (_e) { parsed = undefined; }
                        }
                        return parsed;
                    },
                });
            });
            res.on("error", reject);
        });
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

/** 统一请求入口：默认走 Obsidian requestUrl；https/私有 CA/自定义地址走 Node 原生通道。 */
async function dshRequest(opts, ca) {
    if (!shouldUseNodeHttp(opts && opts.url, ca)) return requestUrl(opts);
    return nodeHttpRequest(opts, ca);
}
/* ==== TRANSPORT-PURE-END ==== */

/* ==== LINK-PURE-BEGIN — 聊天内 wikilink 点击解析（回归：node scripts/link-regress.mjs） ==== */
/** 判断事件是否点在聊天内 wikilink（a.internal-link）上；返回 {href, newLeaf} 或 null。
 *  左键：ctrl/meta 新标签；中键（auxclick button=1）：新标签；右键与其他按键忽略。
 *  data-href 优先（Obsidian 原始目标，含别名/锚点，不做解码）；href 兜底（做 URI 解码）。 */
function wikilinkClickTarget(event) {
    if (!event) return null;
    const type = event.type || "click";
    const button = typeof event.button === "number" ? event.button : 0;
    if (type === "auxclick") {
        if (button !== 1) return null;
    } else if (type === "click") {
        if (button !== 0) return null;
    } else {
        return null;
    }
    const target = event.target;
    const anchor = target && typeof target.closest === "function" ? target.closest("a.internal-link") : null;
    if (!anchor) return null;
    const attr = (name) => (anchor.getAttribute ? anchor.getAttribute(name) : null);
    let href = String(attr("data-href") || "").trim();
    if (!href) {
        href = String(attr("href") || "").trim();
        if (href) {
            try { href = decodeURIComponent(href); } catch (_e) { /* 保留原值 */ }
        }
    }
    if (!href) return null;
    return { href, newLeaf: type === "auxclick" ? true : !!(event.ctrlKey || event.metaKey) };
}

const WIKILINK_TEXT_RE = /\[\[([^\[\]\n]+?)\]\]/g;

/** 兜底渲染：MarkdownRenderer 没把 [[target|alias]] 转成 internal-link 时（实测会发生），
 *  扫描文本节点手工转 a.internal-link。跳过 A/CODE/PRE/SCRIPT/STYLE/TEXTAREA 与 dsh-ui 卡片
 *  （dui-* 由 JSON 直出，不应二次转换）。返回转换数量。doc 提供 createTextNode/createElement。 */
function wikilinkFallbackRender(root, doc) {
    if (!root || !doc || typeof doc.createElement !== "function") return 0;
    const SKIP_TAGS = { A: 1, CODE: 1, PRE: 1, SCRIPT: 1, STYLE: 1, TEXTAREA: 1 };
    const skipEl = (el) => {
        for (let n = el; n; n = n.parentNode) {
            if (n.nodeType !== 1) continue;
            if (SKIP_TAGS[n.tagName]) return true;
            const cls = typeof n.className === "string" ? n.className : "";
            if (/(^|\s)dui-/.test(cls)) return true;
        }
        return false;
    };
    let count = 0;
    const convert = (node) => {
        const text = String(node.nodeValue || "");
        re2.lastIndex = 0;
        if (!re2.test(text)) return;
        re2.lastIndex = 0;
        const frag = doc.createDocumentFragment();
        let last = 0;
        let m;
        while ((m = re2.exec(text))) {
            if (m.index > last) frag.appendChild(doc.createTextNode(text.slice(last, m.index)));
            const inner = m[1];
            const pipe = inner.indexOf("|");
            const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
            const label = (pipe >= 0 ? inner.slice(pipe + 1).trim() : target) || target;
            if (target) {
                const a = doc.createElement("a");
                a.className = "internal-link";
                a.setAttribute("data-href", target);
                a.setAttribute("href", target);
                a.textContent = label;
                frag.appendChild(a);
                count++;
            } else {
                frag.appendChild(doc.createTextNode(m[0]));
            }
            last = m.index + m[0].length;
        }
        if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
        if (node.parentNode) node.parentNode.replaceChild(frag, node);
    };
    const re2 = WIKILINK_TEXT_RE;
    const visit = (node) => {
        const kids = Array.prototype.slice.call(node.childNodes || []);
        for (const child of kids) {
            if (child.nodeType === 3) convert(child);
            else if (child.nodeType === 1 && !skipEl(child)) visit(child);
        }
    };
    visit(root);
    return count;
}

/** 渲染前改写：把 [[target|alias]] 转成 <a class="internal-link" data-href=...>（跳过围栏/行内代码）。
 *  解决 Obsidian MarkdownRenderer 对无别名 [[note]] 留原文的问题；postProcess 的 fallback 仍兜底。 */
function rewriteWikilinksInMarkdown(md) {
    const src = String(md == null ? "" : md);
    if (!src.includes("[[")) return src;
    const escAttr = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const escText = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const lines = src.split("\n");
    let inFence = false;
    const out = [];
    for (const line of lines) {
        if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; out.push(line); continue; }
        if (inFence || !line.includes("[[")) { out.push(line); continue; }
        const parts = line.split(/(`+[^`]*`+)/g);
        for (let i = 0; i < parts.length; i++) {
            if (i % 2 === 1) continue;
            parts[i] = parts[i].replace(/\[\[([^\[\]\n]+?)\]\]/g, (m, inner) => {
                const pipe = inner.indexOf("|");
                const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
                const label = (pipe >= 0 ? inner.slice(pipe + 1).trim() : target) || target;
                if (!target) return m;
                return '<a class="internal-link" data-href="' + escAttr(target) + '" href="' + escAttr(target) + '">' + escText(label) + "</a>";
            });
        }
        out.push(parts.join(""));
    }
    return out.join("\n");
}

/** DSH 引用格式（对齐 dsh-client-ui-primitives formatQuoteText）：每行前加 "> "（空行也是 "> "）。
 *  发送后在 DSH 侧被 message-quotes 规则识别为引用块；去掉尾部换行避免多出空引用行。 */
function formatQuoteText(text, source) {
    const s = String(text == null ? "" : text).replace(/\r\n?/gu, "\n").replace(/\n+$/u, "");
    if (!s.trim()) return "";
    let out = s.split("\n").map((line) => "> " + line).join("\n");
    const src = String(source == null ? "" : source).trim();
    if (src) out += "\n>\n> — " + src;
    return out;
}
/** 笔记文件引用：只生成隐式位置信息行（文件 + 精确行:列 + 字数），不含原文，由 DSH 自行读取。
 *  from/to 为 Obsidian 编辑器的 0-based {line, ch}；显示为 1-based 行:列。
 *  alias 为 frontmatter aliases 的首个别名；空则输出 [[path]]，非空输出 [[path|alias]]。 */
function formatNoteReference(filePath, alias, from, to, charCount) {
    const p = String(filePath == null ? "" : filePath).replace(/^\/+/, "");
    if (!p) return "";
    const al = String(alias == null ? "" : alias).replace(/[|\]]/g, "").trim();
    const link = al ? `[[${p}|${al}]]` : `[[${p}]]`;
    const l1 = (Number(from && from.line) || 0) + 1;
    const c1 = (Number(from && from.ch) || 0) + 1;
    const l2 = (Number(to && to.line) || 0) + 1;
    const c2 = (Number(to && to.ch) || 0) + 1;
    const range = l1 === l2 ? `L${l1}:C${c1}-C${c2}` : `L${l1}:C${c1}-L${l2}:C${c2}`;
    return `> 引用 ${link} ${range} · ${Math.max(0, Number(charCount) || 0)} 字`;
}
/** 取 frontmatter aliases 的第一个非空别名（支持数组或逗号分隔字符串）。 */
function noteAliasOf(app, file) {
    try {
        const cache = app && app.metadataCache && app.metadataCache.getFileCache ? app.metadataCache.getFileCache(file) : null;
        const fm = cache && cache.frontmatter ? cache.frontmatter : null;
        if (!fm) return "";
        const a = fm.aliases !== undefined ? fm.aliases : fm.alias;
        if (Array.isArray(a)) { const hit = a.find((x) => x != null && String(x).trim()); return hit != null ? String(hit).trim() : ""; }
        if (typeof a === "string") { const hit = a.split(/[,，]/).map((x) => x.trim()).find(Boolean); return hit || ""; }
        return a != null ? String(a).trim() : "";
    } catch (_e) { return ""; }
}
/* ==== LINK-PURE-END ==== */

/** v012 流桥：单条 /api/remote.mux WS + 帧协议（open/cancel ↔ item/end/error），
 *  对上层合成 legacy 形状的 {rpcId, payload:{type,...}} 帧 —— 视图订阅代码零改动。
 *  帧解析复用插件里已有的手写 WS 客户端思路（握手不带 Origin、客户端帧必须 mask）。 */
/* ==== V012-PURE-BEGIN — v012 流桥（回归：node scripts/auth-regress.mjs） ==== */
class V012Mux {
    constructor(opts) {
        this.opts = opts; // { port | baseUrl, ca, getCookie, onFrame, onReady, onBroken }
        this.stopped = false;
        this.ws = null;
        this.buf = Buffer.alloc(0);
        this.streams = new Map();
        this.pendingOpens = [];
        this.nextStreamId = 0;
        this.clientId = undefined; // $events ready
        this.desiredFollow = undefined;
        this.reconnectTimer = null;
        this.backoffMs = 1000;
    }
    get eventsClientId() { return this.clientId; }
    start() { this.stopped = false; this.connect(); }
    stop() {
        this.stopped = true;
        if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
        this.teardown("stopped");
    }
    /** 跟随当前会话（legacy 全广播无此概念；v012 必须显式 follow） */
    follow(sessionId) {
        this.desiredFollow = sessionId || undefined;
        if (sessionId && this.ws) this.openFollow(sessionId);
    }
    /** 一次性历史尾页（session.history 首屏）：session/follow 快照帧 */
    snapshotOnce(sessionId, maxMessages, timeoutMs = 10000) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => { if (settled) return; settled = true; handle.cancel(); clearTimeout(timer); resolve(value); };
            const timer = setTimeout(() => finish({ entries: [], hasMore: false }), timeoutMs);
            const handle = this.openStream("session/follow",
                { request: { address: { kind: "session", sessionId }, ...(maxMessages !== undefined ? { maxMessages } : {}) } },
                {
                    onItem: (value) => {
                        if (value && value.type === "snapshot") {
                            finish({
                                entries: (value.records || []).map((r) => ({ event: r.event, view: r.view })),
                                hasMore: !!value.hasMore,
                                projections: value.projections,
                                cursor: value.cursor,
                            });
                        }
                    },
                    onError: () => finish({ entries: [], hasMore: false }),
                });
        });
    }
    /** 一次性工作区基线：workspace/follow baseline 帧 */
    workspacesOnce(timeoutMs = 10000) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => { if (settled) return; settled = true; handle.cancel(); clearTimeout(timer); resolve(value); };
            const timer = setTimeout(() => finish({ items: [] }), timeoutMs);
            const handle = this.openStream("workspace/follow", {}, {
                onItem: (value) => {
                    if (value && value.type === "baseline") finish({ items: (value.value && value.value.items) || [], archivedSessionIds: (value.value && value.value.archivedSessionIds) || [] });
                },
                onError: () => finish({ items: [] }),
            });
        });
    }
    /** 开（或排队）一条逻辑流 */
    openStream(endpoint, args, cbs) {
        const streamId = "s" + (this.nextStreamId++);
        this.streams.set(streamId, { onItem: cbs.onItem, onEnd: cbs.onEnd || (() => {}), onError: cbs.onError || (() => {}) });
        if (this.ws) {
            this.sendJson({ type: "open", streamId, endpoint, payload: { args } });
        } else {
            this.pendingOpens.push({ streamId, endpoint, args });
        }
        return {
            cancel: () => {
                this.streams.delete(streamId);
                this.pendingOpens = this.pendingOpens.filter((p) => p.streamId !== streamId);
                if (this.ws) this.sendJson({ type: "cancel", streamId });
            },
        };
    }
    connect() {
        if (this.stopped) return;
        this.teardown("reconnect");
        const base = this.opts.baseUrl || ("http://127.0.0.1:" + this.opts.port);
        const u = new URL(base);
        const isHttps = u.protocol === "https:";
        const lib = isHttps ? require("https") : http;
        const port = u.port ? Number(u.port) : (isHttps ? 443 : 80);
        const key = crypto.randomBytes(16).toString("base64");
        const headers = {
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Key": key,
            "Sec-WebSocket-Version": "13",
            Host: u.host,
            // 故意不带 Origin —— 规避 DSH isTrustedApiRequest 的 origin 检查（同 legacy 桥）
        };
        const cookie = this.opts.getCookie ? this.opts.getCookie() : undefined;
        if (cookie) headers.Cookie = cookie; // v012 鉴权：WS 升级也要 cookie
        this.buf = Buffer.alloc(0);
        const reqOpts = { hostname: u.hostname.replace(/^\[|\]$/gu, ""), port, path: "/api/remote.mux", headers };
        if (isHttps && this.opts.ca) reqOpts.ca = this.opts.ca;
        const req = lib.request(reqOpts);
        req.on("upgrade", (res, socket, head) => {
            this.ws = { req, socket };
            this.backoffMs = 1000;
            this.buf = Buffer.concat([this.buf, Buffer.from(head || [])]);
            socket.on("data", (chunk) => this.onData(chunk));
            socket.on("close", () => this.onDown("ws:close"));
            socket.on("error", () => this.onDown("ws:err"));
            this.openPersistentStreams();
            for (const p of this.pendingOpens) this.sendJson({ type: "open", streamId: p.streamId, endpoint: p.endpoint, payload: { args: p.args } });
            this.pendingOpens = [];
            if (this.opts.onReady) this.opts.onReady();
        });
        req.on("response", (res) => {
            console.error("[dsh-native v012] mux 握手失败:", res.statusCode);
            res.resume();
            req.destroy();
            this.scheduleReconnect();
        });
        req.on("error", (e) => {
            console.error("[dsh-native v012] mux request error:", e && e.message);
            this.scheduleReconnect();
        });
        req.end();
    }
    onData(chunk) {
        this.buf = Buffer.concat([this.buf, chunk]);
        let buf = this.buf;
        while (buf.length >= 2) {
            const b0 = buf[0], b1 = buf[1];
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f;
            let offset = 2;
            if (len === 126) {
                if (buf.length < 4) break;
                len = buf.readUInt16BE(2); offset = 4;
            } else if (len === 127) {
                if (buf.length < 10) break;
                len = buf.readUInt32BE(6); offset = 10;
            }
            if (buf.length < offset + len) break;
            const payload = buf.slice(offset, offset + len);
            buf = buf.slice(offset + len);
            if (opcode === 0x1 || opcode === 0x2) this.dispatchJson(payload.toString("utf8"));
            else if (opcode === 0x8) { this.onDown("ws:close-frame"); return; }
            else if (opcode === 0x9) this.wsSend(0xa, payload);
        }
        this.buf = buf;
    }
    dispatchJson(text) {
        let frame;
        try { frame = JSON.parse(text); } catch (_e) { return; }
        if (!frame || typeof frame !== "object") return;
        if (frame.type === "item" || frame.type === "end" || frame.type === "error") {
            const entry = this.streams.get(frame.streamId);
            if (!entry) return;
            if (frame.type === "item") entry.onItem(frame.value);
            else if (frame.type === "end") { this.streams.delete(frame.streamId); entry.onEnd(); }
            else { this.streams.delete(frame.streamId); entry.onError({ code: String((frame.error && frame.error.code) || "stream-error"), message: String((frame.error && frame.error.message) || "stream error") }); }
            return;
        }
        console.warn("[dsh-native v012] 未预期帧类型:", frame.type);
    }
    openPersistentStreams() {
        // 旧代句柄随 socket 一起死了：全部丢弃重开
        for (const h of [this._ctl, this._wsp, this._evt, this._flw]) { try { h && h.cancel(); } catch (_e) {} }
        this._ctl = this.openStream("session/control", {}, { onItem: (v) => this.onControl(v), onError: () => {} });
        this._wsp = this.openStream("workspace/follow", {}, { onItem: () => {}, onError: () => {} });
        this._evt = this.openStream("$events", {}, { onItem: (v) => this.onRemoteEvent(v), onError: () => {} });
        if (this.desiredFollow) this.openFollow(this.desiredFollow);
    }
    openFollow(sessionId) {
        if (this._flw) { try { this._flw.cancel(); } catch (_e) {} }
        this._flw = this.openStream("session/follow",
            { request: { address: { kind: "session", sessionId } } },
            {
                onItem: (v) => {
                    if (v && v.type === "event" && v.event) {
                        this.emit({ rpcId: "", payload: { type: "session/event", sessionId, event: v.event, ...(v.view !== undefined ? { view: v.view } : {}) } });
                    }
                    // snapshot 帧是 REST 历史的事，这里忽略
                },
                onError: () => console.warn(`[dsh-native v012] follow 错误: ${sessionId}`),
            });
    }
    onControl(value) {
        if (!value || typeof value !== "object") return;
        if (value.type === "baseline") {
            const queues = (value.value && value.value.queues) || {};
            for (const sid of Object.keys(queues)) this.emitQueue(sid, queues[sid]);
            const projections = (value.value && value.value.projections) || {};
            for (const sid of Object.keys(projections)) {
                const values = (projections[sid] && projections[sid].values) || {};
                for (const key of Object.keys(values)) {
                    this.emit({ rpcId: "", payload: { type: "session/projection", sessionId: sid, key, value: values[key] } });
                }
            }
            return;
        }
        if (value.type === "queue") { this.emitQueue(value.sessionId, value.items || []); return; }
        if (value.type === "projection") {
            this.emit({ rpcId: "", payload: { type: "session/projection", sessionId: value.sessionId, key: value.key, value: value.value } });
        }
    }
    emitQueue(sessionId, items) {
        const normalized = items.map((raw) => ({
            id: String((raw && raw.id) || ""),
            placement: String((raw && raw.placement) || "queued"),
            content: (raw && raw.message && raw.message.content) || (raw && raw.content) || [],
        }));
        this.emit({ rpcId: "", payload: { type: "session/queue", sessionId, items: normalized } });
    }
    onRemoteEvent(value) {
        if (!value || typeof value !== "object") return;
        if (value.type === "ready") { this.clientId = value.clientId; return; }
        if (value.type === "emit") {
            // api-session/* 取代 legacy host/* —— 会话列表刷新信号（视图暂不消费，留口）
            return;
        }
        if (value.type === "waterfall") {
            if (value.event === "approval/request") {
                const req = value.request || {};
                this.emit({
                    rpcId: value.eventId,
                    payload: {
                        type: "approval/requested",
                        sessionId: value.agentId,
                        approvalId: value.eventId,
                        toolName: req.toolName,
                        reason: req.reason,
                        ...(req.callId ? { callId: String(req.callId) } : {}),
                    },
                });
                return;
            }
            if (value.event === "user-questions/request") {
                this.emit({
                    rpcId: value.eventId,
                    payload: { type: "question/requested", sessionId: value.agentId, questions: (value.request && value.request.questions) || [] },
                });
            }
            return;
        }
        if (value.type === "cancel") {
            this.emit({ rpcId: value.eventId, payload: { type: "approval/resolved", approvalId: value.eventId, outcome: "other" } });
            this.emit({ rpcId: value.eventId, payload: { type: "question/resolved", questionRpcId: value.eventId } });
        }
    }
    emit(frame) { if (this.opts.onFrame) this.opts.onFrame(frame); }
    /** socket 断开统一走重连（scheduleReconnect 内含 teardown + 退避） */
    onDown(_reason) {
        this.scheduleReconnect();
    }
    scheduleReconnect() {
        if (this.stopped || this.reconnectTimer) return;
        const wait = this.backoffMs;
        this.backoffMs = Math.min(this.backoffMs * 2, 15000);
        this.teardown("broken");
        this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, wait);
    }
    teardown(reason) {
        const ws = this.ws;
        this.ws = null;
        if (ws) {
            try { if (ws.socket) ws.socket.destroy(); if (ws.req) ws.req.destroy(); } catch (_e) { /* ignore */ }
        }
        const dead = [...this.streams.values()];
        this.streams.clear();
        this.pendingOpens = [];
        for (const e of dead) e.onError({ code: "stream/socket-closed", message: `remote.mux closed (${reason})` });
        if (this.opts.onBroken) this.opts.onBroken();
    }
    sendJson(frame) {
        if (!this.ws || !this.ws.socket) return;
        this.wsSend(0x1, JSON.stringify(frame));
    }
    wsSend(opcode, data) {
        if (!this.ws || !this.ws.socket) return;
        const sock = this.ws.socket;
        const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        const len = payload.length;
        let header;
        if (len < 126) header = Buffer.from([0x80 | opcode, 0x80 | len]);
        else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x80 | opcode; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.alloc(10);
            header[0] = 0x80 | opcode; header[1] = 0x80 | 127;
            header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6);
        }
        const mask = crypto.randomBytes(4);
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
        try { sock.write(Buffer.concat([header, mask, masked])); } catch (_e) { /* ignore */ }
    }
}
/* ==== V012-PURE-END ==== */

class DshApi {
    constructor(baseUrl, opts) {
        this.baseUrl = baseUrl.replace(/\/+$/u, "");
        this.ca = opts && opts.ca;
        // ---- v012 双协议状态 ----
        this.flavor = "legacy"; // "legacy" | "v012"
        this.auth = null; // DshAuth（plugin 注入）
        this.mux = null; // V012Mux（plugin 注入；workspace.list/session.history 用）
        this.historyCursor = new Map(); // sessionId → follow cursor（session/page 上界）
    }
    setFlavor(flavor) {
        this.flavor = flavor;
        this.historyCursor.clear();
    }
    bindAuth(auth) { this.auth = auth; }
    bindMux(mux) { this.mux = mux; }

    async call(method, payload = {}) {
        if (this.flavor === "v012") return this.v012Call(method, payload);
        return this.legacyCall(method, payload);
    }

    /** legacy(0.1.1-rc.x)：点端点 + payload 原样 + 无鉴权。 */
    async legacyCall(method, payload = {}) {
        // 用 Obsidian 的 requestUrl 而不是原生 fetch：renderer 进程的 fetch 受 CSP 限制
        // (默认 connect-src 不含 http://127.0.0.1:任意port)，会直接抛 "Failed to fetch"。
        // requestUrl 走宿主进程，绕开 CSP/沙箱。
        const url = `${this.baseUrl}/api/${method}`;
        const body = JSON.stringify({ type: "client-request", rpcId: rpcId(), method, payload });
        let resp;
        try {
            resp = await dshRequest({
                url,
                method: "POST",
                contentType: "application/json",
                body,
                throw: false,
            }, this.ca);
        } catch (e) {
            throw new Error(`DSH RPC ${method} 网络错误：${e && e.message ? e.message : String(e)} (${url})`);
        }
        if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`DSH RPC ${method} HTTP ${resp.status} (${url})`);
        }
        let json;
        try { json = typeof resp.json === "function" ? resp.json : JSON.parse(resp.text || ""); }
        catch (e) { throw new Error(`DSH RPC ${method} 返回非 JSON：${(resp.text || "").slice(0, 200)}`); }
        if (json.result && json.result.ok) return json.result.value;
        const err = json.result && json.result.error ? JSON.stringify(json.result.error) : "unknown";
        throw new Error(`DSH RPC ${method} 失败: ${err}`);
    }

    /** v012(0.1.2+)：斜杠端点 + {args} 信封 + cookie。结构特殊的方法逐一适配，
     *  其余走「request 包装表 / 通用斜杠映射」。对齐 dsh-vscode client.ts。 */
    async v012Call(method, payload) {
        // 结构特殊方法优先
        if (method === "session.history") return this.v012History(payload);
        if (method === "workspace.list") {
            if (!this.mux) throw new Error("workspace.list: v012 流桥未就绪");
            const res = await this.mux.workspacesOnce();
            return { items: res.items || [], archivedSessionIds: res.archivedSessionIds || [] };
        }
        if (method === "session.models") {
            // DSH 0.3.0+ 目录端点改名为 models/catalog（无参数）；旧版是 session/modelCatalog。
            // 两者返回的 default 都是宿主全局默认模型 → 只能当「未知时会话模型」的兜底显示值，
            // 绝不能写进工作区记忆、也不能当成某个会话的模型（v0.7.3 修正）。
            let cat;
            try {
                cat = await this.v012Request("models/catalog", {});
            } catch (e) {
                const msg = e && e.message ? e.message : String(e);
                if (!/HTTP 404/.test(msg)) throw e;
                cat = await this.v012Request("session/modelCatalog", {});
            }
            return { current: cat && cat.default, groups: cat && cat.groups, failures: cat && cat.failures, catalogDefaultOnly: true };
        }
        if (method === "session.list") {
            const value = await this.v012Request("session/list", { _request: {} });
            const items = (value && value.items) || [];
            // v012 行的 agentPreset 只在 projections.values 里；抬到顶层统一形状
            return {
                items: items.map((i) => {
                    if (!i || typeof i !== "object") return i;
                    const vals = (i.projections && i.projections.values) || {};
                    // DSH 0.3.0：会话标题在 projections.values.title（顶层 title 已不返回）
                    const title = (typeof i.title === "string" && i.title) ? i.title : (typeof vals.title === "string" ? vals.title : "");
                    return { ...i, title, agentPreset: i.agentPreset || vals.agentPreset };
                }),
            };
        }
        if (method === "agentPreset.list") return this.v012Request("agentPresets/list", {});
        if (method === "agentPreset.select") {
            return this.v012Request("agentPresets/select", { agentId: payload && payload.sessionId, agentPreset: payload && payload.agentPreset });
        }
        if (method === "skill.list") return this.v012Request("skills/list", { request: { sessionId: payload && payload.sessionId } });
        if (method === "commands/list") return this.v012Request("commands/list", { agentId: payload && payload.args && payload.args.agentId });
        if (method === "commands/execute") {
            // 0.1.5 起网关参数改名：images → submittedAttachments（typert 逐参数精确匹配，
            // 多键/缺键都拒）。旧键会让权限切换与所有斜杠命令静默失败——真机回归
            // scripts/execute-regress.mjs 守这条契约，改回去立刻红。
            return this.v012Request("commands/execute", {
                agentId: payload && payload.args && payload.args.agentId,
                line: payload && payload.args && payload.args.line,
                submittedAttachments: (payload && payload.args && payload.args.submittedAttachments) || [],
            });
        }
        if (method === "settings.mutate") {
            // rc.x settings.mutate {ns, ops:[{op:"set",path,value}]} → v012 settings/update {ns, patch, expectedRevision}
            const patch = {};
            for (const op of ((payload && payload.ops) || [])) {
                if (op && op.op === "set" && Array.isArray(op.path) && op.path.length) patch[op.path.join(".")] = op.value;
            }
            return this.v012Request("settings/update", {
                ns: payload && payload.ns,
                patch,
                expectedRevision: payload && payload.expectedRevision,
            });
        }
        if (method === "session.create") {
            // 0.1.2+ 精确参数：request 收 workspaceId **或** cwd，二者互斥（同时给 → gateway/bad-request）。
            // ★ 真机实测（tmp-plugin-debug/wsgroup.mjs）：只有 workspaceId 会把会话 attach 进工作区；
            //   只给 cwd 时服务器照建会话但不登记分组 → DSH 本体把它显示成「未分组」。
            const p = payload || {};
            const request = p.workspaceId !== undefined
                ? { workspaceId: p.workspaceId }
                : (p.cwd !== undefined ? { cwd: p.cwd } : {});
            return this.v012Request("session/create", { request });
        }
        // request 包装表（字段名一致，仅套 {request}）
        const WRAPPED = new Set([
            "session.cancel", "session.rename", "session.fork",
            "session.attachment", "session.updateQueue", "session.selectModel",
            "workspace.create", "workspace.archiveSession",
            "workspace.rename", "workspace.insertBefore", "workspace.delete",
            "workspace.insertSessionBefore",
        ]);
        if (WRAPPED.has(method)) {
            const endpoint = method.replace(/\./g, "/");
            const request = method === "workspace.archiveSession"
                ? { sessionId: payload && payload.sessionId, ...(payload && typeof payload.stopActivity === "boolean" ? { stopActivity: payload.stopActivity } : {}) } // 0.1.2 起去掉 workspaceId；0.3.0 支持 stopActivity
                : { ...(payload || {}) };
            return this.v012Request(endpoint, { request });
        }
        if (method === "session.prompt") {
            // 0.1.2 要求客户端铸 requestId
            return this.v012Request("session/prompt", { request: { ...(payload || {}), requestId: `obs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` } });
        }
        // 未知方法：斜杠映射 + args 原样（让服务器大声报错而不是静默猜测）
        return this.v012Request(method.replace(/\./g, "/"), payload);
    }

    /** legacy session.history 在 v012 上的实现：首屏 = session/follow 一次性快照
     *  （顺带拿翻页游标），更早页 = session/page。 */
    async v012History(payload) {
        if (!this.mux) throw new Error("session.history: v012 流桥未就绪");
        if (!payload || payload.beforeSeq === undefined || payload.beforeSeq === null) {
            const snap = await this.mux.snapshotOnce(payload.sessionId, payload.maxMessages != null ? payload.maxMessages : 24);
            if (snap.cursor !== undefined) this.historyCursor.set(payload.sessionId, snap.cursor);
            return { events: snap.entries, hasMore: snap.hasMore, projections: snap.projections };
        }
        const throughSeq = this.historyCursor.get(payload.sessionId) != null
            ? this.historyCursor.get(payload.sessionId)
            : payload.beforeSeq;
        const value = await this.v012Request("session/page", {
            request: {
                address: { kind: "session", sessionId: payload.sessionId },
                throughSeq,
                beforeSeq: payload.beforeSeq,
                ...(payload.maxMessages !== undefined ? { maxMessages: payload.maxMessages } : {}),
            },
        });
        return {
            events: (value && value.records || []).map((r) => ({ event: r && r.event, view: r && r.view })),
            hasMore: !!(value && value.hasMore),
        };
    }

    /** v012 POST：{args} 信封 + cookie（401/403 → 重铸一次重试；请求期鉴权失败快速报错）。
     *  DSH 启动期鉴权 provider 晚于端口监听的窗口由连接期 waitForAuthReady 兜住，不在此处重试。 */
    async v012Request(endpoint, args, isRetry = false, unavailableTries = 0) {
        const id = rpcId();
        const envelope = { type: "client-request", rpcId: id, method: endpoint, payload: { args } };
        const url = `${this.baseUrl}/api/${endpoint}`;
        let resp;
        try {
            resp = dshRequest({
                url,
                method: "POST",
                contentType: "application/json",
                body: JSON.stringify(envelope),
                throw: false,
                headers: { ...(this.auth ? this.auth.cookieHeader() : {}) },
            }, this.ca);
            resp = await resp;
        } catch (e) {
            throw new Error(`DSH RPC ${endpoint} 网络错误：${e && e.message ? e.message : String(e)}`);
        }
        if (resp.status === 401 || resp.status === 403) {
            if (this.auth && !isRetry) {
                this.auth.invalidate();
                const ok = await this.auth.ensureCookie(this.baseUrl);
                if (!ok) throw new Error("DSH 0.1.2+ 服务器需要授权（token/credentials 均不可用）");
                return this.v012Request(endpoint, args, true, unavailableTries);
            }
            throw new Error("DSH 0.1.2+ 认证失败：token 无效或已过期");
        }
        if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`DSH RPC ${endpoint} HTTP ${resp.status} (${url})`);
        }
        let json;
        try { json = typeof resp.json === "function" ? resp.json : JSON.parse(resp.text || ""); }
        catch (e) { throw new Error(`DSH RPC ${endpoint} 返回非 JSON：${(resp.text || "").slice(0, 200)}`); }
        if (json && json.type === "server-response" && json.result && json.result.ok) return json.result.value;
        const err = json && json.result && json.result.error ? JSON.stringify(json.result.error) : "unknown";
        // DSH 启动期：HTTP 端口已监听但部分 Cordis 服务（如 workspaceController）仍在激活 →
        // gateway/service-unavailable。短暂重试而不是立刻判死（workspace/create 等只读/幂等创建安全）。
        if (/gateway\/service-unavailable|is unavailable/.test(err) && unavailableTries < 40) {
            await new Promise((r) => setTimeout(r, 500));
            return this.v012Request(endpoint, args, isRetry, unavailableTries + 1);
        }
        throw new Error(`DSH RPC ${endpoint} 失败: ${err}`);
    }

    async respond(rpcIdValue, value) {
        if (this.flavor === "v012") {
            // v012：审批/提问应答走 $events/result（需要 $events 的 clientId）
            const v = (value || {});
            const outcomeValue = "answer" in v ? v.answer : ("outcome" in v ? v.outcome : value);
            const clientId = this.mux && this.mux.eventsClientId;
            if (!clientId) return { ok: false, error: "$events 未就绪（clientId 未知）" };
            try {
                const res = await this.v012Request("$events/result", {
                    clientId,
                    eventId: rpcIdValue,
                    outcome: { kind: "result", value: outcomeValue },
                });
                if (res && typeof res === "object" && "accepted" in res) {
                    return res.accepted === true ? { ok: true } : { ok: false, error: res.reason || "not-accepted" };
                }
                return { ok: true };
            } catch (e) {
                return { ok: false, error: e && e.message ? e.message : String(e) };
            }
        }
        // legacy：POST /api/respond {type:"client-response", rpcId, result:{ok,value}}
        const url = `${this.baseUrl}/api/respond`;
        const body = JSON.stringify({ type: "client-response", rpcId: rpcIdValue, result: { ok: true, value } });
        const resp = await dshRequest({
            url,
            method: "POST",
            contentType: "application/json",
            body,
            throw: false,
        }, this.ca);
        let json;
        try { json = typeof resp.json === "function" ? resp.json : JSON.parse(resp.text || ""); }
        catch (e) { return { ok: false, error: e.message }; }
        return json;
    }
    async ensureWorkspace(vaultPath) {
        const wl = await this.call("workspace.list");
        let ws = wl.items.find((i) => normPath(i.path) === normPath(vaultPath));
        if (!ws) {
            // v012 的 workspace/create 回执是 {workspace:{...}, created:bool}——必须取 .workspace，
            // 否则 this.workspace 上没有 workspaceId/path（会话列表、分组、建会话会一起错）。
            const res = await this.call("workspace.create", { path: vaultPath });
            ws = res && res.workspace ? res.workspace : res;
        }
        return ws;
    }
    // v0.5.0 工作区管理（对齐 VSCode manager.workspace*：rename/insertBefore/delete/create/insertSessionBefore）
    async listWorkspaces() { return this.call("workspace.list"); }
    async workspaceRename(workspaceId, title) { return this.call("workspace.rename", { workspaceId, title }); }
    async workspaceMove(workspaceId, beforeWorkspaceId) {
        const p = { workspaceId };
        if (beforeWorkspaceId) p.beforeWorkspaceId = beforeWorkspaceId;
        return this.call("workspace.insertBefore", p);
    }
    async workspaceDelete(workspaceId) { return this.call("workspace.delete", { workspaceId }); }
    async workspaceCreate(path) { return this.call("workspace.create", { path }); }
    async workspaceMoveSession(sessionId, toWorkspaceId) { return this.call("workspace.insertSessionBefore", { workspaceId: toWorkspaceId, sessionId }); }
    // v0.6.0 子代理（对齐 VSCode 0.16：child 是 session，list 走 session.list 的 origin/parentSessionId，
    // 追问/打断 = session.prompt / session.cancel 指向 childId —— subagent.* 网关不开放）
    async listSubagents(parentSessionId) {
        const sl = await this.call("session.list", {});
        return ((sl && sl.items) || [])
            .filter((i) => i.origin === "subagent" && i.parentSessionId === parentSessionId)
            .map((i) => ({ sessionId: i.sessionId, title: typeof i.title === "string" && i.title ? i.title : "（子代理）", running: !!i.running, updatedAt: i.updatedAt }));
    }
    async subagentPrompt(childId, text) {
        return this.call("session.prompt", { sessionId: childId, mode: "queue", content: [{ type: "text", text }] });
    }
    async subagentInterrupt(childId) {
        return this.cancel(childId);
    }
    // v0.6.0 服务器设置（对齐 VSCode 0.15：describe → schema 驱动表单 → update 带乐观 revision）
    async describeSettings() {
        return this.call("settings.describe", {});
    }
    async saveSetting(ns, patch, expectedRevision) {
        // v012 映射：settings.mutate → settings/update {ns, patch, expectedRevision}
        return this.call("settings.mutate", { ns, patch, expectedRevision });
    }
    async listSessions(workspaceId) {
        const wl = await this.call("workspace.list");
        const ws = wl.items.find((w) => w.workspaceId === workspaceId);
        const ids = new Set(ws ? ws.sessionIds : []);
        const archived = new Set(wl.archivedSessionIds || []);
        const sl = await this.call("session.list");
        return sl.items
            .filter((i) => ids.has(i.sessionId))
            .filter((i) => !archived.has(i.sessionId))
            .filter((i) => i.origin !== "subagent")
            .filter((i) => !i.blank)
            // 把后端返回的 title 拾起来；空 title 的留给 UI 显示「未命名」；agentPreset/blank 供头部模式选择器用
            .map((i) => ({
                sessionId: i.sessionId,
                title: typeof i.title === "string" ? i.title : "",
                updatedAt: i.updatedAt,
                blank: !!i.blank,
                agentPreset: typeof i.agentPreset === "string" ? i.agentPreset : undefined,
            }))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    async createSession(workspace) {
        // DSH 0.1.2+ 的 session/create 只认 workspaceId 或 cwd 之一（同时给报 gateway/bad-request）。
        // ★ 只有 workspaceId 会把会话 attach 进工作区（见 v012Call 同名注释）；cwd 建的会话在 DSH 本体
        //   是「未分组」。所以对象里有 workspaceId 就优先它，只有退化场景（拿不到工作区对象）才退回 cwd。
        let payload = null;
        if (workspace && typeof workspace === "object") {
            payload = workspace.workspaceId
                ? { workspaceId: workspace.workspaceId }
                : (workspace.path ? { cwd: workspace.path } : null);
        } else if (typeof workspace === "string" && workspace) {
            payload = { workspaceId: workspace };
        }
        // 拿不到任何去处时必须大声失败：session/create 在 workspaceId/cwd 都缺时，服务器会用
        // **自己进程的 cwd** 建会话（静默落到无关目录、且在 DSH 本体显示「未分组」）——比报错更糟。
        // 可达路径：DSH 服务重启后面板把 this.workspace 置空，此时点「新建会话」。
        if (!payload) throw new Error("无法新建会话：工作区尚未就绪（workspaceId/path 都没有），请重连 DSH 后重试");
        return this.call("session.create", payload);
    }
    async prompt(sessionId, textOrParts, mode = "queue") {
        // 支持字符串（向后兼容）或 content parts 数组（含 file/image 附件）
        const content = Array.isArray(textOrParts)
            ? textOrParts
            : [{ type: "text", text: textOrParts }];
        return this.call("session.prompt", {
            sessionId,
            mode,
            content,
        });
    }
    async getModels(sessionId) {
        // DSH 真实结构：{current:{provider,model,reasoningEffort?}, groups:[{id, name, models:[{id, name, description?, reasoning?: {efforts, defaultEffort}}]}]}
        // 失败时返回空目录（不抛，避免破坏面板）
        try { return await this.call("session.models", { sessionId }); }
        catch (_e) { return { current: null, groups: [] }; }
    }
    async selectModel(sessionId, provider, model, effort) {
        // DSH 的 selectModel 接受 reasoningEffort（"low"/"medium"/"high"），没有则省略
        const payload = { sessionId, provider, model };
        if (effort) payload.reasoningEffort = effort;
        return this.call("session.selectModel", payload);
    }
    async getPermissionPreset() {
        // DSH 0.3.0+：进程级目录 permissionPresets/catalog 给出可选项（options），会话现值在 permissions 投影里。
        if (this.flavor === "v012") {
            try {
                const cat = await this.v012Request("permissionPresets/catalog", {});
                if (cat && Array.isArray(cat.options)) {
                    const presets = cat.options
                        .map((o) => ({ id: String((o && (o.value || o.id)) || ""), label: String((o && (o.name || o.label || o.value || o.id)) || "") }))
                        .filter((o) => o.id);
                    return {
                        value: typeof cat.defaultPreset === "string" ? cat.defaultPreset : null,
                        revision: null,
                        presets,
                    };
                }
            } catch (_e) { /* 旧版主机没有该端点 → 回退 settings.describe */ }
        }
        // 旧版：走 settings.describe 拿 permission namespace 当前的 defaultPreset（projection 通道只推变化，初值拿不到）
        try {
            const d = await this.call("settings.describe", {});
            const ns = Array.isArray(d && d.namespaces) ? d.namespaces.find((n) => n.ns === "permission") : null;
            if (ns && ns.value && typeof ns.value.defaultPreset === "string") {
                return {
                    value: ns.value.defaultPreset,
                    revision: typeof ns.revision === "number" ? ns.revision : null,
                    presets: extractPresetOptionsFromSchema(ns.schema)
                };
            }
            return { value: null, revision: null, presets: [] };
        } catch (_e) {
            return { value: null, revision: null, presets: [] };
        }
    }
    /** 切换某会话的权限预设：DSH 0.3.0+ 走 permissionPresets/set；旧版回退 /permission 命令。 */
    async setSessionPermission(sessionId, preset) {
        if (this.flavor === "v012") {
            try {
                return await this.v012Request("permissionPresets/set", { request: { sessionId, preset } });
            } catch (e) {
                const msg = e && e.message ? e.message : String(e);
                if (!/HTTP 404|gateway\/no|unknown|not found/i.test(msg)) throw e;
            }
        }
        return this.executeCommand(sessionId, "/permission " + preset);
    }
    async cancel(sessionId) {
        try {
            await this.call("session.cancel", { sessionId });
        } catch (e) {
            /* ignore */
        }
    }
    async getHistory(sessionId, beforeSeq = null, maxMessages = 24) {
        // session.history 返回 { events:[{event:{type,seq,time,data}}], hasMore, projections }
        // 是新建会话也能可靠拿到完整 turn（含 turn/end），用来兜底渲染（WS 对新会话不推事件）
        // beforeSeq：向上翻页游标（取当前最旧事件的 seq，拉取更早的一批）；maxMessages：单批上限
        const payload = { sessionId, maxMessages };
        if (beforeSeq != null) payload.beforeSeq = beforeSeq;
        try { return await this.call("session.history", payload); }
        catch (_e) { return { events: [], hasMore: false }; }
    }
    async renameSession(sessionId, title) {
        // DSH 支持 session.rename（VSCode manager.ts:409 同款）。手动编辑会话名。
        return this.call("session.rename", { sessionId, title });
    }
    // Phase F：从排队队列移除一项（运行中追加的消息可撤回）
    async queueRemove(sessionId, itemId) {
        return this.call("session.updateQueue", { sessionId, itemId, action: { kind: "remove" } });
    }
    async archiveSession(sessionId) {
        // DSH 0.3.0：运行中的会话归档会被拒（workspace/session-active），需显式 stopActivity:true；
        // 旧 host 不认该字段时回退只传 sessionId。
        const base = { workspaceId: this.workspace ? this.workspace.workspaceId : undefined, sessionId };
        try {
            return await this.call("workspace.archiveSession", { ...base, stopActivity: true });
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (/arguments-invalid|unexpected|stopActivity/i.test(msg)) return this.call("workspace.archiveSession", base);
            throw e;
        }
    }
    async forkSession(sessionId, atSeq) {
        // DSH 支持 session.fork（VSCode manager.forkSessionInternal 同款）。
        // atSeq：从此事件号分叉（TurnActions「从此处分叉」）；缺省=最后一个完成的轮次。
        const payload = { sessionId };
        if (atSeq != null) payload.atSeq = atSeq;
        return this.call("session.fork", payload);
    }
    // v0.4.0 队列操作（对齐 VSCode manager.queueEdit/queueSteer）
    async queueEdit(sessionId, itemId, text) {
        return this.call("session.updateQueue", { sessionId, itemId, action: { kind: "edit", content: [{ type: "text", text }] } });
    }
    async queueSteer(sessionId, itemId) {
        return this.call("session.updateQueue", { sessionId, itemId, action: { kind: "steer" } });
    }
    // v0.4.0 消息内图片：拉取持久化附件字节（对齐 VSCode manager.getAttachment / session.attachment）
    async getAttachment(sessionId, attachment) {
        // DSH 0.3.0：session/attachment 的 request 需要完整附件引用 {attachmentId, mediaType, bytes, width, height}
        const ref = typeof attachment === "string" ? { attachmentId: attachment } : (attachment || {});
        try {
            return await this.call("session.attachment", { sessionId, attachment: ref });
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (ref.attachmentId && /arguments-invalid|attachmentId|attachment|missing|unexpected/i.test(msg)) {
                try { return await this.call("session.attachment", { sessionId, attachmentId: ref.attachmentId }); } catch (_e2) { /* fall through */ }
            }
            throw e;
        }
    }
    /** 回答超时后继续等待的用户提问（DSH 0.3.0 userQuestions/answer；active.state === "continued"）。 */
    async answerUserQuestion(sessionId, callId, answer) {
        return this.v012Request("userQuestions/answer", { agentId: sessionId, callId, answer });
    }
    /** 上传附件到当前会话（DSH 0.3.0 fileUploads/upload），返回 receiptId 供 session/prompt 的 {type:"file",receiptId} 使用。 */
    async uploadFile(sessionId, base64, name) {
        const res = await this.v012Request("fileUploads/upload", {
            agentId: sessionId,
            request: { data: base64, ...(name ? { name } : {}) },
        });
        return res && typeof res.receiptId === "string" ? res.receiptId : null;
    }

    /** 导出会话 Markdown（DSH 0.3.0 /api/session.markdown?sessionId=...，带鉴权 cookie，401 重铸重试一次）。 */
    async getSessionMarkdown(sessionId) {
        const url = `${this.baseUrl}/api/session.markdown?sessionId=${encodeURIComponent(sessionId)}`;
        const once = () => dshRequest({ url, method: "GET", headers: { ...(this.auth ? this.auth.cookieHeader() : {}) }, throw: false }, this.ca);
        let resp = await once();
        if ((resp.status === 401 || resp.status === 403) && this.auth) {
            this.auth.invalidate();
            const ok = await this.auth.ensureCookie(this.baseUrl);
            if (!ok) throw new Error("DSH 需要授权（cookie 不可用）");
            resp = await once();
        }
        if (resp.status < 200 || resp.status >= 300) throw new Error(`导出 Markdown 失败：HTTP ${resp.status}`);
        return typeof resp.text === "string" ? resp.text : "";
    }

    // ---- Agent 模式（对齐 VSCode manager.refreshPresets/selectPreset）----
    async getAgentPresets() {
        return this.call("agentPreset.list", {});
    }
    async selectAgentPreset(sessionId, agentPreset) {
        return this.call("agentPreset.select", { sessionId, agentPreset });
    }
    // 会话级命令执行（VSCode manager.setSessionPermission 同款通道）。
    // 注意：session.prompt 在本 host 上不分发斜杠命令，会把文本当用户消息漏给模型，
    // 所以 /permission 这类命令必须走 commands/execute。
    async executeCommand(agentId, line) {
        return this.call("commands/execute", { args: { agentId, line } });
    }
    // Phase B：/ 技能菜单候选——技能（skill.list 单数）+ 命令（commands/list）。
    // 与 VSCode manager.ts:419 listSlash 同款契约；任一方失败都用另一方兜底。
    async listSlash(sessionId) {
        const out = [];
        // DSH 若未实现 skill.list / commands/list，RPC 可能挂起（requestUrl 无超时），
        // 用 3s 竞速兜底，挂起时按“无数据”处理，避免 / 弹窗永远卡在加载态。
        const TIMEOUT = 3000;
        const guarded = (p) => Promise.race([
            p,
            new Promise((res) => setTimeout(() => res({ __timeout: true }), TIMEOUT)),
        ]);
        const [skills, commands] = await Promise.allSettled([
            guarded(this.call("skill.list", { sessionId })),
            guarded(this.call("commands/list", { args: { agentId: sessionId } })),
        ]);
        if (skills.status === "fulfilled" && !skills.value.__timeout) {
            const list = (skills.value && skills.value.skills) || (Array.isArray(skills.value) ? skills.value : []);
            for (const s of list) {
                if (s && typeof s.name === "string") out.push({ kind: "skill", name: s.name, description: String(s.description || "") });
            }
        }
        if (commands.status === "fulfilled" && !commands.value.__timeout) {
            const list = Array.isArray(commands.value) ? commands.value : [];
            for (const c of list) {
                // 同名技能优先：同名的命令不再重复列出
                if (c && typeof c.name === "string" && !out.some((o) => o.name === c.name)) {
                    out.push({ kind: "command", name: c.name, description: String(c.description || "") });
                }
            }
        }
        return out;
    }
}

/* 把 settings schema 里 union→const 的可选 preset 名挑出来（从 namespace.schema 反查）
 * DSH schema 形态：{type:"union", list:["#presetA","#presetB"]} → schema.refs[list[i]] = {type:"const", value:"x", meta?:{description:"…"}}
 */
function extractPresetOptionsFromSchema(schema) {
    try {
        if (!schema || typeof schema !== "object") return [];
        const refs = schema.refs || {};
        if (!refs || typeof refs !== "object") return [];
        // DSH 真实结构：schema.refs 里有一个 object 节点，其 dict.defaultPreset 指向 union 节点；
        // union.list 是一组 const 节点（每个 value 是一个预设名）。退化：全局找第一个 union。
        let union = null;
        for (const k of Object.keys(refs)) {
            const node = refs[k];
            if (node && node.type === "object" && node.dict && node.dict.defaultPreset != null) {
                const target = refs[String(node.dict.defaultPreset)] || node.dict.defaultPreset;
                if (target && target.type === "union") { union = target; break; }
            }
        }
        if (!union) {
            for (const k of Object.keys(refs)) {
                const node = refs[k];
                if (node && node.type === "union" && Array.isArray(node.list)) { union = node; break; }
            }
        }
        if (!union || !Array.isArray(union.list)) return [];
        const out = [];
        for (const ref of union.list) {
            const choice = (typeof ref === "string" || typeof ref === "number") ? refs[String(ref)] : ref;
            if (!choice || choice.type !== "const" || typeof choice.value !== "string") continue;
            const label = (choice.meta && typeof choice.meta.description === "string") ? choice.meta.description : choice.value;
            out.push({ id: choice.value, label });
        }
        return out;
    } catch (_e) { return []; }
}
/* ====================================================================
 * 助手文本预处理（修复 Bug 1: 隐藏系统上下文；修复 Bug 2: JSON 自动渲染为 dsh-ui）
 * 参考 dsh-vscode/webview/src/fold.ts 的段落级 stripSystemContext（更稳健）
 * ================================================================== */
// 段落开头标记：DSH 注入的块（运行快照 / 策略通知 / 技能目录变更等）
const INJECTED_HEADS = [
    /^Current runtime context\b/,
    /^Current DSH file policy:/,
    /^The DSH file policy changed\b/,
    /^Approval policy:/,
    /^Approval prompts are disabled\b/,
    /^The approval policy changed\b/,
    /^This snapshot supersedes\b/,
    /^The available skill catalog changed\b/,
    // 扩展：技能目录 / 运行时上下文 / 策略的其它常见形态（截图实测泄露项）
    /^A skill is\b/,
    /^The following skills\b/,
    /^Available skills\b/,
    /^Your (?:available|installed) skills\b/i,
    /^Tool (?:policy|permissions)\b/,
    /^File policy\b/,
    /^Here (?:is|are) (?:your|the) (?:current |available )?(?:context|skills|tools|policy)/i,
    // 0.2.1 运行上下文（source.kind 缺失/旧宿主时的兜底；权威判据仍是 source.kind != user）：
    // 这是 2026-10-19 用户报「回复里带注入提示词」的原文形态
    /^Current working directory:/,
    /^You are (?:the )?[A-Za-z ]+ named\b/,
    /^Current DeepSeek Harness implementation checkout:/,
    /^Current DeepSeek Harness Web GUI URL:/,
    /^Time sampled while preparing\b/,
    /^Browser time zone for this request:/,
    /^Elapsed since the preceding (?:model-visible )?message:/,
];

function isSystemContextStart(s) {
    if (!s) return false;
    return /Current runtime context\b/.test(s)
        || /<system\b/.test(s)
        || /<available_skills>/.test(s)
        || /Current DSH file policy:/.test(s)
        || /Approval prompts are disabled/.test(s);
}

function isInjectedParagraphStart(para) {
    const trimmed = (para || "").trim();
    if (!trimmed) return false;
    const first = trimmed.split("\n", 1)[0];
    // 段落首行命中（原有逻辑）
    if (INJECTED_HEADS.some((re) => re.test(first))) return true;
    // 扩展：注入头可能内联在段落中部（DSH 不总是用空行分隔），整段命中即剥除
    if (INJECTED_HEADS.some((re) => re.test(trimmed))) return true;
    return isSystemContextStart(first);
}

function findSystemContextEnd(s) {
    if (!s) return -1;
    // 优先匹配 </available_skills> —— DSH 注入块的结尾
    let i = s.search(/<\/available_skills>/i);
    if (i >= 0) return i + "</available_skills>".length;
    // 其次匹配 </system-reminder>（DSH 注入提醒块，结尾是区别于 </system> 的变体）
    i = s.search(/<\/system-reminder>/i);
    if (i >= 0) return i + "</system-reminder>".length;
    // 泛化匹配 </system-xxx>（如 </system-message> 等）
    const m = /<\/system-[a-z-]*>/i.exec(s);
    if (m) return m.index + m[0].length;
    // 最后匹配 </system>
    i = s.search(/<\/system>/i);
    if (i >= 0) return i + "</system>".length;
    return -1;
}
// 剥掉 DSH 注入的系统上下文。三段式：① 删除 <system-reminder> 包裹的 span（含流式未闭合）② 剥头部遗留 tag 块 ③ 删除段落级注入；无清晰边界则保留，绝不误删。
function stripSystemContext(text) {
    if (!text) return text;
    // 1) 删除 <system-reminder>…</system-reminder>（含未闭合：截断到结尾）
    let s = text
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
        .replace(/<system-reminder>[\s\S]*$/, "");
    // 2) 头部遗留 tag 块（<system> / <available_skills>）；找不到边界则保留
    let guard = 0;
    while (guard++ < 8 && isSystemContextStart(s)) {
        const end = findSystemContextEnd(s);
        if (end < 0) break;
        s = s.slice(end).replace(/^\s*\n+/, "");
    }
    // 3) 段落级注入（运行快照 / 策略通知）：独立段落或追加在用户文本后，按段落头剔除
    const paras = s.split(/\n\s*\n/);
    const kept = paras.filter((p) => !isInjectedParagraphStart(p.trim()));
    return kept.join("\n\n").trim();
}
// 把单行/多行裸 dsh-ui JSON 自动包进 ```dsh-ui``` 代码块，postProcessDshUi 就能识别
// 启发式：根对象有 "items" 数组 且 顶层有 "type" 或 "title" 字段（命中 dsh-ui spec 形态）
/** 把一段 Markdown 按「安全边界」切成块（供流式冻结：已完成的块不再重渲染）。
 *  边界＝围栏外的空行，且下一行不是列表/表格/引用/缩进续行（避免把有序列表拆成两个列表）。
 *  围栏（``` / ~~~）内不切；没有内容返回 []。 */
function splitMarkdownParagraphs(text) {
    const src = String(text == null ? "" : text);
    if (!src.trim()) return [];
    const lines = src.split("\n");
    const blocks = [];
    let cur = [];
    let inFence = false;
    let fenceChar = "";
    let fenceLen = 0;
    const flush = () => {
        if (!cur.length) return;
        const t = cur.join("\n");
        if (t.trim()) blocks.push(t);
        cur = [];
    };
    const nextNonEmpty = (from) => {
        for (let j = from; j < lines.length; j++) if (lines[j].trim()) return lines[j];
        return "";
    };
    const prevNonEmpty = () => {
        for (let j = cur.length - 1; j >= 0; j--) if (cur[j].trim()) return cur[j];
        return "";
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (inFence) {
            cur.push(line);
            const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
            if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) inFence = false;
            continue;
        }
        const open = /^\s*(`{3,}|~{3,})/.exec(line);
        if (open) {
            cur.push(line);
            inFence = true;
            fenceChar = open[1][0];
            fenceLen = open[1].length;
            continue;
        }
        if (!line.trim()) {
            const next = nextNonEmpty(i + 1);
            if (!next) { cur.push(line); continue; }
            const nextContinues = /^\s*(?:[-*+]\s|\d+[.)]\s|>|\||\s{2,}\S)/.test(next);
            if (nextContinues || !cur.length) { cur.push(line); continue; }
            flush();
            continue;
        }
        cur.push(line);
    }
    flush();
    return blocks;
}

/** 实时助手正文 → 冻结块列表：[{kind:"text"|"fence", text}]。dsh-ui 围栏单独一块。 */
function splitAssistantLiveBlocks(text) {
    const segs = splitDshUiSegments(String(text == null ? "" : text));
    const out = [];
    for (const seg of segs) {
        if (seg.kind === "fence") {
            if (String(seg.text || "").trim()) out.push({ kind: "fence", text: seg.text });
        } else {
            for (const para of splitMarkdownParagraphs(seg.text)) out.push({ kind: "text", text: para });
        }
    }
    return out;
}

function wrapDshUiJson(text) {
    if (!text || text.indexOf('"items"') < 0) return text;
    // 找到所有可能的 JSON 起点：行首或非 ASCII 字符后的 {
    // 用非贪婪匹配，匹配到配对 }（简化：取首个 "{...}" 顶层对象 —— 不嵌套内层）
    let out = "";
    let i = 0;
    let n = text.length;
    while (i < n) {
        const ch = text[i];
        // 只在"看起来是 JSON 起点"的位置尝试
        const tryHere = ch === "{" && (i === 0 || /\s|^\s*$/.test(text[i - 1]) || text[i - 1] === "\n");
        if (!tryHere) {
            out += ch;
            i++;
            continue;
        }
        // 找到匹配的右括号（顶层平衡）
        let depth = 0;
        let inStr = false;
        let esc = false;
        let j = i;
        while (j < n) {
            const c = text[j];
            if (esc) { esc = false; j++; continue; }
            if (c === "\\") { esc = true; j++; continue; }
            if (c === '"') { inStr = !inStr; j++; continue; }
            if (inStr) { j++; continue; }
            if (c === "{") { depth++; j++; continue; }
            if (c === "}") { depth--; j++; if (depth === 0) break; }
            j++;
        }
        if (depth !== 0 || j > n) {
            // 未闭合（流式传输中）：若已出现 "items"，视为 dsh-ui 雏形，先包围栏，
            // 由 postProcessDshUi 显示「⚙️ 组件生成中…」占位，落定后再渲染。
            const partial = text.slice(i);
            if (/"items"/.test(partial)) {
                const before = out.slice(Math.max(0, out.length - 30));
                if (/`{3,}dsh-ui\s*$/i.test(before)) {
                    out += partial;
                } else {
                    out += "```dsh-ui\n" + partial + "\n```";
                }
                i = n; // 消费剩余文本
            } else {
                out += ch;
                i++;
            }
            continue;
        }
        const candidate = text.slice(i, j);
        // 解析试一下（v0.1.12：lenientJsonParse 兜底处理未转义引号）
        let spec = null;
        try { spec = JSON.parse(candidate); } catch (_e) { spec = lenientJsonParse(candidate); }
        const isDshUi = spec
            && typeof spec === "object"
            && Array.isArray(spec.items)
            && (typeof spec.type === "string" || typeof spec.title === "string");
        if (isDshUi) {
            // 已是 dsh-ui 代码块就不重复包
            const before = out.slice(Math.max(0, out.length - 30));
            if (/```dsh-ui\s*$/i.test(before)) {
                out += candidate;
            } else {
                out += "```dsh-ui\n" + candidate + "\n```";
            }
            i = j;
        } else {
            out += ch;
            i++;
        }
    }
    return out;
}

// ====================================================================
// dsh-ui spec 容错解析（移植自 VSCode webview/src/components/dshui.tsx）
// 解决 Bug 2：流式期间 JSON 未闭合 → 原 wrapDshUiJson 平衡括号失败 → 裸 JSON 泄漏。
// 这里负责「解析失败时的占位」，配合下方 postProcessDshUi。
// ====================================================================
/* ==== FENCE-PURE-BEGIN（纯函数区：node scripts/fence-regress.mjs 会整段提取跑回归）==== */
// 智能引号 → 直引号；删除 ] / } 前的尾随逗号
function cheapRepairs(s) {
    return s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/,\s*([}\]])/g, "$1");
}
// 兜底：剥离文本首尾的 markdown 围栏标记（```dsh-ui / ``` / ````dsh-ui 等），
// 用于 postProcessDshUi / renderDshUiSegment 中，防止残留围栏行导致 JSON.parse 失败。
function stripFenceMarkers(text) {
    if (!text) return text;
    let s = text.trim();
    // 去掉首行的开栏符（3+ 反引号 + 可选语言标签）
    s = s.replace(/^`{3,}[^\n]*\n?/, "");
    // 去掉末行的闭合栏（3+ 反引号）
    s = s.replace(/\n?`{3,}\s*$/, "");
    return s.trim();
}
// 括号平衡修复（对齐 VSCode dshui.tsx balanceClose，v0.4.11）：
// `}` 到来时栈顶是 `[`（合法 JSON 不可能的形态——模型提前闭 root 漏关 items）→ 补 `]`；
// 结束时还有开的容器（截断尾巴）→ 全部自动闭合。上限 8 处；字符串中间截断绝不猜。
function balanceClose(s) {
    const stack = [];
    let out = "";
    let inStr = false;
    let esc = false;
    let fixes = 0;
    for (const ch of s) {
        if (inStr) {
            out += ch;
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; out += ch; continue; }
        if (ch === "{" || ch === "[") { stack.push(ch); out += ch; continue; }
        if (ch === "}") {
            if (stack[stack.length - 1] === "[") {
                if (++fixes > 8) return null;
                out += "]";
                stack.pop();
            }
            if (stack.pop() !== "{") return null;
            out += ch;
            continue;
        }
        if (ch === "]") {
            if (stack.pop() !== "[") return null;
            out += ch;
            continue;
        }
        out += ch;
    }
    if (inStr) return null;
    while (stack.length) out += stack.pop() === "{" ? "}" : "]";
    return out;
}
// 从 start 扫描一个完整 JSON 值，返回 [endIndex, value] 或 null（尊重字符串/转义/嵌套括号）。
// endIndex 越过闭合符（对齐 VSCode scanValue 的 k+1 语义——调用方要从该处继续扫孤儿值）。
// 平衡但非法（如 items [ 被 root 提前闭合卡住）时先用 balanceClose 修一轮再放弃（v0.4.11）。
// v0.1.12 本质修复：对齐 VSCode scanValue——只追踪匹配的括号对（{→} 或 [→]），
// 忽略另一种括号。原实现把 {/[ 都 depth++、}/] 都 depth--，混合计数导致畸形 JSON
// （rows 数组漏闭合 } 提前关 table）时平衡终点算到文件末尾，切片含 callout+尾巴，
// balanceClose 遇空栈 ] 返回 null → repairSpec 整体失败。
function scanJsonValue(text, start) {
    let i = start;
    const n = text.length;
    while (i < n && /\s/.test(text[i])) i++;
    if (i >= n) return null;
    const open = text[i];
    const close = open === "{" ? "}" : open === "[" ? "]" : null;
    if (!close) {
        // 非括号值（数字/字符串/布尔/null）：扫到分隔符为止
        let j = i;
        while (j < n && !",]}".includes(text[j])) j++;
        try { return [j, JSON.parse(text.slice(i, j).trim())]; } catch (_e) { return null; }
    }
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < n; j++) {
        const c = text[j];
        if (esc) { esc = false; continue; }
        if (c === "\\") { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (c === open) depth++;
        else if (c === close) {
            depth--;
            if (depth === 0) {
                const slice = text.slice(i, j + 1);
                try { return [j + 1, JSON.parse(slice)]; } catch (_e) {}
                const balanced = balanceClose(slice);
                if (balanced) {
                    try { return [j + 1, JSON.parse(balanced)]; } catch (_e) {}
                }
                return null;
            }
        }
    }
    return null; // 括号从未归零：流式半截或截断
}
// 根形态修复（对齐 VSCode repairSpec，v0.4.12）：支持三种 root——
// ① {items:[…]} 信封 ② 裸 [组件…] 数组 ③ 裸组件序列（无外壳无分隔）——后两种自动包壳。
// root 完整后的非结构尾巴（漏闭合栏吞进的正文）直接忽略；孤儿值合并回 items。
function repairSpec(raw) {
    const text = raw.trim();
    if (!text.startsWith("{") && !text.startsWith("[")) return null;
    const first = scanJsonValue(text, 0);
    if (!first) return null;
    const [end1, v1] = first;
    let root;
    let componentMode = false;
    if (Array.isArray(v1)) {
        root = { items: v1 };
        componentMode = true;
    } else if (v1 && typeof v1 === "object" && Array.isArray(v1.items)) {
        root = v1;
    } else if (v1 && typeof v1 === "object" && typeof v1.type === "string") {
        root = { items: [v1] };
        componentMode = true;
    } else {
        return null;
    }
    let pos = end1;
    const orphans = [];
    let guard = 0;
    while (guard++ < 50) {
        while (pos < text.length && /[\s,]/.test(text[pos])) pos++;
        if (pos >= text.length) break;
        if (text[pos] === "]" || text[pos] === "}") {
            if (/^[\]}]+$/.test(text.slice(pos))) break; // 尾部游离闭合符
            return null; // 看不懂的结构形态——宁可放弃也不猜
        }
        // 未闭合围栏吞正文：spec JSON 已完整、模型的正文继续留在栏内——
        // 非结构（非 {/[）开头就是正文污染，root 本身有效，忽略尾巴（v0.4.11 正文容忍）
        if (text[pos] !== "{" && text[pos] !== "[") break;
        const nxt = scanJsonValue(text, pos);
        if (!nxt) break; // 解析不了的孤儿：保住已有的，丢掉尾巴（不整体报废）
        const v = nxt[1];
        if (componentMode && Array.isArray(v)) orphans.push(...v);
        else if (componentMode && v && typeof v === "object" && Array.isArray(v.items)) orphans.push(...v.items);
        else if (v && typeof v === "object") orphans.push(v);
        else break;
        pos = nxt[0];
    }
    if (orphans.length > 0) root.items = [...root.items, ...orphans];
    return root;
}
// v0.1.12 宽松 JSON 解析器：处理 LLM 输出中字符串值内含未转义双引号的情况。
// 启发式：在字符串内遇到 " 时，看下一个非空白字符是否为 JSON 分隔符（, : } ]）或结束。
// 是 → 视为字符串闭合引号；否 → 视为字符串内容中的字面引号，转义为 \"。
// 这是 VSCode/DSH 网页版能正常渲染而 Obsidian 版不能的本质差异——它们的 markdown 渲染器
// 提取完整围栏内容后，有类似的宽松解析兜底；Obsidian 版原 parseSpec 全链路依赖 inStr 状态机，
// 被未转义引号搞乱后所有修复策略（cheapRepairs/balanceClose/repairSpec/scanJsonValue）全部失效。
function lenientJsonParse(s) {
    if (typeof s !== "string") return null;
    let out = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (esc) { out += ch; esc = false; continue; }
        if (ch === "\\") { out += ch; esc = true; continue; }
        if (ch === '"') {
            if (!inStr) {
                inStr = true;
                out += ch;
            } else {
                // 潜在闭合引号：向后跳过空白，看下一个字符
                let j = i + 1;
                while (j < s.length && /\s/.test(s[j])) j++;
                const next = s[j];
                if (next === undefined || next === "," || next === ":" || next === "}" || next === "]") {
                    inStr = false;
                    out += ch;
                } else {
                    // 未转义引号在字符串内部 → 转义
                    out += '\\"';
                }
            }
            continue;
        }
        out += ch;
    }
    if (inStr) return null; // 字符串未闭合，放弃
    try { return JSON.parse(out); } catch (_e) { return null; }
}
// v0.1.12 移植自 VSCode dshui.tsx wrapBareMembers：
// 修复数组内裸 key/value 对（模型漏写元素的 {）：如 [{callout},"type":"table","rows":[…]]
// 合法 JSON 中数组元素不会是 "key":value 对，所以元素位置出现字符串后跟 : 是明确的畸形信号。
function wrapBareMembers(s) {
    let out = "";
    let i = 0;
    let fixed = 0;
    const stack = []; // "a"=array, "o"=object, "p"=pseudo-object (we opened it)
    let expect = "elem"; // elem|value|key|sep
    const top = () => stack[stack.length - 1];
    const readString = (from) => {
        let j = from + 1;
        while (j < s.length) {
            if (s[j] === "\\") j += 2;
            else if (s[j] === '"') break;
            else j++;
        }
        return [s.slice(from, j + 1), j + 1];
    };
    while (i < s.length) {
        while (i < s.length && /\s/.test(s[i])) { out += s[i]; i++; }
        if (i >= s.length) break;
        const ch = s[i];
        if (ch === '"') {
            const [tok, after] = readString(i);
            let k = after;
            while (k < s.length && /\s/.test(s[k])) k++;
            const isKey = k < s.length && s[k] === ":";
            if (expect === "elem" && isKey) {
                out += "{" + tok + ":";
                stack.push("p");
                fixed++;
                expect = "value";
                i = k + 1;
                continue;
            }
            if (!isKey && (expect === "elem" || expect === "value")) {
                out += tok;
                i = after;
                expect = "sep";
                continue;
            }
            if (expect === "key" && isKey) {
                out += tok + ":";
                expect = "value";
                i = k + 1;
                continue;
            }
            return null;
        }
        if (ch === "{" || ch === "[") {
            if (expect === "key") return null;
            stack.push(ch === "{" ? "o" : "a");
            out += ch;
            i++;
            expect = ch === "{" ? "key" : "elem";
            continue;
        }
        if (ch === "}" || ch === "]") {
            if (top() === "p") { out += "}"; stack.pop(); continue; }
            const want = ch === "}" ? "o" : "a";
            if (top() === want) { stack.pop(); out += ch; i++; expect = "sep"; continue; }
            if (stack.length === 0 && expect === "sep") { out += ch; i++; continue; }
            return null;
        }
        if (ch === ",") {
            if (top() === "p") {
                let k = i + 1;
                while (k < s.length && /\s/.test(s[k])) k++;
                if (k < s.length && s[k] === '"') {
                    const [, after] = readString(k);
                    let m = after;
                    while (m < s.length && /\s/.test(s[m])) m++;
                    if (m < s.length && s[m] === ":") {
                        out += ","; expect = "key"; i = k; continue;
                    }
                }
                out += "}"; stack.pop(); out += ","; expect = "elem"; i++; continue;
            }
            out += ",";
            expect = top() === "a" ? "elem" : "key";
            i++;
            continue;
        }
        if (expect === "value" || expect === "elem") {
            let j = i;
            while (j < s.length && !",]}".includes(s[j])) j++;
            out += s.slice(i, j);
            i = j;
            expect = "sep";
            continue;
        }
        return null;
    }
    if (top() === "p") { out += "}"; stack.pop(); }
    if (stack.length > 0) return null;
    return fixed > 0 ? out : null;
}
function parseSpec(raw) {
    if (typeof raw !== "string") return null;
    // v0.4.12 对齐：裸数组 / 单个裸组件在任意层级解析成功后都包壳成 {items:[…]}，
    // 否则 postProcessDshUi 的 items 判定会把它们当失败
    const norm = (v) => {
        if (Array.isArray(v)) return { items: v };
        if (v && typeof v === "object" && !Array.isArray(v.items) && typeof v.type === "string") return { items: [v] };
        return v;
    };
    try { const v = JSON.parse(raw); return v && typeof v === "object" ? norm(v) : null; } catch (_e) {}
    const cheap = cheapRepairs(raw);
    try { const v = JSON.parse(cheap); return v && typeof v === "object" ? norm(v) : null; } catch (_e) {}
    // v0.1.12：宽松解析——处理字符串值内未转义双引号（LLM 常见输出缺陷）
    const lenient = lenientJsonParse(cheap);
    if (lenient && typeof lenient === "object") return norm(lenient);
    // v0.1.12：移植自 VSCode——数组内裸 key/value 对（模型漏写元素的 {）
    const wrapped = wrapBareMembers(cheap);
    if (wrapped) {
        try { const v = JSON.parse(wrapped); if (v && typeof v === "object") return norm(v); } catch (_e) {}
        const wl = lenientJsonParse(wrapped);
        if (wl && typeof wl === "object") return norm(wl);
    }
    // 截断尾巴：栏落定时容器还开着 → 自动闭合再试（v0.4.11）
    const closed = balanceClose(cheap);
    if (closed) {
        try { const v = JSON.parse(closed); return v && typeof v === "object" ? norm(v) : null; } catch (_e) {}
    }
    return repairSpec(cheap);
}

// ---- 结构化围栏切分器（对齐 VSCode markdown.tsx splitDshUiSegments，v0.5.0）----
// 在进 MarkdownRenderer 之前就把 dsh-ui 段切出来：围栏边界 = 「开栏符之后第一个括号平衡的
// JSON 值」，与 CommonMark 围栏语义解耦——开栏符粘句尾、漏写闭合栏、栏内混正文等崩法
// 统一走同一条管道。逐行扫描带普通代码围栏状态，代码示例里的字面 ```dsh-ui 不会误触发。
/** pos 起跳过空白后的首个 { 或 [ 下标；无则 -1 */
function specStart(s, pos) {
    let i = pos;
    while (i < s.length && /\s/.test(s[i])) i++;
    return s[i] === "{" || s[i] === "[" ? i : -1;
}
/** pos 处括号平衡 JSON 值的结束下标（越过该值）；字符串感知、{}[] 混合计数。只管平衡，合法性归 parseSpec */
function balancedEnd(s, pos) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let k = pos; k < s.length; k++) {
        const ch = s[k];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") {
            depth--;
            if (depth === 0) return k + 1;
        }
    }
    return -1;
}
/** 把助手文本切成 {kind:"text"|"fence", text} 段；fence 段是裸 spec 文本 */
// v0.1.12 本质重写：逐行扫描围栏结构（开栏行→收集内容行→闭合栏行），
// 完全不依赖 JSON 括号平衡。原实现用 balancedEnd（inStr 状态机）切分，
// LLM 输出的 JSON 字符串值里常有未转义双引号（如 你没有被"AI 漏一整章"坑过），
// 会搞乱 inStr 状态机，在错误位置找到括号平衡、把 JSON 截断为 517/626 字符导致 parseSpec 失败。
// 闭合围栏（行首 3+ 反引号）是可靠的结构边界，不受 JSON 内部内容影响——这也是 VSCode/DSH 网页版的做法。
function splitDshUiSegments(text) {
    const openerRe = /(`{3,})\s*dsh-ui\b/i;
    if (!openerRe.test(text)) return [{ kind: "text", text }];
    const lines = text.split("\n");
    const segs = [];
    let proseBuf = [];
    let inPlainFence = false;
    let plainFenceTicks = 0;
    let i = 0;
    const flushProse = () => {
        if (proseBuf.length > 0) {
            segs.push({ kind: "text", text: proseBuf.join("\n") });
            proseBuf = [];
        }
    };
    while (i < lines.length) {
        const line = lines[i];
        if (inPlainFence) {
            proseBuf.push(line);
            const closeMatch = /^\s*(`{3,})/.exec(line);
            if (closeMatch && closeMatch[1].length >= plainFenceTicks) inPlainFence = false;
            i++;
            continue;
        }
        const hit = openerRe.exec(line);
        if (hit) {
            const openerTicks = hit[1].length;
            const prefix = line.slice(0, hit.index);
            if (prefix.trim()) proseBuf.push(prefix);
            flushProse();
            i++; // 跳过开栏行
            const fenceLines = [];
            let foundClose = false;
            while (i < lines.length) {
                const fline = lines[i];
                // 闭合围栏：行首可选空白 + 与开栏相同或更多的反引号。
                // 宽松匹配（不要求行尾空白/结束），兼容 LLM 输出的非标准闭合栏（如 ``` 后带语言标签）。
                const closeMatch = /^\s*(`{3,})/.exec(fline);
                if (closeMatch && closeMatch[1].length >= openerTicks) {
                    foundClose = true;
                    i++; // 跳过闭合行
                    break;
                }
                fenceLines.push(fline);
                i++;
            }
            const fenceText = fenceLines.join("\n");
            const start = specStart(fenceText, 0);
            if (start >= 0) {
                segs.push({ kind: "fence", text: fenceText.slice(start).trim() });
            } else {
                // 开栏后没有 JSON（空栏/纯文本）：当正文处理
                if (fenceText.trim()) segs.push({ kind: "text", text: fenceText });
            }
            // 未找到闭合栏：流式半截（永不平衡）仍全归 fence；
            // 但 JSON 已括号平衡时（LLM 忘写闭合栏+后面还有正文）只吃 JSON，
            // 尾巴递归回收成正文——混合策略，兼顾「引号混乱」与「漏闭合吞正文」两类崩法。
            if (!foundClose) {
                if (start >= 0) {
                    const end2 = balancedEnd(fenceText, start);
                    if (end2 >= 0) {
                        segs.pop(); // 弹掉整段 fence，重切成 JSON + 尾巴
                        segs.push({ kind: "fence", text: fenceText.slice(start, end2) });
                        const tail = fenceText.slice(end2);
                        const tailSegs = tail.trim() ? splitDshUiSegments(tail) : [];
                        for (const s2 of tailSegs) segs.push(s2);
                    }
                }
                break;
            }
            continue;
        }
        // 普通代码围栏（记录反引号数量，避免其内部的 ```dsh-ui 误触发）
        const plainMatch = /^\s*(`{3,})/.exec(line);
        if (plainMatch) {
            inPlainFence = true;
            plainFenceTicks = plainMatch[1].length;
        }
        proseBuf.push(line);
        i++;
    }
    flushProse();
    return segs.length > 0 ? segs : [{ kind: "text", text }];
}
/* ==== FENCE-PURE-END ==== */

/* ==== FOLD-PURE-BEGIN — 折叠管线 v2（对齐 dsh-vscode webview/src/fold.ts；回归：node scripts/fold-regress.mjs） ====
 * 事实源：交错 segments（text|thinking|tool 按真实到达顺序）。
 * v2 关键点：chunkrow/text-chunks + chunkrow/reasoning-chunks（历史页正文压缩形态，
 * texts[] 拼接——不接这两个 case 重载必丢正文）；tool/result 的 callId 三级取值
 * （data.callId | data.message.source.callId | data.message.content[0].toolCallId）；
 * 跨回合回溯（turn/end 后落地的结果仍能找到它的活动卡）；步骤卡（step/* → 📍）。 */
class DshFold {
    constructor() {
        this.items = [];
        this._lastSeq = -1;
        this._firstSeq = -1;
        this._turnCounter = 0;
        this._running = false;
        // v0.7.3（对齐 VSCode v0.18.2）：按 "turn:step" 记住哪些步骤的正文/思考已经以
        // 流式 delta 到过——完成消息 assistant/message 与 delta 是同一段文本的两种表示，
        // 按 step 去重才能既不去重掉「多步回合里后续步骤的正文」、也不重复渲染。
        this._streamedText = new Set();
        this._streamedThinking = new Set();
    }
    get seq() { return this._lastSeq; }
    get oldestSeq() { return this._firstSeq; }
    get isRunning() { return this._running; }
    /** 收一条：mux 帧（session/event）/ 历史条目（{event,view?}）/ 裸事件。 */
    push(entryOrEvent) {
        const anyE = entryOrEvent;
        let ev; let view;
        if (anyE && anyE.type === "session/event" && anyE.event && typeof anyE.event === "object") {
            ev = anyE.event; view = anyE;
        } else if (anyE && anyE.event && typeof anyE.event === "object") {
            ev = anyE.event; view = anyE;
        } else {
            ev = anyE;
        }
        if (!ev || typeof ev.type !== "string") return;
        if (typeof ev.seq === "number") {
            if (ev.seq <= this._lastSeq) return; // WS 重连/历史重叠去重
            if (this._firstSeq < 0) this._firstSeq = ev.seq;
            this._lastSeq = ev.seq;
        }
        switch (ev.type) {
            case "user/message": {
                const r = foldExtractUserPayload(ev.data);
                if (r.text || (r.files && r.files.length) || (r.images && r.images.length)) {
                    const item = { kind: "user", key: `u${this._lastSeq}-${this.items.length}`, text: r.text, files: r.files, images: r.images };
                    // 0.1.5 次序：人类消息事件出现在 turn/start **之后**。直接 push 会让「助手回复」排在
                    // 「用户气泡」上面（甚至被当成回合边界丢掉），所以插到当前未结束回合之前。
                    const open = this._openTurn();
                    const at = open ? this.items.lastIndexOf(open) : -1;
                    if (at >= 0) this.items.splice(at, 0, item);
                    else this.items.push(item);
                }
                break;
            }
            case "turn/start": {
                this._running = true;
                // 上一回合若没等到 turn/end（丢帧/中断），先收口，避免它吞掉本轮内容
                const stale = this._openTurn();
                if (stale) { stale.ended = true; stale.liveTool = undefined; }
                this._turnCounter += 1;
                this.items.push({ kind: "turn", key: `t${this._turnCounter}-${this._lastSeq}`, text: "", thinking: "", activities: [], segments: [], ended: false, turnNo: this._turnCounter });
                break;
            }
            case "turn/end": {
                this._running = false;
                const cur = this._openTurn();
                if (cur) {
                    cur.ended = true; cur.liveTool = undefined; cur.lastSeq = this._lastSeq;
                    // v0.7.1 失败回合可见化：reason.kind==="error"（如 REQUEST_EXTENSION / 服务端 5xx）
                    // 必须挂在回合上——否则渲染层只剩一个空气泡，用户会误判「发送没生效」。
                    const fe = foldTurnError(ev.data);
                    if (fe) cur.error = fe;
                }
                break;
            }
            case "assistant/chunk": {
                const d = ev.data || {};
                const chunk = d.chunk;
                // 记住「本 step 的正文/思考已由流式 delta 到过」：紧随其后的完成消息
                // assistant/message 携带同一段文本（历史回放则只有它），按 step 去重即可。
                const stepKey = `${d.turn == null ? "?" : d.turn}:${d.step == null ? "?" : d.step}`;
                if (chunk && chunk.type === "text-delta") this._streamedText.add(stepKey);
                else if (chunk && chunk.type === "reasoning-delta") this._streamedThinking.add(stepKey);
                this._applyChunk(chunk, view);
                break;
            }
            // 历史回放（session/page）把 text/reasoning 压成 chunkrow 行；text-delta 不持久化。
            case "chunkrow/text-chunks": {
                const texts = ev.data && ev.data.texts;
                if (Array.isArray(texts) && texts.length > 0) this._appendSeg("text", texts.join(""));
                break;
            }
            case "chunkrow/reasoning-chunks": {
                const texts = ev.data && ev.data.texts;
                if (Array.isArray(texts) && texts.length > 0) this._appendSeg("thinking", texts.join(""));
                break;
            }
            case "assistant/message": {
                // 用 _ensureTurn：0.1.5 的 user/message 插在 turn/start 之后，按 user 找回合会找不到
                this._ensureTurn();
                // 0.1.5 形状：data.message.content = [{type:"text"|"reasoning"|"tool-call",…}]（数组！）
                // legacy 形状：纯字符串 / {content:"…"}。**逐块处理**：一个回合可以有多个 step，
                // 每个 step 各有一条完成消息——只认第一条会丢掉后续步骤的正文（v0.7.2 的缺口）。
                const d = ev.data || {};
                const msg = d.message || d;
                const content = msg && typeof msg === "object" ? msg.content : undefined;
                const stepKey = `${d.turn == null ? "?" : d.turn}:${d.step == null ? "?" : d.step}`;
                const appendBlock = (kind, t) => {
                    const streamed = kind === "text" ? this._streamedText : this._streamedThinking;
                    if (streamed.has(stepKey)) return; // 该 step 的 delta 已经渲染过同一段文本
                    if (kind === "text") this._appendSeg("text", t);
                    else this._appendSeg("thinking", t);
                };
                if (!Array.isArray(content)) {
                    const mt = typeof msg === "string" ? msg : content;
                    if (typeof mt === "string" && mt) {
                        const cleaned = stripSystemContext(mt);
                        if (cleaned) appendBlock("text", cleaned);
                    }
                    break;
                }
                for (const b of content) {
                    if (!b || typeof b !== "object") continue;
                    const t = typeof b.text === "string" ? b.text : "";
                    if (!t) continue;
                    if (b.type === "text") { const cleaned = stripSystemContext(t); if (cleaned) appendBlock("text", cleaned); }
                    else if (b.type === "reasoning" || b.type === "thinking") appendBlock("thinking", t);
                    // tool-call 部件跳过：宿主紧跟一条独立 tool/call 事件负责活动卡
                }
                break;
            }
            case "tool/call": {
                const d = (ev.data || {});
                const args = foldParseJson(d.arguments);
                const meta = foldSubagentMeta(d.name, args);
                this._toolActivity({
                    key: String(d.callId != null ? d.callId : `tc${this._lastSeq}`),
                    name: meta ? meta.displayName : d.name,
                    args,
                    label: meta ? meta.label : String(d.name || "工具"),
                });
                break;
            }
            case "tool/result": {
                const d = (ev.data || {});
                const preview = foldExtractResultPreview(d, view && view.view);
                const isError = foldIsErrorResult(d);
                this._finishTool(foldResultCallId(d), preview, isError);
                // v0.7.0 产物收集（对齐 VSCode fold：成功的变更类工具 → view.locations[].path）
                if (!isError) this._addProduced(foldProducedPaths(view && view.view));
                break;
            }
            case "step/start": {
                const d = (ev.data || {});
                const key = `st:${d.id != null ? d.id : `${d.turn != null ? d.turn : "?"}-${d.step != null ? d.step : "?"}`}`;
                this._toolActivity({ key, name: d.title || d.name, label: `步骤：${d.title || d.name || `步骤 ${d.step != null ? d.step : ""}`}`.trim() });
                break;
            }
            case "step/end": {
                const d = (ev.data || {});
                const key = `st:${d.id != null ? d.id : `${d.turn != null ? d.turn : "?"}-${d.step != null ? d.step : "?"}`}`;
                this._finishTool(key, "", false);
                break;
            }
            default:
                break;
        }
    }
    pushMany(entries) { for (const e of (entries || [])) this.push(e); }
    /** 本回合产物（本轮成功变更的文件/目录路径）——去重追加（对齐 VSCode addProduced）。 */
    _addProduced(paths) {
        if (!paths || !paths.length) return;
        const cur = this._ensureTurn();
        if (!cur.produced) cur.produced = [];
        for (const p of paths) if (!cur.produced.includes(p)) cur.produced.push(p);
    }
    /** 前插更早的历史页（条目按时间正序到达）。 */
    unshiftMany(entries) {
        const scratch = new DshFold();
        scratch.pushMany(entries);
        if (scratch.oldestSeq >= 0 && (this._firstSeq < 0 || scratch.oldestSeq < this._firstSeq)) {
            this._firstSeq = scratch.oldestSeq;
        }
        this.items = [...scratch.items, ...this.items];
    }
    reset() {
        this.items = []; this._lastSeq = -1; this._firstSeq = -1; this._turnCounter = 0; this._running = false;
        this._streamedText.clear(); this._streamedThinking.clear();
    }
    _applyChunk(chunk, view) {
        if (!chunk || typeof chunk.type !== "string") return;
        this._ensureTurn(); // turn/start 之前的早到 chunk 也归一轮
        switch (chunk.type) {
            case "text-delta":
                if (typeof chunk.text === "string") this._appendSeg("text", chunk.text);
                break;
            case "reasoning-delta":
                if (typeof chunk.text === "string") this._appendSeg("thinking", chunk.text);
                break;
            case "usage":
            case "finish":
                break; // 纯元数据
            case "tool-call":
            case "tool-call-delta": {
                const name = chunk.name != null ? chunk.name : chunk.toolName;
                const args = foldParseJson(chunk.arguments != null ? chunk.arguments : (chunk.args != null ? chunk.args : chunk.input));
                const meta = foldSubagentMeta(name, args);
                this._toolActivity({
                    key: String(chunk.callId != null ? chunk.callId : (chunk.toolCallId != null ? chunk.toolCallId : (chunk.id != null ? chunk.id : `c${this._lastSeq}`))),
                    name: meta ? meta.displayName : name,
                    args,
                    label: meta ? meta.label : String(name || "工具"),
                });
                break;
            }
            case "tool-result":
            case "tool-call-result": {
                const preview = foldExtractResultPreview(chunk, view && view.view);
                const isError = foldIsErrorResult(chunk);
                this._finishTool(foldResultCallId(chunk), preview, isError);
                break;
            }
            case "agent-start":
                this._toolActivity({ key: `ag:${chunk.agentId != null ? chunk.agentId : (chunk.id != null ? chunk.id : this._lastSeq)}`, name: chunk.name, label: `👤 Agent ${chunk.name || ""}` });
                break;
            case "agent-end":
                this._finishTool(`ag:${chunk.agentId != null ? chunk.agentId : (chunk.id != null ? chunk.id : "")}`, foldResultPreviewOf(chunk.result), !!chunk.error);
                break;
            case "subagent-start":
                this._toolActivity({
                    key: `sa:${chunk.subagentId != null ? chunk.subagentId : (chunk.id != null ? chunk.id : this._lastSeq)}`,
                    name: chunk.name != null ? chunk.name : chunk.agentId,
                    label: `👥 子代理 ${chunk.name || chunk.agentId || ""}${chunk.task ? `（${String(chunk.task).slice(0, 30)}）` : ""}`,
                });
                break;
            case "subagent-end":
                this._finishTool(`sa:${chunk.subagentId != null ? chunk.subagentId : (chunk.id != null ? chunk.id : "")}`, foldResultPreviewOf(chunk.result), !!chunk.error);
                break;
            case "step-start":
                this._toolActivity({ key: `st:${chunk.id != null ? chunk.id : this._lastSeq}`, name: chunk.title, label: `步骤：${chunk.title || chunk.name || ""}` });
                break;
            case "step-end":
                this._finishTool(`st:${chunk.id != null ? chunk.id : ""}`, "", false);
                break;
            case "block-start":
            case "block-end":
                break; // 噪音
            default:
                break;
        }
    }
    _ensureTurn() {
        let cur = this._openTurn();
        if (!cur) {
            this._turnCounter += 1;
            cur = { kind: "turn", key: `t${this._turnCounter}-${this._lastSeq}`, text: "", thinking: "", activities: [], segments: [], ended: false, turnNo: this._turnCounter };
            this.items.push(cur);
            this._running = true;
        }
        return cur;
    }
    /** 同类尾段拼接，异类新开——segments 保持真实到达顺序（text→tool→text 就按这个序渲染）。 */
    _appendSeg(kind, delta) {
        const cur = this._ensureTurn();
        if (kind === "text") cur.text += delta;
        else cur.thinking += delta;
        const last = cur.segments[cur.segments.length - 1];
        if (last && last.kind === kind) last.text += delta;
        else cur.segments.push(kind === "text" ? { kind: "text", text: delta } : { kind: "thinking", text: delta });
    }
    /** 最近一个未结束的回合——**跨过插在回合中间的 user/message**（含注入帧剥剩的）。
     *  0.1.5 次序是 turn/start → user/message → assistant/message，若把 user 当回合边界，
     *  助手正文会找不到回合被丢弃、turn/end 也会漏标（面板整轮空白）。 */
    _openTurn() {
        for (let i = this.items.length - 1; i >= 0; i--) {
            const it = this.items[i];
            if (it.kind === "turn" && !it.ended) return it;
        }
        return undefined;
    }
    _currentTurn() {
        for (let i = this.items.length - 1; i >= 0; i--) {
            const it = this.items[i];
            if (it.kind === "user") return undefined;
            if (it.kind === "turn") return it;
        }
        return undefined;
    }
    _toolActivity(init) {
        const cur = this._ensureTurn();
        const existing = cur.activities.find((a) => a.key === init.key);
        if (existing) {
            if (init.name) existing.name = init.name;
            if (init.args !== undefined) existing.args = init.args;
            return;
        }
        const act = {
            key: init.key,
            kind: init.kind != null ? init.kind : (init.label.startsWith("👥") ? "subagent" : (init.label.startsWith("👤") ? "agent" : (init.label.startsWith("步骤") ? "step" : "tool"))),
            label: init.label,
            detail: foldArgsPreview(init.args),
            state: "running",
            callId: init.key,
            name: init.name,
            args: init.args,
        };
        cur.activities.push(act);
        cur.segments.push({ kind: "tool", act });
        cur.liveTool = act.name ? `${act.name}${act.detail ? ` · ${act.detail.slice(0, 60)}` : ""}` : act.label;
    }
    _finishTool(key, preview, isError) {
        if (!key) return;
        // 先当前轮，再有限回溯——turn/end 之后才落地的结果也要能找到它的活动卡
        const turns = [];
        for (let i = this.items.length - 1; i >= 0 && turns.length < 5; i--) {
            const it = this.items[i];
            if (it.kind === "turn") turns.push(it);
        }
        for (const turn of turns) {
            const act = turn.activities.find((a) => a.key === key);
            if (act) {
                act.state = isError ? "error" : "done";
                if (preview) act.resultPreview = preview;
                break;
            }
        }
        const turn = turns[0];
        if (!turn) return;
        for (let i = turn.activities.length - 1; i >= 0; i--) {
            const a = turn.activities[i];
            if (a.state === "running") { turn.liveTool = a.name ? `${a.name}${a.detail ? ` · ${a.detail.slice(0, 60)}` : ""}` : a.label; return; }
        }
        turn.liveTool = undefined;
    }
}

/** 子代理伪装成普通 tool/call（name=subagent/workflow/ralph/…）→ 👥 换脸 */
function foldSubagentMeta(name, args) {
    const n = typeof name === "string" ? name.toLowerCase() : "";
    if (!["subagent", "subagent_fork", "ralph", "workflow", "agent_teams_add_member"].includes(n)) return null;
    const a = args || {};
    const desc =
        (typeof a.description === "string" && a.description) ||
        (typeof a.prompt === "string" ? a.prompt.split("\n", 1)[0].slice(0, 40) : "") ||
        (typeof a.objective === "string" ? a.objective.split("\n", 1)[0].slice(0, 40) : "") ||
        "";
    return { label: `👥 子代理${desc ? ` · ${desc.slice(0, 50)}` : ""}`, displayName: desc.slice(0, 50) || String(name) };
}

function foldArgsPreview(args) {
    if (args === undefined) return "";
    try {
        const s = typeof args === "string" ? args : JSON.stringify(args);
        return s.length > 160 ? `${s.slice(0, 160)}…` : s;
    } catch (_e) { return ""; }
}

function foldResultPreviewOf(result) {
    if (result === undefined || result === null) return undefined;
    try {
        const s = typeof result === "string" ? result : JSON.stringify(result);
        return s.length > 200 ? `${s.slice(0, 200)}…` : s;
    } catch (_e) { return undefined; }
}

/** wire fact（rc.2 + alpha.5 实测）：tool/result 的 callId 在 data.callId、
 *  data.message.source.callId 或 data.message.content[0].toolCallId —— 三级都收。 */
function foldProducedPaths(view) {
    // 对齐 VSCode producedPathsFromCallView：只有 diff 卡与 generic/edit 卡算产出
    // （读/删除永不计入）；locations[].path 即变更位置。
    if (!view || typeof view !== "object") return [];
    if (view.card !== "diff" && !(view.card === "generic" && view.kind === "edit")) return [];
    if (!Array.isArray(view.locations)) return [];
    return view.locations.map((l) => (l && typeof l.path === "string" ? l.path : null)).filter(Boolean);
}
function foldResultCallId(d) {
    return String(
        (d && (d.callId != null ? d.callId : (d.toolCallId != null ? d.toolCallId
            : (d.message && d.message.source && d.message.source.callId)))) ||
        (d && d.message && d.message.content && d.message.content[0] && d.message.content[0].toolCallId) ||
        (d && d.id) || ""
    );
}

function foldExtractResultPreview(data, view) {
    const d = data || {};
    const text =
        (d.message && d.message.content && d.message.content[0] && d.message.content[0].content && d.message.content[0].content[0] && d.message.content[0].content[0].text) ||
        (d.message && d.message.content && d.message.content[0] && d.message.content[0].text) ||
        (d.content && d.content[0] && d.content[0].text) ||
        d.text;
    if (typeof text === "string" && text) return text.length > 200 ? `${text.slice(0, 200)}…` : text;
    if (view && typeof view.card === "string") {
        return view.card.length > 200 ? `${view.card.slice(0, 200)}…` : view.card;
    }
    return foldResultPreviewOf(d.result);
}

function foldIsErrorResult(data) {
    const d = data || {};
    if (d.isError === true) return true;
    const content = d.message && d.message.content && d.message.content[0];
    return !!(content && content.isError === true);
}

/** v0.7.2 助手消息内容 → {text, thinking}。
 *  DSH 0.1.5 形状：content = [{type:"text"|"reasoning"|"tool-call", text?}]（数组）；
 *  legacy 形状：纯字符串 / {content:"…"}。
 *  工具调用部件不算正文（另有 tool/call 事件负责活动卡），避免把 JSON 参数当回答显示。 */
function foldAssistantParts(parts) {
    if (typeof parts === "string") return { text: parts, thinking: "" };
    if (!Array.isArray(parts)) return { text: "", thinking: "" };
    let text = "";
    let thinking = "";
    for (const p of parts) {
        if (typeof p === "string") { text += p; continue; }
        if (!p || typeof p !== "object") continue;
        const t = typeof p.text === "string" ? p.text : (typeof p.content === "string" ? p.content : "");
        if (!t) continue;
        const kind = p.type;
        if (kind === "reasoning" || kind === "thinking" || kind === "reasoning-delta") thinking += t;
        else if (kind === "text" || kind === "text-delta" || kind === undefined || kind === null) text += t;
        // 其余（tool-call / tool-call-delta / …）不进正文
    }
    return { text, thinking };
}

/** 最新一个回合的正文/思考/是否结束/失败原因（轮询兜底 + catchup 判定用）。
 *  与 DshFold 共用同一套形状处理：0.1.5 的 assistant/message 是 content 数组。 */
function foldLatestTurn(events) {
    if (!Array.isArray(events) || events.length === 0) return null;
    let startIdx = -1;
    for (let i = 0; i < events.length; i++) {
        const t = events[i] && events[i].event && events[i].event.type;
        if (t === "turn/start") startIdx = i;
    }
    if (startIdx < 0) return null;
    let text = "";
    let thinking = "";
    let ended = false;
    let error = null;
    // 按 step 去重：完成消息与流式 delta 是同一段文本的两种表示（与 DshFold 同规则）
    const streamedText = new Set();
    const streamedThinking = new Set();
    for (let i = startIdx; i < events.length; i++) {
        const ev = (events[i] && events[i].event) || {};
        const d = ev.data || {};
        const stepKey = `${d.turn == null ? "?" : d.turn}:${d.step == null ? "?" : d.step}`;
        if (ev.type === "turn/end") { ended = true; error = foldTurnError(ev.data) || error; }
        else if (ev.type === "assistant/chunk") {
            const ch = d.chunk;
            if (!ch) continue;
            if (ch.type === "text-delta" && typeof ch.text === "string") { streamedText.add(stepKey); text += ch.text; }
            else if (ch.type === "reasoning-delta" && typeof ch.text === "string") { streamedThinking.add(stepKey); thinking += ch.text; }
        } else if (ev.type === "chunkrow/text-chunks") {
            const texts = d.texts;
            if (Array.isArray(texts)) text += texts.join("");
        } else if (ev.type === "chunkrow/reasoning-chunks") {
            const texts = d.texts;
            if (Array.isArray(texts)) thinking += texts.join("");
        } else if (ev.type === "assistant/message") {
            const m = d.message || d.content || d;
            const parts = (m && typeof m === "object" && m.content !== undefined) ? m.content : m;
            const got = foldAssistantParts(parts);
            // 多步回合的每一步都要收（旧实现用 `!text` 守卫 → 只剩第一步的正文）
            if (got.text && !streamedText.has(stepKey)) text += got.text;
            if (got.thinking && !streamedThinking.has(stepKey)) thinking += got.thinking;
        }
    }
    return { text, thinking, ended, error };
}

/** v0.7.1 turn/end 的失败 reason → 可渲染的 {message, code}；正常结束/无 reason 返回 undefined。
 *  DSH 形状：{turn, reason:{kind:"error", error:{message, code}}}（如 REQUEST_EXTENSION）。 */
function foldTurnError(data) {
    const reason = data && data.reason;
    if (!reason || typeof reason !== "object" || reason.kind !== "error") return undefined;
    const err = (reason.error && typeof reason.error === "object") ? reason.error : {};
    const message = (typeof err.message === "string" && err.message)
        ? err.message
        : (typeof reason.message === "string" && reason.message ? reason.message : "回合以错误结束（服务端未提供详情）");
    return { message, code: typeof err.code === "string" ? err.code : "" };
}

function foldParseJson(raw) {
    if (typeof raw !== "string") return raw;
    try { return JSON.parse(raw); } catch (_e) { return undefined; }
}

/** user/message → (人类文本, 附件标签, 图片)。引用文件部件只留标签不留正文。
 *  **source.kind 是权威判据（DSH 0.2.0+）**：只有 kind==="user" 才是用户真正发送的消息；
 *  runtime-context / time-context / skill-catalog / agent-instructions / plugin:* /
 *  model-selection / user-approval 都是宿主注入帧，必须整条丢弃（不能当消息气泡渲染）。
 *  旧宿主没有 source.kind 时退回文本头启发式（INJECTED_HEADS + 段落剥离）。 */
function foldExtractUserPayload(data) {
    const d = data || {};
    const srcKind = typeof (d.source && d.source.kind) === "string" ? d.source.kind : "";
    if (srcKind && srcKind !== "user") return { text: "", files: [], images: [] };
    const parts = [];
    const files = [];
    const images = [];
    const consider = (t) => {
        const m = /^\[引用文件 (.+?)\]\n?/.exec(String(t).trim());
        if (m) { files.push(m[1]); return; }
        parts.push(t);
    };
    if (typeof d.text === "string") consider(d.text);
    else if (Array.isArray(d.content)) {
        for (const c of d.content) {
            if (c && c.type === "image" && c.attachment && typeof c.attachment.attachmentId === "string" && c.attachment.attachmentId) {
                images.push({
                    attachment: c.attachment,
                    attachmentId: c.attachment.attachmentId,
                    mediaType: c.attachment.mediaType || "image/png",
                    name: c.attachment.name,
                    ...(typeof c.dataUrl === "string" ? { dataUrl: c.dataUrl } : {}),
                });
                continue;
            }
            if (c && typeof c.text === "string" && c.text) consider(c.text);
        }
    } else if (typeof d.content === "string") consider(d.content);
    const raw = parts.join("\n\n");
    // 指令注入（AGENTS.md/技能文档）以独立多段文档到达：首段是指令头 → 整条丢弃
    const firstLine = ((raw.split(/\n\s*\n/, 1)[0] || "").split("\n", 1)[0] || "").trim();
    if (/^Instructions from\b/.test(firstLine)) return { text: "", files, images };
    return { text: stripSystemContext(raw), files, images };
}
/** 同轮连续 tool 段合并为一个工具组（对齐 VSCode ToolGroup：`▸ 工具组 · N 步`）。
 *  返回 [{kind:"tool",act} | {kind:"toolgroup",acts}]；文本/思考段原样保留并切断分组。 */
function groupToolSegments(segments) {
    const out = [];
    let run = [];
    const flush = () => {
        if (!run.length) return;
        if (run.length === 1) out.push({ kind: "tool", act: run[0] });
        else out.push({ kind: "toolgroup", acts: run.slice() });
        run = [];
    };
    for (const s of segments || []) {
        if (s && s.kind === "tool" && s.act) run.push(s.act);
        else { flush(); out.push(s); }
    }
    flush();
    return out;
}

/* ==== FOLD-PURE-END ==== */

/* ==== QUESTION-PURE-BEGIN — 用户提问应答编码（回归：node scripts/question-regress.mjs） ====
 * 契约（@deepseek-ai/dsh-user-questions 的 AskUserQuestionAnswer）：
 *   { answers: [{ id: string, selected: string[]（选中项 label）, custom?: string }] }
 * DSH 侧 `ask_user_question` 直接做 `[...answer.selected]`——selected 不是数组就会
 * 抛 `Error: answer.selected is not iterable`（v0.7.1 之前的 bug：插件把答案拼成字符串）。
 * 语义对齐 dsh-client-ui-user-questions 的 QuestionComposer.submitDrafts：
 *   · 单选且自定义非空 → selected 清空、只留 custom（自定义覆盖选项）
 *   · 多选 → selected 与 custom 并存
 *   · id 必须回显提问方的 id；缺失才退化为序号（避免发 undefined 给服务端）
 *   · selected 只允许题面 options 里的 label（题面给了选项时才做交集，挡脏值）
 */
function questionAnswerItem(question, draft, fallbackId) {
    const q = (question && typeof question === "object") ? question : { question };
    const id = typeof q.id === "string" && q.id ? q.id : String(fallbackId == null ? "" : fallbackId);
    const raw = (draft && Array.isArray(draft.selected)) ? draft.selected : [];
    const labels = (Array.isArray(q.options) ? q.options : [])
        .map((o) => (typeof o === "string" ? o : (o && o.label) || ""))
        .filter((l) => typeof l === "string" && l);
    const selected = labels.length ? raw.filter((s) => typeof s === "string" && labels.includes(s)) : raw.filter((s) => typeof s === "string" && s);
    const custom = (draft && typeof draft.custom === "string") ? draft.custom.trim() : "";
    const multi = q.multiSelect === true || q.multi === true;
    return {
        id,
        selected: (custom === "" || multi) ? selected : [],
        ...(custom === "" ? {} : { custom }),
    };
}

/** 整题作答：questions=服务端问题数组，drafts=每题 {selected:[],custom:""}。 */
function questionAnswer(questions, drafts) {
    const qs = Array.isArray(questions) ? questions : [];
    const ds = Array.isArray(drafts) ? drafts : [];
    return { answers: qs.map((q, i) => questionAnswerItem(q, ds[i], i)) };
}
/* ==== QUESTION-PURE-END ==== */

/* ==== MODEL-PURE-BEGIN — 会话真实模型解析（回归：node scripts/model-regress.mjs） ====
 * 为什么要有这块（对齐 VSCode v0.18.3，实测同一坑）：
 *   `session/modelCatalog`（无 sessionId 参数）返回的 `default` 是**宿主全局默认模型**——
 *   那是「新会话从哪个模型起步」，全项目共享，**不是某个已存在会话的模型**。
 *   旧实现把它当会话模型显示（芯片/下拉会说谎：会话实际跑 deepseek-official，
 *   面板却显示 comleader），并把它写进「本项目最近使用模型」→ 跨项目串味。
 *   会话自己的模型在宿主 `modelSelection` 投影里：`{lastUsed, next}`。
 *     · lastUsed = 最近一次真实请求走的路由
 *     · next     = 待生效的切换（selectModel 后立刻反映），无则回落 lastUsed
 *   selectModel 的回执 `{selected:{provider,model,reasoningEffort?}}` 是宿主**归一化**后的值，
 *   显示与记忆都要用它，避免显示与实际请求漂移。
 */
function modelChoiceOf(value) {
    if (!value || typeof value !== "object") return undefined;
    const provider = typeof value.provider === "string" ? value.provider : "";
    const model = typeof value.model === "string" ? value.model : "";
    if (!provider || !model) return undefined;
    const effort = typeof value.reasoningEffort === "string" && value.reasoningEffort ? value.reasoningEffort : "";
    return effort ? { provider, model, reasoningEffort: effort } : { provider, model };
}

/** 会话真实模型：modelSelection.next 优先（待生效切换立刻可见），无则 lastUsed。
 *  传 catalog 形状（{default:…}/{groups:…}）必须返回 undefined——它永远不能冒充会话模型。 */
function realModelOf(modelSelection) {
    if (!modelSelection || typeof modelSelection !== "object") return undefined;
    if (!("next" in modelSelection) && !("lastUsed" in modelSelection)) return undefined;
    return modelChoiceOf(modelSelection.next) || modelChoiceOf(modelSelection.lastUsed);
}

/** 从 projections 载荷里取 modelSelection：兼容 {values:{modelSelection}} 与 {modelSelection}
 *  （历史快照给前者，投影帧给后者）。 */
function modelSelectionOf(projections) {
    if (!projections || typeof projections !== "object") return undefined;
    if (projections.values && typeof projections.values === "object") return projections.values.modelSelection;
    return projections.modelSelection;
}

/** selectModel 回执归一化：宿主给了 selected 就用它，否则退回请求值。 */
function modelEchoOf(result, fallback) {
    const sel = result && typeof result === "object" ? result.selected : undefined;
    return modelChoiceOf(sel) || modelChoiceOf(fallback);
}

/** 该会话是否可以把模型记进「本项目最近使用」：真实会话、非空白、非子代理、本工作区。
 *  子代理会话与用户会话共享 cwd，但可能跑别的模型——不能当项目默认。 */
function modelMemoryWorthy(row, sameWorkspace) {
    if (!row || typeof row !== "object") return false;
    if (row.blank) return false;
    if (row.origin === "subagent") return false;
    return !!sameWorkspace;
}
/** 模型目录检索过滤：大小写不敏感匹配 label / provider / model 任一字段；空查询返回全部。 */
function filterModelEntries(entries, query) {
    const list = Array.isArray(entries) ? entries : [];
    const q = String(query == null ? "" : query).trim().toLowerCase();
    if (!q) return list.slice();
    return list.filter((e) => {
        if (!e) return false;
        return String(e.label || "").toLowerCase().includes(q)
            || String(e.provider || "").toLowerCase().includes(q)
            || String(e.model || "").toLowerCase().includes(q);
    });
}
/** 模型显示名：与 DSH Web 一致，直接使用目录返回的 name（无则 model id）；不去渠道前缀，
 *  否则 EasyCLIProxyAPI 等渠道下多个不同实际模型会被折叠成同名（如多个 deepseek-v4.1-flash）。 */
function modelDisplayName(provider, model, name) {
    return String(name || model || "").trim();
}
/* ==== MODEL-PURE-END ==== */

/* ==== PERM-PURE-BEGIN — 会话级权限现值归一化（回归：node scripts/perm-regress.mjs） ====
   为什么需要它（对齐 dsh-vscode 0.21.1 复核抓到的同类修正）：
   `settings/describe` 的 `permission.defaultPreset` 是**服务器全局默认**——只影响
   「未来新建的会话」；某个会话**当前**用的预设只在该会话的 `permissions` 投影里。
   旧实现把全局默认当成"当前会话预设"显示，于是切到没有投影推送的会话时，
   下拉里显示的是别的来源的值（用户以为这个会话就是这个预设）。
   载荷三种形态都要认：裸字符串 / `{values:{permissions}}`（历史快照）/ `{permissions}`（投影帧）。 */
function permissionValueOf(projections) {
    if (!projections || typeof projections !== "object") return null;
    const p = (projections.values && typeof projections.values === "object")
        ? projections.values.permissions
        : projections.permissions;
    return permissionIdOf(p);
}

/** 单个 permissions 值 → 预设 id（认字符串与几种对象字段；认不出返回 null，不许编值）。 */
function permissionIdOf(p) {
    if (typeof p === "string") return p || null;
    if (p && typeof p === "object") {
        const v = p.currentValue || p.currentPreset || p.preset || p.value || p.name;
        return typeof v === "string" && v ? v : null;
    }
    return null;
}
/** 权限预设 id → 界面显示名。DSH 目录里 name 与 value 同为英文 id，已知预设给中文短标签；
 *  未知预设优先用服务端给的 label（不同才用），否则回显原 id。value 始终仍是 id。 */
const PERMISSION_DISPLAY_NAMES = Object.freeze({
    "read-only": "只读",
    "workspace-write": "工作区可写",
    "danger-full-access": "完全访问",
    "auto": "自动",
});
function permissionDisplayLabel(id, fallback) {
    const key = String(id || "").trim();
    if (PERMISSION_DISPLAY_NAMES[key]) return PERMISSION_DISPLAY_NAMES[key];
    const fb = String(fallback || "").trim();
    return fb && fb !== key ? fb : key;
}
/* ==== PERM-PURE-END ==== */

/* ==== INSTANCE-PURE-BEGIN — 该连哪个 DSH 实例（回归：node scripts/instance-regress.mjs） ====
   背景（2026-10-08 用户报「连不上」）：插件原来只有一个「服务端口」，默认 3080 —— 那是
   **旧 CLI（dsh web）**的端口。用户 2026-09-30 删掉旧 CLI 后 3080 再没有服务，而
   **桌面版 App**一直活着（需要鉴权，插件的 v012 鉴权链本来就支持）。

   2026-10-19（DSH 0.2.1）：桌面版宿主改用 `--port 0`，端口由系统分配、**每次启动都变**
   （官方 release note v0.2.1-alpha.1：避免 Windows 保留端口范围导致应用起不来）⇒
   19387 只对 ≤0.2.0 成立。所以桌面版候选改为**运行时发现**（`discoverDesktopPorts`），
   19387 仅作兼容候选；显式配置仍最高优先（对齐 dsh-vscode §3.5）。

   纯函数只做"决策"：给定配置 + 已发现端口 + 各候选探活结果，返回该连谁。 */
const LEGACY_DESKTOP_PORT = 19387; // ≤0.2.0 桌面版固定端口（0.2.1+ 由系统分配）
const LEGACY_WEB_PORT = 3080;      // 旧 CLI `dsh web` 的默认端口（可配置）
const INSTANCE_MODES = ["auto", "desktop", "legacy"];

/** 桌面版候选：优先用发现到的端口（升序）；一个都没发现时退回兼容端口 19387，
 *  让上层能给出"打开桌面版 App"的指引。 */
function desktopCandidates(desktopPorts) {
    const ports = (Array.isArray(desktopPorts) ? desktopPorts : [])
        .map((p) => Number(p))
        .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
    const uniq = [...new Set(ports)].sort((a, b) => a - b);
    const list = uniq.length ? uniq : [LEGACY_DESKTOP_PORT];
    return list.map((port) => ({
        kind: "desktop",
        port,
        label: "桌面版 App（127.0.0.1:" + port + (uniq.length ? "，自动发现" : "，兼容端口") + "）",
    }));
}

/** 候选实例（按探测顺序）。settings.instance 非法/缺失一律按 auto（宽松校验）。 */
function instanceCandidates(settings, desktopPorts) {
    const st = settings || {};
    const mode = INSTANCE_MODES.includes(st.instance) ? st.instance : "auto";
    const legacyPort = Number(st.port) > 0 ? Number(st.port) : LEGACY_WEB_PORT;
    const legacy = { kind: "legacy", port: legacyPort, label: "旧版 dsh web（127.0.0.1:" + legacyPort + "）" };
    const desktops = desktopCandidates(desktopPorts);
    if (mode === "desktop") return desktops;
    if (mode === "legacy") return [legacy];
    // auto：桌面版优先（它是常驻实例）；同端口去重时桌面版优先
    const all = [...desktops, legacy];
    return all.filter((c, i) => all.findIndex((x) => x.port === c.port) === i);
}

/** 决策：alive 是 { [port]: boolean } 探活表。全不通时返回**首选**并标 alive:false ——
 *  让上层给出"打开桌面版 App"的指引，而不是去跑旧版启动命令（那是这次故障误导的来源）。 */
function pickInstance(settings, alive, desktopPorts) {
    const cands = instanceCandidates(settings, desktopPorts);
    const ok = alive || {};
    for (const c of cands) if (ok[c.port]) return Object.assign({}, c, { alive: true });
    return Object.assign({}, cands[0], { alive: false });
}
/* ==== INSTANCE-PURE-END ==== */

/** 桌面版 App 可执行文件（本机安装位；找不到返回 ""）。 */
function desktopAppExe() {
    const local = process.env.LOCALAPPDATA || "";
    const cands = [
        local ? path.join(local, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe") : "",
        local ? path.join(local, "DeepSeek Harness", "DeepSeek Harness.exe") : "",
    ].filter(Boolean);
    for (const c of cands) {
        try { if (fs.existsSync(c)) return c; } catch (_e) { /* ignore */ }
    }
    return "";
}

/* ==== DESKTOP-DISCOVERY-BEGIN — 桌面版端口运行时发现（DSH 0.2.1+；工具：scripts/which-port.mjs） ====
   桌面版宿主 0.2.1 起用 `--port 0`，端口由系统分配且**不落盘**（全盘无端口文件），所以只能问
   Windows「桌面版进程开着哪些监听端口」：

   - 快路径（实测 ~0.2s，不依赖 PowerShell）：`tasklist /FI "IMAGENAME eq DeepSeek Harness.exe"`
     取 PID → `netstat -ano -p tcp` 里匹配「本地地址末段端口 + 对端通配 0.0.0.0:0/[::]:0 + 末列
     PID ∈ 集合」。端口/对端/PID 都是纯 ASCII，按行锚定解析，不吃系统语言。
   - 兜底（上限 3s）：快路径看到进程却没拿到端口时用 PowerShell `Get-NetTCPConnection`
     （含按安装目录找 `node.exe` 宿主）；`NO_NETTCPIP` / `DISCOVERY_ERROR` 哨兵让失败可见，
     不再"没发现端口"与"App 没开"混为一谈。
   - 只取桌面版进程自己的监听，**不扫全端口**；任何失败都返回 [] 并写下 lastDiscoveryNote()，
     上层退回固定候选（19387/3080），不会把插件卡死。 */
const DISCOVERY_MAX_PORTS = 8;
const DISCOVERY_TIMEOUT_MS = 3000;
let _discoveryNote = "";

function lastDiscoveryNote() {
    return _discoveryNote;
}

function runCapture(file, args, timeoutMs) {
    return new Promise((resolve) => {
        child_process.execFile(
            file,
            args,
            { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
            (err, stdout) => resolve({ err: err || null, stdout: typeof stdout === "string" ? stdout : "" }),
        );
    });
}

async function discoverDesktopPortsFast() {
    const list = await runCapture("tasklist", ["/FI", "IMAGENAME eq DeepSeek Harness.exe", "/FO", "CSV", "/NH"], 2500);
    const pids = new Set();
    for (const m of list.stdout.matchAll(/"([^"]+)","(\d+)"/g)) pids.add(Number(m[2]));
    if (pids.size === 0) return { ports: [], sawProcess: false };
    const net = await runCapture("netstat", ["-ano", "-p", "tcp"], 2500);
    const ports = new Set();
    for (const line of net.stdout.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 5 || cols[0].toUpperCase() !== "TCP") continue;
        const pid = Number(cols[cols.length - 1]);
        if (!pids.has(pid)) continue;
        if (!/^(0\.0\.0\.0:0|\[::\]:0)$/.test(cols[2])) continue; // 只听监听态（对端通配）
        const m = /:(\d+)$/.exec(cols[1]);
        if (!m) continue;
        const port = Number(m[1]);
        if (port > 0 && port <= 65535) ports.add(port);
    }
    return { ports: [...ports].sort((a, b) => a - b), sawProcess: true };
}

async function discoverDesktopPortsViaPowerShell(appPath) {
    const installDir = appPath
        ? path.dirname(appPath)
        : path.join(process.env.LOCALAPPDATA || "", "Programs", "DeepSeek Harness");
    const escapedDir = installDir.replace(/'/g, "''");
    const script =
        "try { " +
        "if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) { 'NO_NETTCPIP' } else { " +
        "$ids = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id); " +
        "$ports = @(); " +
        "if ($ids.Count -gt 0) { $ports = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $ids -contains $_.OwningProcess } | Select-Object -ExpandProperty LocalPort) }; " +
        "if (($ports.Count -eq 0) -and ($ids.Count -gt 0)) { " +
        "$dir = '" + escapedDir + "'; " +
        "$more = @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | " +
        "Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } | " +
        "Select-Object -ExpandProperty ProcessId); " +
        "if ($more) { $ports = @(Get-NetTCPConnection -State Listen | Where-Object { $more -contains $_.OwningProcess } | Select-Object -ExpandProperty LocalPort) } " +
        "}; " +
        "$ports | Sort-Object -Unique } } catch { 'DISCOVERY_ERROR' }";
    const res = await runCapture("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], DISCOVERY_TIMEOUT_MS);
    if (res.err) {
        _discoveryNote = "端口自动发现失败（PowerShell 不可用或被策略禁止）";
        return [];
    }
    if (res.stdout.includes("NO_NETTCPIP")) {
        _discoveryNote = "端口自动发现不可用（系统缺少 NetTCPIP 模块）";
        return [];
    }
    if (res.stdout.includes("DISCOVERY_ERROR")) {
        _discoveryNote = "端口自动发现失败（PowerShell 执行出错）";
        return [];
    }
    return [...new Set(res.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).map(Number))]
        .filter((port) => port > 0 && port <= 65535)
        .sort((a, b) => a - b)
        .slice(0, DISCOVERY_MAX_PORTS);
}

/** 返回桌面版 App 当前监听的端口（Windows；失败返回 []）。 */
async function discoverDesktopPorts(appPath) {
    if (process.platform !== "win32") return [];
    try {
        const fast = await discoverDesktopPortsFast();
        if (fast.ports.length > 0) {
            _discoveryNote = "";
            return fast.ports.slice(0, DISCOVERY_MAX_PORTS);
        }
        // 没有桌面版进程 ⇒ 无需兜底（省掉 ~2s 的 PowerShell）
        if (!fast.sawProcess) return [];
        const slow = await discoverDesktopPortsViaPowerShell(appPath);
        if (slow.length > 0) _discoveryNote = "";
        return slow;
    } catch (e) {
        _discoveryNote = "端口自动发现失败：" + (e && e.message ? e.message : String(e));
        return [];
    }
}
/* ==== DESKTOP-DISCOVERY-END ==== */

/** 探活并决定该连哪个实例：先发现桌面版端口（0.2.1+ 动态），再按候选顺序做 TCP 探活。
 *  返回 {kind, port, label, alive, discovered, probed:[{kind,port,label,alive}]}。
 *  显式配置（desktop/legacy）仍最高优先，只是 desktop 的端口不再是字面量。 */
async function resolveInstance(settings) {
    const customUrl = normalizeServerUrl(settings && settings.serverUrl);
    if (customUrl) {
        const u = new URL(customUrl);
        const port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
        const host = u.hostname.replace(/^\[|\]$/gu, "");
        let alive = false;
        try { alive = await tcpProbe(port, 800, host); } catch (_e) { alive = false; }
        const entry = { kind: "custom", port, label: "自定义服务器（" + customUrl + "）", alive };
        return Object.assign({}, entry, { baseUrl: customUrl, discovered: [], probed: [entry] });
    }
    let discovered = [];
    try { discovered = await discoverDesktopPorts(desktopAppExe()); } catch (_e) { discovered = []; }
    const cands = instanceCandidates(settings, discovered);
    const alive = {};
    for (const c of cands) {
        try { alive[c.port] = await tcpProbe(c.port, 800); } catch (_e) { alive[c.port] = false; }
    }
    const picked = pickInstance(settings, alive, discovered);
    return Object.assign({}, picked, {
        discovered,
        probed: cands.map((c) => Object.assign({}, c, { alive: !!alive[c.port] })),
    });
}

/* ==== STATS-PURE-BEGIN — 底栏 token 口径（回归：node scripts/stats-regress.mjs） ====
 * 与 dsh 本体 GUI / VSCode v0.18.1 对齐（实测校准）：
 *   tokenUsage = {uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}
 *   输入 = 总输入 = cacheRead + uncached（旧实现只显示 uncached，量级差 ~8 倍）
 *   缓存命中% = cacheRead / 总输入
 *   计数用 K/M 缩写；零值不显示（新会话不出现「缓存命中 NaN%」）
 */
function fmtTokenCount(n) {
    const v = Number(n) || 0;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return `${v}`;
}
/** 会话目录条目标题：优先 Markdown 标题，否则取首行前 40 字；空文本返回空串。 */
function outlineTitleOf(text) {
    const lines = String(text == null ? "" : text).replace(/\r\n?/gu, "\n").split("\n");
    for (const line of lines) {
        const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
        if (m) return m[1].trim().slice(0, 60);
    }
    for (const line of lines) {
        const t = line.trim();
        if (t) return t.slice(0, 40);
    }
    return "";
}

/** 上下文占用（对齐 DSH Web contextOccupancy）：contextPressure 投影 {projectedTokens?, pressureTokens?, contextWindow}。
 *  返回「67%」（图标+悬停 title 说明含义），缺字段返回空串；上限 100%。 */
function contextOccupancyLine(pressure) {
    const p = pressure && typeof pressure === "object" ? pressure : null;
    if (!p) return "";
    const used = p.projectedTokens !== undefined ? p.projectedTokens : p.pressureTokens;
    const cw = Number(p.contextWindow) || 0;
    const it = Number(used) || 0;
    if (!(cw > 0 && it > 0)) return "";
    return `${Math.min(100, Math.round((100 * it) / cw))}%`;
}

/** 会话节奏行（对齐 DSH Web composer-meta 统计段）：turns/steps/decode 速率。 */
function sessionStatsLine(stats) {
    const v = stats && typeof stats === "object" ? stats : {};
    const parts = [];
    const turns = Number(v.turns) || 0;
    const steps = Number(v.steps) || 0;
    if (turns > 0) parts.push(`${turns} 轮`);
    if (steps > 0) parts.push(`${steps} 步`);
    const decodeMs = Number(v.decodeMs) || 0;
    const decodeTokens = Number(v.decodeTokens) || 0;
    if (decodeMs > 0 && decodeTokens > 0) parts.push(`${Math.round(decodeTokens / (decodeMs / 1000))} tok/s`);
    return parts.join(" · ");
}

/** 结构化 token 指标：供底栏按指标分别配图标（target=缓存命中，database=token 用量）。 */
function tokenPartsOf(tokenUsage) {
    const v = tokenUsage && typeof tokenUsage === "object" ? tokenUsage : {};
    const cacheRead = Number(v.cacheReadTokens) || 0;
    const uncached = Number(v.uncachedInputTokens) || 0;
    const inputTotal = cacheRead + uncached;
    const output = Number(v.outputTokens) || 0;
    return {
        hitPct: inputTotal > 0 ? Math.round((100 * cacheRead) / inputTotal) : null,
        input: inputTotal > 0 ? fmtTokenCount(inputTotal) : "",
        output: output > 0 ? fmtTokenCount(output) : "",
    };
}
function tokenLineOf(tokenUsage) {
    const p = tokenPartsOf(tokenUsage);
    const parts = [];
    if (p.hitPct !== null) parts.push(`📚 ${p.hitPct}%`);
    if (p.input) parts.push(p.input);
    if (p.output) parts.push(`↓${p.output}`);
    return parts.join(" · ");
}
/* ==== STATS-PURE-END ==== */

// 入口：先剥系统块，再走 v0.5.0 同款结构化切分——fence 段重排成规范 dsh-ui 代码块；
// 纯文本段保留 wrapDshUiJson 兜底（无栏裸 JSON 自动包栏，Obsidian 原有能力不回退）
function preprocessAssistantText(text) {
    if (!text) return text;
    const s = stripSystemContext(text);
    const segs = splitDshUiSegments(s);
    let out = "";
    for (const seg of segs) {
        if (seg.kind === "fence") {
            out += "\n```dsh-ui\n" + seg.text.trim() + "\n```\n";
        } else {
            out += wrapDshUiJson(seg.text);
        }
    }
    return out;
}

// 子代理换脸（移植自 VSCode fold.ts:319）：本宿主把子代理委派伪装成普通 tool/call
// （name ∈ subagent/subagent_fork/ralph/workflow/agent_teams_add_member），没有独立的
// agent-/subagent- chunk。识别后换成 👥 子代理标签，否则它们会被误标成「🔧 调用工具」而隐形。
function subagentMeta(name, args) {
    const n = typeof name === "string" ? name.toLowerCase() : "";
    if (!["subagent", "subagent_fork", "ralph", "workflow", "agent_teams_add_member"].includes(n)) return null;
    const a = (args && typeof args === "object") ? args : {};
    const desc =
        (typeof a.description === "string" && a.description) ||
        (typeof a.prompt === "string" ? a.prompt.split("\n", 1)[0].slice(0, 40) : "") ||
        (typeof a.objective === "string" ? a.objective.split("\n", 1)[0].slice(0, 40) : "") ||
        "";
    return "👥 子代理" + (desc ? " · " + desc.slice(0, 50) : "");
}

/* ====================================================================
 * 聊天视图（原生 Obsidian UI）
 * ================================================================== */
class DshNativeView extends ItemView {
    constructor(leaf, plugin) {
        super(leaf);
        this.plugin = plugin;
        this.api = plugin.api;
        this.workspace = null;
        this.sessionId = null;
        this.sessions = [];
        this.ws = null;
        this.wsConnected = false;
        this.wsReconnectTimer = null;
        this.assistantEl = null;
        this.assistantMd = "";
        this.thinkingMd = "";
        this.renderPending = false;
        this.pending = new Map(); // key -> {rpcId, kind, ...}
        // 轮询渲染（兜底新会话 WS 不推事件）+ turn 生命周期标志
        this._pollTimer = null;
        this._turnDone = false;
        this._contentSetByWs = false;
        this._pollStart = 0;
        this._modelFixPromise = null;
        // v0.7.3：按 step 记「已用 delta 渲染过的正文/思考」（对齐 VSCode v0.18.2 的 streamedText/Thinking）
        this._streamedText = new Set();
        this._streamedThinking = new Set();
        // v0.7.3：sessionId → 会话真实模型 {provider, model, reasoningEffort?}
        // （来自 modelSelection 投影 / selectModel 回执；catalog 的 default 永不入此表）
        this._sessionModels = new Map();
        // v0.7.6：sessionId → 该会话**已确认**的权限预设 id（来自 permissions 投影 / 历史
        // 快照）。服务器 settings 里的 defaultPreset 是"未来会话的默认"，**不入此表**——
        // 拿它冒充当前会话的值就是这个下拉曾经显示错值的根因（对齐 dsh-vscode 0.21.1）。
        this._sessionPerms = new Map();
        // Phase 6：附件（@ 文件补全 / 图片粘贴）
        this._attachments = [];      // [{kind:"file", file:TFile} | {kind:"image", part:{type,image,...}}]
        this._vaultMdFiles = null;   // 懒缓存：vault 内 markdown 文件列表
        this._atPopup = null;        // {@ popup DOM 与状态：{el, items, index, isVisible}}
        // Phase 7：向上翻页状态
        this._hasMore = false;
        this._oldestSeq = null;
        this._loadingOlder = false;
        // Phase E：plan/todos 投影状态
        this._planActive = false;
        this._todos = null;
        this._todoOpen = false;
        // Phase A：运行中中断标志
        this._running = false;
        // Phase B：/ 技能菜单缓存
        this._slashCache = null;
        this._slashErr = null;
        this._slashPopup = null;
        // Phase F：排队队列条
        this._queueItems = null;
    }

    getViewType() {
        return VIEW_TYPE;
    }
    getDisplayText() {
        return "DeepSeek Harbor";
    }
    getIcon() {
        return "dsh-whale"; // 与 ribbon 同款鲸鱼图标（onload 时已 addIcon 注册）
    }

    /* ---------- DOM ---------- */
    async onOpen() {
        const root = this.contentEl;
        root.empty();
        root.addClass("dsh-native-container");

        // 报告函数：把错误以纯文本直接渲染到 panel，永远不会再"静默白板"
        const fatal = (where, e) => {
            const msg = (e && (e.stack || e.message)) ? (e.stack || e.message) : String(e);
            console.error(`[dsh-native] onOpen @ ${where}:`, e);
            try {
                root.empty();
                const box = root.createDiv();
                box.style.cssText = "padding:16px;font-family:var(--font-monospace,monospace);font-size:12px;line-height:1.5;color:#c00;background:#fff;white-space:pre-wrap;word-break:break-word;overflow:auto;height:100%;box-sizing:border-box;";
                const t = box.createEl("div");
                t.textContent = `❌ DSH 面板初始化失败 @ ${where}`;
                t.style.cssText = "font-weight:700;color:#c00;";
                const pre = box.createEl("pre");
                pre.textContent = msg;
                pre.style.cssText = "white-space:pre-wrap;margin:8px 0 0 0;color:#333;";
                const hint = box.createEl("div");
                hint.textContent = "→ 把这段红字截图给我，我会按堆栈定位修复。";
                hint.style.cssText = "color:#666;margin-top:12px;";
            } catch (_) {
                root.textContent = `DSH 面板初始化失败 @ ${where}: ${msg}`;
            }
        };

        // 0) 视觉信号已移除：调试期的大红字标题（"DSH panel — vX — onOpen reached"）不再展示；
        //    版本号改在「设置」面板展示（见 DshNativeSettingTab）。

        // 1) overlay
        try { this.overlay = root.createDiv("dsh-native-overlay"); }
        catch (e) { return fatal("createDiv overlay", e); }

        // 2) header
        let header;
        try { header = root.createDiv("dsh-native-header"); this.header = header; }
        catch (e) { return fatal("createDiv header", e); }
        // 2.1) 顶部条（对齐 VSCode .header）：状态点 + 标题下拉按钮 + 重命名 + spacer + 新建
        let headerTop;
        try { headerTop = header.createDiv("dsh-native-header-top"); }
        catch (e) { return fatal("createDiv headerTop", e); }
        try { this.statusDot = headerTop.createSpan("dsh-status-dot"); }
        catch (e) { return fatal("createSpan statusDot", e); }
        // 标题按钮：显示当前会话标题 + 下拉箭头，点击展开会话列表（对齐 VSCode title-btn）
        try {
            this.titleBtn = headerTop.createEl("button", { cls: "dsh-title-btn", attr: { title: "点击切换会话" } });
            this.titleBtn.type = "button";
            this.titleText = this.titleBtn.createSpan("dsh-title-text");
            this.titleText.textContent = "—";
            this.titleChev = this.titleBtn.createSpan("dsh-chev");
            this.titleChev.textContent = "⌄";
            // 仅展开/收起会话列表；内联样式强制去默认按钮框（主题对 button/select 的默认背景在部分主题含 !important）
            try {
                const tb = this.titleBtn;
                const clearBox = () => {
                    tb.style.setProperty("background", "transparent", "important");
                    tb.style.setProperty("background-color", "transparent", "important");
                    tb.style.setProperty("border", "none", "important");
                    tb.style.setProperty("box-shadow", "none", "important");
                    tb.style.setProperty("outline", "none", "important");
                    tb.style.setProperty("min-height", "0", "important");
                    tb.style.setProperty("height", "22px", "important");
                    tb.style.setProperty("padding", "0 2px", "important");
                    tb.style.setProperty("color", "var(--text-normal)", "important");
                };
                clearBox();
                tb.addEventListener("mouseenter", () => tb.style.setProperty("background", "var(--background-modifier-hover)", "important"));
                tb.addEventListener("mouseleave", clearBox);
            } catch (_e) {}
            this.titleBtn.addEventListener("click", () => this.toggleSessionList());
            // v0.7.34：Agent preset 只在「新会话」时显示在标题右侧，发出首条消息后隐藏（不再占底栏）
            this.presetSlot = headerTop.createSpan("dsh-preset-slot");
            this.presetSlot.style.display = "none";
        } catch (e) { return fatal("createEl titleBtn", e); }
        // Agent 模式选择（对齐 VSCode PresetPicker：发消息前可切换，发出后锁定 🔒）
        try {
            this.newBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "新建会话" } });
            dshSetIcon(this.newBtn, "message-circle-plus", "＋");
            this.newBtn.addEventListener("click", () => this.newSession());
        } catch (e) { return fatal("createEl newBtn", e); }
        // 会话目录（📑 常用，留在头部）
        try {
            this.tocBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "会话目录（跳转）" } });
            dshSetIcon(this.tocBtn, "table-of-contents", "📑");
            this.tocBtn.addEventListener("click", () => this.openTocSheet());
        } catch (e) { /* 非致命 */ }
        // 子代理 / 后台任务 / 工作区：留头部直接访问
        try {
            this.subsBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "子代理" } });
            dshSetIcon(this.subsBtn, "bot", "👥");
            this.subsBtn.addEventListener("click", () => this.openSubagentsSheet());
            this.jobsBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "后台任务" } });
            dshSetIcon(this.jobsBtn, "list-todo", "🧾");
            this.jobsBtn.addEventListener("click", () => this.openJobsSheet());
            this.wsBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "工作区管理" } });
            dshSetIcon(this.wsBtn, "folder-kanban", "▤");
            this.wsBtn.addEventListener("click", () => this.openWorkspaceSheet());
        } catch (e) { /* 非致命 */ }
        // 「⋯」更多菜单：服务器设置 / 时间线 / 导出会话为 Markdown / 事件轨迹
        try {
            this.moreBtn = headerTop.createEl("button", { cls: "dsh-icon-btn dsh-more-btn", attr: { title: "更多" } });
            this.moreBtn.textContent = "⋯";
            this.moreBtn.addEventListener("click", (e) => { e.preventDefault(); this.openHeaderMoreMenu(e); });
        } catch (e) { /* 非致命 */ }
        // 兼容：隐藏的旧按钮引用（入口在「⋯」菜单）
        try {
            this.srvBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "服务器设置" } });
            this.srvBtn.textContent = "⚙";
            this.srvBtn.style.display = "none";
            this.srvBtn.addEventListener("click", () => this.openSettingsSheet());
            this.trajBtn = headerTop.createEl("button", { cls: "dsh-icon-btn", attr: { title: "事件轨迹" } });
            this.trajBtn.textContent = "🧭";
            this.trajBtn.style.display = "none";
            this.trajBtn.addEventListener("click", () => this.openTrajSheet());
        } catch (e) { /* 非致命 */ }
        // 2.2) 会话列表改为右侧滑出 Sheet（v0.5.0，对齐 VSCode sessions drawer；旧下拉退役）

        // 3) messages
        try { this.messagesEl = root.createDiv("dsh-native-messages"); }
        catch (e) { return fatal("createDiv messages", e); }
        // 3.0) 回到底部按钮（离开底部时出现）
        try {
            this.scrollBtn = root.createEl("button", { cls: "dsh-scroll-bottom-btn", attr: { title: "回到底部", "aria-label": "回到底部" } });
            try {
                const scIcon = this.scrollBtn.createSpan({ cls: "dsh-scroll-icon" });
                setIcon(scIcon, "arrow-down");
            } catch (_e) { this.scrollBtn.textContent = "↓"; }
            this.scrollBtn.style.display = "none";
            this.scrollBtn.addEventListener("click", () => {
                this._autoScroll = true;
                this.settleScrollToBottom();
                this.updateScrollBottomBtn();
            });
        } catch (e) { /* 非致命 */ }
        // 3.1) dsh-ui 卡片交互委托（tab 切换 + 复制）——挂一次在容器上
        try {
            this.messagesEl.addEventListener("click", (e) => {
                const t = e.target;
                if (!t || !t.closest) return;
                const tab = t.closest(".dui-tab");
                if (tab) {
                    const wrap = tab.closest(".dui-tabs");
                    if (!wrap) return;
                    const idx = tab.getAttribute("data-idx");
                    wrap.querySelectorAll(".dui-tab").forEach((x) => x.classList.toggle("active", x.getAttribute("data-idx") === idx));
                    wrap.querySelectorAll(".dui-tab-panel").forEach((p) => { p.style.display = p.getAttribute("data-idx") === idx ? "" : "none"; });
                    return;
                }
                const copy = t.closest(".dui-copy");
                if (copy) {
                    const txt = copy.getAttribute("data-copy") || "";
                    const label = copy.getAttribute("data-label") || "复制";
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(txt).then(() => {
                            copy.textContent = "已复制 ✓";
                            setTimeout(() => { copy.textContent = label + " 📋"; }, 1200);
                        }).catch(() => {});
                    }
                }
            });
        } catch (e) { /* 委托失败不影响主流程 */ }
        // 3.1b) 聊天内 wikilink / aliases 点击委托（实时/历史/思考块全部 MarkdownRenderer 输出都挂在 messagesEl 下）
        try {
            const onChatLink = (e) => this.handleChatLinkClick(e);
            this.messagesEl.addEventListener("click", onChatLink);
            this.messagesEl.addEventListener("auxclick", onChatLink);
        } catch (e) { /* 非致命 */ }
        // 3.1c) 聊天选区右键 → 引用到 DSH 输入框（右键菜单为唯一引用入口，不显示悬浮按钮）
        try {
            this.messagesEl.addEventListener("contextmenu", (e) => {
                const sel = typeof window !== "undefined" && window.getSelection ? window.getSelection() : null;
                const text = sel ? String(sel.toString() || "") : "";
                if (!text.trim()) return;
                const anchor = sel.anchorNode;
                if (anchor && this.messagesEl.contains && !this.messagesEl.contains(anchor)) return;
                e.preventDefault();
                const menu = new Menu();
                menu.addItem((item) => item.setTitle("引用到 DSH 输入框").setIcon("quote").onClick(() => { this.insertQuoteToInput(text); }));
                if (menu.showAtMouseEvent) menu.showAtMouseEvent(e);
            });
        } catch (e) { /* 非致命 */ }
        // 3.2) 向上翻页 + 自动滚动追踪：滚到顶部拉更早历史；用户上滑后暂停自动滚动，回到底部恢复
        try {
            this.messagesEl.addEventListener("wheel", (e) => {
                // 用户主动上滚 → 暂停自动贴底（settleScrollToBottom 期间尤其重要）
                if (e && e.deltaY < 0) { this._autoScroll = false; this.updateScrollBottomBtn(); }
            }, { passive: true });
            this.messagesEl.addEventListener("scroll", () => {
                if (this._loadingOlder || this._loadingHistory || this._settling) return;
                if (!this.messagesEl) return;
                // 自动滚动追踪：距底部 <= 60px 视为"在底部"，恢复自动滚动；否则暂停并显示回到底部按钮
                const distFromBottom = this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight;
                const atBottom = distFromBottom < 60;
                this._autoScroll = atBottom;
                this.updateScrollBottomBtn();
                if (this.messagesEl.scrollTop < 48 && this._hasMore && this._oldestSeq != null && this.sessionId) {
                    this.loadOlder();
                }
            });
        } catch (e) { /* 非致命 */ }
        // status line
        try { this.statusLine = root.createDiv("dsh-native-statusline"); }
        catch (e) { return fatal("createDiv statusline", e); }

        // 3.5) controls bar（模式 / 模型 / 权限 — 对齐 VSCode DSH 底部下拉）
        try {
            this.controlsBar = root.createDiv("dsh-native-controls");
            // 模式（queue / steer）：单按钮切换，无前缀标签（对齐 VSCode composer-actions 的 chip-btn 切换）
            this.modeBtn = this.controlsBar.createEl("button", {
                cls: "dsh-chip-btn",
                attr: { title: "点击切换：队列（等当前轮结束）/ 引导（运行中插队）" },
            });
            this.modeBtn.type = "button";
            const curMode = (this.plugin && this.plugin.settings && this.plugin.settings.mode) || "queue";
            this._applyModeUi(curMode);
            this.modeBtn.addEventListener("click", () => this.setMode((this.plugin.settings.mode || "queue") === "queue" ? "steer" : "queue"));

            // 提供方/模型（models/catalog 驱动）：可检索弹层（模型可达 150+，原生 select 无检索框）
            this.modelBtn = this.controlsBar.createEl("button", { cls: "dsh-chip-btn dsh-model-btn", attr: { title: "切换模型（可检索）" } });
            this.modelBtn.type = "button";
            this.modelBtn.textContent = "加载模型…";
            this.modelBtn.disabled = true;
            this.modelBtn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); this.toggleModelPicker(); });

            // 思考强度（对齐 VSCode EffortPicker）：仅当前模型支持 reasoning 时显示
            this.effortSelect = this.controlsBar.createEl("select", { cls: "dsh-chip-btn dsh-effort-select" });
            this.effortSelect.style.display = "none";
            this.effortSelect.addEventListener("change", () => {
                const v = this.effortSelect.value;
                if (!v) return;
                const cur = this.sessionModelChoice(this.sessionId) || (this._currentModels && this._currentModels.current);
                if (cur) this.switchModel(cur.provider, cur.model, v);
            });

            // 权限（对齐 VSCode：会话级预设，经 /permission 命令立即生效；选项初值来自 settings.describe，实时值由投影更新）
            // chip-btn 下拉，无前缀（对齐 VSCode）
            this.permSelect = this.controlsBar.createEl("select", { cls: "dsh-chip-btn dsh-perm-select", attr: { title: "权限预设（当前会话，立即生效）" } });
            const ph = this.permSelect.createEl("option", { value: "" });
            ph.textContent = "加载中…";
            this.permSelect.disabled = true;
            this.permSelect.addEventListener("change", () => this.switchPermission());
            // 兼容旧字段 permValue（占位符，给 setSession 用）
            this.permValue = this.permSelect;
            // v0.7.34：引用按钮下放到控制条右侧（原在输入框上方单独一行）
            try {
                this.refBtn = this.controlsBar.createEl("button", {
                    cls: "dsh-chip-btn dsh-native-refbtn",
                    attr: { title: "引用当前选区/笔记到输入框（可绑定 Alt+K）", "aria-label": "引用" },
                });
                this.refBtn.type = "button";
                try {
                    const refIcon = this.refBtn.createSpan({ cls: "dsh-ref-icon" });
                    setIcon(refIcon, "paperclip");
                    this.refBtn.createSpan({ cls: "dsh-ref-label", text: "引用" });
                } catch (_e) {
                    this.refBtn.textContent = "📎 引用";
                }
                this.refBtn.addEventListener("click", (e) => { e.preventDefault(); this.attachActiveContext(); });
            } catch (_e) { /* 非致命 */ }
            // v0.7.27：Agent 模式（preset）从头部移到控制条右侧（给头部腾空间）
            // token 用量行（对齐 VSCode .composer-meta）：控制条下方右对齐小字
            try {
                this.composerMeta = root.createDiv("dsh-composer-meta");
                this.composerMeta.style.display = "none";
            } catch (e) { /* 非致命 */ }
        }
        catch (e) { return fatal("createDiv controls", e); }

        // 4) input
        let inputBar;
        // 4.5) 实时活动指示条（composer 上方）：子代理/工具执行中可见（Bug 4 次要增强）
        // 内含「停止」按钮：运行中可中断当前 turn（Phase A）
        try {
            const liveBar = root.createDiv("dsh-native-livebar");
            liveBar.style.display = "none";
            this.liveBar = liveBar;
            liveBar.createSpan("dsh-spinner"); // 对齐 VSCode live-bar 的旋转指示
            this.liveBarLabel = liveBar.createSpan("dsh-livebar-label");
            this.stopBtn = liveBar.createEl("button", {
                cls: "dsh-native-stopbtn",
                text: "停止",
                attr: { title: "中断当前生成 (Esc)", "aria-label": "停止" },
            });
            this.stopBtn.type = "button";
            this.stopBtn.addEventListener("click", (e) => { e.preventDefault(); this.requestCancel(); });
        }
        catch (e) { /* 非致命 */ }
        // 4.6) Plan 模式横幅 + Todo 进度条（Phase E，由 session/projection 的 plan/todos 驱动）
        try {
            this.planStrip = root.createDiv("dsh-plan-strip");
            this.planStrip.style.display = "none";
        }
        catch (e) { /* 非致命 */ }
        // 4.7) 排队队列条（Phase F，由 session/queue 帧驱动，展示运行中追加的消息）
        try {
            this.queueStrip = root.createDiv("dsh-queue-strip");
            this.queueStrip.style.display = "none";
        }
        catch (e) { /* 非致命 */ }
        try { inputBar = root.createDiv("dsh-native-inputbar"); }
        catch (e) { return fatal("createDiv inputbar", e); }
        this.inputBar = inputBar; // Phase B/@：弹窗锚点，必须挂到 this，否则 showSlashPopup/showAtPopup 因 this.inputBar 为 undefined 直接 return
        // Phase 6：附件 chip 容器（位于 textarea 上方）
        try { this.attachmentsEl = inputBar.createDiv("dsh-native-attachments"); this.attachmentsEl.style.display = "none"; }
        catch (e) { /* 非致命 */ }
        try {
            this.inputEl = inputBar.createEl("textarea", {
                cls: "dsh-native-input",
                placeholder: "给 DSH 发消息…（Enter 发送，Shift+Enter 换行，输入 @ 引用 vault 文件，粘贴图片作为附件）",
            });
            this.inputEl.addEventListener("keydown", (e) => {
                // 输入法组合中（中文候选窗）不处理 Enter/Tab，避免误发送/误选
                if (e.isComposing || e.keyCode === 229) return;
                // @ 弹窗可见时，方向键/Enter/Esc 由弹窗接管；否则 Enter 发送
                if (this._atPopup && this._atPopup.isVisible && this.handleAtKeydown(e)) return;
                // Phase B：/ 技能菜单可见时，方向键/Enter/Esc 由弹窗接管
                if (this._slashPopup && this._slashPopup.isVisible && this.handleSlashKeydown(e)) return;
                // Phase A：运行中按 Esc 中断当前 turn（DSH 走 session.cancel）
                if (e.key === "Escape" && this._running) {
                    e.preventDefault();
                    this.requestCancel();
                    return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    this.send();
                }
            });
            this.inputEl.addEventListener("input", () => { this.updateAtTrigger(); this.updateSlashTrigger(); });
            this.inputEl.addEventListener("paste", (e) => this.handlePaste(e));
            this.inputEl.addEventListener("blur", () => {
                // 延迟关闭，确保 mousedown 选中文件先生效
                setTimeout(() => {
                    if (this._atPopup && this._atPopup.isVisible) this.hideAtPopup();
                    if (this._slashPopup && this._slashPopup.isVisible) this.hideSlashPopup();
                }, 160);
            });
            this.inputEl.addEventListener("input", () => this.updateSendState());
        } catch (e) { return fatal("createEl textarea", e); }
        // 发送按钮：浮于输入框内右下角（点击或 Enter 均触发 send）
        try {
            this.sendBtn = inputBar.createEl("button", {
                cls: "dsh-native-send",
                attr: { title: "发送 (Enter)", "aria-label": "发送" },
            });
            this.sendBtn.type = "button";
            try {
                this._sendIcon = this.sendBtn.createSpan({ cls: "dsh-send-icon" });
                this._setSendIcon("arrow-up", "↑");
            } catch (_e) { this.sendBtn.textContent = "↑"; }
            this.sendBtn.addEventListener("click", (e) => {
                e.preventDefault();
                if (this._running) { this.requestCancel(); return; } // v0.4.0 红色停止键
                this.send();
            });
            this.updateSendState();
        } catch (e) { /* 非致命：按钮缺失不影响 Enter 发送 */ }
        // 3.5) 回到底部按钮跟随输入区高度变化（附件 chip、输入框换行/拖高都会挤压消息区）
        try {
            if (typeof ResizeObserver === "function" && this.messagesEl) {
                this._scrollBtnRO = new ResizeObserver(() => this.updateScrollBottomBtn());
                this._scrollBtnRO.observe(this.messagesEl);
                if (this.inputBar) this._scrollBtnRO.observe(this.inputBar);
            }
            if (typeof window !== "undefined" && window.addEventListener) {
                this._onWinResize = () => this.updateScrollBottomBtn();
                window.addEventListener("resize", this._onWinResize);
            }
            this.updateScrollBottomBtn();
        } catch (_e) { /* 非致命 */ }

        // 5) 启动后台连接（boot 内部已自捕获异常并显式浮出）
        this.boot().catch((e) => {
            console.error("[dsh-native] onOpen boot 异常:", e);
            this.setStatus("offline");
            this.showOverlay("初始化失败：" + (e && e.message ? e.message : String(e)), true);
        });
    }

    async onClose() {
        this.stopElapsed();
        this.closeWs();
        try { if (this._scrollBtnRO) { this._scrollBtnRO.disconnect(); this._scrollBtnRO = null; } } catch (_e) { /* ignore */ }
        try {
            if (this._onWinResize && typeof window !== "undefined" && window.removeEventListener) {
                window.removeEventListener("resize", this._onWinResize);
            }
            this._onWinResize = null;
        } catch (_e) { /* ignore */ }
        try { this.updateScrollBottomBtn && (this._autoScroll = true, this.updateScrollBottomBtn()); } catch (_e) { /* ignore */ }
        try { this.closeModelPicker(); } catch (_e) { /* ignore */ }
        if (this.messagesEl) this.messagesEl.empty();
    }

    showOverlay(message, withReconnect) {
        if (!this.overlay) return;
        this.overlay.empty();
        const box = this.overlay.createDiv("dsh-overlay-box" + (withReconnect ? " is-error" : " is-loading"));
        if (!withReconnect) {
            const logo = box.createDiv("dsh-overlay-logo");
            try { logo.innerHTML = DSH_WHALE_SVG; } catch (_e) {}
            box.createDiv("dsh-overlay-spinner");
            box.createDiv("dsh-overlay-title").textContent = "DeepSeek Harness";
        }
        const msgEl = box.createEl("div", { cls: "dsh-native-msg" });
        msgEl.textContent = message;
        if (withReconnect) {
            const actions = box.createDiv("dsh-overlay-actions");
            (async () => {
                try {
                    const off = await this.resolveActiveInstanceForOverlay();
                    const kind = off && off.kind;
                    // 自定义服务器（如本机/Tailscale https DSH）未启动时：不自动拉起，给用户一个手动启动按钮
                    if (kind === "custom" && !(off && off.alive)) {
                        const startBtn = actions.createEl("button", { cls: "mod-cta" });
                        startBtn.textContent = "启动 DSH";
                        startBtn.setAttribute("title", "按设置里的启动命令在本机拉起 dsh web（TLS 证书/私钥由 DSH profile 提供）");
                        startBtn.addEventListener("click", async () => {
                            startBtn.disabled = true;
                            this.showOverlay("正在启动 DSH 服务…", false);
                            try {
                                const r = await this.plugin.startCustomDsh();
                                if (r && r.kind === "online") {
                                    await this.boot();
                                } else {
                                    new Notice("启动 DSH 失败：" + ((r && r.message) || "未知错误"), 8000);
                                    this.showOverlay("DSH 启动失败：" + ((r && r.message) || "未知错误"), true);
                                }
                            } catch (e) {
                                const msg = e && e.message ? e.message : String(e);
                                new Notice("启动 DSH 失败：" + msg, 8000);
                                this.showOverlay("DSH 启动失败：" + msg, true);
                            }
                        });
                    }
                } catch (_e) {}
                const btn = actions.createEl("button", { cls: "mod-cta" });
                btn.textContent = "重连";
                btn.addEventListener("click", () => this.boot());
                const testBtn = actions.createEl("button", { cls: "dsh-btn" });
                testBtn.textContent = "诊断 DSH";
                testBtn.addEventListener("click", () => this.diagnose());
            })();
        }
        // 用 class 控制显隐（避免 obsidian 的 show()/hide() 与 CSS display 冲突，导致空 overlay 永久盖住界面）
        this.overlay.addClass("is-visible");
    }
    hideOverlay() {
        if (this.overlay) this.overlay.removeClass("is-visible");
    }
    /** 给 overlay 用：当前设置对应的实例是否存活（只探测，不建连）。 */
    async resolveActiveInstanceForOverlay() {
        try { return await resolveInstance(this.plugin.settings); } catch (_e) { return null; }
    }

    /** 聊天内 wikilink / aliases 点击 → 用 Obsidian 打开对应笔记（sourcePath 取点击时的活动笔记）。 */
    handleChatLinkClick(event) {
        const hit = wikilinkClickTarget(event);
        if (!hit) return;
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        const ws = this.app && this.app.workspace;
        if (!ws || typeof ws.openLinkText !== "function") return;
        const active = typeof ws.getActiveFile === "function" ? ws.getActiveFile() : null;
        const sourcePath = active && active.path ? active.path : "";
        ws.openLinkText(hit.href, sourcePath, hit.newLeaf);
    }

    /* ---------- 启动流程 ---------- */
    /** 启动时选工作区：**始终**用 Obsidian 当前仓库对应的工作区（getVaultPath 自动取 app.vault.adapter.basePath，
     *  如 PaperBell；或用户显式配置且有效的 vaultPath），不存在则创建。切换只在本次会话生效，不跨重启记忆。 */
    async resolveInitialWorkspace() {
        const ws = await this.api.ensureWorkspace(this.plugin.getVaultPath());
        if (ws && ws.workspaceId && this.plugin.settings.lastWorkspaceId !== ws.workspaceId) {
            this.plugin.settings.lastWorkspaceId = ws.workspaceId;
            try { await this.plugin.saveSettings(); } catch (_e) { /* 保存失败不阻塞 */ }
        }
        return ws;
    }

    /** 切换当前工作区（仅本次会话）：会话列表/新建会话都跟到新工作区；下次启动仍默认回 Obsidian 仓库工作区。 */
    async switchWorkspace(workspace) {
        if (!workspace || !workspace.workspaceId) return;
        try {
            this.workspace = workspace;
            this.openTabs = [];
            this.sessionId = null;
            await this.loadSessions();
            this.updateWorkspaceButton();
            this.closeSheet();
            new Notice("已切换到工作区：" + (workspace.title || workspace.path || workspace.workspaceId));
        } catch (e) {
            new Notice("切换工作区失败：" + (e && e.message ? e.message : String(e)));
        }
    }

    updateWorkspaceButton() {
        if (!this.wsBtn) return;
        const w = this.workspace;
        const label = w ? (w.title || (w.path || "").split(/[\\/]/).filter(Boolean).pop() || "") : "";
        this.wsBtn.setAttribute("title", "工作区管理" + (label ? " · 当前：" + label : ""));
    }

    async boot() {
        this.setStatus("connecting");
        this.showOverlay("正在连接 DSH 服务…");
        try {
            const online = await this.plugin.ensureServiceOnline();
            if (online.kind !== "online") {
                this.setStatus("offline");
                this.showOverlay("DSH 服务未启动：" + online.message, true);
                return;
            }
            this.workspace = await this.resolveInitialWorkspace();
            await this.loadSessions();
            // 全局默认权限（DSH 不分会话：permission.defaultPreset 写一次即可）
            await this.loadPermissions();
            // Agent 模式目录（对齐 VSCode：agentPreset.list，头部选择器用）
            try { this._presets = await this.api.getAgentPresets(); }
            catch (_e) { this._presets = { presets: [] }; }
            this.renderPresetPicker();
            this.hideOverlay();
            this.setStatus("online");
            this.connectWs();
        } catch (e) {
            console.error("[dsh-native] boot 失败:", e);
            const msg = e && e.message ? e.message : String(e);
            this.setStatus("offline");
            const port = this.plugin.activePort || this.plugin.settings.port;
            const activeKind = this.plugin.activeKind || "legacy";
            const baseUrl = this.plugin.activeBaseUrl || `http://127.0.0.1:${port}`;
            const kindHint = activeKind === "custom"
                ? "• 这次连的是自定义服务器 " + baseUrl + "：确认地址可达" +
                  (this.plugin.caError ? "\n• " + this.plugin.caError : "（自签/私有 CA 需在设置里填 CA 证书 PEM 路径）")
                : activeKind === "desktop"
                ? "• 这次连的是**桌面版 App**（127.0.0.1:" + port + "）：用桌面图标启动它，或在插件设置里点「打开桌面版 App」\n• 插件不会替桌面版跑启动命令、也不会重启它"
                : "• DSH 服务没在监听 127.0.0.1:" + port + "（终端跑 curl -sf http://127.0.0.1:" + port + "/ 验证）\n• 设置里的 startupCommand 路径不对（打开 DSH 设置核对，或用「一键检测并填入」）";
            this.showOverlay(
                "初始化失败：" + msg +
                "\n\n可能原因：\n" + kindHint + "\n• 端口被防火墙/别的程序占用\n• 不确定连哪个实例：设置 →「连接的 DSH 实例」选「自动」",
                true
            );
            new Notice("DSH 面板初始化失败：" + msg);
        }
    }

    async diagnose() {
        // 用 dshRequest（按地址/CA 选通道）直接打 DSH 根 URL + /api/workspace.list 双重验证，把结果写到 overlay。
        // v0.7.7：先把候选实例都列出来，再报选中的那个。
        // v0.7.9：桌面版端口改为运行时发现（0.2.1+），所以先报"发现了哪些端口"再报探活。
        const lines = [];
        const pings = await this.plugin.ensureServiceOnline();
        const port = this.plugin.activePort || this.plugin.settings.port;
        const kind = this.plugin.activeKind || "legacy";
        const probed = this.plugin.instanceProbe || [];
        const discovered = this.plugin.discoveredPorts || [];
        if (kind === "custom") {
            lines.push("• 模式：自定义服务器（设置里的「服务器地址」优先于本机发现）");
        } else {
            lines.push("• 桌面版端口自动发现：" + (discovered.length ? discovered.join(", ") + " ✅" : "未发现（App 没起，或发现被策略禁止）") +
                (lastDiscoveryNote() ? " — " + lastDiscoveryNote() : ""));
        }
        if (probed.length) {
            lines.push("• 候选实例探活：" + probed.map((p) => `${p.kind === "desktop" ? "桌面版" : p.kind === "custom" ? "自定义" : "旧版"} ${p.port} ${p.alive ? "✅" : "❌"}`).join("　"));
        }
        const kindLabel = kind === "desktop" ? "桌面版 App" : kind === "custom" ? "自定义服务器" : "旧版 dsh web";
        const base = this.api.baseUrl;
        lines.push("• 本次连接：" + kindLabel + " " + base +
            " TCP: " + (pings.kind === "online" ? "✅ 通" : "❌ 不通 — " + (pings.message || "")));
        lines.push("• CA 证书：" + (this.plugin.caPem ? "已加载（" + String(this.plugin.settings.caCertPath || "").trim() + "）" :
            (this.plugin.caError ? "❌ " + this.plugin.caError : "未配置（使用系统默认信任库）")));
        const probeUrl = base + "/";
        const rpcUrl = base + "/api/workspace.list";
        try {
            const r = await dshRequest({ url: probeUrl, method: "GET", throw: false }, this.plugin.caPem);
            lines.push("• GET " + probeUrl + " → HTTP " + r.status);
        } catch (e) {
            lines.push("• GET " + probeUrl + " → 抛错：" + (e && e.message ? e.message : String(e)));
        }
        try {
            const r = await dshRequest({
                url: rpcUrl,
                method: "POST",
                contentType: "application/json",
                body: JSON.stringify({ type: "client-request", rpcId: "diag", method: "workspace.list", payload: {} }),
                throw: false,
            }, this.plugin.caPem);
            lines.push("• POST " + rpcUrl + " → HTTP " + r.status + (r.status === 200 ? " ✅" : " ❌"));
        } catch (e) {
            lines.push("• POST " + rpcUrl + " → 抛错：" + (e && e.message ? e.message : String(e)));
        }
        const next = kind === "custom"
            ? (pings.kind === "online" ? "连接正常。" : "下一步：确认自定义服务器可达；https 自签/私有 CA 需在设置里填 CA 证书 PEM 路径（严格校验证书，不关闭 TLS 验证）。")
            : kind === "desktop"
            ? (pings.kind === "online" ? "连接正常。" : "下一步：用桌面图标启动「DeepSeek-Harness」，或在插件设置 →「打开桌面版 App」。")
            : (pings.kind === "online" ? "连接正常。" : "下一步：在插件设置 →「连接的 DSH 实例」选「自动（优先桌面版）」，或点「一键检测并填入」。");
        this.showOverlay("诊断结果：\n" + lines.join("\n") + "\n\n" + next + "\n（把这段截图给我时，它会直接指出该连哪个实例。）", true);
    }

    async loadSessions() {
        this.sessions = await this.api.listSessions(this.workspace.workspaceId);
        this.applyCachedTitles();
        if (this.sessions.length > 0) {
            this.openTabs = [this.sessions[0].sessionId];
            this.setSession(this.sessions[0].sessionId);
        } else {
            const s = await this.api.createSession(this.workspace);
            this.sessions = [{ sessionId: s.sessionId, title: "新会话", blank: true }];
            this.openTabs = [s.sessionId];
            this.setSession(s.sessionId);
            void this.applyModelMemory(s.sessionId);
        }
        this.renderSessionList();
        this.updateTitleBtn();
        this.updateWorkspaceButton();
        void this.enrichSessionsInBackground();
    }

    _resolveTitle(s) {
        // 手动重命名 > DSH 标题 > 自动命名缓存（探测 history 投影所得，跨重启保留）
        if (s && s.sessionId && this.plugin && this.plugin.settings && this.plugin.settings.manualTitles) {
            const mt = this.plugin.settings.manualTitles[s.sessionId];
            if (mt) return mt;
        }
        if (s && s.title) return s.title;
        if (s && s.sessionId && this.plugin && this.plugin.settings && this.plugin.settings.autoTitles) {
            const at = this.plugin.settings.autoTitles[s.sessionId];
            if (at) return at;
        }
        return "";
    }

    _tabTitle(s) {
        const t = this._resolveTitle(s);
        if (t) return t;
        if (s && s.sessionId) return "（未命名会话）"; // 兜底文案对齐 VSCode 会话列表
        return "未命名";
    }

    // 把缓存的自动命名套到刚拉取的会话行上（对齐 VSCode applyCachedTitles）
    applyCachedTitles() {
        const at = (this.plugin && this.plugin.settings && this.plugin.settings.autoTitles) || {};
        for (const s of this.sessions) {
            if (s && s.sessionId && !s.title && at[s.sessionId]) s.title = at[s.sessionId];
        }
    }

    // session.list 不携带 title（projection-only 域）：后台逐个探测该会话 history 尾页的
    // title 投影。并发受限、结果写 settings.autoTitles 缓存；学到新名字立即重渲染
    // （对齐 dsh-vscode manager.enrichTitlesInBackground）
    async enrichSessionsInBackground() {
        if (this._enrichInFlight) return;
        this._enrichInFlight = true;
        try {
            const st = this.plugin && this.plugin.settings ? this.plugin.settings : null;
            if (!st) return;
            st.autoTitles = st.autoTitles || {};
            const targets = this.sessions
                .filter((s) => s.sessionId && !s.title && !(st.manualTitles || {})[s.sessionId] && !st.autoTitles[s.sessionId])
                .slice(0, 30);
            if (targets.length === 0) return;
            let learned = false;
            let cursor = 0;
            const worker = async () => {
                while (cursor < targets.length) {
                    const row = targets[cursor++];
                    try {
                        const h = await this.api.getHistory(row.sessionId, null, 1);
                        const p = h && h.projections;
                        const title = p && typeof p === "object" ? ((p.values && p.values.title) ?? p.title) : null;
                        if (typeof title === "string" && title) {
                            row.title = title;
                            st.autoTitles[row.sessionId] = title;
                            learned = true;
                        }
                    } catch (_e) { /* 单个失败忽略 */ }
                }
            };
            await Promise.all(Array.from({ length: Math.min(6, targets.length) }, () => worker()));
            if (learned) {
                try { await this.plugin.saveSettings(); } catch (_e) {}
                this.renderSessionList();
                this.updateTitleBtn();
            }
        } finally {
            this._enrichInFlight = false;
        }
    }

    // （v0.5.0 会话列表已迁移为右侧 Sheet —— 见 openSessionsSheet/_renderSessionsBody/renderSessionList）

    // 分叉会话（对齐 VSCode fork-session）
    async forkSessionRow(id) {
        try {
            const child = await this.api.forkSession(id);
            await this.refreshSessions();
            this.toggleSessionList(false);
            this.openSessionAsTab(child.sessionId);
            new Notice("已分叉出新会话");
        } catch (e) {
            new Notice("分叉失败：" + (e && e.message ? e.message : String(e)));
        }
    }

    // v0.4.0 从指定事件分叉（对齐 VSCode fork-at：TurnActions「从此处分叉」）
    async forkSessionRowAt(id, atSeq) {
        if (!id || atSeq == null) return;
        try {
            const child = await this.api.forkSession(id, atSeq);
            await this.refreshSessions();
            this.toggleSessionList(false);
            this.openSessionAsTab(child.sessionId);
            new Notice(`已从第 ${atSeq} 号事件处分叉出新会话`);
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            new Notice(/fork-unavailable/.test(msg) ? "该会话还没有已完成的轮次，无法分叉" : "分叉失败：" + msg);
        }
    }

    // 归档会话（对齐 VSCode archive-session）：从列表隐藏；归档当前会话则顺延切换
    async archiveSessionRow(id) {
        try {
            await this.api.archiveSession(id);
        } catch (e) {
            new Notice("归档失败：" + (e && e.message ? e.message : String(e)));
            return;
        }
        this.openTabs = (this.openTabs || []).filter((x) => x !== id);
        if (id === this.sessionId) {
            const next = this.sessions.find((x) => x.sessionId !== id);
            if (next && next.sessionId) {
                this.setSession(next.sessionId);
            } else {
                try {
                    const s = await this.api.createSession(this.workspace);
                    this.sessions = [{ sessionId: s.sessionId, title: "新会话", blank: true }];
                    this.openTabs = [s.sessionId];
                    this.setSession(s.sessionId);
                    void this.applyModelMemory(s.sessionId);
                } catch (_e) { /* 极端情况：保留当前态 */ }
            }
        }
        await this.refreshSessions();
        new Notice("已归档会话（可在 DSH 网页版找回）");
    }

    // 轻量刷新：重拉列表但不打断当前会话（分叉/归档/外部变更后用）
    async refreshSessions() {
        try {
            const listed = await this.api.listSessions(this.workspace.workspaceId);
            const curEntry = this.sessions.find((x) => x.sessionId === this.sessionId);
            this.sessions = listed;
            if (curEntry && !listed.some((x) => x.sessionId === curEntry.sessionId)) this.sessions.unshift(curEntry);
            this.applyCachedTitles();
        } catch (_e) { /* 刷新失败保留现有列表 */ }
        this.renderSessionList();
        this.updateTitleBtn();
        this.renderPresetPicker();
        void this.enrichSessionsInBackground();
    }

    // v0.5.0 右侧滑出 Sheet（对齐 VSCode Sheet：0.16s 滑入 / Esc / 点遮罩关闭）
    openSheet(title, build, kind = "") {
        this.closeSheet();
        if (!this.contentEl) return;
        const overlay = this.contentEl.createDiv("dsh-sheet-overlay");
        const sheet = overlay.createDiv("dsh-sheet");
        const head = sheet.createDiv("dsh-sheet-head");
        head.createSpan("dsh-sheet-title").textContent = title;
        const close = head.createEl("button", { cls: "dsh-icon-btn dsh-sheet-close", text: "×", attr: { title: "关闭 (Esc)" } });
        close.addEventListener("click", () => this.closeSheet());
        overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) this.closeSheet(); });
        const body = sheet.createDiv("dsh-sheet-body");
        const escHandler = (e) => { if (e.key === "Escape") this.closeSheet(); };
        document.addEventListener("keydown", escHandler);
        this._sheet = { overlay, body, kind, escHandler };
        build(body);
        requestAnimationFrame(() => sheet.addClass("is-open"));
    }
    closeSheet() {
        if (!this._sheet) return;
        document.removeEventListener("keydown", this._sheet.escHandler);
        if (this._sheet.timer) { clearInterval(this._sheet.timer); this._sheet.timer = null; }
        this._sheet.overlay.remove();
        this._sheet = null;
    }

    // v0.7.0 后台任务面板（对齐 VSCode jobs drawer：session/jobs 台账帧，实时时长）
    openJobsSheet() {
        this.openSheet("后台任务", (body) => this._renderJobsBody(body), "jobs");
    }
    _renderJobsBody(body) {
        body.empty();
        const jobs = this._jobs || [];
        if (!jobs.length) {
            body.createDiv("dsh-sheet-hint").textContent =
                "当前会话没有后台任务。agent 启动的 bash/pwsh/子代理等任务会出现在这里；需要终止时可让 agent 执行 job_kill。";
            return;
        }
        const render = () => {
            body.empty();
            for (const j of jobs) {
                const row = body.createDiv("dsh-job-row" + (j.status === "running" ? " is-running" : ""));
                const head = row.createDiv("dsh-job-head");
                const dot = head.createSpan("dsh-dot" + (j.status === "running" ? " dsh-dot-running" : " dsh-dot-idle"));
                const label = head.createSpan("dsh-job-label");
                label.textContent = j.label || j.kind || j.id || "（任务）";
                label.title = [j.kind, j.detail].filter(Boolean).join(" · ");
                const dur = head.createSpan("dsh-job-dur");
                if (j.startedAt && j.finishedAt) {
                    dur.textContent = this._fmtDur(j.finishedAt - j.startedAt);
                } else if (j.startedAt) {
                    dur.textContent = this._fmtDur(Date.now() - j.startedAt);
                }
                if (j.status && j.status !== "running") {
                    const st = head.createSpan("dsh-job-status");
                    st.textContent = j.status;
                }
            }
        };
        render();
        if (this._sheet) this._sheet.timer = setInterval(render, 1000); // 运行中任务实时走秒
    }
    _fmtDur(ms) {
        const s = Math.max(0, Math.round(ms / 1000));
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}`;
    }

    // v0.7.0 事件轨迹面板（对齐 VSCode traj drawer：原始事件台账 + 类型筛选）
    /** 头部「⋯」更多菜单：工作区 / 子代理 / 后台任务 / 事件轨迹（窄侧栏收拢）。 */
    openHeaderMoreMenu(ev) {
        const menu = new Menu();
        const add = (title, icon, fn) => menu.addItem((it) => it.setTitle(title).setIcon(icon).onClick(fn));
        add("服务器设置", "settings", () => this.openSettingsSheet());
        add("重启 DSH 服务", "refresh-cw", () => this.plugin.restartService());
        add("停止 DSH 服务", "square", () => this.plugin.stopService());
        add("在浏览器打开 DSH", "external-link", () => this.plugin.openDshInBrowser());
        add("时间线", "clock", () => this.openTimelineSheet());
        add("导出会话为 Markdown", "download", () => this.exportSessionMarkdown());
        add("事件轨迹", "compass", () => this.openTrajSheet());
        if (ev && menu.showAtMouseEvent) menu.showAtMouseEvent(ev);
        else if (menu.showAtPosition) menu.showAtPosition({ x: 0, y: 0 });
    }

    /** 时间线（DSH 0.3.0 timeline 投影）：任务树 + 进度报告。 */
    openTimelineSheet() {
        this.openSheet("时间线", (body) => this._renderTimelineBody(body), "timeline");
    }
    _renderTimelineBody(body) {
        body.empty();
        const tl = this._sessionTimeline;
        if (!tl || typeof tl !== "object") {
            body.createDiv("dsh-sheet-empty").textContent = "（本会话暂无时间线数据）";
            return;
        }
        const trees = Array.isArray(tl.trees) ? tl.trees : [];
        const reports = Array.isArray(tl.reports) ? tl.reports : [];
        if (!trees.length && !reports.length) {
            body.createDiv("dsh-sheet-empty").textContent = tl.error ? ("时间线不可用：" + tl.error) : "（本会话暂无任务树或进度报告）";
            return;
        }
        if (trees.length) {
            body.createDiv("dsh-tl-section").textContent = "任务树";
            for (const tree of trees) {
                const card = body.createDiv("dsh-tl-card");
                const head = card.createDiv("dsh-tl-tree-title");
                head.textContent = tree.title || tree.id || "未命名任务树";
                if (tree.description) card.createDiv("dsh-tl-desc").textContent = tree.description;
                const tasks = Array.isArray(tree.tasks) ? tree.tasks : [];
                for (const t of tasks) {
                    const row = card.createDiv("dsh-tl-task");
                    const doneRatio = Array.isArray(t.done) && t.done[1] > 0 ? Math.round((t.done[0] / t.done[1]) * 100) : null;
                    row.createSpan("dsh-tl-task-status").textContent = t.status || "?";
                    const label = row.createSpan("dsh-tl-task-title");
                    label.style.paddingLeft = Math.max(0, Number(t.depth || 0) * 10) + "px";
                    label.textContent = (t.priority ? "[" + t.priority + "] " : "") + (t.title || t.id || "");
                    if (doneRatio !== null) row.createSpan("dsh-tl-task-progress").textContent = doneRatio + "%";
                }
            }
        }
        if (reports.length) {
            body.createDiv("dsh-tl-section").textContent = "进度报告";
            for (const rep of reports) {
                const card = body.createDiv("dsh-tl-card");
                const head = card.createDiv("dsh-tl-report-head");
                const fmt = (ms) => { try { return new Date(ms).toLocaleString(); } catch (_e) { return String(ms); } };
                const workSec = rep.workMs ? Math.round(rep.workMs / 1000) + "s" : "";
                head.textContent = "L" + rep.level + " · " + fmt(rep.start) + " → " + fmt(rep.end) + (workSec ? " · " + workSec : "") + (rep.toolCount ? " · " + rep.toolCount + " tools" : "");
                const sum = rep.summary || {};
                const lines = [
                    ["进度", Array.isArray(sum.progress) ? sum.progress : []],
                    ["待确认", Array.isArray(sum.uncertainties) ? sum.uncertainties : []],
                    ["可提供帮助", Array.isArray(sum.userActions) ? sum.userActions : []],
                ];
                for (const [label, arr] of lines) {
                    if (!arr.length) continue;
                    card.createDiv("dsh-tl-sub").textContent = label;
                    for (const line of arr) {
                        const li = card.createDiv("dsh-tl-li");
                        li.textContent = "• " + line;
                    }
                }
            }
        }
    }

    /** 导出当前会话为 Markdown（DSH 0.3.0 /api/session.markdown），保存到 vault 的 DSH导出/ 目录。 */
    async exportSessionMarkdown() {
        if (!this.sessionId) { new Notice("请先选择会话"); return; }
        let md = "";
        try {
            new Notice("正在导出会话为 Markdown…");
            md = await this.api.getSessionMarkdown(this.sessionId);
            if (!md || !md.trim()) throw new Error("服务端返回空内容");
            const sRow = (this.sessions || []).find((x) => x.sessionId === this.sessionId);
            const rawTitle = this._resolveTitle(sRow) || this.sessionId.slice(0, 12);
            const safe = String(rawTitle).replace(/[\\/:*?"<>|\r\n]/g, "_").trim().slice(0, 60) || "session";
            const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
            const vault = this.app.vault;
            // 导出位置偏好（vault 相对路径，支持多级目录；清洗 .. 防越界，留空回退 DSH导出）
            const pref = String((this.plugin && this.plugin.settings && this.plugin.settings.exportFolder) || "").trim().replace(/\\/g, "/");
            const folder = pref.split("/").map((x) => x.trim()).filter((x) => x && x !== "." && x !== "..").join("/") || "DSH导出";
            let curDir = "";
            for (const part of folder.split("/")) {
                curDir = curDir ? curDir + "/" + part : part;
                if (!vault.getAbstractFileByPath(curDir)) {
                    try { await vault.createFolder(curDir); } catch (e) {
                        if (!vault.getAbstractFileByPath(curDir)) throw new Error("无法创建导出目录 " + curDir + "：" + (e && e.message ? e.message : e));
                    }
                }
            }
            let path = `${folder}/${safe}-${stamp}.md`;
            let n = 1;
            while (vault.getAbstractFileByPath(path)) path = `${folder}/${safe}-${stamp}-${n++}.md`;
            const file = await vault.create(path, md);
            new Notice("已导出会话 Markdown：" + file.path, 8000);
            try { await this.app.workspace.getLeaf(true).openFile(file); } catch (_e) {}
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (md) { try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(md); new Notice("保存文件失败，已复制 Markdown 到剪贴板：" + msg, 8000); return; } } catch (_e2) {} }
            new Notice("导出 Markdown 失败：" + msg, 8000);
        }
    }

    /** 会话目录：列出各轮（含用户消息）标题，点击滚动跳转（对齐 DSH Web TurnNavigation）。 */
    openTocSheet() {
        this.openSheet("会话目录", (body) => this._renderTocBody(body), "toc");
    }
    _renderTocBody(body) {
        body.empty();
        if (!this.messagesEl) { body.createDiv("dsh-sheet-empty").textContent = "（面板未就绪）"; return; }
        const rows = [];
        for (const el of Array.from(this.messagesEl.children)) {
            if (!el.classList || !el.classList.contains("dsh-msg")) continue;
            const title = el.dataset ? el.dataset.outline : "";
            if (!title) continue;
            rows.push({ el, turnNo: el.dataset.turnNo, title });
        }
        if (!rows.length) { body.createDiv("dsh-sheet-empty").textContent = "（还没有可跳转的内容）"; return; }
        for (const row of rows) {
            const item = body.createDiv("dsh-toc-row");
            const label = row.turnNo !== undefined ? ("第 " + row.turnNo + " 轮 · " + row.title) : row.title;
            item.textContent = label;
            item.addEventListener("click", () => {
                this.closeSheet();
                try { row.el.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_e) { /* ignore */ }
            });
        }
    }

    openTrajSheet() {
        this.openSheet("事件轨迹", (body) => this._renderTrajBody(body), "traj");
    }
    async _renderTrajBody(body) {
        body.empty();
        if (!this.sessionId) { body.createDiv("dsh-sheet-empty").textContent = "（先选择一个会话）"; return; }
        const search = body.createEl("input", { cls: "dsh-sheet-search", attr: { type: "text", placeholder: "筛选事件类型（如 tool/call）…" } });
        const list = body.createDiv("dsh-traj-list");
        let evs = [];
        try {
            const h = await this.api.getHistory(this.sessionId, null, 400);
            evs = (h.events || []).map((r) => r.event || r);
        } catch (_e) { /* 空台账 */ }
        const render = (q) => {
            list.empty();
            const needle = (q || "").trim().toLowerCase();
            const rows = evs.filter((e) => !needle || String(e.type || "").toLowerCase().includes(needle));
            const head = list.createDiv("dsh-sheet-hint");
            head.textContent = `共 ${evs.length} 条事件（最近 400 条内），命中 ${rows.length} 条`;
            for (let i = rows.length - 1; i >= 0; i--) {
                const e = rows[i];
                const row = list.createDiv("dsh-traj-row");
                const seq = row.createSpan("dsh-traj-seq");
                seq.textContent = "#" + (e.seq != null ? e.seq : "?");
                const clock = row.createSpan("dsh-traj-time");
                clock.textContent = e.time ? new Date(e.time).toTimeString().slice(0, 8) : "";
                const type = row.createSpan("dsh-traj-type");
                type.textContent = e.type || "?";
                const prev = row.createSpan("dsh-traj-data");
                const s = JSON.stringify(e.data || {});
                prev.textContent = s.length > 90 ? s.slice(0, 90) + "…" : s;
                prev.title = s.length > 90 ? s : "";
            }
        };
        search.addEventListener("input", () => render(search.value));
        render("");
    }

    // v0.5.0 会话面板（对齐 VSCode sessions drawer：搜索 + 行操作）
    openSessionsSheet() {
        this.openSheet("会话列表", (body) => this._renderSessionsBody(body), "sessions");
        // 打开列表时与服务端同步（DSH 网页里归档/改名的会话要立即反映）
        void this.refreshSessions().then(() => this.enrichSessionsInBackground());
    }
    _renderSessionsBody(body) {
        body.empty();
        const search = body.createEl("input", { cls: "dsh-sheet-search", attr: { type: "text", placeholder: "搜索会话…" } });
        const list = body.createDiv("dsh-sheet-sessions");
        const render = (q) => {
            list.empty();
            const needle = (q || "").trim().toLowerCase();
            const rows = this.sessions.filter((s) => !needle || (this._tabTitle(s) || "").toLowerCase().includes(needle));
            if (!rows.length) { list.createDiv("dsh-sheet-empty").textContent = "（暂无会话）"; return; }
            for (const s of rows) {
                const id = s.sessionId;
                const row = list.createDiv("dsh-session-row" + (id === this.sessionId ? " is-current" : ""));
                const dot = row.createSpan("dsh-dot" + (s.running ? " dsh-dot-running" : " dsh-dot-idle"));
                const title = row.createSpan("dsh-session-title");
                title.textContent = this._tabTitle(s);
                if (this._unread && this._unread.has(id)) row.createSpan("dsh-unread-dot").setAttribute("title", "有新消息");
                const ren = row.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", attr: { title: "重命名" } });
                try { setIcon(ren, "pencil"); } catch (_e) { ren.textContent = "✎"; }
                ren.addEventListener("click", (e) => { e.stopPropagation(); this.startInlineRename(row, title, id); });
                title.addEventListener("dblclick", (e) => { e.stopPropagation(); this.startInlineRename(row, title, id); });
                const forkBtn = row.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", attr: { title: "分叉会话" } });
                try { setIcon(forkBtn, "git-fork"); } catch (_e) { forkBtn.textContent = "Fork"; }
                forkBtn.addEventListener("click", (e) => { e.stopPropagation(); this.forkSessionRow(id); });
                const arc = row.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", attr: { title: "归档（从列表隐藏，可在 DSH 网页版找回）" } });
                try { setIcon(arc, "archive"); } catch (_e) { arc.textContent = "Archive"; }
                arc.addEventListener("click", (e) => { e.stopPropagation(); this.archiveSessionRow(id); });
                row.addEventListener("click", () => { this.closeSheet(); this.openSessionAsTab(id); });
            }
        };
        search.addEventListener("input", () => render(search.value));
        render("");
    }

    // v0.5.0 工作区面板（对齐 VSCode workspace drawer：真分组管理）
    async openWorkspaceSheet() {
        this.openSheet("工作区", (body) => this._renderWorkspaceBody(body), "workspace");
    }
    async _renderWorkspaceBody(body) {
        body.empty();
        body.createDiv("dsh-sheet-hint").textContent = "工作区=会话分组（按项目目录）。点「切换」进入工作区（会话列表与新建会话都归该工作区）；切换会记住，下次打开恢复；首次默认用当前 Obsidian 仓库对应的工作区。也可重命名/排序/删除分组，或把当前会话移入其他分组。";
        let wl;
        try { wl = await this.api.listWorkspaces(); }
        catch (e) {
            body.createDiv("dsh-sheet-empty").textContent = "读取失败：" + (e && e.message ? e.message : String(e));
            return;
        }
        const items = wl.items || [];
        const curWs = this.workspace && this.workspace.workspaceId;
        const reload = async () => {
            try {
                const fresh = await this.api.listWorkspaces();
                const me = (fresh.items || []).find((w) => w.workspaceId === curWs);
                if (me) {
                    this.workspace = me; // title/path 可能已变
                } else if (curWs) {
                    // 当前工作区被删除 → 回退到 Obsidian 仓库工作区并重建会话列表
                    this.workspace = await this.api.ensureWorkspace(this.plugin.getVaultPath());
                    this.plugin.settings.lastWorkspaceId = this.workspace.workspaceId;
                    await this.plugin.saveSettings();
                    await this.loadSessions();
                    this._renderWorkspaceBody(body);
                    return;
                }
            } catch (_e) { /* 保留旧值 */ }
            await this.refreshSessions();
            this._renderWorkspaceBody(body);
        };
        const guard = (label, p) => p.then(
            () => new Notice(label + "完成"),
            (e) => new Notice(label + "失败：" + (e && e.message ? e.message : String(e))),
        ).then(reload);
        // 新建行
        const newRow = body.createDiv("dsh-ws-new-row");
        const inp = newRow.createEl("input", { cls: "dsh-sheet-input", attr: { type: "text", placeholder: "新分组目录路径，如 D:\\project" } });
        const add = newRow.createEl("button", { cls: "mod-cta", text: "添加" });
        add.addEventListener("click", () => {
            const v = inp.value.trim();
            if (v) guard("工作区添加", this.api.workspaceCreate(v));
        });
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") add.click(); });
        // 工作区行
        for (let i = 0; i < items.length; i++) {
            const ws = items[i];
            const row = body.createDiv("dsh-ws-row" + (ws.workspaceId === curWs ? " is-current" : ""));
            const head = row.createDiv("dsh-ws-row-head");
            const name = head.createSpan("dsh-ws-name");
            name.textContent = (ws.title || (ws.path || "").split(/[\\/]/).filter(Boolean).pop() || "（未命名）") + (ws.workspaceId === curWs ? " ·当前" : "");
            name.title = ws.path || "";
            if (ws.workspaceId !== curWs) {
                name.style.cursor = "pointer";
                name.addEventListener("click", () => void this.switchWorkspace(ws));
            }
            const cnt = head.createSpan("dsh-ws-count");
            cnt.textContent = ((ws.sessionIds || []).length) + " 会话";
            if (ws.workspaceId !== curWs) {
                const sw = head.createEl("button", { cls: "dsh-btn dsh-ws-switch", text: "切换", attr: { title: "切换到此工作区" } });
                sw.addEventListener("click", (e) => { e.stopPropagation(); void this.switchWorkspace(ws); });
            }
            const up = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "↑", attr: { title: "上移" } });
            up.addEventListener("click", () => { if (i > 0) guard("工作区移动", this.api.workspaceMove(ws.workspaceId, items[i - 1].workspaceId)); });
            const down = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "↓", attr: { title: "下移" } });
            down.addEventListener("click", () => { if (i < items.length - 1) guard("工作区移动", this.api.workspaceMove(items[i + 1].workspaceId, ws.workspaceId)); });
            const ren = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "✎", attr: { title: "重命名" } });
            ren.addEventListener("click", async () => {
                const v = await this._promptModal("重命名工作区", ws.title || "");
                if (v != null && v.trim()) guard("工作区重命名", this.api.workspaceRename(ws.workspaceId, v.trim()));
            });
            const del = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "🗑", attr: { title: "删除分组（会话不会被删）" } });
            del.addEventListener("click", () => {
                if (!confirm("删除工作区分组「" + (ws.title || ws.path) + "」？分组内会话不会被删除。")) return;
                guard("工作区删除", this.api.workspaceDelete(ws.workspaceId));
            });
            if (ws.workspaceId !== curWs && this.sessionId) {
                const mv = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "⇤", attr: { title: "把当前会话移入此分组" } });
                mv.addEventListener("click", () => guard("会话移组", this.api.workspaceMoveSession(this.sessionId, ws.workspaceId)));
            }
        }
        if (!items.length) body.createDiv("dsh-sheet-empty").textContent = "（暂无工作区）";
    }

    // v0.5.0 通用单行输入弹窗（工作区重命名等）
    _promptModal(title, initial) {
        return new Promise((resolve) => {
            const modal = new Modal(this.app);
            modal.titleEl.setText(title);
            const inp = modal.contentEl.createEl("input", { cls: "dsh-sheet-input", attr: { type: "text" } });
            inp.value = initial || "";
            const row = modal.contentEl.createDiv("dsh-modal-row");
            const ok = row.createEl("button", { cls: "mod-cta", text: "保存" });
            ok.addEventListener("click", () => { modal.close(); resolve(inp.value); });
            const cancel = row.createEl("button", { text: "取消" });
            cancel.addEventListener("click", () => { modal.close(); resolve(null); });
            inp.addEventListener("keydown", (e) => {
                if (e.key === "Enter") { modal.close(); resolve(inp.value); }
                else if (e.key === "Escape") { modal.close(); resolve(null); }
            });
            modal.open();
            inp.focus();
        });
    }

    // v0.6.0 子代理面板（对齐 VSCode subs drawer：目录 + 回放 + 追问 + 打断）
    async openSubagentsSheet() {
        this.openSheet("子代理", (body) => this._renderSubagentsBody(body), "subs");
    }
    async _renderSubagentsBody(body) {
        body.empty();
        if (!this.sessionId) { body.createDiv("dsh-sheet-empty").textContent = "（先选择一个会话）"; return; }
        let subs;
        try { subs = await this.api.listSubagents(this.sessionId); }
        catch (e) { body.createDiv("dsh-sheet-empty").textContent = "读取失败：" + (e && e.message ? e.message : String(e)); return; }
        if (!subs.length) { body.createDiv("dsh-sheet-empty").textContent = "（当前会话还没有子代理）"; return; }
        for (const sa of subs) {
            const row = body.createDiv("dsh-sub-row");
            row.createSpan("dsh-dot" + (sa.running ? " dsh-dot-running" : " dsh-dot-idle"));
            const t = row.createSpan("dsh-sub-title");
            t.textContent = sa.title;
            const view = row.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini", text: "›", attr: { title: "查看对话" } });
            view.addEventListener("click", () => this._renderSubagentTranscript(body, sa));
            row.addEventListener("click", () => this._renderSubagentTranscript(body, sa));
        }
    }
    async _renderSubagentTranscript(body, sa) {
        body.empty();
        const back = body.createDiv("dsh-sub-back");
        back.textContent = "‹ 返回目录";
        back.addEventListener("click", () => this._renderSubagentsBody(body));
        const head = body.createDiv("dsh-sub-head");
        head.createSpan("dsh-dot" + (sa.running ? " dsh-dot-running" : " dsh-dot-idle"));
        head.createSpan("dsh-sub-title").textContent = sa.title;
        if (sa.running) {
            const stop = head.createEl("button", { cls: "dsh-icon-btn dsh-icon-mini dsh-sub-stop", text: "■", attr: { title: "打断子代理" } });
            stop.addEventListener("click", () => {
                this.api.subagentInterrupt(sa.sessionId).then(
                    () => new Notice("已请求打断子代理"),
                    (e) => new Notice("打断失败：" + (e && e.message ? e.message : String(e))),
                ).then(() => this._renderSubagentTranscript(body, sa));
            });
        }
        const list = body.createDiv("dsh-sub-transcript");
        let events;
        try {
            const h = await this.api.getHistory(sa.sessionId, null, 100);
            events = (h.events || []).map((r) => r.event || r);
        } catch (e) { list.createDiv("dsh-sheet-empty").textContent = "对话读取失败"; return; }
        const fold = new DshFold();
        fold.pushMany(events);
        for (const it of fold.items) {
            if (it.kind === "user") {
                const ub = list.createDiv("dsh-msg dsh-msg-user");
                const uc = ub.createDiv("dsh-msg-content");
                uc.textContent = it.text || ""; // 面板内纯文本渲染（不经主容器/去重管线）
            } else {
                const bubble = list.createDiv("dsh-msg dsh-msg-assistant");
                const content = bubble.createDiv("dsh-msg-content");
                this.renderFoldSegments(content, it);
            }
        }
        if (!fold.items.length) list.createDiv("dsh-sheet-empty").textContent = "（无对话内容）";
        // 追问输入
        const bar = body.createDiv("dsh-sub-ask");
        const inp = bar.createEl("input", { cls: "dsh-sheet-input", attr: { type: "text", placeholder: "向子代理追加指令…" } });
        const send = bar.createEl("button", { cls: "mod-cta", text: "发送" });
        const ask = () => {
            const v = inp.value.trim();
            if (!v) return;
            send.disabled = true;
            this.api.subagentPrompt(sa.sessionId, v).then(
                () => { new Notice("已发送给子代理"); setTimeout(() => this._renderSubagentTranscript(body, sa), 800); },
                (e) => { send.disabled = false; new Notice("追问失败：" + (e && e.message ? e.message : String(e))); },
            );
        };
        send.addEventListener("click", ask);
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") ask(); });
    }

    // v0.6.0 服务器设置表单（对齐 VSCode SettingsSheet：describe schema 驱动，按命名空间保存）
    async openSettingsSheet() {
        this.openSheet("服务器设置", (body) => this._renderSettingsBody(body), "settings");
    }
    async _renderSettingsBody(body) {
        body.empty();
        let data;
        try { data = await this.api.describeSettings(); }
        catch (e) { body.createDiv("dsh-sheet-empty").textContent = "读取失败：" + (e && e.message ? e.message : String(e)); return; }
        const namespaces = (data && data.namespaces) || [];
        if (!namespaces.length) { body.createDiv("dsh-sheet-empty").textContent = "（该服务器未开放设置描述）"; return; }
        if (data.writable === false) body.createDiv("dsh-sheet-hint").textContent = "⚠️ 服务器标记为只读，保存会被拒绝。";
        for (const ns of namespaces) {
            // alpha.5 真实形状：字段表在 schema.refs[schema.uid].dict，当前值在 value/user，密钥标记在 secrets
            const refs = (ns.schema && ns.schema.refs) || {};
            const root = ns.schema ? refs[ns.schema.uid] : null;
            const dict = (root && root.dict) || {};
            const fields = Object.entries(dict)
                .map(([field, refId]) => ({ field, ref: refs[refId] || refs[String(refId)] }))
                .filter((f) => f && f.ref);
            if (!fields.length) continue;
            const secrets = new Set(ns.secrets || []);
            const det = body.createEl("details", { cls: "dsh-settings-ns" });
            det.createEl("summary").textContent = ns.ns || "（命名空间）";
            const holder = det.createDiv("dsh-settings-fields");
            const edits = {};
            const dirty = () => Object.keys(edits).length > 0;
            const saveBtn = holder.createEl("button", { cls: "mod-cta dsh-settings-save", text: "保存", attr: { disabled: "true" } });
            saveBtn.addEventListener("click", () => {
                if (!dirty()) return;
                this.api.saveSetting(ns.ns, { ...edits }, ns.revision).then(
                    () => { new Notice("已保存：" + ns.ns); this._renderSettingsBody(body); },
                    (e) => new Notice("保存失败：" + (e && e.message ? e.message : String(e))),
                );
            });
            for (const { field, ref } of fields) {
                const cur = (ns.user && ns.user[field] !== undefined) ? ns.user[field]
                    : (ns.value && ns.value[field] !== undefined) ? ns.value[field]
                    : (ref.meta && ref.meta.default);
                const row = holder.createDiv("dsh-settings-row");
                const lab = row.createSpan("dsh-settings-label");
                lab.textContent = field + (secrets.has(field) ? " 🔒" : "");
                lab.title = (ref.meta && ref.meta.description) || "";
                const isSecret = secrets.has(field);
                let input;
                if (typeof cur === "boolean") {
                    input = row.createEl("input", { cls: "toggle", attr: { type: "checkbox" } });
                    input.checked = !!cur;
                    input.addEventListener("change", () => { edits[field] = input.checked; saveBtn.toggleAttribute("disabled", !dirty()); });
                } else if (typeof cur === "number") {
                    input = row.createEl("input", { attr: { type: "number" } });
                    input.value = String(cur);
                    input.addEventListener("input", () => { edits[field] = Number(input.value); saveBtn.toggleAttribute("disabled", !dirty()); });
                } else {
                    input = row.createEl("input", { attr: { type: isSecret ? "password" : "text" } });
                    input.value = cur == null ? "" : String(cur);
                    input.addEventListener("input", () => { edits[field] = input.value; saveBtn.toggleAttribute("disabled", !dirty()); });
                }
            }
        }
    }

    // v0.7.0 打开产物文件：库内 → 打开笔记；库外 → 系统默认程序（Obsidian 反超点）
    _openProduced(path) {
        try {
            const openRel = (rel) => {
                const f = this.app.vault.getAbstractFileByPath(rel);
                if (f) { this.app.workspace.getLeaf(false).openFile(f); return true; }
                return false;
            };
            // 库内相对路径：直接开
            if (openRel(path.replace(/\\/g, "/"))) return;
            // 绝对路径落在库内：转相对再开
            const base = (this.app.vault.adapter && typeof this.app.vault.adapter.path === "string") ? this.app.vault.adapter.path.replace(/\\/g, "/") : "";
            const norm = path.replace(/\\/g, "/");
            if (base && norm.toLowerCase().startsWith(base.toLowerCase())) {
                const rel = norm.slice(base.length).replace(/^\//, "");
                if (openRel(rel)) return;
            }
            // 库外：系统默认程序
            if (this.app.openWithDefaultApp) { this.app.openWithDefaultApp(path); return; }
            navigator.clipboard.writeText(path).then(() => new Notice("路径已复制：" + path));
        } catch (e) {
            new Notice("打开失败：" + (e && e.message ? e.message : String(e)));
        }
    }
    renderProducedCard(bubble, files) {
        const card = bubble.createDiv("dsh-files-card");
        card.createDiv("dsh-files-card-head").textContent = `📦 本轮产出（${files.length}）`;
        const rows = card.createDiv("dsh-files-card-rows");
        for (const f of files) {
            const isDir = /[\\/]$/.test(f);
            const label = f.split(/[\\/]/).filter(Boolean).pop() || f;
            const btn = rows.createEl("button", { cls: "dsh-files-card-row", attr: { title: f } });
            btn.createSpan({ text: isDir ? "📁" : "📄" });
            const p = btn.createSpan("dsh-files-card-path");
            p.textContent = label;
            btn.addEventListener("click", () => this._openProduced(f));
        }
    }

    toggleSessionList(force) {
        // v0.5.0：会话列表迁移为右侧 Sheet；旧调用点语义不变（false=收起）
        if (force === false) this.closeSheet();
        else this.openSessionsSheet();
    }

    renderSessionList() {
        // v0.5.0：会话 Sheet 打开时刷新其内容（未读徽标/列表变化）
        if (this._sheet && this._sheet.kind === "sessions") this._renderSessionsBody(this._sheet.body);
    }

    updateTitleBtn() {
        if (!this.titleText) return;
        const s = this.sessions.find((x) => x.sessionId === this.sessionId);
        if (!s) { this.titleText.textContent = this.sessionId ? "新会话" : "—"; return; }
        const t = this._resolveTitle(s);
        this.titleText.textContent = t || (s.blank ? "新会话" : "（未命名会话）"); // 对齐 VSCode 标题按钮兜底
    }

    // 重命名会话（对齐 VSCode .rename-bar：标题按钮 ✎ / 双击标题 打开输入框，Enter 保存）
    /** 会话改名：调 API + 写本地 manualTitles（重启后仍显示手动名）。 */
    async renameSession(sid, v) {
        const s = this.sessions.find((x) => x.sessionId === sid);
        if (!s) return false;
        try {
            await this.api.renameSession(sid, v);
            s.title = v;
            if (this.plugin && this.plugin.settings) {
                this.plugin.settings.manualTitles = this.plugin.settings.manualTitles || {};
                this.plugin.settings.manualTitles[sid] = v;
                this.plugin.saveSettings();
            }
            new Notice("已重命名会话");
            this.updateTitleBtn();
            return true;
        } catch (e) {
            new Notice("重命名失败：" + (e && e.message ? e.message : String(e)));
            return false;
        }
    }
    /** 会话列表行内改名（点 ✎ 或双击标题）：input 就地替换标题，Enter/失焦保存，Esc 取消。 */
    startInlineRename(row, titleEl, sid) {
        if (!row || !titleEl || !titleEl.parentNode) return;
        const s = this.sessions.find((x) => x.sessionId === sid);
        if (!s) return;
        if (row.querySelector(".dsh-session-rename-input")) return;
        const cur = this._tabTitle(s);
        const input = document.createElement("input");
        input.type = "text";
        input.className = "dsh-session-rename-input";
        input.value = (cur === "新会话" || cur === "未命名" || cur === "—") ? "" : cur;
        input.placeholder = "会话标题…";
        titleEl.replaceWith(input);
        input.addEventListener("click", (e) => e.stopPropagation());
        input.addEventListener("dblclick", (e) => e.stopPropagation());
        input.focus();
        input.select();
        let done = false;
        const finish = async (save) => {
            if (done) return;
            done = true;
            const v = input.value.trim();
            if (save && v && v !== cur) await this.renameSession(sid, v);
            this.renderSessionList();
        };
        input.addEventListener("keydown", (e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void finish(true); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); void finish(false); }
        });
        input.addEventListener("blur", () => { void finish(true); });
    }

    openSessionAsTab(id) {
        if (!this.openTabs) this.openTabs = [];
        if (!this.openTabs.includes(id)) {
            this.openTabs.push(id);
            // 超过 6 个标签回收最旧（最左）
            while (this.openTabs.length > 6) this.openTabs.shift();
        }
        // v0.4.0 打开即清未读
        if (this._unread && this._unread.delete(id)) this.renderSessionList();
        // 已是当前会话：不重建 DOM（否则会销毁正在双击的 label，导致 dblclick 收不到）
        if (id === this.sessionId) return;
        this.setSession(id);
        this.renderSessionList();
    }

    setSession(id) {
        this.sessionId = id;
        this.clearConversation();
        // 清空待处理审批
        this.pending.clear();
        // Phase B：切换会话重置 / 技能菜单缓存（skill.list 按会话返回）
        this._slashCache = null;
        this._slashErr = null;
        if (this._slashPopup) this.hideSlashPopup();
        // Phase E：切换会话重置 plan/todos 投影状态，避免上一个会话的横幅残留
        this._planActive = false;
        this._todos = null;
        this._todoOpen = false;
        this.renderPlanStrip();
        // Phase F：切换会话清空排队条
        if (this.queueStrip) this.queueStrip.style.display = "none";
        this.setStatus("online");
        // 会话切换后重新拉模型目录 + 权限（投影 + settings.describe 双通道）
        this.loadModels();
        this.loadPermissions();
        // 渲染该会话的历史消息（对齐 VSCode/Claudian：切到会话即看到完整对话）
        this.loadHistory(id);
        this.updateTitleBtn();
        this.renderPresetPicker();
        // v012：会话事件必须显式 follow 才推送（legacy 全广播，此调用无副作用）
        if (this.plugin && this.plugin.wsFollow) this.plugin.wsFollow(id);
    }

    async switchSession(id) {
        this.openSessionAsTab(id);
    }

    openHistory() {
        try { new HistoryModal(this.app, this).open(); }
        catch (e) { new Notice("打开历史会话失败：" + (e && e.message ? e.message : String(e))); }
    }

    async newSession() {
        if (this._creatingSession) return;
        // 已有可复用的空白会话：直接切过去（DSH session/create 语义允许复用 blank 会话，免去等待）
        const cur = (this.sessions || []).find((x) => x.sessionId === this.sessionId);
        if (cur && cur.blank) { new Notice("当前已是新会话"); return; }
        const blank = (this.sessions || []).find((x) => x.blank && x.sessionId && x.sessionId !== this.sessionId);
        if (blank) {
            this.openSessionAsTab(blank.sessionId);
            this.updateTitleBtn();
            return;
        }
        this._creatingSession = true;
        // 立即 UI 反馈（DSH 0.3.0 服务端建会话可能耗时数秒）：按钮转「…」+ 常驻提示，完成/失败后恢复
        const btn = this.newBtn;
        const prevTitle = btn ? btn.getAttribute("title") : null;
        let busyNotice = null;
        try {
            if (btn) { btn.disabled = true; btn.textContent = "…"; btn.setAttribute("title", "正在新建会话…"); btn.style.opacity = "0.6"; }
            try { busyNotice = new Notice("正在新建会话…", 0); } catch (_e) { busyNotice = null; }
            let ws = this.workspace;
            if (!ws || !ws.workspaceId) {
                try { ws = await this.resolveInitialWorkspace(); } catch (_e) { ws = null; }
                if (ws && ws.workspaceId) this.workspace = ws;
            }
            if (!ws || !ws.workspaceId) throw new Error("工作区尚未就绪，请稍候重试");
            const s = await this.api.createSession(ws);
            const sid = s && (s.sessionId || (s.session && s.session.sessionId));
            if (!sid) throw new Error("session/create 未返回 sessionId");
            this.sessions = this.sessions || [];
            if (!this.sessions.some((x) => x.sessionId === sid)) {
                this.sessions.unshift({ sessionId: sid, title: "新会话", blank: true, ...(s.agentPreset ? { agentPreset: s.agentPreset } : {}) });
            }
            this.openSessionAsTab(sid);
            this.updateTitleBtn();
            void this.applyModelMemory(sid);
        } catch (e) {
            new Notice("新建会话失败：" + (e && e.message ? e.message : String(e)), 8000);
        } finally {
            this._creatingSession = false;
            try { if (busyNotice && busyNotice.hide) busyNotice.hide(); } catch (_e) {}
            if (btn) { btn.disabled = false; dshSetIcon(btn, "message-circle-plus", "＋"); btn.style.opacity = ""; if (prevTitle != null) btn.setAttribute("title", prevTitle); }
        }
    }

    // v0.5.2 对齐：新建会话时主动应用本工作区记忆的默认模型（宿主原生行为是全局最近一次
    // 会话的模型，并行项目会互相污染）；模型下架导致应用失败 → 清记忆自愈
    async applyModelMemory(sessionId) {
        try {
            const wsId = this.workspace && this.workspace.workspaceId;
            const mem = wsId && this.plugin.settings.modelMemory ? this.plugin.settings.modelMemory[wsId] : null;
            if (!mem || !mem.provider || !mem.model) { return; }
            const res = await this.api.selectModel(sessionId, mem.provider, mem.model);
            // 回执是宿主归一化后的值 → 会话真实模型表与下拉都跟它
            this._setSessionModel(sessionId, modelEchoOf(res, mem) || mem);
            this.loadModels(); // 让当前下拉反映应用后的值
        } catch (_e) {
            const wsId = this.workspace && this.workspace.workspaceId;
            if (wsId && this.plugin.settings.modelMemory) {
                delete this.plugin.settings.modelMemory[wsId];
                try { await this.plugin.saveSettings(); } catch (_e2) {}
            }
        }
    }

    /* ---------- 模式 / 模型 / 权限 ---------- */
    _applyModeUi(mode) {
        if (!this.modeBtn) return;
        const isQueue = mode !== "steer";
        this.modeBtn.textContent = isQueue ? "排队" : "引导"; // 文案与已装 VSCode 0.5.1 完全一致（排队/引导）
        this.modeBtn.classList.toggle("is-on", !isQueue); // steer = 激活态（对齐 VSCode）
        this.modeBtn.setAttribute("aria-pressed", (!isQueue).toString());
        // 引导（steer）模式：输入框青色边，作为「计划待确认」的可视化信号（对齐 Claudian）
        if (this.inputEl) this.inputEl.classList.toggle("is-steer", !isQueue);
    }
    async setMode(mode) {
        if (mode !== "queue" && mode !== "steer") return;
        this._applyModeUi(mode);
        if (this.plugin && this.plugin.settings) {
            this.plugin.settings.mode = mode;
            try { await this.plugin.saveSettings(); } catch (_e) {}
        }
    }
    /* ---------- Agent 模式（agentPreset，对齐 VSCode PresetPicker） ---------- */
    renderPresetPicker() {
        if (!this.presetSlot) return;
        this.presetSlot.empty();
        const list = (this._presets && Array.isArray(this._presets.presets)) ? this._presets.presets : [];
        const s = this.sessions.find((x) => x.sessionId === this.sessionId);
        // v0.7.34：preset 只在「新会话（blank）」时可切换 → 其他会话完全隐藏，不占底栏/头部空间
        if (list.length === 0 || !s || !s.blank) {
            this.presetSlot.style.display = "none";
            return;
        }
        this.presetSlot.style.display = "";
        const active = (s && s.agentPreset) || (list.find((p) => p.isDefault) || {}).id || "标准";
        const sel = this.presetSlot.createEl("select", { cls: "dsh-chip-btn dsh-preset-select" });
        // 与头部纯文字风格统一：去 select 默认边框/底色（内联 important 防主题覆盖）
        try {
            sel.style.setProperty("background", "transparent", "important");
            sel.style.setProperty("background-color", "transparent", "important");
            sel.style.setProperty("border", "none", "important");
            sel.style.setProperty("box-shadow", "none", "important");
            sel.style.setProperty("outline", "none", "important");
            sel.style.setProperty("color", "var(--text-muted)", "important");
            sel.style.setProperty("height", "22px", "important");
            sel.style.setProperty("min-height", "0", "important");
            sel.style.setProperty("padding", "0 2px", "important");
            sel.style.setProperty("font-size", "11px", "important");
        } catch (_e) {}
        sel.setAttribute("title", "Agent 模式（发消息前可切换，发出后固定）");
        for (const p of list) {
            const o = sel.createEl("option", { value: p.id });
            o.textContent = (p.name || p.id)
                + (p.isDefault ? "（默认）" : "")
                + (p.broken ? "（不可用：" + String(p.broken).slice(0, 30) + "）" : "");
            if (p.broken) o.disabled = true;
            if (p.id === active) o.selected = true;
        }
        sel.addEventListener("change", () => {
            const v = sel.value;
            if (!v || v === active) return;
            this.applyAgentPreset(v);
        });
    }
    async applyAgentPreset(presetId) {
        if (!this.sessionId) return;
        try {
            await this.api.selectAgentPreset(this.sessionId, presetId);
            const s = this.sessions.find((x) => x.sessionId === this.sessionId);
            if (s) s.agentPreset = presetId;
            new Notice("已切换 Agent 模式：" + presetId);
            this.loadModels(); // 模型目录可能随 preset 变化
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (msg.includes("agent-preset-locked")) new Notice("会话已发过消息，模式已固定，不能切换（新建会话可选）");
            else new Notice("切换模式失败：" + msg);
        }
        this.renderPresetPicker();
    }

    async loadModels() {
        if (!this.sessionId || !this.modelBtn) return;
        try {
            // DSH 真实结构：{ current:{provider,model,reasoningEffort?}, groups:[{id, name, models:[{id, name, description?, reasoning?: {efforts, defaultEffort}}]}] }
            // 不是扁平的 models:[]，所以必须从 groups[].models[] 平铺出来。
            const r = await this.api.getModels(this.sessionId);
            this._currentModels = r;
            const groups = Array.isArray(r && r.groups) ? r.groups : [];
            // v0.7.3（对齐 VSCode v0.18.3）：`r.current` 是**宿主全局默认模型**（新会话起步模型，
            // 全项目共享）——只有「还不知道这个会话自己的模型」时才允许临时当显示值；
            // 知道就必须用会话真实模型，否则下拉会显示别的模型（用户以为切换没生效）。
            const sessionChoice = this.sessionModelChoice(this.sessionId);
            const current = sessionChoice || (r && r.current);

            const modelEntries = [];
            for (const g of groups) {
                const models = Array.isArray(g && g.models) ? g.models : [];
                if (models.length === 0) continue;
                for (const m of models) {
                    // 优先从 m.id 解析 provider（DSH 用 "provider/model" 格式），其次 m.provider
                    let provider = m.provider || "";
                    let model = m.model || "";
                    if ((!provider || !model) && typeof m.id === "string" && m.id.includes("/")) {
                        const idx = m.id.indexOf("/");
                        provider = provider || m.id.slice(0, idx);
                        model = model || m.id.slice(idx + 1);
                    } else if (!model && typeof m.id === "string") {
                        // m.id 是规范模型 id（如 deepseek-v4-flash，小写）。优先用它而非 m.name（大写 DeepSeek-V4-Flash），
                        // 否则把大写 id 发给后端、转发到 LLM API 时会被 400 拒绝（见下方 autoCorrectModel）。
                        model = m.id;
                    }
                    if (!model) model = m.name || "";
                    provider = provider || g.id || "";
                    if (!provider || !model) continue;
                    const effort = m.reasoning && m.reasoning.defaultEffort ? m.reasoning.defaultEffort : "";
                    // 选项文本 = 提供方 / 模型（对齐 VSCode chip 显示 provider/model，无冗余描述）
                    const provName = g.name || g.id || provider;
                    const label = provName + "/" + (m.name || model); // 与 VSCode 同款「提供方/模型」无空格
                    modelEntries.push({ provider, providerName: provName, model, modelName: modelDisplayName(provider, model, m.name || model), label, effort: effort || "" });
                }
            }
            // 自动纠正默认模型大小写：harness 给新会话的默认模型常是大写（如 DeepSeek-V4-Flash），
            // 但 LLM API 只接受小写规范 id（deepseek-v4-flash），不纠正会让每次 prompt 被 400 拒绝、新会话“不回复”。
            // 加载模型后静默把它纠正为规范 id；已正确则跳过（不会循环触发）。
            if (current && current.provider && current.model) {
                const g = groups.find((gg) => gg.id === current.provider || gg.provider === current.provider);
                const mm = g && Array.isArray(g.models) ? g.models.find((x) => (x.id || "").toLowerCase() === current.model.toLowerCase()) : null;
                const canonical = mm && mm.id;
                if (canonical && canonical !== current.model) {
                    // 记录纠正 promise，send() 会 await 它，避免用户极快发送时 prompt 抢在纠正之前、仍用错误模型
                    this._modelFixPromise = this.api.selectModel(this.sessionId, current.provider, canonical, current.reasoningEffort || undefined)
                        .then(() => { /* 纠正成功，后续 prompt 即用正确模型 */ })
                        .catch(() => { /* 忽略，下拉仍可手选 */ });
                } else {
                    this._modelFixPromise = null;
                }
            }
            this._modelEntries = modelEntries;
            this._activeModelChoice = current || null;
            if (modelEntries.length === 0) {
                // 真没目录时给个提示，仍展示 current 让用户至少看到当前值
                this.modelBtn.textContent = current
                    ? (modelDisplayName(current.provider, current.model, current.model) + "（无目录）")
                    : "未发现模型目录";
                this.modelBtn.disabled = true;
            } else {
                const hit = current ? modelEntries.find((e) => e.provider === current.provider && e.model.toLowerCase() === (current.model || "").toLowerCase()) : null;
                // 按钮只显示模型名（provider 前缀太长）；完整 provider/model 放 title
                this.modelBtn.textContent = hit ? hit.modelName : (current ? (current.model || "") : "选择模型");
                this.modelBtn.disabled = false;
                this.modelBtn.setAttribute("title", "切换模型（可检索）" + (hit ? " · 当前：" + hit.label : ""));
            }
            if (this._modelPopover) this.renderModelPickerList(this._modelSearchEl ? this._modelSearchEl.value : "");
            // 思考强度下拉跟随当前模型（对齐 VSCode EffortPicker）
            this.renderEfforts(current, groups);
            // v0.7.3：工作区记忆只记**会话真实模型**（sessionChoice），且排除空白/子代理/非本工作区。
            // 旧实现记的是 catalog default（宿主全局）→ 别的项目的模型会被写进本项目。
            // 会话列表本身就按工作区过滤且已排除 subagent/blank（见 listSessions），
            // 所以「行存在」即代表本工作区真实会话。
            const wsId = this.workspace && this.workspace.workspaceId;
            if (wsId && sessionChoice && this.plugin.settings.modelMemory) {
                const sRow = this.sessions.find((x) => x.sessionId === this.sessionId);
                if (modelMemoryWorthy(sRow, !!sRow)) {
                    const mem = this.plugin.settings.modelMemory[wsId];
                    if (!mem || mem.provider !== sessionChoice.provider || mem.model !== sessionChoice.model) {
                        this.plugin.settings.modelMemory[wsId] = { provider: sessionChoice.provider, model: sessionChoice.model };
                        try { await this.plugin.saveSettings(); } catch (_e) {}
                    }
                }
            }
        } catch (_e) {
            if (this.modelBtn) { this.modelBtn.textContent = "模型加载失败"; this.modelBtn.disabled = true; }
            if (this.effortSelect) this.effortSelect.style.display = "none";
        }
    }

    /* ---------- 可检索模型选择器（弹层：检索框 + 分组列表） ---------- */
    toggleModelPicker() {
        if (this._modelPopover) this.closeModelPicker();
        else this.openModelPicker();
    }
    closeModelPicker() {
        if (this._modelOutside) {
            try {
                const d = (this._modelPopover && this._modelPopover.ownerDocument) || document;
                d.removeEventListener("mousedown", this._modelOutside, true);
            } catch (_e) { /* ignore */ }
            this._modelOutside = null;
        }
        if (this._modelPopover) {
            try { this._modelPopover.remove(); } catch (_e) { /* ignore */ }
            this._modelPopover = null;
        }
        this._modelListEl = null;
        this._modelSearchEl = null;
    }
    openModelPicker() {
        this.closeModelPicker();
        if (!this.modelBtn) return;
        const doc = this.modelBtn.ownerDocument || document;
        const pop = doc.createElement("div");
        pop.className = "dsh-model-popover";
        let rect = { left: 8, bottom: 80, top: 40 };
        try { rect = this.modelBtn.getBoundingClientRect(); } catch (_e) { /* ignore */ }
        const winW = (typeof window !== "undefined" && window.innerWidth) || 420;
        const winH = (typeof window !== "undefined" && window.innerHeight) || 700;
        pop.style.position = "fixed";
        pop.style.left = Math.max(8, Math.min(rect.left, winW - 328)) + "px";
        if (rect.bottom + 320 > winH) pop.style.bottom = Math.max(8, winH - rect.top + 4) + "px";
        else pop.style.top = (rect.bottom + 4) + "px";
        const search = doc.createElement("input");
        search.className = "dsh-model-search";
        search.type = "text";
        search.placeholder = "检索模型（名称 / provider）…";
        search.setAttribute("aria-label", "检索模型");
        const list = doc.createElement("div");
        list.className = "dsh-model-list";
        pop.appendChild(search);
        pop.appendChild(list);
        doc.body.appendChild(pop);
        this._modelPopover = pop;
        this._modelSearchEl = search;
        this._modelListEl = list;
        search.addEventListener("input", () => this.renderModelPickerList(search.value));
        search.addEventListener("keydown", (e) => {
            if (e.key === "Escape") { e.preventDefault(); this.closeModelPicker(); }
            else if (e.key === "Enter") {
                e.preventDefault();
                const first = list.querySelector(".dsh-model-item");
                if (first) first.click();
            }
        });
        this._modelOutside = (ev) => {
            if (pop.contains(ev.target)) return;
            if (this.modelBtn && (ev.target === this.modelBtn || (this.modelBtn.contains && this.modelBtn.contains(ev.target)))) return;
            this.closeModelPicker();
        };
        doc.addEventListener("mousedown", this._modelOutside, true);
        this.renderModelPickerList("");
        try { search.focus(); } catch (_e) { /* ignore */ }
    }
    renderModelPickerList(query) {
        const list = this._modelListEl;
        if (!list) return;
        const doc = list.ownerDocument || document;
        const entries = this._modelEntries || [];
        const matched = filterModelEntries(entries, query);
        while (list.firstChild) list.removeChild(list.firstChild);
        if (!matched.length) {
            const empty = doc.createElement("div");
            empty.className = "dsh-model-empty";
            empty.textContent = entries.length ? "没有匹配的模型" : "模型目录为空";
            list.appendChild(empty);
            return;
        }
        const cur = this._activeModelChoice || null;
        let lastGroup = null;
        for (const e of matched) {
            if (e.providerName !== lastGroup) {
                lastGroup = e.providerName;
                const head = doc.createElement("div");
                head.className = "dsh-model-group";
                head.textContent = e.providerName + "（" + entries.filter((x) => x.providerName === e.providerName).length + "）";
                list.appendChild(head);
            }
            const isCurrent = !!(cur && cur.provider === e.provider && (cur.model || "").toLowerCase() === e.model.toLowerCase());
            const item = doc.createElement("div");
            item.className = "dsh-model-item" + (isCurrent ? " is-current" : "");
            item.setAttribute("data-value", e.value);
            const nameEl = doc.createElement("span");
            nameEl.className = "dsh-model-item-name";
            nameEl.textContent = e.modelName;
            const provEl = doc.createElement("span");
            provEl.className = "dsh-model-item-prov";
            provEl.textContent = e.providerName + (isCurrent ? " · 当前" : "");
            item.appendChild(nameEl);
            item.appendChild(provEl);
            item.addEventListener("click", () => {
                this.closeModelPicker();
                this.switchModel(e.provider, e.model, e.effort || undefined);
            });
            list.appendChild(item);
        }
    }
    renderEfforts(current, groups) {
        if (!this.effortSelect) return;
        let efforts = [];
        if (current) {
            // 与 VSCode 同款：按 provider 先匹配（同一 model id 可能出现在多个 provider 下，
            // 别处的同名模型可能带 reasoning 而当前的没有，取错会让切换被服务端拒绝）
            const own = (groups || []).find((g) => g.id === current.provider || g.provider === current.provider);
            const hit = own && Array.isArray(own.models)
                ? own.models.find((x) => (x.id || "").toLowerCase() === (current.model || "").toLowerCase())
                : null;
            efforts = hit && hit.reasoning && Array.isArray(hit.reasoning.efforts) ? hit.reasoning.efforts : [];
        }
        this.effortSelect.empty();
        if (!current || efforts.length === 0) { this.effortSelect.style.display = "none"; return; }
        if (!current.reasoningEffort) {
            const ph = this.effortSelect.createEl("option", { value: "" });
            ph.textContent = "思考强度…";
        }
        for (const ef of efforts) {
            const o = this.effortSelect.createEl("option", { value: ef.id });
            o.textContent = ef.name || ef.id;
            if (current.reasoningEffort && ef.id === current.reasoningEffort) o.selected = true;
        }
        this.effortSelect.title = "思考强度";
        this.effortSelect.disabled = false;
        this.effortSelect.style.display = "";
    }
    async switchModel(provider, model, effort) {
        // v0.7.3（对齐 VSCode v0.18.3）：没有会话时静默 return 会让用户以为「切换没生效」
        if (!this.sessionId) { new Notice("请先选择或新建一个会话，再切换模型"); return; }
        try {
            const rpcResult = await this.api.selectModel(this.sessionId, provider, model, effort);
            // 宿主会归一化选择（如大小写/别名），显示与记忆都用**回执值**，避免显示与实际请求漂移
            const applied = modelEchoOf(rpcResult, { provider, model, ...(effort ? { reasoningEffort: effort } : {}) }) || { provider, model };
            this._setSessionModel(this.sessionId, applied);
            new Notice("已切换模型：" + applied.provider + "/" + applied.model);
            // v0.5.2 对齐：手动切模型 → 记入本工作区记忆（新会话只继承本项目的，不吃宿主全局最近值）
            const wsId = this.workspace && this.workspace.workspaceId;
            if (wsId && this.plugin.settings.modelMemory) {
                this.plugin.settings.modelMemory[wsId] = { provider: applied.provider, model: applied.model };
                try { await this.plugin.saveSettings(); } catch (_e) {}
            }
            // 重拉目录：不同模型的 reasoning.efforts 不同，思考强度下拉要跟随
            await this.loadModels();
        } catch (e) {
            new Notice("切换模型失败：" + (e && e.message ? e.message : String(e)));
            // 失败后回滚下拉（重拉）
            await this.loadModels();
        }
    }
    async loadPermissions() {
        if (!this.permSelect) return;
        const asked = this.sessionId;
        try {
            // presets / revision 来自 settings.describe（枚举与写入基线）；
            // **选中值只认本会话已确认的权限**（sessionPermChoice）——服务器里那份是
            // "未来会话的默认"，拿它冒充当前会话的值会显示错值（对齐 dsh-vscode 0.21.1）。
            const r = await this.api.getPermissionPreset();
            if (asked !== this.sessionId) return; // 期间切了会话：这次结果作废
            const presets = Array.isArray(r.presets) ? r.presets : [];
            this._permRevision = r.revision;
            const cur = this.sessionPermChoice(asked) || null;
            this.permSelect.empty();
            if (presets.length === 0) {
                // 没枚举到选项：只展示（已知值优先），不可切换
                const opt = this.permSelect.createEl("option", { value: cur || "" });
                opt.textContent = cur ? permissionDisplayLabel(cur, cur) : "未配置";
                this.permSelect.disabled = true;
            } else {
                if (!cur) {
                    // 本会话的值还没到（投影/快照都没给）：明确说"未知"，不拿默认冒充
                    const ph = this.permSelect.createEl("option", { value: "" });
                    ph.textContent = "（本会话预设未知）";
                    ph.selected = true;
                }
                for (const p of presets) {
                    const opt = this.permSelect.createEl("option", { value: p.id });
                    opt.textContent = permissionDisplayLabel(p.id, p.label || p.id);
                    if (p.id === cur) opt.selected = true;
                }
                // 已知值不在枚举里：补一个，避免下拉显示成第一个选项（那还是错值）
                if (cur && !presets.some((p) => p.id === cur)) {
                    const opt = this.permSelect.createEl("option", { value: cur });
                    opt.textContent = permissionDisplayLabel(cur, cur);
                    opt.selected = true;
                }
                this.permSelect.disabled = false;
            }
            this.updatePermTitle(cur);
        } catch (_e) {
            this.permSelect.empty();
            const opt = this.permSelect.createEl("option", { value: "" });
            opt.textContent = "加载失败";
            this.permSelect.disabled = true;
        }
    }

    /** 把下拉选中项对齐到某个预设 id（选项不存在则补一个）。投影到达时用。 */
    applyPermSelection(cur) {
        if (!this.permSelect || !cur) return;
        for (const opt of Array.from(this.permSelect.options)) {
            if (opt.value === cur) {
                opt.selected = true;
                this.permSelect.disabled = false;
                this.updatePermTitle(cur);
                return;
            }
        }
        const opt = this.permSelect.createEl("option", { value: cur });
        opt.textContent = permissionDisplayLabel(cur, cur);
        opt.selected = true;
        this.permSelect.disabled = false;
        this.updatePermTitle(cur);
    }
    updatePermTitle(cur) {
        if (!this.permSelect) return;
        const label = cur ? permissionDisplayLabel(cur, cur) : "";
        this.permSelect.setAttribute("title", "权限预设（当前会话，立即生效）" + (label ? " · 当前：" + label + (label !== cur ? "（" + cur + "）" : "") : ""));
    }
    async switchPermission() {
        const target = this.permSelect.value;
        if (!target || !this.sessionId) return;
        try {
            // DSH 0.3.0+：permissionPresets/set 直接切当前会话；旧版回退 /permission 命令
            const r = await this.api.setSessionPermission(this.sessionId, target);
            if (!r) { new Notice("当前主机没有可用的权限切换通道"); return; }
            if (r.result && r.result.kind === "error") {
                new Notice("权限切换被拒绝：" + (r.result.text || ""));
                return;
            }
            new Notice("已切换权限预设（当前会话）：" + permissionDisplayLabel(target, target));
            // 写完后 DSH 会推 projection 更新当前值；不主动 reload，避免抢投影
        } catch (e) {
            new Notice("切换权限失败：" + (e && e.message ? e.message : String(e)));
            // 失败回滚：重拉
            await this.loadPermissions();
        }
    }

    clearConversation() {
        this._stopPoll();
        this._turnDone = true; // 切会话即终止上一个 turn 的轮询
        // 修复：切换/新建会话必须把「运行中」状态连同实时活动条一并归零，
        // 否则旧会话正在跑的任务会让新会话误显示「正在执行」（运行态属会话内部，不能跨会话泄漏）
        this._running = false;
        this.clearLiveBar();
        if (this.messagesEl) this.messagesEl.empty();
        if (this.statusLine) this.statusLine.setText("");
        this.assistantEl = null;
        this.assistantContent = null;
        this.assistantMd = "";
        this.thinkingMd = "";
        this._lastRenderSig = "";
        this._liveRenderQueue = Promise.resolve();
        this.renderPending = false;
        if (this._renderTimer) { clearTimeout(this._renderTimer); this._renderTimer = null; }
        this._contentSetByWs = false;
        // 重置工具/子代理活动跟踪（Bug 4）
        this._activities = new Map();
        this._activityHolder = null;
        // 切换会话清空已发送用户文本去重集合，避免跨会话泄漏导致历史消息被误删
        this._userTextsSent = new Set();
        // 切换会话重置 WS catchup 标志，新会话的历史加载会重新设置
        this._wsCatchup = false;
        this._lastHistorySeq = null;
        this._loadingHistory = false;
        this._sessionTimeline = null;
        this._continuedQuestions = [];
        this._settling = false;
        this._settleToken = (this._settleToken || 0) + 1;
        // v0.7.24：切换会话重置滚动状态，否则上一会话上滑留下的 _autoScroll=false 会让新会话贴底失效
        this._autoScroll = true;
        this.updateScrollBottomBtn();
        this._oldestSeq = null;
        this._hasMore = false;
        // 取消待执行的对账定时器
        if (this._reconcileTimer) { clearTimeout(this._reconcileTimer); this._reconcileTimer = null; }
    }

    setStatus(state) {
        if (!this.statusDot) return;
        this.statusDot.className = "dsh-status-dot " + (state === "online" ? "online" : state === "connecting" ? "connecting" : "offline");
        const label = state === "online" ? "已连接 DSH" : state === "connecting" ? "正在连接 DSH…" : "未连接 DSH";
        this.statusDot.setAttribute("title", label);
        this.statusDot.setAttribute("aria-label", label);
    }

    /* ---------- Phase 6：附件 + @ 文件补全 + 图片粘贴 ---------- */
    // 发送按钮可用态：有文本或附件才启用
    updateSendState() {
        if (!this.sendBtn) return;
        // v0.4.0 运行中=红色停止键（对齐 VSCode send-fab 红方块形态）
        if (this._running) {
            this._setSendIcon("square", "■");
            this.sendBtn.setAttribute("title", "停止 (Esc)");
            this.sendBtn.setAttribute("aria-label", "停止");
            this.sendBtn.disabled = false;
            this.sendBtn.classList.add("is-stop");
            this.sendBtn.classList.remove("is-disabled");
            return;
        }
        this._setSendIcon("arrow-up", "↑");
        this.sendBtn.setAttribute("title", "发送 (Enter)");
        this.sendBtn.setAttribute("aria-label", "发送");
        this.sendBtn.classList.remove("is-stop");
        const hasText = this.inputEl && this.inputEl.value.trim().length > 0;
        const hasAtt = this._attachments && this._attachments.length > 0;
        const enabled = !!(hasText || hasAtt);
        this.sendBtn.disabled = !enabled;
        this.sendBtn.classList.toggle("is-disabled", !enabled);
    }
    /** 发送/停止键图标（Lucide）；无图标容器或测试桩缺 setIcon 时退回字形。 */
    _setSendIcon(name, glyph) {
        if (!this.sendBtn) return;
        if (!this._sendIcon) { this.sendBtn.textContent = glyph; return; }
        this._sendIcon.textContent = "";
        try { setIcon(this._sendIcon, name); }
        catch (_e) { this._sendIcon.textContent = glyph; }
    }

    // v0.4.0 运行计时（对齐 VSCode Elapsed）：turn/start 起表、turn/end 停表，显示在 composer-meta
    startElapsed() {
        this._elapsedSec = 0;
        this.stopElapsed();
        this.updateComposerMeta();
        this._elapsedTimer = setInterval(() => {
            this._elapsedSec = (this._elapsedSec || 0) + 1;
            this.updateComposerMeta();
        }, 1000);
    }
    stopElapsed() {
        if (this._elapsedTimer) { clearInterval(this._elapsedTimer); this._elapsedTimer = null; }
    }
    _elapsedText() {
        if (!this._running || !this._elapsedSec) return "";
        const s = this._elapsedSec;
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}`;
    }

    renderAttachments() {
        const box = this.attachmentsEl;
        if (!box) return;
        box.empty();
        const atts = this._attachments || [];
        if (!atts.length) { box.style.display = "none"; this.updateSendState(); return; }
        box.style.display = "flex";
        for (let i = 0; i < atts.length; i++) {
            const a = atts[i];
            const chip = box.createDiv("dsh-atchip");
            const label = chip.createSpan("dsh-atchip-label");
            label.textContent = a.kind === "file"
                ? ("📄 " + a.file.name)
                : a.kind === "image"
                    ? ("🖼️ " + (a.part.name || "图片"))
                    : ("📝 " + (a.path ? a.path + " 选区" : "选区"));
            const x = chip.createSpan("dsh-atchip-x");
            x.textContent = "×";
            x.addEventListener("click", () => {
                this._attachments.splice(i, 1);
                this.renderAttachments();
            });
        }
        this.updateSendState();
    }

    addAttachmentFile(file) {
        if (!this._attachments) this._attachments = [];
        if (this._attachments.some((a) => a.kind === "file" && a.file.path === file.path)) return; // 去重
        this._attachments.push({ kind: "file", file });
        this.renderAttachments();
    }

    addAttachmentImage(part) {
        if (!this._attachments) this._attachments = [];
        this._attachments.push({ kind: "image", part });
        this.renderAttachments();
    }

    // Phase D：把 Obsidian 活动编辑器选区作为「真实内容块」加入输入框
    // （区别于 @ 假引用：选区文本会被实际嵌入 prompt；无选区时退回整文件 file part）
    addAttachmentSelection(text, path) {
        if (!this._attachments) this._attachments = [];
        const t = (text || "").trim();
        if (!t) return;
        if (this._attachments.some((a) => a.kind === "selection" && a.text === t)) return; // 去重
        this._attachments.push({ kind: "selection", text: t, path: path || null });
        this.renderAttachments();
    }

    /** 把选中文字以 DSH 引用格式（> 行）插入输入框光标处；source 可选来源标注。返回是否插入。 */
    insertQuoteToInput(text, source) {
        const quote = formatQuoteText(text, source);
        if (!quote) return false;
        return this._insertInputBlock(quote, "已引用到 DSH 输入框");
    }
    /** 笔记文件引用：只插入位置信息行（不粘贴原文），由 DSH 自行读取文件处理。 */
    insertReferenceToInput(refLine) {
        if (!refLine) return false;
        return this._insertInputBlock(refLine, "已引用笔记位置（不含原文）");
    }
    _insertInputBlock(block, noticeText) {
        if (!this.inputEl) { new Notice("DSH 输入框未就绪"); return false; }
        const el = this.inputEl;
        const start = typeof el.selectionStart === "number" ? el.selectionStart : el.value.length;
        const end = typeof el.selectionEnd === "number" ? el.selectionEnd : start;
        const before = el.value.slice(0, start);
        const after = el.value.slice(end);
        const lead = before && !/\s$/.test(before) ? "\n" : "";
        // 空输入框/末尾插入时留一个空行，保证引用块与随后输入的文字在 Markdown 中分开
        const tail = after ? (/^\s/.test(after) ? "" : " ") : "\n\n";
        el.value = before + lead + block + tail + after;
        const pos = (before + lead + block + tail).length;
        try { el.setSelectionRange(pos, pos); } catch (_e) { /* ignore */ }
        try { el.dispatchEvent(new Event("input", { bubbles: true })); } catch (_e) { /* ignore */ }
        try { el.focus(); } catch (_e) { /* ignore */ }
        new Notice(noticeText || "已引用到 DSH 输入框");
        return true;
    }

    // Phase D：Alt+K 等价操作——抓取活动编辑器选区或整文件，作为内容块加入输入框
    // 用户可继续输入，随下一条消息一起发送（与 @/图片 同模型）
    attachActiveContext() {
        const ws = this.app && this.app.workspace;
        if (!ws) return;
        const file = ws.getActiveFile();
        const editor = ws.activeEditor;
        const sel = (editor && editor.getSelection && editor.getSelection && editor.getSelection()) || "";
        if (sel.trim()) {
            this.addAttachmentSelection(sel, file ? file.path : null);
            new Notice("已加入选区作为内容块");
        } else if (file) {
            this.addAttachmentFile(file);
            new Notice("已加入文件：" + file.path);
        } else {
            new Notice("没有打开的笔记或选区");
            return;
        }
        if (this.inputEl) this.inputEl.focus();
    }

    _abToBase64(buf) {
        const bytes = new Uint8Array(buf);
        if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
        let bin = "";
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        return btoa(bin);
    }
    async buildPromptParts(text, attachments) {
        const parts = [{ type: "text", text: text || "" }];
        const vaultRoot = (this.plugin && this.plugin.getVaultPath && this.plugin.getVaultPath()) || "";
        for (const a of (attachments || [])) {
            if (a.kind === "file") {
                const f = a.file;
                const abs = vaultRoot ? (vaultRoot.replace(/\/$/, "") + "/" + f.path) : f.path;
                if (this.api && this.api.flavor === "v012") {
                    // DSH 0.3.0：session/prompt 的文件块只认 {type:"file", receiptId}，必须先 upload 拿 receiptId
                    let buf;
                    try { buf = await this.app.vault.adapter.readBinary(f.path); }
                    catch (e) { throw new Error("读取附件失败：" + f.path + " " + (e && e.message ? e.message : e)); }
                    const receiptId = await this.api.uploadFile(this.sessionId, this._abToBase64(buf), f.name || ("attachment-" + Date.now()));
                    if (!receiptId) throw new Error("附件上传未返回 receiptId：" + (f.name || f.path));
                    parts.push({ type: "file", receiptId });
                } else {
                    parts.push({ type: "file", path: abs, rel: f.path });
                }
            } else if (a.kind === "image") {
                parts.push(a.part);
            } else if (a.kind === "selection") {
                // 选区文本作为真实内容块嵌入（带来源标注，便于 DSH 区分上下文与指令）
                const label = a.path ? `引用 ${a.path} 选区` : "引用选区";
                parts.push({ type: "text", text: `\n\n--- ${label} ---\n${a.text}\n--- 选区结束 ---\n` });
            }
        }
        return parts;
    }

    /** 附件 → 用户气泡下的 chip 标签（对齐 VSCode msg-files attach-chip）。 */
    _attachmentChips(attachments) {
        return (attachments || []).map((a) =>
            a.kind === "file" ? ("📄 " + a.file.name)
                : a.kind === "image" ? ("🖼️ " + ((a.part && a.part.name) || "图片"))
                    : ("📝 " + (a.path ? a.path + " 选区" : "选区")));
    }

    /* @ 文件补全 */
    ensureVaultMdFiles() {
        if (!this._vaultMdFiles && this.app && this.app.vault) {
            try { this._vaultMdFiles = this.app.vault.getMarkdownFiles().slice(); }
            catch (_e) { this._vaultMdFiles = []; }
        }
        return this._vaultMdFiles || [];
    }

    updateAtTrigger() {
        const ta = this.inputEl;
        if (!ta) return;
        const pos = ta.selectionStart;
        const before = ta.value.slice(0, pos);
        const m = before.match(/(?:^|\s)@([^\s@]*)$/);
        if (!m) { if (this._atPopup && this._atPopup.isVisible) this.hideAtPopup(); return; }
        this.showAtPopup(m[1]);
    }

    /** 弹窗按键接管（window capture）：Tab/方向键/Enter 在其他全局插件之前处理。 */
    ensurePopupKeys(handler) {
        if (handler._attached) return;
        const wrapped = (e) => {
            if (e.target !== this.inputEl) return;
            if (e.isComposing || e.keyCode === 229) return; // 输入法组合中不抢 Enter/Tab
            if (handler(e)) e.stopImmediatePropagation();
        };
        handler._attached = true;
        window.addEventListener("keydown", wrapped, true);
        handler._detach = () => {
            window.removeEventListener("keydown", wrapped, true);
            handler._attached = false;
        };
    }
    removePopupKeys(handler) {
        if (handler && handler._detach) { handler._detach(); handler._detach = null; }
    }

    showAtPopup(query) {
        const files = this.ensureVaultMdFiles();
        const q = (query || "").toLowerCase();
        const matched = files
            .filter((f) => !q || f.path.toLowerCase().includes(q))
            .sort((a, b) => a.path.length - b.path.length)
            .slice(0, 50);
        let popup = this._atPopup;
        if (!popup) {
            const el = this.inputEl.parentElement.createDiv("dsh-at-popup");
            el.style.display = "none";
            popup = this._atPopup = { el, items: [], index: 0, isVisible: false };
        }
        if (!matched.length) {
            popup.el.empty();
            const empty = popup.el.createDiv("dsh-at-empty");
            empty.textContent = "无匹配文件";
            popup.items = [];
            popup.index = 0;
            popup.el.style.display = "block";
            popup.isVisible = true;
            return;
        }
        popup.el.empty();
        popup.items = matched;
        popup.index = 0;
        for (let i = 0; i < matched.length; i++) {
            const f = matched[i];
            const item = popup.el.createDiv("dsh-at-item");
            item.textContent = f.path;
            item.addEventListener("mousedown", (ev) => { ev.preventDefault(); this.selectAtFile(f); });
            if (i === 0) item.addClass("is-active");
        }
        popup.el.style.display = "block";
        popup.isVisible = true;
        this._atPopupKeys = this._atPopupKeys || ((e) => this.handleAtKeydown(e));
        this.ensurePopupKeys(this._atPopupKeys);
    }

    hideAtPopup() {
        if (this._atPopup) { this._atPopup.el.style.display = "none"; this._atPopup.isVisible = false; }
        this.removePopupKeys(this._atPopupKeys);
    }

    highlightAtItem() {
        if (!this._atPopup) return;
        const items = this._atPopup.el.querySelectorAll(".dsh-at-item");
        items.forEach((el, i) => el.toggleClass("is-active", i === this._atPopup.index));
    }

    handleAtKeydown(e) {
        const p = this._atPopup;
        if (!p || !p.isVisible) return false;
        if (e.key === "ArrowDown") {
            e.preventDefault();
            p.index = Math.min(p.index + 1, p.items.length - 1);
            this.highlightAtItem();
            return true;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            p.index = Math.max(p.index - 1, 0);
            this.highlightAtItem();
            return true;
        }
        if (e.key === "Tab") {
            e.preventDefault();
            if (p.items.length) this.selectAtFile(p.items[p.index]);
            return true;
        }
        if (e.key === "Enter") {
            // 仅 Tab 选中；Enter 在弹窗可见时吞掉，避免误触发发送对话
            e.preventDefault();
            return true;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            this.hideAtPopup();
            return true;
        }
        return false;
    }

    selectAtFile(file) {
        const ta = this.inputEl;
        const pos = ta.selectionStart;
        const val = ta.value;
        const before = val.slice(0, pos);
        const atIdx = before.lastIndexOf("@");
        if (atIdx >= 0) {
            const after = val.slice(pos);
            ta.value = val.slice(0, atIdx) + after;
            ta.selectionStart = ta.selectionEnd = atIdx;
        }
        this.addAttachmentFile(file);
        this.hideAtPopup();
        ta.focus();
    }

    /* ---------- / 技能菜单（Phase B）---------- */
    // 触发检测：光标前为「行首或空白后跟 /，且 / 到光标间无空格」时弹出
    updateSlashTrigger() {
        const ta = this.inputEl;
        if (!ta) return;
        const pos = ta.selectionStart;
        const before = ta.value.slice(0, pos);
        const m = /(?:^|\s)\/([^\s/]*)$/.exec(before);
        if (!m) { this.hideSlashPopup(); return; }
        const query = m[1];
        this._slashAnchor = pos - query.length - 1; // '/' 字符位置
        this._slashQuery = query;
        this.showSlashPopup(query);
    }

    async showSlashPopup(query) {
        let popup = this._slashPopup;
        if (!popup) {
            // 复用 inputbar 作为容器（与 @ 弹窗同级锚定）
            const el = this.inputBar && this.inputBar.createDiv("dsh-slash-popup");
            if (!el) return;
            el.style.display = "none";
            popup = this._slashPopup = { el, items: [], index: 0, isVisible: false };
        }
        // 先立即显示「加载中…」占位：即便 listSlash 慢或 DSH RPC 挂起，也要先弹出来，
        // 否则 await 期间弹窗一直是 display:none，表现为“输入 / 不弹出”。
        popup.el.empty();
        const loading = popup.el.createDiv("dsh-slash-empty");
        loading.textContent = "加载中…";
        popup.el.style.display = "block";
        this._slashPopupKeys = this._slashPopupKeys || ((e) => this.handleSlashKeydown(e));
        this.ensurePopupKeys(this._slashPopupKeys);
        popup.isVisible = true;
        // 列表按需懒加载（每个会话缓存一次）
        if (this._slashCache == null) {
            try { this._slashCache = await this.api.listSlash(this.sessionId); }
            catch (e) { this._slashCache = []; this._slashErr = (e && e.message) ? e.message : String(e); }
        }
        const all = this._slashCache || [];
        const ql = (query || "").toLowerCase();
        const matched = ql
            ? all.filter((s) => s.name.toLowerCase().includes(ql) || (s.description || "").toLowerCase().includes(ql))
            : all;
        popup.items = matched;
        popup.index = 0;
        popup.el.empty();
        if (matched.length === 0) {
            const empty = popup.el.createDiv("dsh-slash-empty");
            empty.textContent = all.length
                ? "无匹配技能/命令"
                : ("暂无可用技能（" + (this._slashErr || "DSH 未返回") + "）");
        } else {
            for (let i = 0; i < matched.length; i++) {
                const s = matched[i];
                const item = popup.el.createDiv("dsh-slash-item");
                const nameEl = item.createSpan("dsh-slash-name");
                nameEl.textContent = "/" + s.name;
                const tag = item.createSpan("dsh-slash-tag");
                tag.textContent = s.kind === "skill" ? "技能" : "命令";
                const desc = item.createSpan("dsh-slash-desc");
                desc.textContent = s.description || "";
                item.addEventListener("mousedown", (ev) => { ev.preventDefault(); this.selectSlashItem(s); });
                if (i === 0) item.addClass("is-active");
            }
        }
        popup.el.style.display = "block";
        popup.isVisible = true;
    }

    hideSlashPopup() {
        this.removePopupKeys(this._slashPopupKeys);
        if (this._slashPopup) { this._slashPopup.el.style.display = "none"; this._slashPopup.isVisible = false; }
    }

    highlightSlashItem() {
        if (!this._slashPopup) return;
        const items = this._slashPopup.el.querySelectorAll(".dsh-slash-item");
        items.forEach((el, i) => el.toggleClass("is-active", i === this._slashPopup.index));
    }

    handleSlashKeydown(e) {
        const p = this._slashPopup;
        if (!p || !p.isVisible) return false;
        if (e.key === "ArrowDown") {
            e.preventDefault();
            p.index = Math.min(p.index + 1, p.items.length - 1);
            this.highlightSlashItem();
            return true;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            p.index = Math.max(p.index - 1, 0);
            this.highlightSlashItem();
            return true;
        }
        if (e.key === "Tab") {
            e.preventDefault();
            if (p.items.length) this.selectSlashItem(p.items[p.index]);
            return true;
        }
        if (e.key === "Enter") {
            // 仅 Tab 选中；Enter 在弹窗可见时吞掉，避免误触发发送对话
            e.preventDefault();
            return true;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            this.hideSlashPopup();
            return true;
        }
        return false;
    }

    selectSlashItem(item) {
        const ta = this.inputEl;
        const pos = ta.selectionStart;
        const val = ta.value;
        const anchor = (this._slashAnchor != null) ? this._slashAnchor : pos;
        const before = val.slice(0, anchor);
        const after = val.slice(pos);
        // 插入 /name + 空格，焦点留在空格后
        ta.value = before + "/" + item.name + " " + after;
        const np = before.length + item.name.length + 2;
        ta.selectionStart = ta.selectionEnd = np;
        this.hideSlashPopup();
        ta.focus();
    }

    /* 图片粘贴 → base64 → image content part */
    handlePaste(e) {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items || !items.length) return;
        for (const it of items) {
            if (it.type && it.type.indexOf("image/") === 0) {
                e.preventDefault();
                const blob = it.getAsFile();
                if (!blob) return;
                const reader = new FileReader();
                reader.onload = () => {
                    const dataUrl = reader.result;
                    const comma = dataUrl.indexOf(",");
                    const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
                    const bytes = Math.ceil((base64.length * 3) / 4);
                    const MAX = 8 * 1024 * 1024; // 8MB 本地预检
                    if (bytes > MAX) { new Notice("图片过大（>" + Math.round(MAX / 1048576) + "MB），已跳过"); return; }
                    const ext = (blob.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
                    this.addAttachmentImage({ type: "image", mediaType: blob.type, data: base64, name: "pasted-" + Date.now() + "." + ext });
                };
                reader.readAsDataURL(blob);
                return;
            }
        }
    }

    /* ---------- 发送 ---------- */
    async send() {
        const text = (this.inputEl && this.inputEl.value || "").trim();
        const hasAtt = (this._attachments && this._attachments.length > 0);
        if (!text && !hasAtt) return;
        if (!this.sessionId) {
            new Notice("请先选择或新建一个会话");
            return;
        }
        // 关闭 @ 弹窗，快照并清空附件
        this.hideAtPopup();
        const attachments = (this._attachments || []).slice();
        this._attachments = [];
        this.renderAttachments();

        this.lastUserText = text;
        this.inputEl.value = "";
        // 首条消息发出后会话不再 blank：隐藏头部 preset 选择器（DSH 锁定组装）
        try { const cs = (this.sessions || []).find((x) => x.sessionId === this.sessionId); if (cs) cs.blank = false; this.renderPresetPicker(); } catch (_e) {}
        // 快照：发送前是否已有正在生成的 turn（steer 模式判断必须用发送前状态，
        // 否则下面 this._running=true 会让 curMode 永远是 steer）
        const wasRunning = !!this._running;
        // 无论上一轮是否还在跑，只要有残留 assistantEl 就先收尾。
        // 原因：①上一轮已结束但 turn/end 事件迟到/丢失 → 不收尾会让 beginAssistantBubble 幂等返回，新内容写进旧气泡；
        //       ②steer 模式（用户在 AI 生成中插话）→ 收尾把已生成部分固化为独立气泡，用户消息在其后，新气泡续写，
        //         这是标准聊天 UI 行为（Claude/ChatGPT 均如此）；
        //       ③竞态（turn/end 在途 + 用户同时发送）→ 收尾确保用户消息永远在上一条 AI 回复之后，
        //         不会被 addUserBubble 的"插到活跃气泡前"逻辑插到旧气泡前面。
        if (this.assistantEl) {
            this.finalizeAssistant();
        }
        const chipLabels = this._attachmentChips(attachments);
        const imageParts = attachments.filter((a) => a.kind === "image").map((a) => a.part).filter(Boolean);
        await this.addUserBubble(text || "（空消息）", false, imageParts.length ? imageParts : null, chipLabels.length ? chipLabels : null);
        // 登记已本地发送的用户文本，防止 DSH 经 WS 回推同一 user/message 时重复渲染（Bug 3）
        if (!this._userTextsSent) this._userTextsSent = new Set();
        this._userTextsSent.add(((stripSystemContext(text) || "").replace(/\s+/g, " ").trim()));
        // 重置 turn 生命周期标志，启动「轮询 history 兜底渲染」
        // —— 新建会话的 WS 事件不会被 mux 推送（无 session/subscribed），只能靠 REST history 拿回复
        // 取消待执行的对账：用户发新消息意味着新 turn 开始，此时对账会清空刚发的用户消息
        if (this._reconcileTimer) { clearTimeout(this._reconcileTimer); this._reconcileTimer = null; }
        // 用户主动发消息 → 强制开启自动滚动（上滑暂停状态重置）
        this._autoScroll = true;
        this._turnDone = false;
        this._contentSetByWs = false;
        this._gotAssistantChunks = false;
        this._streamedText = new Set();
        this._streamedThinking = new Set();
        this._pollStart = Date.now();
        // 用户主动发消息 → 退出 WS catchup，后续 assistant 事件正常处理
        this._wsCatchup = false;
        this.beginAssistantBubble();
        this._running = true;
        this.setLiveBar("思考中…");
        this.startTurnPoll();
        try {
            // 若加载会话时正在后台纠正默认模型大小写，先等它完成，避免 prompt 抢跑仍用错误模型
            if (this._modelFixPromise) {
                try { await this._modelFixPromise; } catch (_e) { /* 忽略，继续用原模型发送 */ }
                this._modelFixPromise = null;
            }
            // 当前 mode：默认取 settings；若正在生成中又发消息，则走 steer（运行中追加/引导，Phase F）
            const curMode = wasRunning
                ? "steer"
                : ((this.plugin && this.plugin.settings && this.plugin.settings.mode) || "queue");
            const parts = await this.buildPromptParts(text, attachments);
            const resp = await this.api.prompt(this.sessionId, parts, curMode);
            this.diagLastPrompt = "prompt:ok " + JSON.stringify(resp || {}).slice(0, 120);
            this.updateDiag();
        } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            this.diagLastPrompt = "prompt:err " + msg.slice(0, 200);
            this.updateDiag();
            this.appendAssistant("*\n\n> ⚠️ 发送失败：" + msg + "\n");
            this.finalizeAssistant();
        }
    }

    async addUserBubble(text, atTop = false, images = null, files = null) {
        const bubble = this.messagesEl.createDiv("dsh-msg dsh-msg-user");
        // 修复 Bug 3：强制可见，避免被父级 flex 容器异常折叠
        bubble.style.display = "flex";
        const content = bubble.createDiv("dsh-msg-content");
        content.style.minHeight = "1.5em";
        const stamp = "u-" + (++this._userSeq || (this._userSeq = 1));
        bubble.dataset.stamp = stamp;
        const outlineTitle = outlineTitleOf(text);
        if (outlineTitle) bubble.dataset.outline = "用户 · " + outlineTitle;
        // 向上翻页时插到顶部，保持阅读位置
        if (atTop) {
            this.messagesEl.insertBefore(bubble, this.messagesEl.firstChild);
        } else if (this.assistantEl && this.assistantEl.parentNode === this.messagesEl) {
            // steer 模式 / 上一轮未收尾：用户消息必须插到活跃助手气泡前面，
            // 否则 createDiv 追加到末尾会让用户消息出现在 AI 回复下方（错位根因）。
            this.messagesEl.insertBefore(bubble, this.assistantEl);
        }
        const idx = Array.from(this.messagesEl.children).indexOf(bubble);
        console.log(`[DSH MSG] addUserBubble stamp=${stamp} atTop=${atTop} idx=${idx}/${this.messagesEl.children.length} preview=${JSON.stringify(text.slice(0,60))}`);
        try {
            await MarkdownRenderer.render(this.app, rewriteWikilinksInMarkdown(text), content, "", this);
        } catch (_e) {
            // 兜底：渲染失败时显示纯文本，保证不消失
            const pre = content.createEl("pre", { cls: "dsh-msg-fallback" });
            pre.textContent = text;
        }
        // 用户消息同样走兜底 wikilink 渲染（点开笔记双向可用）
        this.postProcessDshUi(content, true);
        // 附件引用 chip（对齐 VSCode ItemView 的 msg-files / attach-chip：文件标签不塞进正文）
        if (Array.isArray(files) && files.length) {
            const chips = bubble.createDiv("dsh-msg-files");
            for (const f of files) {
                const chip = chips.createSpan("dsh-attach-chip");
                chip.textContent = "📎 " + f;
                chip.setAttribute("title", f);
            }
        }
        // v0.4.0 消息内图片（对齐 VSCode MsgImage）：attachmentId → session.attachment 拉字节渲染
        if (Array.isArray(images) && images.length) this._renderUserImages(bubble, images);
        // 渲染完成后再滚到底（仅首屏/实时发送，翻页由 loadHistory 自行控制位置）
        if (!atTop) {
            // 修复"发送后看不到自己消息"：MarkdownRenderer 异步渲染后布局高度未定，
            // 同步 scrollToBottom 会读到一个偏小的 scrollHeight，把新气泡压到可视区下方。
            // 改等一帧布局落地，再用 scrollIntoView 精确把气泡本身顶进视口（兼容嵌套滚动容器）。
            requestAnimationFrame(() => {
                try { bubble.scrollIntoView({ block: "end", inline: "nearest" }); } catch (_) {}
                try { this.scrollToBottom(); } catch (_) {}
            });
        }
    }

    beginAssistantBubble() {
        // 幂等：send() 和 DSH turn/start 都会调用，重复建泡会留一个空 DSH 泡。先到的赢，后到的复用。
        if (this.assistantEl) {
            console.log(`[DSH MSG] beginAssistantBubble SKIP(idempotent) childCount=${this.messagesEl ? this.messagesEl.children.length : '?'}`);
            return;
        }
        this.assistantEl = this.messagesEl.createDiv("dsh-msg dsh-msg-assistant");
        console.log(`[DSH MSG] beginAssistantBubble CREATE childCount=${this.messagesEl ? this.messagesEl.children.length : '?'}`);
        // 对齐 VSCode TurnView：不再显示 role 行（气泡本身已表明身份），每条省一行
        this.assistantContent = this.assistantEl.createDiv("dsh-msg-content");
        // hover 操作条：对齐 VSCode TurnActions，只保留「复制」；重试/分叉不再挂每条消息
        const bubble = this.assistantEl;
        const actions = bubble.createDiv("dsh-msg-actions");
        const copyBtn = actions.createEl("button", { cls: "dsh-mini-btn", attr: { title: "复制回答" } });
        copyBtn.textContent = "📋";
        copyBtn.addEventListener("click", () => {
            const txt = (bubble && bubble._md) || this.assistantMd || "";
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(() => {
                    copyBtn.textContent = "已复制";
                    setTimeout(() => { copyBtn.textContent = "📋"; }, 1200);
                }).catch(() => {});
            }
        });
        this.assistantMd = "";
        this.thinkingMd = "";
        this._lastRenderSig = "";
        this._liveRenderQueue = Promise.resolve();
    }

    appendAssistant(text, isThinking) {
        if (!this.assistantEl) this.beginAssistantBubble();
        if (isThinking) this.thinkingMd += text;
        else this.assistantMd += text;
        this.scheduleRender();
    }

    // 修复 Bug 4：把工具调用 / 子代理 / 步骤等"非文本但用户该看到"的事件
    // 渲染成可滚动看的活动行（不挤进 assistantMd，避免触发 system-context 剥离）。
    // 同 id / 同 type+name 的事件折叠为一行：start 显示进行中；end 追加"完成"标记。
    // block-start/block-end 是 DSH 内部包裹噪音（参考 fold.ts），直接丢弃。
    // 超过 MAX_ACTIVITIES 张后不再创建新行，把多余计数累加到"已折叠"摘要行。
    appendActivity(chunk) {
        if (!this.assistantEl) this.beginAssistantBubble();
        const t = String(chunk.type || "");
        // vscode fold.ts：block-* 直接 ignore；这里保持一致，避免流式每段都多一张卡片
        if (t === "block-start" || t === "block-end") return;
        const data = (chunk && chunk.data) || {};
        // v2（fold.ts 对齐）：tool/result 的 callId 可嵌套在 message.source.callId
        // 或 message.content[0].toolCallId —— 只读顶层会让活动卡永远转圈。
        const nestedCallId = (data.message && data.message.source && data.message.source.callId)
            || (data.message && data.message.content && data.message.content[0] && data.message.content[0].toolCallId);
        // 关键修复：fallback id 去掉 Math.random —— 否则每个流式 tool-call-delta 都会被当成新工具
        // 改为 type+name 合并（同一 type+name 的所有 delta 折成一行）
        const id = String(
            data.toolCallId || data.callId || nestedCallId || data.id
            || data.agentId || data.subagentId || data.sessionId
            || (t + ":" + (data.name || data.toolName || ""))
        );
        if (!this._activities) this._activities = new Map();
        // 活动行挂在 assistantContent 之外的兄弟节点，下次 renderAssistantNow 清空 assistantContent 时不会误删
        if (!this._activityHolder) {
            this._activityHolder = this.assistantEl.createDiv("dsh-activities");
        }
        // 数量上限：超过 5 张就累计到摘要行，不让一屏被工具调用刷满
        const MAX_ACTIVITIES = 5;
        let row = this._activities.get(id);
        if (!row && this._activities.size >= MAX_ACTIVITIES) {
            // 累加到第一张"已折叠"摘要行
            let summary = this._activities.get("__overflow__");
            if (!summary) {
                summary = {};
                summary.root = this._activityHolder.createDiv("dsh-activity is-active dsh-activity-overflow");
                summary.icon = summary.root.createSpan("dsh-activity-icon"); dshSetIcon(summary.icon, "package", "📦");
                summary.text = summary.root.createSpan("dsh-activity-text");
                summary.text.textContent = "更多活动";
                summary.detail = summary.root.createSpan("dsh-activity-detail");
                this._activities.set("__overflow__", summary);
            }
            summary._extraCount = (summary._extraCount || 0) + 1;
            const finished = t.endsWith("-end");
            summary.detail.textContent = " — 已折叠 " + summary._extraCount + " 个活动" + (finished ? "（含已完成）" : "（进行中）");
            this.scrollToBottom();
            return;
        }
        // v2 修复：tool-result / tool-call-result 也是完结信号（原只认 *-end →
        // 工具结果到达后活动卡永远转圈，即 VSCode 0.11 同款 bug）。
        const finished = t.endsWith("-end") || t === "tool-result" || t === "tool-call-result";
        const label = (() => {
            if (t.startsWith("tool-")) {
                // 子代理伪装成 tool/call：换脸成 👥 子代理（Bug 4 核心修复）
                const sa = subagentMeta(data.name || data.toolName, data.args || data.input || data);
                if (sa) return sa;
                return "🔧 调用工具：" + (data.name || data.toolName || "工具");
            }
            if (t === "agent-start" || t === "agent-end") return "👥 Agent：" + (data.name || data.agentId || "");
            if (t === "subagent-start" || t === "subagent-end") {
                const task = data.task || data.description || "";
                return "👥 子代理：" + (data.name || data.agentId || data.subagentId || "工作") + (task ? "（" + task.slice(0, 30) + "）" : "");
            }
            if (t === "step-start" || t === "step-end") return "步骤：" + (data.title || data.name || data.step || "");
            return "· " + t;
        })();
        if (!row) {
            row = {};
            row.root = this._activityHolder.createDiv("dsh-activity is-active");
            // 头部行（可点击展开）
            row.head = row.root.createDiv("dsh-activity-head");
            // 对齐 VSCode ActivityCard：状态圈 + 工具分类图标 + 名称（+ 子代理/编辑徽标）
            row.status = row.head.createSpan("dsh-tool-status dsh-tool-status-running");
            row.status.createSpan("dsh-tool-spin");
            row.glyph = row.head.createSpan("dsh-activity-glyph");
            const isStep = t === "step-start" || t === "step-end";
            dshSetIcon(row.glyph, isStep ? "circle-dot" : this._toolIcon(data.name || data.toolName), isStep ? "•" : this._toolGlyph(data.name || data.toolName));
            row.text = row.head.createSpan("dsh-activity-text"); row.text.textContent = label;
            if (t === "agent-start" || t === "subagent-start" || t === "agent-end" || t === "subagent-end") {
                row.head.createSpan("dsh-activity-badge").textContent = "子代理";
            } else if (this._isEditTool(data.name || data.toolName)) {
                row.head.createSpan("dsh-activity-badge dsh-activity-badge-edit").textContent = "编辑";
            }
            row.detail = row.head.createSpan("dsh-activity-detail");
            row.chev = row.head.createSpan("dsh-activity-chev");
            row.chev.textContent = "▸";
            // 展开体（args / result），默认隐藏
            row.body = row.root.createDiv("dsh-activity-body");
            row.body.style.display = "none";
            row._args = null;
            row._result = null;
            row._open = false;
            // 点击头部切换展开
            row.head.addEventListener("click", () => {
                row._open = !row._open;
                row.body.style.display = row._open ? "" : "none";
                row.chev.textContent = row._open ? "▾" : "▸";
                if (row._open) this._renderActivityBody(row);
            });
            this._activities.set(id, row);
        }
        if (finished && !row.finished) {
            if (row.status) {
                row.status.className = "dsh-tool-status dsh-tool-status-done";
                row.status.textContent = "✓";
            } else if (row.icon) {
                row.icon.textContent = "✅";
            }
            row.root.removeClass("is-active"); row.root.addClass("is-done");
            row.finished = true;
            try {
                // v2（fold.ts 对齐）：结果文本可嵌套在 message.content[0].content[0].text
                const nestedText = (data.message && data.message.content && data.message.content[0]
                    && ((data.message.content[0].content && data.message.content[0].content[0] && data.message.content[0].content[0].text)
                        || data.message.content[0].text));
                const resultSrc = nestedText != null ? nestedText
                    : (data.result != null ? data.result
                        : (data.content && data.content[0] && data.content[0].text));
                if (resultSrc != null) {
                    row._result = typeof resultSrc === "string" ? resultSrc : JSON.stringify(resultSrc, null, 2);
                    const preview = row._result.slice(0, 200);
                    if (preview) row.detail.textContent = " — " + preview.replace(/\s+/g, " ");
                } else if (data.error) {
                    row._result = "出错：" + String(data.error);
                    row.detail.textContent = " — " + row._result.slice(0, 200);
                } else if (foldIsErrorResult(data)) {
                    row._result = "工具执行出错";
                    row.detail.textContent = " — 工具执行出错";
                }
            } catch (_e) { /* 忽略序列化失败 */ }
            if (row._open) this._renderActivityBody(row);
            // 所有活动都完成后清除 live 指示条
            if (!this._hasRunningActivity()) this.clearLiveBar();
        } else if (!finished) {
            if (data.args || data.input) {
                const a = data.args || data.input;
                try {
                    row._args = typeof a === "string" ? a : JSON.stringify(a, null, 2);
                    row.detail.textContent = " — " + row._args.replace(/\s+/g, " ").slice(0, 200);
                }
                catch (_e) { row.detail.textContent = ""; }
            } else if (data.progress) {
                row.detail.textContent = " — " + String(data.progress).slice(0, 200);
            }
            // 运行中：在 composer 上方显示「正在执行：XXX」（Bug 4 增强）
            this.setLiveBar(label);
        }
        this.scrollToBottom();
    }
    // 渲染活动卡片展开体：args + result（对齐 VSCode ActivityCard 的 args/resultPreview）
    _renderActivityBody(row) {
        if (!row || !row.body) return;
        row.body.empty();
        if (row._args) {
            const lbl = row.body.createDiv("dsh-activity-body-label");
            lbl.textContent = "参数";
            const pre = row.body.createEl("pre", { cls: "dsh-activity-body-pre" });
            pre.textContent = row._args;
        }
        if (row._result) {
            const lbl = row.body.createDiv("dsh-activity-body-label");
            lbl.textContent = "结果";
            const pre = row.body.createEl("pre", { cls: "dsh-activity-body-pre" });
            pre.textContent = row._result;
        }
        if (!row._args && !row._result) {
            row.body.createDiv("dsh-activity-body-empty").textContent = "（无详情）";
        }
    }

    scheduleRender() {
        // 流式节流（v0.7.18）：原先每个 rAF（60fps）都整段清空重渲染 Markdown，长回复卡顿；
        // 改为 150ms 合并一次，结束态（_turnDone）下一帧内补渲。
        if (this.renderPending) return;
        this.renderPending = true;
        const delay = this._turnDone ? 16 : 150;
        this._renderTimer = setTimeout(() => {
            this._renderTimer = null;
            this.renderPending = false;
            void this.renderAssistantNow();
        }, delay);
    }

    /** 懒渲染思考折叠块（v0.7.26）：折叠时不调用 MarkdownRenderer，首次展开才解析；
     *  返回 details 元素，打开状态下可用 _renderThinking 更新文本。 */
    createLazyThinking(parent, cleanText, done) {
        const det = parent.createEl("details", { cls: "dsh-thinking" });
        const sum = det.createEl("summary");
        sum.textContent = "💭 思考过程";
        const tw = det.createDiv("dsh-thinking-body");
        const state = { text: String(cleanText || ""), renderedFor: null, done, body: tw, det };
        const render = async () => {
            const want = state.text;
            if (!want.trim() || state.renderedFor === want) return;
            state.renderedFor = want;
            tw.empty();
            try {
                await MarkdownRenderer.render(this.app, rewriteWikilinksInMarkdown(want), tw, "", this);
                this.postProcessDshUi(tw, state.done);
            } catch (_e) { state.renderedFor = null; }
        };
        det._thinkingState = state;
        det._renderThinking = render;
        det.addEventListener("toggle", () => { if (det.open) void render(); });
        if (det.open) void render();
        return det;
    }

    // 把「思考 + 正文」渲染进指定 content 元素（历史气泡 / 兜底路径）
    // done：true=历史/已结束消息（解析失败显示「渲染失败」），false=流式进行中（显示「生成中」）
    async renderThinkingAndText(contentEl, text, thinking, done) {
        if (done === undefined) done = !!this._turnDone;
        contentEl.empty();
        // 思考折叠（<details>），对齐 VSCode DSH 的 thinking 折叠
        if (thinking) {
            // thinking 也会被 DSH 注入运行时上下文（较罕见但发生过），渲染前先 strip
            const cleanThinking = stripSystemContext(thinking) || "";
            if (cleanThinking.trim()) this.createLazyThinking(contentEl, cleanThinking, done);
        }
        const body = contentEl.createDiv("dsh-msg-md");
        // 核心修复：dsh-ui 段直接渲染，绕过 MarkdownRenderer（避免代码块被语法高亮/转义破坏）
        const s = stripSystemContext(text || "");
        const segs = splitDshUiSegments(s);
        for (const seg of segs) {
            if (seg.kind === "fence") {
                this.renderDshUiSegment(body, seg.text, done);
            } else {
                // 纯文本段：仍走 MarkdownRenderer + postProcessDshUi（兜底裸 JSON）
                const wrapped = wrapDshUiJson(rewriteWikilinksInMarkdown(seg.text));
                const segDiv = body.createDiv();
                await MarkdownRenderer.render(this.app, wrapped, segDiv, "", this);
                this.postProcessDshUi(segDiv, done);
            }
        }
        // 修复 Bug 1：若清洗后整段都是系统块（DSH 注入空 turn），隐藏内容元素，避免留空气泡
        if (text && !s.trim()) contentEl.style.display = "none";
        else contentEl.style.display = "";
    }
    // dsh-ui fence 段直接渲染：parseSpec → dshUiRenderSpec，不经 MarkdownRenderer
    // 这是修复「组件渲染失败无法解析 JSON」的核心：原管道把 spec 包进 ```dsh-ui 再让
    // MarkdownRenderer 渲染，代码块可能被语法高亮/实体转义破坏；这里从原始文本直出。
    renderDshUiSegment(container, specText, done) {
        // 兜底剥离残留围栏标记（```dsh-ui / ``` 等），再 trim
        const raw = stripFenceMarkers(specText || "");
        const spec = parseSpec(raw);
        if (spec && Array.isArray(spec.items)) {
            let html;
            try { html = dshUiRenderSpec(spec); } catch (_e) { return; }
            const wrap = document.createElement("div");
            wrap.innerHTML = html;
            container.appendChild(wrap);
            return;
        }
        // 解析失败：流式进行中 → 占位；已结束 → 失败提示 + 原始折叠
        if (done) {
            // v0.1.12 精准诊断：输出 JSON.parse 的具体错误位置
            try {
                JSON.parse(raw);
                console.warn("[dsh-ui PARSE FAIL] JSON.parse succeeded but parseSpec returned null! raw=" + JSON.stringify(raw));
            } catch (e) {
                const m = String(e.message).match(/position (\d+)/);
                const pos = m ? parseInt(m[1]) : -1;
                const ctx = pos >= 0 ? JSON.stringify(raw.slice(Math.max(0, pos-30), pos+30)) : "(no pos)";
                console.warn("[dsh-ui PARSE FAIL] len=" + raw.length + " err=" + e.message + " at pos=" + pos + " ctx=" + ctx);
            }
        }
        const wrap = document.createElement("div");
        wrap.className = "dui " + (done ? "dui-broken" : "dui-pending");
        if (done) {
            const callout = document.createElement("div");
            callout.className = "dui-callout dui-callout-warning";
            callout.textContent = "⚠️ 组件渲染失败（JSON 无法解析）";
            const details = document.createElement("details");
            const sum = document.createElement("summary");
            sum.className = "muted";
            sum.textContent = "原始内容";
            const pre2 = document.createElement("pre");
            pre2.className = "code-block";
            pre2.textContent = raw;
            details.appendChild(sum);
            details.appendChild(pre2);
            wrap.appendChild(callout);
            wrap.appendChild(details);
        } else {
            wrap.textContent = "⚙️ 组件生成中…";
        }
        container.appendChild(wrap);
    }
    async renderAssistantNow() {
        const contentEl = this.assistantContent;
        if (!contentEl) return;
        const md = this.assistantMd || "";
        const thinking = this.thinkingMd || "";
        const done = !!this._turnDone;
        const sig = md + "\u0000" + thinking + "\u0000" + (done ? "1" : "0");
        if (this._lastRenderSig === sig && contentEl.childElementCount > 0) {
            this.scrollToBottom();
            return;
        }
        this._lastRenderSig = sig;
        // v0.7.26：流式块冻结——已完成段落/围栏的 DOM 原样保留，只重渲染最后一个活动块。
        // 串行队列避免并发渲染互相覆盖（节流已限制调用频率，队列最多积压一两个）。
        const run = () => this.renderLiveAssistant(contentEl, md, thinking, done);
        this._liveRenderQueue = (this._liveRenderQueue || Promise.resolve()).then(run, run);
        try { await this._liveRenderQueue; } catch (_e) { /* 单次渲染失败不阻塞后续 */ }
        this.scrollToBottom();
    }

    /** 实时助手气泡增量渲染：思考折叠懒渲染 + 正文按块冻结（只重渲染变化的块）。 */
    async renderLiveAssistant(contentEl, md, thinking, done) {
        let ui = contentEl._dshLive;
        if (!ui) {
            contentEl.empty();
            ui = { contentEl, det: null, detState: null, detText: "", body: contentEl.createDiv("dsh-msg-md"), blocks: [] };
            contentEl._dshLive = ui;
        }
        const cleanThinking = stripSystemContext(thinking || "") || "";
        if (cleanThinking.trim()) {
            if (!ui.det) {
                ui.det = this.createLazyThinking(contentEl, cleanThinking, done);
                contentEl.insertBefore(ui.det, ui.body);
                ui.detState = ui.det._thinkingState;
            }
            ui.detState.text = cleanThinking;
            if (ui.detState.done !== done) { ui.detState.done = done; ui.detState.renderedFor = null; }
            if (ui.det.open) void ui.det._renderThinking();
            ui.det.style.display = "";
        } else if (ui.det) {
            ui.det.style.display = "none";
        }
        const s = stripSystemContext(md || "");
        if (md && !s.trim()) contentEl.style.display = "none";
        else contentEl.style.display = "";
        const want = splitAssistantLiveBlocks(s);
        const keyOf = (b) => b.kind + "\u0000" + (done ? "1" : "0") + "\u0000" + b.text;
        // 从第一个不一致的块开始丢弃重渲染；之前的块原样复用
        let i = 0;
        while (i < ui.blocks.length && i < want.length && ui.blocks[i].key === keyOf(want[i])) i++;
        for (let j = ui.blocks.length - 1; j >= i; j--) {
            try { ui.blocks[j].el.remove(); } catch (_e) {}
        }
        ui.blocks.length = i;
        for (let j = i; j < want.length; j++) {
            const b = want[j];
            const el = document.createElement("div");
            el.className = "dsh-msg-block";
            ui.body.appendChild(el);
            if (b.kind === "fence") {
                this.renderDshUiSegment(el, b.text, done);
            } else {
                try {
                    await MarkdownRenderer.render(this.app, wrapDshUiJson(rewriteWikilinksInMarkdown(b.text)), el, "", this);
                    this.postProcessDshUi(el, done);
                } catch (_e) { el.textContent = b.text; }
            }
            ui.blocks.push({ key: keyOf(b), el, kind: b.kind });
        }
    }
    // 历史会话里的单条助手回复（静态，不占用 this.assistantEl）
    renderStaticAssistant(text, thinking, atTop = false) {
        const bubble = this.messagesEl.createDiv("dsh-msg dsh-msg-assistant");
        const content = bubble.createDiv("dsh-msg-content");
        this.renderThinkingAndText(content, text, thinking, true);
        if (atTop) this.messagesEl.insertBefore(bubble, this.messagesEl.firstChild);
        // 注意：滚动由 loadHistory 控制（首屏到底 / 翻页保持位置），此处不自动滚
    }

    // 把 Obsidian 渲染后的 <pre><code class="language-dsh-ui"> 替换成 dsh-ui 富卡片。
    // 仅用于纯文本段中的裸 JSON 兜底（fence 段已由 renderDshUiSegment 直出）。
    // done：true=已结束（失败显示错误），false=流式中（失败显示占位）。
    postProcessDshUi(el, done) {
        if (!el || !el.querySelectorAll) return;
        // 聊天内 wikilink 兜底渲染（MarkdownRenderer 未转 a.internal-link 时手工补）
        try { wikilinkFallbackRender(el, document); } catch (_e) { /* 非致命 */ }
        // 断链标记：按 Obsidian metadataCache 判断目标是否存在，断链加 is-unresolved（黄色）
        try {
            const links = el.querySelectorAll ? el.querySelectorAll("a.internal-link") : [];
            links.forEach((a) => {
                const href = String(a.getAttribute("data-href") || a.getAttribute("href") || "");
                const target = href.split("#")[0].trim();
                if (!target) return;
                let dest = null;
                try {
                    dest = this.app && this.app.metadataCache && this.app.metadataCache.getFirstLinkpathDest
                        ? this.app.metadataCache.getFirstLinkpathDest(target, "")
                        : null;
                } catch (_e) { dest = null; }
                if (dest) a.classList.remove("is-unresolved");
                else a.classList.add("is-unresolved");
            });
        } catch (_e) { /* 非致命 */ }
        if (done === undefined) done = !!this._turnDone;
        const pres = el.querySelectorAll("pre");
        pres.forEach((pre) => {
            const code = pre.querySelector("code");
            if (!code) return;
            const cls = (code.className || "") + " " + (code.getAttribute("data-language") || "") + " " + (code.getAttribute("lang") || "");
            // 兜底剥离残留围栏标记，再 trim
            const text = stripFenceMarkers(code.textContent || "");
            const isDshUi = /dsh-ui/i.test(cls);
            // 裸数组/裸组件序列形态（v0.4.12）以 [ 开头，也要进解析
            const looksLikeSpec = (text.startsWith("{") || text.startsWith("[")) && (text.includes('"items"') || text.includes('"type"') || text.includes('"title"'));
            if (!isDshUi && !looksLikeSpec) return;
            const spec = parseSpec(text);
            // 包壳后的裸数组/序列没有 type/title 字段，只要 items 是数组就接受
            if (spec && Array.isArray(spec.items)) {
                let html;
                try { html = dshUiRenderSpec(spec); } catch (_e) { return; }
                const wrap = document.createElement("div");
                wrap.innerHTML = html;
                try { pre.replaceWith(wrap); } catch (_e) {}
                return;
            }
            // 解析失败：占位处理
            if (done) {
                try { console.warn("[dsh-ui PARSE FAIL postProcess] isDshUi=" + isDshUi + " len=" + text.length + " raw=" + JSON.stringify(text)); } catch (_e) {}
            }
            const wrap = document.createElement("div");
            wrap.className = "dui " + (done ? "dui-broken" : "dui-pending");
            if (done) {
                const callout = document.createElement("div");
                callout.className = "dui-callout dui-callout-warning";
                callout.textContent = "⚠️ 组件渲染失败（JSON 无法解析）";
                const details = document.createElement("details");
                const sum = document.createElement("summary");
                sum.className = "muted";
                sum.textContent = "原始内容";
                const pre2 = document.createElement("pre");
                pre2.className = "code-block";
                pre2.textContent = text;
                details.appendChild(sum);
                details.appendChild(pre2);
                wrap.appendChild(callout);
                wrap.appendChild(details);
            } else {
                wrap.textContent = "⚙️ 组件生成中…";
            }
            try { pre.replaceWith(wrap); } catch (_e) {}
        });
    }

    finalizeAssistant() {
        console.log(`[DSH MSG] finalizeAssistant assistantMdLen=${(this.assistantMd || "").length} hadEl=${!!this.assistantEl}`);
        // 空气泡清理：竞态下迟到的 turn/end 可能 finalize 一个刚创建、还没收到任何内容的新气泡。
        // 这种气泡没有正文、没有思考、也没有活动卡片，直接从 DOM 移除，避免留一个空 "DSH" 泡。
        const hasContent = !!(this.assistantMd && this.assistantMd.trim()) || !!(this.thinkingMd && this.thinkingMd.trim());
        const hasActivities = this.assistantEl && this.assistantEl.querySelector(".dsh-activity, .dsh-activity-holder, [class*=activity]");
        if (this.assistantEl && !hasContent && !hasActivities) {
            console.log("[DSH MSG] finalizeAssistant removing empty bubble");
            try { this.assistantEl.remove(); } catch (_e) {}
            this.assistantEl = null;
            this.assistantContent = null;
            this.assistantMd = "";
            this.thinkingMd = "";
            this._turnDone = true;
            this._running = false;
            this._stopPoll();
            this._activities = new Map();
            this._activityHolder = null;
            this.clearLiveBar();
            return;
        }
        this.renderAssistantNow();
        if (this.assistantEl) this.assistantEl._md = this.assistantMd || "";
        // 记录最后收尾的正文，供 startTurnPoll 判断取到的是不是上一轮的旧内容
        this._lastFinalizedMd = this.assistantMd || "";
        this.assistantEl = null;
        this.assistantContent = null;
        this.assistantMd = "";
        this.thinkingMd = "";
        this._liveRenderQueue = Promise.resolve();
        this._turnDone = true;
        this._running = false;
        this._stopPoll();
        // 重置工具/子代理活动跟踪（Bug 4 —— 下一轮从空开始）
        this._activities = new Map();
        this._activityHolder = null;
        // turn 结束：清除实时活动指示条（无论是否还有残留活动）
        this.clearLiveBar();
    }

    // ===== 全量对账（对齐 VSCode scheduleSettle）=====
    // 第一性原理：history 是唯一真相源，WS 增量渲染只是优化。
    // turn/end 后 400ms 防抖，从 REST history 全量重建 DOM，消除所有增量错误（重复气泡、错位、丢消息）。
    scheduleReconcile() {
        if (this._reconcileTimer) clearTimeout(this._reconcileTimer);
        this._reconcileTimer = setTimeout(() => {
            this._reconcileTimer = null;
            this.reconcileFromHistory();
        }, 400);
    }

    async reconcileFromHistory() {
        if (!this.sessionId || !this.messagesEl) return;
        // 运行中不对账（正在生成的 turn 不能被历史快照覆盖）
        if (this._running) {
            console.log("[DSH reconcile] skip: still running");
            return;
        }
        console.log("[DSH reconcile] rebuilding from authoritative history");
        // 清空所有消息和 turn 状态
        // 必须同时清空 _userTextsSent：否则 loadHistory 渲染历史用户消息时，
        // addUserBubbleFromEvent 检测到 key 已在去重集中（send() 时添加的），直接 return，
        // 导致所有用户消息在对账重建后消失。
        this.messagesEl.empty();
        this.assistantEl = null;
        this.assistantContent = null;
        this.assistantMd = "";
        this.thinkingMd = "";
        this._activities = new Map();
        this._activityHolder = null;
        this._gotAssistantChunks = false;
        this._contentSetByWs = false;
        this._streamedText = new Set();
        this._streamedThinking = new Set();
        this._userTextsSent = new Set();
        // 从权威源重建（先恢复自动贴底，loadHistory 的 settle 才会生效）
        this._autoScroll = true;
        try {
            await this.loadHistory(this.sessionId);
        } catch (e) {
            console.log("[DSH reconcile] loadHistory failed:", e && e.message);
        }
        // 重建后恢复自动滚动并滚到底部（重建丢失了滚动位置，停在顶部不合理）
        this._autoScroll = true;
        this.settleScrollToBottom();
        requestAnimationFrame(() => { try { this.scrollToBottom(); } catch (_) {} });
    }

    _stopPoll() {
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
            this._pollTimer = null;
        }
    }

    // 从 history 事件里抽取「最新一个 turn」的正文与思考（含是否结束/失败原因）
    // 实现是 FOLD-PURE 里的纯函数（与 DshFold 同一套形状处理，可回归）
    extractLatestTurn(events) { return foldLatestTurn(events); }

    // 把最新 turn 的内容渲染进当前助手气泡（轮询兜底用，authoritative）
    renderAssistantFull(text, thinking) {
        if (!this.assistantEl) this.beginAssistantBubble();
        this.assistantMd = text || "";
        this.thinkingMd = thinking || "";
        this.renderAssistantNow();
    }

    // 发消息后启动轮询：新建会话的 WS 不推事件，只能靠 REST history 兜底渲染
    startTurnPoll() {
        this._stopPoll();
        const tick = async () => {
            if (this._turnDone) return;
            if (!this.sessionId) return;
            try {
                const h = await this.api.getHistory(this.sessionId);
                const events = (h && h.events) || (h && h.result && h.result.value && h.result.value.events) || [];
                const turn = this.extractLatestTurn(events);
                if (!turn) return;
                // history 比当前已渲染的更长才覆盖（避免把 WS 实时增量截断回落后的 history）
                const historyAhead =
                    turn.text.length > (this.assistantMd || "").length ||
                    turn.thinking.length > (this.thinkingMd || "").length;
                if (turn.ended) {
                    if (this._turnDone) return;
                    // v0.7.1 失败回合：可能完全没有正文（模型/服务端拒答），必须先把错误落到气泡再收尾，
                    // 否则 hasContent 判定为空 → 一直轮询到 120s 才收尾，面板全程空白 = 用户以为「没生效」。
                    if (turn.error) {
                        this.surfaceTurnError(turn.error);
                        this.finalizeAssistant();
                        this.scheduleReconcile();
                        return;
                    }
                    // 空 turn（warmup 占位）不算真正结束：继续轮询等真实回复，否则会漏掉后续正文
                    const hasContent = turn.text || turn.thinking;
                    if (!hasContent) return;
                    // 防旧 turn 内容误渲染：send() 后立即 poll，新 turn 还没在服务端开始，
                    // extractLatestTurn 取到的是上一轮已结束的内容。若当前轮还没收到任何 WS 数据，
                    // 且取到的正文与上一轮收尾正文一致，判定为旧数据，跳过。
                    const noWsContentYet = !this._gotAssistantChunks && !this._contentSetByWs;
                    // 防旧 turn 内容误渲染：send() 后立即 poll，新 turn 还没在服务端开始，
                    // extractLatestTurn 取到的是上一轮已结束的内容。若当前轮还没收到任何 WS 数据，
                    // 且取到的正文与上一轮收尾正文一致（trim 后比较，避免空白字符差异），判定为旧数据。
                    const lastFin = (this._lastFinalizedMd || "").trim();
                    const turnTxt = (turn.text || "").trim();
                    const sameAsLastFinalized = lastFin.length > 0 && turnTxt.length > 0 && turnTxt === lastFin;
                    if (noWsContentYet && sameAsLastFinalized) {
                        console.log(`[DSH MSG] startTurnPoll SKIP stale turn (text len=${turn.text.length} matches lastFinalized len=${lastFin.length})`);
                        return;
                    }
                    if (historyAhead) this.renderAssistantFull(turn.text, turn.thinking);
                    this.finalizeAssistant();
                    // 全量对账：poll 检测到 turn 结束也触发，400ms 后从权威 history 重建
                    this.scheduleReconcile();
                    return;
                }
                // 未结束：history 领先时补齐（新建会话 WS 不推事件 / 仅思考漏正文等场景）
                if (historyAhead) {
                    this.renderAssistantFull(turn.text, turn.thinking);
                }
            } catch (_e) {
                /* 轮询失败不影响 WS 实时路径 */
            } finally {
                if (!this._turnDone && Date.now() - this._pollStart < 120000) {
                    this._pollTimer = setTimeout(tick, 700);
                } else if (!this._turnDone) {
                    // 超过 120s 仍未结束（DSH 卡住）：强制收尾 + 对账
                    this.finalizeAssistant();
                    this.scheduleReconcile();
                }
            }
        };
        tick();
    }

    // 渲染某会话的历史对话（切到该会话时调用，对齐 VSCode/Claudian）
    // beforeSeq：向上翻页游标（传当前最旧事件 seq 拉更早一批）；null 表示首屏最近 24 条
    /** 异步渲染完成 + 布局稳定（content-visibility/图片加载导致高度变化）后仍贴底。
     *  rAF 循环约 1.2s：期间用户上滑（_autoScroll=false）立即停止。 */
    settleScrollToBottom() {
        if (this._autoScroll === false) return;
        this._settleToken = (this._settleToken || 0) + 1;
        const token = this._settleToken;
        this._settling = true;
        this.scrollToBottom();
        const started = Date.now();
        const sid = this.sessionId;
        let lastHeight = -1;
        let stableSince = started;
        const stop = () => { if (this._settleToken === token) { this._settling = false; this.updateScrollBottomBtn(); } };
        const step = () => {
            if (!this.messagesEl || this.sessionId !== sid) { stop(); return; } // 已切会话/关闭则停止
            if (this._autoScroll === false) { stop(); return; } // 用户上滑取消
            const h = this.messagesEl.scrollHeight;
            if (h !== lastHeight) { lastHeight = h; stableSince = Date.now(); }
            this.messagesEl.scrollTop = h;
            const now = Date.now();
            if (now - started > 3500 || (now - started > 450 && now - stableSince > 350)) { stop(); return; }
            requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }

    async loadHistory(id, beforeSeq = null) {
        if (!this.messagesEl) return;
        if (!beforeSeq) { this._autoScroll = true; this._loadingHistory = true; }
        try {
            const h = await this.api.getHistory(id, beforeSeq, 24);
            const events = (h && h.events) || (h && h.result && h.result.value && h.result.value.events) || [];
            // v0.7.3：历史快照自带 projections（此前被丢弃）——种下会话真实模型，
            // 后续 loadModels 才会显示这个会话真正在跑的模型，而不是宿主全局默认。
            const msReal = realModelOf(modelSelectionOf(h && h.projections));
            if (msReal && this._setSessionModel(id, msReal) && this.sessionId === id) void this.loadModels();
            // v0.7.6：同一份快照里也带 permissions（会话级权限现值）——种下它，
            // 权限下拉才不会在该会话没有实时投影时显示成服务器默认值。
            const permReal = permissionValueOf(h && h.projections);
            if (permReal && this._setSessionPerm(id, permReal) && this.sessionId === id) void this.loadPermissions();
            // v0.7.27：历史快照里的 timeline 投影（任务树/进度报告）
            const tlReal = h && h.projections ? (h.projections.values ? h.projections.values.timeline : h.projections.timeline) : null;
            if (tlReal && typeof tlReal === "object" && this.sessionId === id) this._sessionTimeline = tlReal;
            const uqReal = h && h.projections ? (h.projections.values ? h.projections.values.userQuestions : h.projections.userQuestions) : null;
            if (uqReal && typeof uqReal === "object" && this.sessionId === id) {
                const act = Array.isArray(uqReal.active) ? uqReal.active : [];
                this._continuedQuestions = act.filter((q) => q && q.state === "continued" && q.callId);
            }
            // v0.7.21：历史快照里的 sessionStats（轮/步/tok 速率）种给底栏
            const ssReal = h && h.projections ? (h.projections.values ? h.projections.values.sessionStats : h.projections.sessionStats) : null;
            if (ssReal && typeof ssReal === "object" && this.sessionId === id) this._sessionStats = ssReal;
            // v0.7.21：历史快照里的 contextPressure 投影（上下文占用/窗口大小）种给底栏
            const cpReal = h && h.projections ? (h.projections.values ? h.projections.values.contextPressure : h.projections.contextPressure) : null;
            if (cpReal && typeof cpReal === "object" && this.sessionId === id) {
                this._contextPressure = cpReal;
            }
            const tkReal = h && h.projections ? (h.projections.values ? (h.projections.values.tokenUsage || h.projections.values.liveTokenUsage) : (h.projections.tokenUsage || h.projections.liveTokenUsage)) : null;
            if (tkReal && typeof tkReal === "object" && this.sessionId === id) {
                this.diagTokens = tokenLineOf(tkReal);
                this._tokenParts = tokenPartsOf(tkReal);
                this.updateDiag();
            }
            if (this.sessionId === id) this.updateComposerMeta();
            // 记录翻页边界（events 按时间正序，[0] 是最旧一条的 seq）
            if (events.length) {
                const firstSeq = events[0].event && events[0].event.seq;
                if (typeof firstSeq === "number") this._oldestSeq = firstSeq;
            }
            this._hasMore = !!h.hasMore;
            const items = this._eventsToItems(events);
            if (!beforeSeq) {
                // 首屏：只渲染最近 24 条，滚到底
                const recent = items.slice(-24);
                // await：等各消息的异步 Markdown 渲染完成后再贴底（原先 sync 返回导致滚不到底）
                await Promise.all(recent.map((it) => this._renderHistoryItem(it, false)));
                this.settleScrollToBottom();
                // 记录最后一条历史事件的 seq，WS 重放时 seq <= 此值的事件全部跳过（精确去重，替代布尔 catchup）
                if (events.length) {
                    const lastEv = events[events.length - 1];
                    const lastSeq = lastEv && lastEv.event && lastEv.event.seq;
                    if (typeof lastSeq === "number") this._lastHistorySeq = lastSeq;
                }
                const lastTurn = this.extractLatestTurn(events);
                this._wsCatchup = !!(lastTurn && lastTurn.ended);
                // 记录最后一轮 AI 正文，供 startTurnPoll 的 stale-turn guard 比较。
                // loadHistory 不经过 finalizeAssistant，若不设置，_lastFinalizedMd 为 undefined，
                // stale guard 的 `!= null` 检查会失效，poll 会把上一轮内容渲染进新气泡（重复回复根因）。
                if (lastTurn && lastTurn.ended && lastTurn.text) {
                    this._lastFinalizedMd = lastTurn.text;
                }
                console.log(`[DSH MSG] loadHistory done, items=${items.length} lastSeq=${this._lastHistorySeq} lastTurnEnded=${!!(lastTurn && lastTurn.ended)} lastFinalizedLen=${(this._lastFinalizedMd || "").length} wsCatchup=${this._wsCatchup}`);
            } else {
                // 向上翻页：在顶部插入更早的一批，保持当前阅读位置（不跳动）
                const oldHeight = this.messagesEl.scrollHeight;
                const oldTop = this.messagesEl.scrollTop;
                // await：等异步渲染完成后按真实高度差回滚阅读位置
                await Promise.all(items.map((it) => this._renderHistoryItem(it, true)));
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                const newHeight = this.messagesEl.scrollHeight;
                this.messagesEl.scrollTop = newHeight - oldHeight + oldTop;
            }
        } catch (_e) {
            /* 历史加载失败不阻塞 */
        } finally {
            if (!beforeSeq) this._loadingHistory = false;
        }
    }

    _eventsToItems(events) {
        // v2：走 DshFold（交错段 + chunkrow + 嵌套 callId + 步骤卡 + 跨回合回溯）
        const fold = new DshFold();
        fold.pushMany(events || []);
        return fold.items.map((it) => (it.kind === "user"
            ? { role: "user", text: it.text, files: it.files, images: it.images }
            : { role: "assistant", turn: it }));
    }

    async _renderHistoryItem(it, atTop) {
        if (it.role === "user") { await this.addUserBubbleFromEvent({ data: { text: it.text, images: it.images, files: it.files } }, atTop, true); return; }
        // fromHistory=true：历史是权威源，**必须绕过「本地已发送」文本去重**。
        // 否则同一会话里再次发送同样的文本（例如第二次「你好」）会被前一条历史同文消息
        // 顶掉——2026-10-19 用户报「发完能看到、AI 回复后自己的消息消失」就是这个。
        await this.renderStaticTurn(it.turn, atTop);
    }

    /** 历史回合气泡：按 segments 真实到达顺序渲染（正文/思考/活动卡交错，
     *  对齐 VSCode fold v2 —— 不再把工具全抹掉、不会思考正文错位）。 */
    async renderStaticTurn(turn, atTop = false) {
        const bubble = this.messagesEl.createDiv("dsh-msg dsh-msg-assistant");
        // 回合分隔线：对齐 VSCode TurnView 的 fork-divider（「第 N 轮」可从此处分叉）
        if (turn && turn.ended && turn.turnNo !== undefined && turn.lastSeq !== undefined && this.sessionId) {
            const divider = bubble.createDiv("dsh-fork-divider");
            const line = divider.createDiv("dsh-fork-divider-line");
            const fk = line.createEl("button", { cls: "dsh-fork-divider-btn", attr: { title: "从本轮结束处分叉出新会话" } });
            // 与会话列表行操作统一用 Lucide git-fork 图标（不再用字符叉线符号，字体缺字/大小不齐）
            try {
                const fkIcon = fk.createSpan({ cls: "dsh-fork-icon" });
                setIcon(fkIcon, "git-fork");
                fk.createSpan({ cls: "dsh-fork-label", text: "第 " + turn.turnNo + " 轮" });
            } catch (_e) { fk.textContent = "第 " + turn.turnNo + " 轮"; }
            fk.addEventListener("click", () => this.forkSessionRowAt(this.sessionId, turn.lastSeq));
        }
        if (turn && turn.turnNo !== undefined) bubble.dataset.turnNo = String(turn.turnNo);
        bubble.dataset.outline = outlineTitleOf(turn && turn.text);
        const content = bubble.createDiv("dsh-msg-content");
        await this.renderFoldSegments(content, turn);
        // v0.7.1 失败回合：正文可能是空的，错误块就是这一轮唯一的可见输出
        if (turn && turn.error) this.renderTurnErrorBlock(content, turn.error);
        // v0.7.0 产物卡（对齐 VSCode ProducedCard：本轮成功变更的文件，点击打开）
        if (turn && Array.isArray(turn.produced) && turn.produced.length) {
            this.renderProducedCard(bubble, turn.produced);
        }
        // 对齐 VSCode TurnActions：操作条只保留「复制」；分叉在回合分隔线上
        if (turn && typeof turn.text === "string" && turn.text.trim()) {
            const bar = bubble.createDiv("dsh-msg-actions");
            const cp = bar.createEl("button", { cls: "dsh-msg-action-btn", attr: { title: "复制回答" } });
            cp.textContent = "📋";
            cp.addEventListener("click", () => {
                navigator.clipboard.writeText(turn.text || "").then(
                    () => new Notice("已复制"),
                    () => new Notice("复制失败"),
                );
            });
        }
        if (atTop) this.messagesEl.insertBefore(bubble, this.messagesEl.firstChild);
    }

    /** v0.7.1 回合失败可见化（对齐 DSH GUI 的 turn 报错行）：失败原因必须显示出来。
     *  历史回放 / turn 结束后对账重建走这里；实时路径走 surfaceTurnError()。 */
    renderTurnErrorBlock(parentEl, err) {
        if (!parentEl || !err) return;
        const box = parentEl.createDiv("dsh-turn-error");
        box.createDiv("dsh-turn-error-title").textContent = err.code ? `本回合失败 · ${err.code}` : "本回合失败";
        const errText = String(err.message || "服务端未提供错误详情");
        if (errText.length > 180) {
            const firstLine = errText.split("\n")[0];
            box.createDiv("dsh-turn-error-summary").textContent = firstLine.length > 180 ? firstLine.slice(0, 180) + "…" : firstLine;
            const det = box.createEl("details", { cls: "dsh-turn-error-details" });
            det.createEl("summary", { text: "查看错误详情" });
            det.createEl("pre", { cls: "dsh-turn-error-body", text: errText });
        } else {
            box.createDiv("dsh-turn-error-body").textContent = errText;
        }
        box.createDiv("dsh-turn-error-hint").textContent =
            "消息已送达 DSH，但这一轮没有跑起来（模型/服务端错误）。同一会话在 DSH 网页版可见完整报错。";
    }

    /** 实时回合失败：立即 Notice + 把错误写进助手气泡（走 assistantMd，finalize 后仍可见），
     *  随后 scheduleReconcile 会按历史真相用 renderTurnErrorBlock 重建。 */
    surfaceTurnError(err) {
        if (!err) return;
        const code = err.code ? ` · ${err.code}` : "";
        this.diagLastPrompt = `turn:err${code} ${String(err.message || "").slice(0, 160)}`;
        try { this.updateDiag(); } catch (_e) { /* 诊断条非关键路径 */ }
        try { new Notice(`DSH 回合失败${code}：${err.message}`, 12000); } catch (_e) { /* Notice 失败不影响渲染 */ }
        if (!(this.assistantMd || "").includes("本回合失败")) {
            const msg = String(err.message || "服务端未提供错误详情").replace(/\r?\n+/g, " ");
            this.assistantMd = `${this.assistantMd || ""}\n\n> [!warning] 本回合失败${code}\n> ${msg}\n`;
        }
    }

    /** 交错段渲染：text→围栏切分+Markdown；thinking→折叠块；tool→活动行。 */
    async renderFoldSegments(contentEl, turn) {
        const segs = (turn && turn.segments) || [];
        let holder = null;
        const ensureHolder = () => {
            if (!holder) holder = contentEl.createDiv("dsh-activities");
            return holder;
        };
        if (segs.length === 0) {
            // 空段兜底：整轮按「思考+正文」整段渲染（老路径）
            await this.renderThinkingAndText(contentEl, (turn && turn.text) || "", (turn && turn.thinking) || "", true);
            return;
        }
        const grouped = groupToolSegments(segs);
        for (const seg of grouped) {
            if (seg.kind === "toolgroup") {
                this.renderToolGroup(contentEl, seg.acts);
            } else if (seg.kind === "tool") {
                this.renderFoldActivityRow(ensureHolder(), seg.act);
            } else if (seg.kind === "thinking") {
                const clean = stripSystemContext(seg.text || "") || "";
                if (!clean.trim()) continue;
                this.createLazyThinking(contentEl, clean, true);
            } else {
                const s = stripSystemContext(seg.text || "");
                if (!s.trim()) continue;
                const body = contentEl.createDiv("dsh-msg-md");
                for (const fs of splitDshUiSegments(s)) {
                    if (fs.kind === "fence") this.renderDshUiSegment(body, fs.text, true);
                    else {
                        const segDiv = body.createDiv();
                        await MarkdownRenderer.render(this.app, wrapDshUiJson(rewriteWikilinksInMarkdown(fs.text)), segDiv, "", this);
                        this.postProcessDshUi(segDiv, true);
                    }
                }
            }
        }
    }

    /** 工具名 → 行内图标（对齐 VSCode ActivityCard 的 toolIcon 分类）。 */
    /** 工具名 → Lucide 图标名（与头部/底栏图标统一；找不到时用 _toolGlyph 字形兜底）。 */
    _toolIcon(name) {
        const n = String(name || "").toLowerCase();
        if (/read|view|cat$/.test(n)) return "eye";
        if (/edit|write|str-replace|patch/.test(n)) return "pencil";
        if (/grep|glob|search|find/.test(n)) return "search";
        if (/pwsh|bash|shell|terminal/.test(n)) return "terminal";
        if (/todo|task/.test(n)) return "list-todo";
        if (/web|fetch|browser/.test(n)) return "globe";
        if (/subagent|agent|workflow|ralph/.test(n)) return "bot";
        if (/skill/.test(n)) return "puzzle";
        if (/goal|plan/.test(n)) return "target";
        if (/diff/.test(n)) return "file-text";
        return "wrench";
    }

    _toolGlyph(name) {
        const n = String(name || "").toLowerCase();
        if (/read|view|cat$/.test(n)) return "👁";
        if (/edit|write|str-replace|patch/.test(n)) return "✏️";
        if (/grep|glob|search|find/.test(n)) return "🔍";
        if (/pwsh|bash|shell|terminal/.test(n)) return "💻";
        if (/todo|task/.test(n)) return "☑";
        if (/web|fetch|browser/.test(n)) return "🌐";
        if (/subagent|agent|workflow|ralph/.test(n)) return "👥";
        if (/skill/.test(n)) return "🧩";
        if (/goal|plan/.test(n)) return "🎯";
        if (/diff/.test(n)) return "📑";
        return "🔧";
    }

    _isEditTool(name) {
        const n = String(name || "").toLowerCase();
        return n === "edit" || n === "str-replace-editor" || n === "write" || n.includes("edit") || n.includes("write");
    }

    /** 同轮连续工具合并行（对齐 VSCode ToolGroup：`▸ 工具组 · N 步`）。 */
    renderToolGroup(contentEl, acts) {
        if (!Array.isArray(acts) || acts.length === 0) return;
        const uniq = [...new Set(acts.map((a) => a.name || a.label).filter(Boolean))];
        const running = acts.some((a) => a.state === "running");
        const wrap = contentEl.createDiv("dsh-tool-group");
        const head = wrap.createDiv("dsh-tool-group-head");
        head.createSpan("dsh-tool-group-tri").textContent = "▸";
        head.createSpan("dsh-tool-group-name").textContent = "工具组";
        head.createSpan("dsh-tool-group-count").textContent = " · " + acts.length + " 步" + (running ? " · 进行中" : "");
        head.createSpan("dsh-tool-group-names").textContent = uniq.slice(0, 3).join(" · ");
        const body = wrap.createDiv("dsh-tool-group-body");
        body.style.display = "none";
        for (const act of acts) this.renderFoldActivityRow(body, act, 999);
        let open = false;
        head.addEventListener("click", () => {
            open = !open;
            body.style.display = open ? "" : "none";
            head.querySelector(".dsh-tool-group-tri").textContent = open ? "▾" : "▸";
        });
    }

    /** 静态活动行（历史回放用；与实时 appendActivity 同一套样式类，默认折叠 args/结果）。
     *  maxRows 默认 5（超出折叠成「更多活动」）；工具组内部传大值不截断。 */
    renderFoldActivityRow(holder, act, maxRows = 5) {
        if (!act) return;
        const MAX = maxRows;
        if (holder.childElementCount >= MAX) {
            let summary = holder.querySelector(".dsh-activity-overflow");
            if (!summary) {
                summary = holder.createDiv("dsh-activity dsh-activity-overflow");
                const sumIcon = summary.createSpan("dsh-activity-icon"); dshSetIcon(sumIcon, "package", "📦");
                summary.createSpan("dsh-activity-text").textContent = "更多活动";
                summary.createSpan("dsh-activity-detail").className = "dsh-activity-detail";
            }
            const d = summary.querySelector(".dsh-activity-detail") || summary.createSpan("dsh-activity-detail");
            const n = holder.querySelectorAll(".dsh-activity:not(.dsh-activity-overflow)").length - MAX + 1;
            d.textContent = ` — 已折叠 ${Math.max(n, 1)} 个活动`;
            return;
        }
        const row = holder.createDiv(`dsh-activity ${act.state === "running" ? "is-active" : act.state === "error" ? "is-error" : "is-done"}`);
        const head = row.createDiv("dsh-activity-head");
        // 状态：运行中转圈 / 完成勾 / 失败叉（对齐 VSCode tool-status）
        const status = head.createSpan("dsh-tool-status dsh-tool-status-" + (act.state === "error" ? "failed" : act.state === "running" ? "running" : "done"));
        if (act.state === "running") status.createSpan("dsh-tool-spin");
        else status.textContent = act.state === "error" ? "✕" : "✓";
        const rowGlyph = head.createSpan("dsh-activity-glyph");
        const rowIsStep = act.kind === "step";
        dshSetIcon(rowGlyph, rowIsStep ? "circle-dot" : this._toolIcon(act.name), rowIsStep ? "•" : this._toolGlyph(act.name));
        head.createSpan("dsh-activity-text").textContent = act.label;
        if (act.kind === "subagent") head.createSpan("dsh-activity-badge").textContent = "子代理";
        if (this._isEditTool(act.name)) head.createSpan("dsh-activity-badge dsh-activity-badge-edit").textContent = "编辑";
        const detail = head.createSpan("dsh-activity-detail");
        const prev = act.resultPreview || act.detail || "";
        if (prev) detail.textContent = " — " + String(prev).replace(/\s+/g, " ").slice(0, 80);
        const argsStr = act.args != null ? (typeof act.args === "string" ? act.args : (() => { try { return JSON.stringify(act.args, null, 2); } catch (_e) { return ""; } })()) : "";
        if (argsStr || act.resultPreview) {
            // v0.7.26 懒构建：折叠时不创建参数/结果 <pre>，首次展开才填 DOM
            const body = row.createDiv("dsh-activity-body");
            body.style.display = "none";
            let built = false;
            const fill = () => {
                if (built) return;
                built = true;
                if (argsStr) {
                    body.createDiv("dsh-activity-body-label").textContent = "参数";
                    body.createEl("pre", { cls: "dsh-activity-body-pre" }).textContent = argsStr;
                }
                if (act.resultPreview) {
                    body.createDiv("dsh-activity-body-label").textContent = "结果";
                    body.createEl("pre", { cls: "dsh-activity-body-pre" }).textContent = act.resultPreview;
                }
            };
            const chev = head.createSpan("dsh-activity-chev");
            chev.textContent = "▸";
            let open = false;
            head.addEventListener("click", () => {
                open = !open;
                if (open) fill();
                body.style.display = open ? "" : "none";
                chev.textContent = open ? "▾" : "▸";
            });
        }
    }

    // 向上翻页：拉取比当前最旧事件更早的一批历史
    async loadOlder() {
        if (this._loadingOlder || !this._hasMore || this._oldestSeq == null || !this.sessionId) return;
        this._loadingOlder = true;
        try {
            await this.loadHistory(this.sessionId, this._oldestSeq);
        } catch (_e) { /* 忽略 */ }
        finally { this._loadingOlder = false; }
    }

    /** @param {boolean} fromHistory 历史回放（权威源）——跳过「本地已发送」文本去重：
     *  同一会话里重复发送同一句话（例如两次「你好」）时，历史渲染必须两条都显示；
     *  文本去重只服务于「send() 本地已渲染 + WS 回推同一条」这一种实时隔音场景。 */
    addUserBubbleFromEvent(ev, atTop = false, fromHistory = false) {
        const d = ev.data || ev;
        let text = "";
        if (typeof d.text === "string") text = d.text;
        else if (Array.isArray(d.content)) {
            // vscode fold.ts extractUserText：用 \n\n join，让注入的段落与用户文本保持空行分隔，
            // 否则段落级 stripSystemContext 会把注入合并到用户文本里、剥不掉
            text = d.content.map((c) => (c && typeof c.text === "string") ? c.text : "").filter(Boolean).join("\n\n");
        } else if (typeof d.content === "string") text = d.content;
        if (!text) return;
        // 剥注入（运行时快照/策略变更以 user/message 形式回推时必须 strip）
        const cleaned = stripSystemContext(text);
        if (!cleaned) return; // 整段都是注入就别渲染
        const key = (cleaned.replace(/\s+/g, " ").trim());
        if (!fromHistory) {
            // 去重：send() 已本地渲染过的、DSH 又回推的 user/message 不显示第二次。
            // **历史回放不得走这条**（否则重复发送的同一文本会被历史里的前一条顶掉）。
            if (!this._userTextsSent) this._userTextsSent = new Set();
            if (this._userTextsSent.has(key)) return;
            if (this._userTextsSent.size >= 64) this._userTextsSent.clear(); // 简单抗膨胀
            this._userTextsSent.add(key);
        }
        // 收到一条不在历史里的新 user/message → 退出 WS catchup，后续 assistant 事件正常处理
        if (!fromHistory && this._wsCatchup) {
            console.log(`[DSH MSG] exit catchup due to new user/message key=${JSON.stringify(key.slice(0,50))}`);
            this._wsCatchup = false;
        }
        // 实时候推防重复（关键修复）：DSH 会在发送后以 user/message 回推同一条消息。
        // 仅当末尾是「活跃助手气泡」(this.assistantEl) 时跳过——此时本地用户消息已在其上方。
        // 历史首屏渲染末尾是静态助手气泡（非 assistantEl），不能跳过，否则交替 U/A 中 user 消息会丢失。
        if (!fromHistory && !atTop && this.messagesEl) {
            const last = this.messagesEl.lastElementChild;
            if (last) {
                if (last === this.assistantEl) {
                    console.log(`[DSH MSG] fromEvent SKIP(last is active assistant) key=${JSON.stringify(key.slice(0,50))}`);
                    return;
                }
                if (last.classList.contains("dsh-msg-user")) {
                    const c = last.querySelector(".dsh-msg-content");
                    if (c && (c.textContent || "").replace(/\s+/g, " ").trim() === key) {
                        console.log(`[DSH MSG] fromEvent SKIP(last user matches) key=${JSON.stringify(key.slice(0,50))}`);
                        return;
                    }
                }
            }
        }
        console.log(`[DSH MSG] fromEvent ADD atTop=${atTop} key=${JSON.stringify(key.slice(0,50))} childCount=${this.messagesEl ? this.messagesEl.children.length : '?'}`);
        this.addUserBubble(cleaned, atTop, Array.isArray(d.images) && d.images.length ? d.images : null,
            Array.isArray(d.files) && d.files.length ? d.files : null);
    }

    // v0.4.0 用户消息图片渲染：attachmentId → dataUrl（带进程内缓存，失败降级占位）。
    // v0.7.11 对齐 VSCode MsgImage：支持 inline dataUrl、点击放大/还原。
    _renderUserImages(bubble, images) {
        if (!this._attachCache) this._attachCache = new Map();
        const box = bubble.createDiv("dsh-msg-images");
        for (const img of images) {
            const ref = (img && img.attachment) || {};
            const id = (img && img.attachmentId) || ref.attachmentId;
            const inlineData = img && typeof img.dataUrl === "string"
                ? img.dataUrl
                : (img && typeof img.data === "string" && img.data ? `data:${(img.mediaType || "image/png")};base64,${img.data}` : undefined);
            if (!id && !inlineData) continue;
            const name = (img && img.name) || ref.name || "图片";
            const el = box.createEl("img", { cls: "dsh-msg-image", attr: { alt: name, title: name, loading: "lazy" } });
            el.addEventListener("click", () => el.classList.toggle("is-open"));
            el.addEventListener("load", () => { if (this._autoScroll !== false) this.scrollToBottom(); });
            if (inlineData) { el.src = inlineData; continue; }
            const cached = this._attachCache.get(id);
            if (cached) { el.src = cached; continue; }
            el.addClass("is-loading");
            const sid = this.sessionId;
            const refObj = (img && img.attachment) || ref;
            const fullRef = Object.assign({ mediaType: (img && img.mediaType) || refObj.mediaType || "image/png" }, refObj, { attachmentId: id });
            this.api.getAttachment(sid, fullRef).then((v) => {
                const mediaType = (v && v.attachment && v.attachment.mediaType) || fullRef.mediaType || "image/png";
                const data = v && typeof v.data === "string" ? v.data : "";
                if (!data) throw new Error("empty attachment data");
                const url = `data:${mediaType};base64,${data}`;
                this._attachCache.set(id, url);
                el.src = url;
                el.removeClass("is-loading");
            }).catch(() => {
                el.removeClass("is-loading");
                el.addClass("is-broken");
                el.replaceWith(Object.assign(document.createElement("span"), { textContent: "🖼️（图片加载失败）", className: "dsh-msg-image-fallback" }));
            });
        }
    }

    /** 回到底部按钮显隐 + 停靠位置（贴消息区右下角，位于输入区上方）。 */
    updateScrollBottomBtn() {
        const btn = this.scrollBtn;
        if (!btn) return;
        try {
            const show = this._autoScroll === false && this.messagesEl
                && this.messagesEl.scrollHeight > this.messagesEl.clientHeight + 48;
            if (!show) { btn.style.display = "none"; return; }
            const root = this.contentEl;
            const mr = this.messagesEl.getBoundingClientRect();
            const rr = root && root.getBoundingClientRect ? root.getBoundingClientRect() : { right: mr.right, bottom: mr.bottom };
            btn.style.display = "flex";
            btn.style.right = Math.max(8, rr.right - mr.right + 14) + "px";
            btn.style.bottom = Math.max(8, rr.bottom - mr.bottom + 12) + "px";
        } catch (_e) { /* 非致命 */ }
    }

    scrollToBottom() {
        if (!this.messagesEl) return;
        // 用户上滑后 _autoScroll=false，不自动滚动；回到底部后 scroll 事件会恢复为 true
        if (this._autoScroll === false) return;
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    }

    // 实时活动指示条（composer 上方）：子代理/工具执行中显示「正在执行：XXX」（Bug 4 增强）
    // 内含停止按钮（仅运行中可见），Esc 亦可中断（Phase A）
    setLiveBar(text) {
        if (!this.liveBar) return;
        // 具体步骤已在消息区活动行显示；livebar 只保留通用运行态，避免重复「步骤：N」
        if (this.liveBarLabel) this.liveBarLabel.textContent = "正在运行…";
        this.liveBar.style.display = "flex";
    }
    clearLiveBar() {
        if (!this.liveBar) return;
        this.liveBar.style.display = "none";
        if (this.liveBarLabel) this.liveBarLabel.textContent = "";
    }
    // Phase A：向 DSH 发送 session.cancel，中断当前生成中的 turn
    requestCancel() {
        if (!this.sessionId) return;
        this.api.cancel(this.sessionId).catch(() => {});
        new Notice("已发送中断请求");
    }
    // 检查是否还有未完成的工具/子代理活动
    _hasRunningActivity() {
        if (!this._activities) return false;
        for (const [k, v] of this._activities) {
            if (k === "__overflow__") continue;
            if (v && !v.finished) return true;
        }
        return false;
    }

    /* ---------- WebSocket 事件流（订阅 plugin 主进程手写 WS 客户端，规避 Chromium 全局 WS 的 Origin 拦截） ---------- */
    connectWs() {
        // 主进程已经在 plugin onload 里建好 WS；view 只是订阅
        // 先取消旧订阅（idempotent）
        this.plugin.wsUnsubscribe(this._frameHandler);
        this.plugin.wsStatusUnsubscribe(this._statusHandler);

        this._frameHandler = (frame) => {
            // 计数 + 诊断
            const ft = frame?.payload?.type;
            if (ft) {
                this.diagLastFrameTypes = (this.diagLastFrameTypes || []);
                this.diagLastFrameTypes.push(ft);
                if (this.diagLastFrameTypes.length > 6) this.diagLastFrameTypes.shift();
            }
            if (ft === "assistant/chunk") this.diagChunkCount = (this.diagChunkCount || 0) + 1;
            this.handleFrame(frame);
        };
        this._statusHandler = () => {
            const s = this.plugin.getWsStatus();
            this.wsConnected = s.connected;
            this.diagReconnectCount = s.reconnectCount;
            this.diagFrameCount = s.frameCount;
            this.diagChunkCount = s.chunkCount;
            this.diagLastFrameTypes = s.lastFrameTypes;
            if (s.connected) {
                this.setStatus("online");
                this.updateDiag();
            } else {
                this.setStatus("offline");
                this.updateDiag(s.closeReason || "ws:off");
            }
        };
        this.plugin.wsSubscribe(this._frameHandler);
        this.plugin.wsStatusSubscribe(this._statusHandler);
        // 立即拉一次当前状态（plugin 可能在 view 打开前就已连上/断了）
        this._statusHandler();
    }

    updateDiag(note) {
        if (!this.statusLine) return;
        const parts = [];
        parts.push(this.wsConnected ? "ws:on" : "ws:off");
        // 构建指纹：明确告诉用户"plugin 加载到的是哪版 main.js"
        const build = (this.plugin && this.plugin._buildTag) ? this.plugin._buildTag.split("-")[2] : "?";
        parts.push("build:" + build);
        if (this.diagReconnectCount) parts.push("re:" + this.diagReconnectCount);
        if (this.diagFrameCount) parts.push("frames:" + this.diagFrameCount);
        if (this.diagChunkCount) parts.push("chunks:" + this.diagChunkCount);
        if (this.diagLastFrameTypes && this.diagLastFrameTypes.length) parts.push("last:" + this.diagLastFrameTypes.join("/"));
        if (this.diagTokens) parts.push("·" + this.diagTokens);
        if (this.diagLastPrompt) parts.push("·" + this.diagLastPrompt);
        // note 只承载"瞬时信号"（close code / reason / ws:err 等），不重复写 ws:on/off
        if (note && !parts.includes(note)) parts.push("·" + note);
        this.statusLine.setText(parts.join("  "));
    }

    // token 用量行（对齐 VSCode .composer-meta）：控制条下方右对齐小字，无数据时隐藏
    updateComposerMeta() {
        if (!this.composerMeta) return;
        const stats = sessionStatsLine(this._sessionStats);
        const elapsed = stats ? "" : this._elapsedText();
        const tp = this._tokenParts || {};
        const ratio = contextOccupancyLine(this._contextPressure);
        const items = [];
        if (stats || elapsed) items.push({ icon: "gauge", text: stats || `已运行 ${elapsed}`, title: "轮次 · 步数 · 生成速度" });
        if (tp.hitPct !== null && tp.hitPct !== undefined) items.push({ icon: "target", text: `${tp.hitPct}%`, title: `缓存命中率 ${tp.hitPct}%` });
        if (tp.input) items.push({ icon: "database", text: tp.input, title: `Token 用量：总输入 ${tp.input}` });
        if (tp.output) items.push({ icon: "whole-word", text: tp.output, title: `输出 token：${tp.output}` });
        if (ratio) items.push({ icon: "book-open-text", text: ratio, title: "上下文占用比例" });
        if (!items.length) { this.composerMeta.style.display = "none"; return; }
        this.composerMeta.empty();
        for (const item of items) {
            const span = this.composerMeta.createSpan({ cls: "dsh-meta-item", attr: { title: item.title } });
            const ic = span.createSpan({ cls: "dsh-meta-icon" });
            dshSetIcon(ic, item.icon, "");
            span.createSpan({ cls: "dsh-meta-text", text: item.text });
        }
        this.composerMeta.style.display = "";
    }

    closeWs() {
        if (this._frameHandler) this.plugin.wsUnsubscribe(this._frameHandler);
        if (this._statusHandler) this.plugin.wsStatusUnsubscribe(this._statusHandler);
        this._frameHandler = null;
        this._statusHandler = null;
        this.wsConnected = false;
    }

    handleFrame(frame) {
        const payload = frame.payload;
        if (!payload) return;
        const sessionId = payload.sessionId;
        // 只处理当前会话（WS 会广播所有会话）；其他会话的新事件 → 未读徽标（v0.4.0 对齐 VSCode unread）
        if (sessionId && this.sessionId && sessionId !== this.sessionId) {
            if (payload.type === "session/event") {
                if (!this._unread) this._unread = new Set();
                if (!this._unread.has(sessionId)) {
                    this._unread.add(sessionId);
                    this.renderSessionList();
                }
            }
            return;
        }

        switch (payload.type) {
            case "session/event":
                this.handleSessionEvent(payload.event);
                break;
            case "session/projection":
                this.handleProjection(payload);
                break;
            case "session/queue":
                // Phase F：运行中追加的排队消息（DSH 在每次连接时重放基线）
                this.renderQueueStrip(payload);
                break;
            case "session/jobs":
            case "jobs":
                // v0.7.0 后台任务台账帧（bash/pwsh/子代理任务）
                this._jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
                if (this._sheet && this._sheet.kind === "jobs") this._renderJobsBody(this._sheet.body);
                break;
            case "approval/requested":
                this.handleApproval(payload, frame.rpcId);
                break;
            case "approval/resolved":
                this.clearPending("a:" + payload.approvalId);
                break;
            case "question/requested":
                this.handleQuestion(payload, frame.rpcId);
                break;
            case "question/resolved":
                this.clearPending("q:" + payload.questionRpcId);
                break;
            default:
                break;
        }
    }

    /** v0.7.3：事件 → "turn:step" 键。完成消息 assistant/message 与流式 delta 用同一键去重
     *  （一个回合可以有多个 step，每步各一条完成消息，整轮布尔会把后续步骤的正文丢掉）。 */
    _stepKeyOf(data) {
        const d = data || {};
        return `${d.turn == null ? "?" : d.turn}:${d.step == null ? "?" : d.step}`;
    }

    /** v0.7.3：记下某会话的真实模型（来自 modelSelection 投影 / selectModel 回执）。
     *  会话级 Map：切会话不用清、也不会被别的会话的推送覆盖。返回是否有变化。 */
    _setSessionModel(sessionId, choice) {
        const c = modelChoiceOf(choice);
        if (!sessionId || !c) return false;
        const prev = this._sessionModels.get(sessionId);
        if (prev && prev.provider === c.provider && prev.model === c.model
            && (prev.reasoningEffort || "") === (c.reasoningEffort || "")) return false;
        this._sessionModels.set(sessionId, c);
        return true;
    }

    /** 当前会话的真实模型（未知返回 undefined——调用方必须回落而不是拿 catalog default 冒充）。 */
    sessionModelChoice(sessionId) {
        return this._sessionModels.get(sessionId || this.sessionId);
    }

    /** v0.7.6：记下某会话**已确认**的权限预设（来自 permissions 投影 / 历史快照）。
     *  会话级 Map：切会话不用清、也不会被别的会话的推送覆盖（与 _sessionModels 同一套路）。
     *  返回是否有变化。 */
    _setSessionPerm(sessionId, value) {
        const v = permissionIdOf(value);
        if (!sessionId || !v) return false;
        if (this._sessionPerms.get(sessionId) === v) return false;
        this._sessionPerms.set(sessionId, v);
        return true;
    }

    /** 当前会话已确认的权限预设；未知返回 undefined——调用方必须显示"未知"，
     *  不许拿服务器全局默认（只影响未来会话）冒充（对齐 dsh-vscode 0.21.1）。 */
    sessionPermChoice(sessionId) {
        return this._sessionPerms.get(sessionId || this.sessionId);
    }

    handleSessionEvent(ev) {
        if (!ev) return;
        // 精确过滤 WS 重放：历史已从 REST 渲染后，记录了最后一条事件的 seq。
        // WS 连接后会重放整个会话，seq <= _lastHistorySeq 的事件都是旧数据，直接跳过。
        // 这比布尔 catchup 更精准：不受"用户发消息时重放还没结束"的时序影响。
        if (typeof ev.seq === "number" && typeof this._lastHistorySeq === "number" && ev.seq <= this._lastHistorySeq) {
            console.log(`[DSH MSG] handleSessionEvent SKIP(seq ${ev.seq} <= history ${this._lastHistorySeq}) type=${ev.type}`);
            return;
        }
        // 兼容兜底：WS 事件可能不带 seq（旧版协议），此时用布尔 catchup 过滤 assistant 事件
        if (this._wsCatchup && (ev.type === "turn/start" || ev.type === "assistant/chunk" || ev.type === "turn/end" || ev.type === "assistant/message")) {
            console.log(`[DSH MSG] handleSessionEvent SKIP(catchup fallback) type=${ev.type}`);
            return;
        }
        // 处理新事件后推进 _lastHistorySeq，防止 WS 重连后重放已处理过的新事件
        if (typeof ev.seq === "number" && (typeof this._lastHistorySeq !== "number" || ev.seq > this._lastHistorySeq)) {
            this._lastHistorySeq = ev.seq;
        }
        switch (ev.type) {
            case "user/message": {
                // vscode fold.ts：user/message 走 stripSystemContext；这里补齐 Obsidian 漏掉的事件处理
                // 注入的运行时快照/策略变更以独立 user/message 形式回推，必须 strip 后再渲染
                this.addUserBubbleFromEvent(ev);
                break;
            }
            case "turn/start":
                this._gotAssistantChunks = false;
                // v0.7.3：按 step 记「本 step 正文/思考已由 delta 到过」（多步回合不能只用一个整轮布尔）
                this._streamedText = new Set();
                this._streamedThinking = new Set();
                this.beginAssistantBubble();
                this._running = true;
                this.startElapsed();
                this.updateSendState();
                this.setLiveBar("思考中…");
                break;
            case "assistant/chunk": {
                const chunk = ev.data && ev.data.chunk;
                if (!chunk) break;
                this.diagChunkCount = (this.diagChunkCount || 0) + 1;
                // 跳过纯元数据 chunk（仅更新内部计数，不渲染）
                if (chunk.type === "usage" || chunk.type === "finish") {
                    break;
                }
                // 真实文字 delta：text-delta (普通文字) / reasoning-delta (思考文字)
                if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") {
                    if (typeof chunk.text !== "string" || chunk.text.length === 0) break;
                    this._contentSetByWs = true;
                    const stepKey = this._stepKeyOf(ev.data);
                    if (chunk.type === "text-delta") { this._gotAssistantChunks = true; this._streamedText.add(stepKey); }
                    else this._streamedThinking.add(stepKey);
                    this.appendAssistant(chunk.text, chunk.type === "reasoning-delta");
                    break;
                }
                // 修复 Bug 4：工具 / 子代理 / 块开始结束等"非文本但用户该看到"的事件 → 渲染成活动卡片
                if (chunk.type === "block-start" || chunk.type === "block-end"
                    || chunk.type === "tool-call" || chunk.type === "tool-call-delta"
                    || chunk.type === "tool-result" || chunk.type === "tool-call-result"
                    || chunk.type === "step-start" || chunk.type === "step-end"
                    || chunk.type === "agent-start" || chunk.type === "agent-end"
                    || chunk.type === "subagent-start" || chunk.type === "subagent-end") {
                    this.appendActivity(chunk);
                    break;
                }
                // 其他未知 chunk：记入诊断，但不当文本渲染（避免把内部协议 JSON 泄漏到气泡里）
                this.diagLastFrameTypes = (this.diagLastFrameTypes || []);
                this.diagLastFrameTypes.push("?chunk:" + chunk.type);
                if (this.diagLastFrameTypes.length > 6) this.diagLastFrameTypes.shift();
                break;
            }
            case "assistant/message": {
                // 0.1.5 把整段回复放在 assistant/message（content 是部件数组，非流式）；
                // legacy 走 assistant/chunk 流式（VSCode fold.ts 同样做 strip 兜底）。
                // **按 step 去重**：一个回合可有多个 step，每步一条完成消息；本 step 已经用
                // delta 流过就跳过，没流过就补渲染——整轮布尔会把后续步骤的正文整条丢掉。
                const stepKey = this._stepKeyOf(ev.data);
                const d = ev.data || {};
                const m = d.message || d.content || d;
                const parts = (m && typeof m === "object" && m.content !== undefined) ? m.content : m;
                const got = foldAssistantParts(parts);
                if (got.thinking && got.thinking.trim() && !this._streamedThinking.has(stepKey)) {
                    this._streamedThinking.add(stepKey);
                    this.appendAssistant(got.thinking, true);
                }
                const raw = got.text;
                if (typeof raw === "string" && raw && !this._streamedText.has(stepKey)) {
                    const cleaned = preprocessAssistantText(raw);
                    if (cleaned && cleaned.trim()) {
                        this._streamedText.add(stepKey);
                        // 标记「WS 已给过正文」：轮询兜底据此判定不是空 turn，避免重复补齐。
                        // 不能动 _gotAssistantChunks——那是「本轮走过 text-delta 流式」的语义。
                        this._contentSetByWs = true;
                        this.appendAssistant(cleaned, false);
                    }
                }
                break;
            }
            case "turn/end": {
                // v0.7.1：失败回合先落可见报错（Notice + 气泡），再收尾——否则面板只剩空气泡/直接消失
                const turnErr = foldTurnError(ev.data);
                if (turnErr) this.surfaceTurnError(turnErr);
                this.finalizeAssistant();
                this._running = false;
                this.stopElapsed();
                this.updateSendState();
                // 全量对账：400ms 后从权威 history 重建，消除增量渲染累积的所有错误
                this.scheduleReconcile();
                break;
            }
            // ---- 持久事件（历史页/实时都可能到达；v2 折叠管线对齐）----
            case "chunkrow/text-chunks": {
                // 历史页正文压缩形态：texts[] 拼接（不接必丢正文）
                const texts = ev.data && ev.data.texts;
                if (Array.isArray(texts) && texts.length) {
                    this._contentSetByWs = true;
                    this._gotAssistantChunks = true;
                    this.appendAssistant(texts.join(""), false);
                }
                break;
            }
            case "chunkrow/reasoning-chunks": {
                const texts = ev.data && ev.data.texts;
                if (Array.isArray(texts) && texts.length) {
                    this._contentSetByWs = true;
                    this.appendAssistant(texts.join(""), true);
                }
                break;
            }
            case "tool/call": {
                const d = ev.data || {};
                this.appendActivity({ type: "tool-call", data: { callId: d.callId, name: d.name, toolName: d.name, args: d.arguments != null ? d.arguments : d.args } });
                break;
            }
            case "tool/result": {
                const d = ev.data || {};
                const preview = foldExtractResultPreview(d, undefined);
                this.appendActivity({
                    type: "tool-result",
                    data: {
                        callId: foldResultCallId(d),
                        toolCallId: foldResultCallId(d),
                        result: preview,
                        error: foldIsErrorResult(d) ? "工具执行出错" : undefined,
                    },
                });
                break;
            }
            case "step/start": {
                const d = ev.data || {};
                this.appendActivity({ type: "step-start", data: { id: d.id, title: d.title || d.name, step: d.step } });
                break;
            }
            case "step/end": {
                const d = ev.data || {};
                this.appendActivity({ type: "step-end", data: { id: d.id } });
                break;
            }
            default:
                break;
        }
    }

    handleProjection(p) {
        if (p.key === "modelSelection") {
            // v0.7.3（对齐 VSCode v0.18.3）：会话自己的模型 = modelSelection.next ?? lastUsed。
            // 这是唯一可信来源；catalog 的 default 是宿主全局默认（新会话起步模型），
            // 拿它当「会话模型」显示会说谎、并把它写进项目记忆会跨项目串味。
            const real = realModelOf(p.value);
            if (real && this._setSessionModel(this.sessionId, real)) void this.loadModels();
            return;
        }
        if (p.key === "tokenUsage" || p.key === "liveTokenUsage") {
            // v0.7.3（对齐 VSCode v0.18.1）：输入=总输入（cacheRead+uncached）、命中率、K/M 缩写
            this.diagTokens = tokenLineOf(p.value || {});
            this._tokenParts = tokenPartsOf(p.value || {});
            this.updateDiag();
            this.updateComposerMeta();
        } else if (p.key === "contextPressure") {
            this._contextPressure = p.value || null;
            this.updateComposerMeta();
        } else if (p.key === "sessionStats") {
            this._sessionStats = p.value || null;
            this.updateComposerMeta();
        } else if (p.key === "timeline") {
            this._sessionTimeline = p.value || null;
            if (this._sheet && this._sheet.kind === "timeline") { try { this._renderTimelineBody(this._sheet.body); } catch (_e) {} }
        } else if (p.key === "userQuestions") {
            // DSH 0.3.0：超时后仍可回答的提问（state === "continued"）走投影 + userQuestions/answer
            const act = (p.value && Array.isArray(p.value.active)) ? p.value.active : [];
            this._continuedQuestions = act.filter((q) => q && q.state === "continued" && q.callId);
            this.renderPendingCards();
        } else if (p.key === "title" && this.sessionId) {
            // 更新当前会话标题；若用户手动重命名过（manualTitles），则不覆盖本地覆盖
            const s = this.sessions.find((x) => x.sessionId === this.sessionId);
            const override = this.plugin && this.plugin.settings && this.plugin.settings.manualTitles
                ? this.plugin.settings.manualTitles[this.sessionId] : null;
            if (s && !override && typeof p.value === "string" && p.value) {
                s.title = p.value;
                // DSH 自动命名也进缓存，重启后会话列表仍能显示（手动重命名优先级更高）
                if (this.plugin && this.plugin.settings) {
                    this.plugin.settings.autoTitles = this.plugin.settings.autoTitles || {};
                    if (!this.plugin.settings.autoTitles[this.sessionId]) {
                        this.plugin.settings.autoTitles[this.sessionId] = p.value;
                        try { this.plugin.saveSettings(); } catch (_e) {}
                    }
                }
                this.renderSessionList();
                this.updateTitleBtn();
            }
        } else if (p.key === "plan") {
            // plan 投影：{active:boolean, ...}（VSCode manager.ts:251 同款）
            this._planActive = !!(p.value && p.value.active);
            this.renderPlanStrip();
        } else if (p.key === "todos") {
            // todos 投影：[{content, status}]（status: pending|in_progress|completed）
            this._todos = Array.isArray(p.value) ? p.value : null;
            this.renderPlanStrip();
        } else if (p.key === "permissions") {
            // 会话级权限现值（投影通道）。必须先**入会话级 Map** 再更新下拉：
            // 投影只推变化，切回旧会话时不会重放，只有 Map 才能显示"那个会话自己的值"
            // （旧实现只改 DOM ⇒ 切会话后残留上一个会话的选中项；对齐 dsh-vscode 0.21.1）。
            const cur = permissionIdOf(p.value);
            if (cur) {
                this._setSessionPerm(this.sessionId, cur);
                this.applyPermSelection(cur);
            }
            // revision 同步过来（projection 也带 revision）
            if (typeof p.seq === "number") this._permRevision = p.seq;
            else if (typeof p.revision === "number") this._permRevision = p.revision;
        }
    }

    // Phase E：Plan 模式横幅 + Todo 进度条（由 session/projection 的 plan/todos 驱动）
    // 对齐 VSCode dsh-vscode/webview/src/app.tsx:507 的 plan-strip / todo-strip
    renderPlanStrip() {
        const strip = this.planStrip;
        if (!strip) return;
        strip.empty();
        let has = false;
        if (this._planActive) {
            has = true;
            const banner = strip.createDiv("dsh-plan-banner");
            banner.createSpan({ text: "🗺 Plan 模式 — 只读研究，方案需批准后执行" });
            const off = banner.createEl("button", { cls: "dsh-link-btn", text: "退出" });
            off.addEventListener("click", () => {
                if (this.sessionId) {
                    this.api.prompt(this.sessionId, [{ type: "text", text: "/plan off" }], "queue").catch(() => {});
                }
            });
        }
        if (this._todos && this._todos.length) {
            has = true;
            const done = this._todos.filter((t) => t.status === "completed").length;
            const cur = this._todos.find((t) => t.status === "in_progress");
            const head = strip.createEl("div", { cls: "dsh-todo-strip" });
            const count = head.createSpan("dsh-todo-count");
            count.textContent = `${done}/${this._todos.length}`;
            const bar = head.createDiv("dsh-todo-bar");
            const fill = bar.createDiv("dsh-todo-bar-fill");
            fill.style.width = `${this._todos.length ? (done / this._todos.length) * 100 : 0}%`;
            const curEl = head.createSpan("dsh-todo-cur");
            curEl.textContent = cur ? cur.content : (done === this._todos.length ? "全部完成" : "…");
            const chev = head.createSpan("dsh-todo-chev");
            chev.textContent = this._todoOpen ? "▾" : "▸";
            // 点击表头展开/收起任务清单
            if (this._todoOpen == null) this._todoOpen = false;
            head.addEventListener("click", () => {
                this._todoOpen = !this._todoOpen;
                this.renderPlanStrip();
            });
            if (this._todoOpen) {
                const list = strip.createEl("ul", { cls: "dsh-todo-list" });
                for (const t of this._todos) {
                    const li = list.createEl("li", { cls: "dsh-todo-item is-" + (t.status || "pending") });
                    li.createSpan({ cls: "dsh-todo-mark", text: t.status === "completed" ? "✓" : t.status === "in_progress" ? "●" : "○" });
                    li.appendText(t.content || "");
                }
            }
        }
        strip.style.display = has ? "" : "none";
    }

    // Phase F：排队队列条（由 session/queue 帧驱动，展示运行中追加、尚未执行的消息）
    // 对齐 VSCode .queue-strip：虚线 chip 横排，⇢=插队(steering) ⏳=排队
    renderQueueStrip(payload) {
        const strip = this.queueStrip;
        if (!strip) return;
        strip.empty();
        const items = (payload && Array.isArray(payload.items)) ? payload.items : [];
        if (!items.length) { strip.style.display = "none"; return; }
        for (const it of items) {
            const text = ((it.content || []).map((c) => c.text || "").join("") || "").trim() || "（空消息）";
            const chip = strip.createDiv("dsh-queue-chip");
            chip.setAttribute("title", text);
            const pre = chip.createSpan("dsh-queue-pre");
            pre.textContent = it.placement === "steering" ? "⇢" : "⏳";
            const txt = chip.createSpan("dsh-queue-text");
            txt.textContent = text.length > 40 ? text.slice(0, 40) + "…" : text;
            // v0.4.0 队列操作（对齐 VSCode queue-edit/queue-steer）：编辑 / 插队转向 / 移除
            const ed = chip.createEl("span", { cls: "dsh-icon-btn dsh-icon-mini", text: "✎", attr: { title: "编辑排队消息" } });
            ed.addEventListener("click", () => this.queueEditRow(it));
            if (it.placement !== "steering") {
                const st = chip.createEl("span", { cls: "dsh-icon-btn dsh-icon-mini dsh-queue-steer", text: "⇢", attr: { title: "插队转向：立即作用于当前运行轮" } });
                st.addEventListener("click", () => {
                    if (this.sessionId && it.id) {
                        this.api.queueSteer(this.sessionId, it.id).catch((e) => {
                            new Notice("插队失败：" + (e && e.message ? e.message : String(e)));
                        });
                    }
                });
            }
            const rm = chip.createEl("span", { cls: "dsh-icon-btn dsh-icon-mini dsh-queue-rm", text: "×", attr: { title: "移除" } });
            rm.addEventListener("click", () => {
                if (this.sessionId && it.id) {
                    this.api.queueRemove(this.sessionId, it.id).catch(() => {});
                }
            });
        }
        strip.style.display = "";
    }

    // v0.4.0 排队消息编辑弹窗（对齐 VSCode queue-edit：server action kind:"edit"）
    queueEditRow(it) {
        const text = ((it.content || []).map((c) => c.text || "").join("")) || "";
        const modal = new Modal(this.app);
        modal.titleEl.setText("编辑排队消息");
        const ta = modal.contentEl.createEl("textarea", { cls: "dsh-queue-edit-area" });
        ta.value = text;
        ta.rows = 5;
        const row = modal.contentEl.createDiv("dsh-modal-row");
        const ok = row.createEl("button", { cls: "mod-cta", text: "保存" });
        ok.addEventListener("click", () => {
            modal.close();
            if (this.sessionId && it.id && ta.value.trim()) {
                this.api.queueEdit(this.sessionId, it.id, ta.value).catch((e) => {
                    new Notice("编辑失败：" + (e && e.message ? e.message : String(e)));
                });
            }
        });
        const cancel = row.createEl("button", { text: "取消" });
        cancel.addEventListener("click", () => modal.close());
        modal.open();
        ta.focus();
    }

    /* ---------- 审批 / 提问 ---------- */
    handleApproval(payload, rpcIdValue) {
        const key = "a:" + payload.approvalId;
        // 把除已知字段外的额外信息（path / command / args 等）挑出来展示（对齐 Claudian 审批卡）
        const known = new Set(["approvalId", "toolName", "reason", "rpcId"]);
        const extra = {};
        for (const k of Object.keys(payload || {})) {
            if (!known.has(k) && payload[k] != null) {
                const v = payload[k];
                extra[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
            }
        }
        this.pending.set(key, { kind: "approval", rpcId: rpcIdValue, sessionId: payload.sessionId, toolName: payload.toolName, reason: payload.reason, extra });
        this.renderPendingCards();
    }

    handleQuestion(payload, rpcIdValue) {
        const key = "q:" + rpcIdValue;
        this.pending.set(key, { kind: "question", rpcId: rpcIdValue, sessionId: payload.sessionId, questions: payload.questions });
        this.renderPendingCards();
    }

    clearPending(key) {
        if (this.pending.delete(key)) this.renderPendingCards();
    }

    renderPendingCards() {
        // 移除旧卡片
        this.messagesEl.querySelectorAll(".dsh-pending").forEach((n) => n.remove());
        for (const [key, entry] of this.pending) {
            const card = this.messagesEl.createDiv("dsh-msg dsh-pending");
            // 跨会话卡片来源徽标（对齐 VSCode cards.tsx SourceBadge）：别的会话弹的审批/提问
            // 也要能在当前面板答，但必须标明来源并可一键跳过去。
            if (entry.sessionId && this.sessionId && entry.sessionId !== this.sessionId) {
                const row = (this.sessions || []).find((s) => s.sessionId === entry.sessionId);
                const title = row ? (this._resolveTitle(row) || row.title || entry.sessionId.slice(0, 8)) : entry.sessionId.slice(0, 8);
                const badge = card.createDiv("dsh-pending-source");
                badge.textContent = "🔔 来自会话《" + title + "》 · 切换 →";
                badge.addEventListener("click", () => this.switchSession(entry.sessionId));
            }
            if (entry.kind === "approval") {
                const titleEl = card.createDiv("dsh-pending-title");
                titleEl.textContent = "🔐 需要审批：" + (entry.toolName || "");
                if (entry.reason) {
                    const reasonEl = card.createDiv("dsh-pending-reason");
                    reasonEl.textContent = entry.reason;
                }
                if (entry.extra && Object.keys(entry.extra).length) {
                    const kv = card.createDiv("dsh-pending-extra");
                    for (const [k, v] of Object.entries(entry.extra)) {
                        const row = kv.createDiv("dsh-pending-kv");
                        const kk = row.createSpan("dsh-pending-k");
                        kk.textContent = k;
                        const vv = row.createSpan("dsh-pending-v");
                        vv.textContent = v;
                    }
                }
                const actions = card.createDiv("dsh-pending-actions");
                const allowBtn = actions.createEl("button", { cls: "dsh-btn mod-cta" });
                allowBtn.textContent = "允许一次";
                allowBtn.addEventListener("click", () => {
                    // DSH 契约 outcome 枚举是 "allowed-once"（不是 "allowed"；发错会被拒）
                    this.answerApproval(key, "allowed-once");
                });
                const denyBtn = actions.createEl("button", { cls: "dsh-btn" });
                denyBtn.textContent = "拒绝";
                denyBtn.addEventListener("click", () => {
                    this.answerApproval(key, "rejected");
                });
            } else {
                this._renderQuestionCardInto(card, entry.questions || [], (ans) => this.answerQuestion(key, ans));
            }
            this.scrollToBottom();
        }
        // DSH 0.3.0：超时后仍可回答的提问（projection userQuestions.active[state=continued]）
        for (const row of (this._continuedQuestions || [])) {
            const card = this.messagesEl.createDiv("dsh-msg dsh-pending");
            card.createDiv("dsh-pending-title").textContent = "❓ DSH 提问（等待补充回答）";
            this._renderQuestionCardInto(card, row.questions || [], (ans) => this.answerContinuedQuestion(row.callId, ans));
            this.scrollToBottom();
        }
    }

    /** 渲染提问卡片（瀑布流普通提问 / 投影 continued 提问共用）。 */
    _renderQuestionCardInto(card, questions, onAnswer) {
        const qTitleEl = card.createDiv("dsh-pending-title");
        qTitleEl.textContent = "❓ DSH 提问";
        questions = questions || [];
        const drafts = questions.map(() => ({ selected: [], custom: "" }));
        questions.forEach((q, qi) => {
            const qObj = typeof q === "string" ? { question: q } : (q || {});
            const qText = qObj.question || qObj.label || qObj.text || JSON.stringify(q);
            const multi = qObj.multiSelect === true || qObj.multi === true;
            const opts = Array.isArray(qObj.options) ? qObj.options : [];
            const plan = qObj.intent && qObj.intent.kind === "plan-review" ? qObj.intent : null;
            const qWrap = card.createDiv("dsh-question-item");
            if (qObj.header) qWrap.createDiv("dsh-question-header").textContent = String(qObj.header);
            if (plan) qWrap.createDiv("dsh-question-intent").textContent = "📋 方案审阅 — 下方计划需你批准后才会执行";
            qWrap.createDiv("dsh-question-label").textContent = (qi + 1) + ". " + qText;
            if (qObj.detail) {
                const detailEl = qWrap.createDiv(plan ? "dsh-question-detail dsh-question-plan" : "dsh-question-detail");
                if (plan) void MarkdownRenderer.render(this.app, String(qObj.detail), detailEl, "", this);
                else detailEl.textContent = String(qObj.detail);
            }
            if (opts.length) {
                const optGroup = qWrap.createDiv("dsh-question-options");
                opts.forEach((opt) => {
                    const o = typeof opt === "string" ? { label: opt } : (opt || {});
                    const optLabel = o.label || o.value || String(opt);
                    const isApprove = !!(plan && plan.approve && optLabel === plan.approve);
                    const row = optGroup.createDiv("dsh-question-option" + (isApprove ? " is-approve" : ""));
                    const cb = row.createEl("input", {
                        attr: { type: multi ? "checkbox" : "radio", name: "q" + qi, value: optLabel }
                    });
                    cb.addEventListener("change", () => {
                        const sel = drafts[qi].selected;
                        const at = sel.indexOf(optLabel);
                        if (multi) {
                            if (cb.checked && at < 0) sel.push(optLabel);
                            else if (!cb.checked && at >= 0) sel.splice(at, 1);
                        } else {
                            sel.length = 0;
                            if (cb.checked) sel.push(optLabel);
                        }
                    });
                    const span = row.createSpan("dsh-question-option-text");
                    span.textContent = (isApprove ? "✓ " : "") + optLabel;
                    span.addEventListener("click", () => { cb.click(); });
                    if (o.description) {
                        const desc = row.createDiv("dsh-question-option-desc");
                        desc.textContent = String(o.description);
                        desc.addEventListener("click", () => { cb.click(); });
                        row.setAttribute("title", String(o.description));
                    }
                });
            }
            const customInput = qWrap.createEl("input", {
                cls: "dsh-native-input dsh-question-custom",
                attr: { type: "text", placeholder: "或输入自定义回答…" }
            });
            customInput.addEventListener("input", () => { drafts[qi].custom = customInput.value; });
        });
        const actions = card.createDiv("dsh-pending-actions");
        const ansBtn = actions.createEl("button", { cls: "dsh-btn mod-cta" });
        ansBtn.textContent = "回答";
        ansBtn.addEventListener("click", () => { onAnswer(questionAnswer(questions, drafts)); });
    }

    /** 回答超时后仍 pending 的提问（DSH 0.3.0 userQuestions/answer）。 */
    async answerContinuedQuestion(callId, answer) {
        try {
            await this.api.answerUserQuestion(this.sessionId, callId, answer);
            this._continuedQuestions = (this._continuedQuestions || []).filter((q) => q.callId !== callId);
            this.renderPendingCards();
        } catch (e) {
            new Notice("回答失败：" + (e && e.message ? e.message : String(e)));
        }
    }

    async answerApproval(key, outcome) {
        const entry = this.pending.get(key);
        if (!entry) return;
        const approvalId = key.slice(2);
        try {
            await this.api.respond(entry.rpcId, {
                sessionId: this.sessionId,
                approvalId,
                outcome,
            });
        } catch (e) {
            new Notice("审批回复失败：" + e.message);
        }
        this.clearPending(key);
    }

    /** 提交用户提问的答案。answer 必须是 {answers:[{id, selected:string[], custom?}]}
     *  （DSH 契约：selected 必须是数组、id 回显提问方给的 id。旧版拼成字符串会被服务端
     *  `[...answer.selected]` 拒绝：Error: answer.selected is not iterable）。 */
    async answerQuestion(key, answer) {
        const entry = this.pending.get(key);
        if (!entry) return;
        try {
            await this.api.respond(entry.rpcId, {
                sessionId: this.sessionId,
                answer,
            });
        } catch (e) {
            new Notice("回答失败：" + e.message);
        }
        this.clearPending(key);
    }
}

/* ====================================================================
 * 历史会话浏览器（Modal）
 * ================================================================== */
class HistoryModal extends Modal {
    constructor(app, view) {
        super(app);
        this.view = view;
    }
    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass("dsh-history-modal");
        const head = contentEl.createDiv("dsh-history-head");
        head.setText("历史会话");
        const search = contentEl.createEl("input", {
            cls: "dsh-history-search",
            attr: { placeholder: "搜索会话名 / ID…", type: "text" },
        });
        const list = contentEl.createDiv("dsh-history-list");
        const render = (q) => {
            list.empty();
            const all = this.view.sessions || [];
            const ql = (q || "").trim().toLowerCase();
            const filtered = all.filter((s) => {
                if (!ql) return true;
                const t = (s.title || "") + " " + (s.sessionId || "");
                return t.toLowerCase().includes(ql);
            });
            if (filtered.length === 0) {
                list.createDiv("dsh-history-empty").setText("无匹配会话");
                return;
            }
            for (const s of filtered) {
                const row = list.createDiv("dsh-history-row");
                const name = row.createDiv("dsh-history-name");
                name.setText(this.view._tabTitle(s));
                const meta = row.createDiv("dsh-history-meta");
                meta.setText(s.sessionId);
                if (s.sessionId === this.view.sessionId) row.addClass("is-current");
                row.addEventListener("click", () => {
                    this.view.openSessionAsTab(s.sessionId);
                    this.close();
                });
            }
        };
        search.addEventListener("input", () => render(search.value));
        // 自动聚焦搜索框
        setTimeout(() => { try { search.focus(); } catch (_e) {} }, 30);
        render("");
    }
    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}

/* ====================================================================
 * 设置页
 * ================================================================== */
class DshNativeSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }
    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl("h1", { text: "DeepSeek Harbor" });
        containerEl.createEl("p", {
            cls: "setting-item-description",
            text: "DeepSeek-Harness (DSH) 原生 Obsidian 侧边栏：在笔记库旁直接使用本地 DSH——流式对话、工具执行、笔记双链与附件桥接、会话管理、自动服务发现与自定义 HTTPS 连接。",
        });
        const os = require("os");
        const path = require("path");
        const defaultInstallDir = this.plugin.settings.installDir || path.join(os.homedir(), "deepseek-harness");

        // ===== 常用（人话在这：日常真正会动的几条）=====
        // 对齐 dsh-vscode 0.21.x：第一屏只放"看得懂、也能改"的设置；内部名/技术项
        // （启动命令、Vault 路径、安装目录、Token、版本指纹…）一律收进下方「高级」默认收起。
        new Setting(containerEl).setName("常用").setHeading();

        // 1) 安装状态放第一：这是唯一会让整个面板不可用的情况，坏了要能一键修
        new Setting(containerEl)
            .setName("DSH 安装状态")
            .setDesc("检查 DSH（@deepseek-ai/dsh）是否已安装；未安装时可一键克隆 + install。")
            .addButton((b) => b.setButtonText("重新检测").onClick(async () => {
                this._dshStatusEl.setText("检测中…");
                const r = detectDsh();
                this._dshStatus(r, defaultInstallDir);
            }))
            .addButton((b) => b.setButtonText("一键安装").onClick(async () => {
                const target = this.plugin.settings.installDir || path.join(os.homedir(), "deepseek-harness");
                this._dshStatusEl.setText("开始安装到 " + target + " …");
                new Notice("DSH 克隆开始（首次较慢，可能 1-5 分钟）", 0);
                const result = await installDsh(target, ({ phase, stream, text }) => {
                    if (phase) this._dshStatusEl.setText(phase);
                    else if (text && stream === "stderr") {
                        // git/pnpm 进度只取末尾几行，避免 statusEl 刷屏
                        const tail = text.trim().split("\n").slice(-1)[0].slice(0, 80);
                        if (tail) this._dshStatusEl.setText("… " + tail);
                    }
                }, this.plugin.settings.installUrl);
                this._dshStatusEl.setText(result.message);
                if (result.ok) {
                    new Notice("DSH 安装完成 ✓", 5000);
                    // 把配置自动填上
                    this.plugin.settings.startupCommand = "pnpm dsh web --port {port}";
                    this.plugin.settings.installDir = result.dir || target;
                    await this.plugin.saveSettings();
                    // 重新刷一下展示
                    this.display();
                } else {
                    new Notice("安装失败：" + result.message, 10000);
                }
            }));
        // 状态行（检测结果直接写在上面那一条的描述位）
        const statusRow = new Setting(containerEl).setName("状态").setDesc("");
        this._dshStatusEl = statusRow.descEl;
        this._dshStatusEl.style.fontFamily = "var(--font-monospace,monospace)";
        this._dshStatus(detectDsh(), defaultInstallDir);

        // 2.1) 自定义服务器地址 + 私有 CA（issue #3）：填了 serverUrl 就跳过本机发现，直连该地址。
        new Setting(containerEl)
            .setName("服务器地址（可选）")
            .setDesc("填了就连这个地址（如 https://100.64.0.10:3080），支持 https/wss 与私有 CA；留空则回退本机实例自动发现（兼容旧版 dsh web / 桌面版）。填了自定义地址时插件不会自动启动 DSH；未启动时面板会显示「启动 DSH」按钮，点击后按「高级 → 启动命令」在本机拉起。")
            .addText((t) => t.setPlaceholder("留空 = 自动发现本机实例").setValue(this.plugin.settings.serverUrl || "").onChange(async (v) => {
                this.plugin.settings.serverUrl = v.trim();
                await this.plugin.saveSettings();
                this.plugin.reloadTransport();
            }));
        new Setting(containerEl)
            .setName("CA 证书 PEM 路径（可选）")
            .setDesc("私有 CA 的 PEM 文件路径（如 mkcert 根证书 rootCA.pem），仅对 https/wss 生效；留空使用系统默认信任库。这里只需 CA 根证书，不需要填服务端 cert.pem/key.pem（由 DSH profile 的 webserver.tls 提供）。严格校验证书，不关闭 TLS 验证。" +
                (this.plugin.caError ? " ⚠ " + this.plugin.caError : ""))
            .addText((t) => t.setPlaceholder("留空 = 系统默认信任库").setValue(this.plugin.settings.caCertPath || "").onChange(async (v) => {
                this.plugin.settings.caCertPath = v.trim();
                await this.plugin.saveSettings();
                this.plugin.reloadTransport();
                this.display(); // 刷新 CA 读取错误提示
            }));
        // 2.2) DSH Web 双链增强（极简 profile 插件；不依赖 dsh-harness）
        new Setting(containerEl)
            .setName("DSH Web 双链增强（极简插件）")
            .setDesc("在 ~/.dsh/profiles/web 安装独立插件 dsh-obsidian-wikilink：DSH Web 页面里的 [[笔记]] / [[笔记|别名]] 渲染为可点击链接（点击用 obsidian:// 打开本仓库笔记，断链黄色标记）。启用/停用后需重启 DSH Web 生效。")
            .addToggle((t) => t.setValue(!!this.plugin.settings.dshWebWikilink).onChange(async (v) => {
                this.plugin.settings.dshWebWikilink = v;
                await this.plugin.saveSettings();
                const r = v ? await this.plugin.setupDshWebWikilink() : await this.plugin.teardownDshWebWikilink();
                if (r && r.ok) {
                    new Notice(v ? "已安装 DSH Web 双链增强，重启 DSH Web 后生效" : "已卸载 DSH Web 双链增强，重启 DSH Web 后生效");
                    if (r.warning) new Notice(r.warning, 8000);
                } else new Notice("操作失败：" + ((r && r.message) || "unknown"));
            }));
        // 4) 发送模式（mode）
        new Setting(containerEl)
            .setName("发送模式")
            .setDesc("session.prompt 的 mode：queue（追加排队）/ steer（打断当前轮，DSH 决定是插入还是转下一条）。")
            .addDropdown((d) =>
                d
                    .addOption("queue", "queue（默认，追加排队）")
                    .addOption("steer", "steer（打断/插队）")
                    .setValue(this.plugin.settings.mode || "queue")
                    .onChange(async (v) => {
                        this.plugin.settings.mode = v;
                        await this.plugin.saveSettings();
                    })
            );
        // 5) 收发开关
        new Setting(containerEl).setName("发送后自动打开面板").setDesc("从笔记发送文字到 DSH 后，自动打开/聚焦 DSH 面板查看回复。").addToggle((t) =>
            t.setValue(this.plugin.settings.openPanelOnSend).onChange(async (v) => {
                this.plugin.settings.openPanelOnSend = v;
                await this.plugin.saveSettings();
            })
        );
        new Setting(containerEl)
            .setName("导出 Markdown 保存位置")
            .setDesc("导出会话为 Markdown 时保存到 vault 内的这个文件夹（相对路径，如 05_工具/Ob进阶用法；留空 = DSH导出）。")
            .addText((t) =>
                t.setPlaceholder("DSH导出")
                    .setValue(this.plugin.settings.exportFolder || "")
                    .onChange(async (v) => {
                        this.plugin.settings.exportFolder = v.trim();
                        await this.plugin.saveSettings();
                    })
            );

        // ===== 快捷操作（是动作，不是设置项）=====
        new Setting(containerEl).setName("快捷操作").setHeading();
        new Setting(containerEl).setName("在浏览器打开 DSH").setDesc("用系统默认浏览器打开 DSH Web GUI（独立窗口，不受侧栏面板限制）。").addButton((b) =>
            b.setButtonText("打开").onClick(() => this.plugin.openDshInBrowser())
        );
        new Setting(containerEl).setName("重启 DSH 服务").setDesc("结束占用端口的 DSH 进程并重新启动：支持旧版 dsh web 与指向本机/Tailscale IP 的自定义 HTTPS 服务器；远程自定义服务器与桌面版 App 不杀端口，只重连/帮它打开。").addButton((b) =>
            b.setButtonText("重启").onClick(async () => {
                b.setDisabled(true);
                await this.plugin.restartService();
                b.setDisabled(false);
            })
        );
        new Setting(containerEl).setName("停止 DSH 服务").setDesc("关闭本机 DSH 进程（旧版 dsh web 或本机/Tailscale 自定义 HTTPS 服务器）；桌面版 App 与远程服务器不会关闭。").addButton((b) =>
            b.setButtonText("停止").onClick(async () => {
                b.setDisabled(true);
                await this.plugin.stopService();
                b.setDisabled(false);
            })
        );
        // ===== 高级：技术设置，默认收起（对齐 dsh-vscode 的「高级（服务器设置）」）=====
        // 说明：Obsidian 没有原生"折叠分组"，用 <details> 实现；代价是设置搜索命中
        // 高级项时不会自动展开（已知取舍，写在 docs 里）。
        const adv = containerEl.createEl("details", { cls: "dsh-advanced-settings" });
        adv.createEl("summary", { text: "高级（技术设置，通常不用动）" });
        const advBody = adv.createDiv("dsh-advanced-body");

        new Setting(advBody).setName("启动命令").setDesc("留空 = 自动探测本机 DSH 安装（推荐，跨机器可用）；也可手填，{port} 自动替换。必须以 vault 为 cwd 启动（见 AGENTS.md）。自定义服务器的「启动 DSH」按钮与「重启 DSH 服务」也使用此命令；TLS 证书/私钥由 DSH profile 提供，无需在此填写。").addText((t) =>
            t.setPlaceholder("留空 = 自动探测").setValue(this.plugin.settings.startupCommand).onChange(async (v) => {
                this.plugin.settings.startupCommand = v;
                await this.plugin.saveSettings();
            })
        );
        new Setting(advBody).setName("Vault 路径").setDesc("留空 = 当前 Obsidian 仓库根目录（推荐；默认工作区就是它）。只在要把 DSH 工作区绑到另一个 Obsidian vault 时填（目录须含 .obsidian）。").addText((t) =>
            t.setPlaceholder(this.plugin.app.vault.adapter.basePath).setValue(this.plugin.settings.vaultPath).onChange(async (v) => {
                this.plugin.settings.vaultPath = v.trim();
                await this.plugin.saveSettings();
            })
        );
        new Setting(advBody)
            .setName("安装目标目录")
            .setDesc("一键安装克隆到此目录。留空用 ~/deepseek-harness。")
            .addText((t) =>
                t.setPlaceholder(defaultInstallDir).setValue(this.plugin.settings.installDir).onChange(async (v) => {
                    this.plugin.settings.installDir = v.trim();
                    await this.plugin.saveSettings();
                })
            );
        new Setting(advBody).setName("启动等待时间").setDesc("自动启动后等待服务就绪的最长时间（当前 " + Math.round(this.plugin.settings.readyTimeoutMs / 1000) + " 秒）；首次启动可能需 1–2 分钟。").addSlider((s) =>
            s.setLimits(60, 600, 30).setValue(Math.round(this.plugin.settings.readyTimeoutMs / 1000)).onChange(async (v) => {
                this.plugin.settings.readyTimeoutMs = v * 1000;
                await this.plugin.saveSettings();
                this.plugin.serviceManager.opts = this.plugin.getServiceOpts();
            })
        );
        new Setting(advBody).setName("进程独立常驻").setDesc("开启后，插件启动的 DSH 进程在 Obsidian 退出后继续运行（默认关：随 Obsidian 退出而终止）。").addToggle((t) =>
            t.setValue(this.plugin.settings.detached).onChange(async (v) => {
                this.plugin.settings.detached = v;
                await this.plugin.saveSettings();
                this.plugin.serviceManager.opts = this.plugin.getServiceOpts();
            })
        );
        new Setting(advBody).setName("安装地址").setDesc("克隆 DSH 的仓库地址；国内网络受限时可换代理镜像（如 https://gh-proxy.com/https://github.com/deepseek-ai/deepseek-harness.git）。").addText((t) =>
            t.setPlaceholder(DEFAULT_DSH_REPO_URL).setValue(this.plugin.settings.installUrl).onChange(async (v) => {
                this.plugin.settings.installUrl = v.trim() || DEFAULT_DSH_REPO_URL;
                await this.plugin.saveSettings();
            })
        );
        new Setting(advBody).setName("鉴权 Token（兜底）").setDesc("DSH 0.1.2+ 需要鉴权。正常留空：插件自动从 ~/.dsh/.credentials.yaml 铸永久 cookie。仅在自动鉴权失败时，把浏览器地址栏里的启动 token 粘到这里。").addText((t) =>
            t.setPlaceholder("留空 = 自动铸 cookie").setValue(this.plugin.settings.authToken).onChange(async (v) => {
                this.plugin.settings.authToken = v.trim();
                await this.plugin.saveSettings();
                if (this.plugin.auth) this.plugin.auth.invalidate(); // 下次请求重走鉴权链
            })
        );
        // 版本指纹（只读）：回答"Obsidian 到底加载到哪一版 main.js"——以前这条在最顶上占位，
        // 现在归入高级（日常不需要看，排障才要）。
        new Setting(advBody)
            .setName("插件版本")
            .setDesc("当前加载的 main.js 构建标识（版本号取自 manifest + 加载时间；反馈问题时对照用）。")
            .addText((t) => t.setValue((this.plugin && this.plugin._buildTag) || "?").setDisabled(true));
    }

    _dshStatus(r, defaultInstallDir) {
        if (!this._dshStatusEl) return;
        if (r.found) {
            this._dshStatusEl.setText(
                "✓ 已找到 (" + r.kind + ")：" + (r.dir || "PATH") +
                "\n启动命令：" + r.startupCommand +
                (r.startupCwd ? "\ncwd：" + r.startupCwd : "")
            );
        } else {
            this._dshStatusEl.setText(
                "✗ " + r.message +
                "\n点击上方「一键安装」将克隆到：" + defaultInstallDir
            );
        }
    }
}

/* ====================================================================
 * 插件主类
 * ================================================================== */
/* ==== DSH-WEB-WIKILINK（v0.7.19）：极简 DSH Web 双链增强 profile 插件（不依赖 dsh-harness） ==== */
const DSH_WIKILINK_PLUGIN_ID = "dsh-obsidian-wikilink";

/** 浏览器端脚本：在 DSH Web 页面把 [[target|alias]] / [[target]] 渲染为可点链接，点击用 obsidian:// 打开。
 *  被 buildDshWikilinkIndexMjs 序列化后注入 index.html（不访问 Node API）。 */
function dshWikilinkClientBoot(cfg) {
    if (window.__DSH_OBSIDIAN_WIKILINK__) return;
    window.__DSH_OBSIDIAN_WIKILINK__ = true;
    var CFG = cfg || {};
    var VAULT = String(CFG.vault || "");
    var ROOT = String(CFG.root || "");
    var notes = Array.isArray(CFG.notes) ? CFG.notes : [];
    var exact = new Map();
    var base = new Map();
    for (var i = 0; i < notes.length; i++) {
        var rel = String(notes[i] || "").replace(/\\/g, "/");
        var key = rel.toLowerCase().replace(/\.md$/i, "");
        if (!key) continue;
        exact.set(key, rel);
        var bn = key.split("/").pop();
        if (bn && !base.has(bn)) base.set(bn, rel);
    }
    function resolve(target) {
        var raw = String(target == null ? "" : target).trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (!raw) return null;
        var k = raw.toLowerCase().replace(/\.md$/i, "");
        if (exact.has(k)) return exact.get(k);
        var b = k.split("/").pop();
        return b && base.has(b) ? base.get(b) : null;
    }
    function skipEl(el) {
        for (var n = el; n && n !== document.body; n = n.parentElement) {
            var tag = (n.tagName || "").toLowerCase();
            if (tag === "code" || tag === "pre" || tag === "script" || tag === "style" || tag === "textarea" || tag === "input" || tag === "a") return true;
            if (n.isContentEditable) return true;
            if (n.classList && (n.classList.contains("dsh-wikilink") || n.classList.contains("dsh-obsidian-wikilink"))) return true;
        }
        return false;
    }
    function ensureStyle() {
        try {
            if (document.getElementById("dsh-owl-css")) return;
            var st = document.createElement("style");
            st.id = "dsh-owl-css";
            st.textContent = ".dsh-wikilink{color:var(--link-color,var(--text-accent,#7b6cd9));text-decoration:underline;text-underline-offset:2px;cursor:pointer}"
                + ".dsh-wikilink:hover{opacity:.85}"
                + ".dsh-wikilink.is-unresolved{color:var(--link-unresolved-color,#d9b156);text-decoration-style:dashed;opacity:var(--link-unresolved-opacity,.9)}";
            document.head.appendChild(st);
        } catch (_e) { /* ignore */ }
    }
    var WIKILINK_RE = /\[\[([^\[\]\n|]{1,200})(?:\|([^\[\]\n]{1,200}))?\]\]/g;
    function replaceNode(node) {
        try {
            var s = node.nodeValue || "";
            WIKILINK_RE.lastIndex = 0;
            var frag = document.createDocumentFragment();
            var last = 0;
            var m;
            var count = 0;
            while ((m = WIKILINK_RE.exec(s))) {
                if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
                var target = String(m[1] || "").trim();
                var label = (m[2] && m[2].trim()) || target;
                var filePart = target.split("#")[0].split("^")[0].trim();
                var resolved = resolve(filePart);
                var a = document.createElement("a");
                a.className = "dsh-wikilink" + (resolved ? "" : " is-unresolved");
                a.setAttribute("data-wikilink", target);
                a.setAttribute("data-file", resolved || filePart);
                a.setAttribute("title", resolved ? target : target + "（未找到笔记）");
                a.textContent = label;
                frag.appendChild(a);
                count++;
                last = m.index + m[0].length;
            }
            if (!count) return;
            if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
            if (node.parentNode) node.parentNode.replaceChild(frag, node);
        } catch (_e) { /* ignore */ }
    }
    function refreshExisting(root) {
        try {
            if (!root || !root.querySelectorAll) return;
            var list = root.querySelectorAll ? root.querySelectorAll(".dsh-wikilink") : [];
            for (var j = 0; j < list.length; j++) {
                var a = list[j];
                if (a.hasAttribute && a.hasAttribute("data-file")) continue;
                var t = a.getAttribute("data-wikilink") || a.textContent || "";
                var filePart = String(t).split("#")[0].split("^")[0].trim();
                var resolved = resolve(filePart);
                a.setAttribute("data-file", resolved || filePart);
                if (resolved) a.classList.remove("is-unresolved");
                else a.classList.add("is-unresolved");
            }
        } catch (_e) { /* ignore */ }
    }
    function annotate(root) {
        try {
            if (!root || skipEl(root)) return;
            refreshExisting(root);
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
            var batch = [];
            var n;
            while ((n = walker.nextNode())) {
                var s = n.nodeValue;
                if (!s || s.indexOf("[[") < 0 || s.length > 4000) continue;
                if (skipEl(n.parentNode)) continue;
                WIKILINK_RE.lastIndex = 0;
                if (!WIKILINK_RE.test(s)) continue;
                batch.push(n);
            }
            for (var k = 0; k < batch.length; k++) replaceNode(batch[k]);
        } catch (_e) { /* ignore */ }
    }
    document.addEventListener("click", function (e) {
        var el = e.target;
        while (el && el !== document.body) {
            if (el.classList && el.classList.contains("dsh-wikilink")) {
                e.preventDefault();
                e.stopPropagation();
                var target = el.getAttribute("data-wikilink") || el.textContent || "";
                var file = el.getAttribute("data-file") || "";
                var filePart = String(file || target).split("#")[0].split("^")[0].trim();
                var rel = resolve(filePart);
                var uri;
                if (rel) {
                    uri = "obsidian://open?vault=" + encodeURIComponent(VAULT) + "&file=" + encodeURIComponent(rel.replace(/\.md$/i, ""));
                } else if (VAULT) {
                    uri = "obsidian://new?vault=" + encodeURIComponent(VAULT) + "&file=" + encodeURIComponent(filePart || target);
                } else if (ROOT) {
                    uri = "obsidian://open?path=" + encodeURIComponent(ROOT + "/" + (rel || filePart || target));
                }
                if (uri) {
                    try {
                        var a = document.createElement("a");
                        a.href = uri;
                        a.style.display = "none";
                        document.body.appendChild(a);
                        a.click();
                        setTimeout(function () { try { a.remove(); } catch (_e2) {} }, 150);
                    } catch (_e3) { /* ignore */ }
                }
                return;
            }
            el = el.parentElement;
        }
    }, true);
    var dirty = [];
    var timer = null;
    function mark(n) {
        if (!n) return;
        if (dirty.indexOf(n) < 0) dirty.push(n);
        if (timer !== null) return;
        timer = setTimeout(function () {
            timer = null;
            var list = dirty.slice();
            dirty.length = 0;
            for (var q = 0; q < list.length; q++) {
                try { if (list[q].isConnected !== false) annotate(list[q]); } catch (_e) { /* ignore */ }
            }
        }, 150);
    }
    function start() {
        ensureStyle();
        annotate(document.body);
        try {
            var obs = new MutationObserver(function (recs) {
                for (var r = 0; r < recs.length; r++) {
                    var rc = recs[r];
                    if (rc.type === "characterData") { mark(rc.target && rc.target.parentNode); continue; }
                    for (var z = 0; z < rc.addedNodes.length; z++) {
                        var nd = rc.addedNodes[z];
                        if (!nd) continue;
                        if (nd.nodeType === 1) mark(nd);
                        else if (nd.nodeType === 3) mark(nd.parentNode);
                    }
                }
            });
            obs.observe(document.body, { childList: true, subtree: true, characterData: true });
        } catch (_e) { /* ignore */ }
    }
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start);
}

/** 生成 profile 插件 index.mjs：tapIndex 把客户端脚本 + 当前 vault 笔记列表注入 DSH Web 页面。 */
function buildDshWikilinkIndexMjs() {
    const bootSrc = JSON.stringify(dshWikilinkClientBoot.toString());
    return [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'import { fileURLToPath } from "node:url";',
        '',
        'export const name = "' + DSH_WIKILINK_PLUGIN_ID + '";',
        'const HERE = path.dirname(fileURLToPath(import.meta.url));',
        'const CLIENT_BOOT = ' + bootSrc + ';',
        '',
        'function readConfig() {',
        '    try { return JSON.parse(fs.readFileSync(path.join(HERE, "config.json"), "utf8")); } catch (_e) { return null; }',
        '}',
        'let noteCache = { at: 0, root: "", notes: [] };',
        'function listNotes(root) {',
        '    const now = Date.now();',
        '    if (noteCache.root === root && now - noteCache.at < 30000) return noteCache.notes;',
        '    const notes = [];',
        '    const walk = (dir, rel) => {',
        '        let entries;',
        '        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }',
        '        for (const ent of entries) {',
        '            if (ent.name.startsWith(".")) continue;',
        '            const r = rel ? rel + "/" + ent.name : ent.name;',
        '            if (ent.isDirectory()) walk(path.join(dir, ent.name), r);',
        '            else if (/\\.md$/i.test(ent.name)) notes.push(r);',
        '        }',
        '    };',
        '    walk(root, "");',
        '    noteCache = { at: now, root, notes };',
        '    return notes;',
        '}',
        'export function apply(ctx) {',
        '    try {',
        '        ctx.inject(["webServer"], (httpCtx) => {',
        '            httpCtx.effect(() => httpCtx.webServer.tapIndex((html) => {',
        '                try {',
        '                    const cfg = readConfig();',
        '                    if (!cfg || !cfg.vaultRoot) return html;',
        '                    const notes = listNotes(cfg.vaultRoot);',
        '                    const data = { vault: cfg.vaultName || "", root: String(cfg.vaultRoot).replace(/\\\\/g, "/"), notes };',
        '                    const payload = JSON.stringify(data).replace(/</g, "\\\\u003c");',
        '                    const tag = \'<script data-dsh-obsidian-wikilink="1">(\' + CLIENT_BOOT + \')(\' + payload + \');</script>\';',
        '                    return html.includes("<head>") ? html.replace("<head>", "<head>" + tag) : tag + html;',
        '                } catch (_e) { return html; }',
        '            }), "dsh-obsidian-wikilink: index inject");',
        '        });',
        '    } catch (_e) { /* ignore */ }',
        '}',
        '',
    ].join("\n");
}

function buildDshWikilinkPackageJson() {
    return JSON.stringify({
        name: DSH_WIKILINK_PLUGIN_ID,
        version: "1.0.0",
        private: true,
        type: "module",
        main: "./index.mjs",
        exports: {
            ".": "./index.mjs",
            "./package.json": "./package.json",
        },
    }, null, 2) + "\n";
}

/** 在 cordis.patch.yml 里增删 dsh-obsidian-wikilink 的 insert 条目（幂等，保留原换行风格）。 */
function patchCordisWikilink(text, enabled) {
    const src = String(text == null ? "" : text);
    const crlf = /\r\n/.test(src);
    let s = src.replace(/\r\n/g, "\n");
    const re = /(?:^|\n)- insert:\n    - id: dsh-obsidian-wikilink\n      name: dsh-obsidian-wikilink\n?/g;
    s = s.replace(re, "\n");
    s = s.replace(/\n{3,}/g, "\n\n");
    if (enabled) {
        s = s.replace(/\s+$/, "");
        const block = "- insert:\n    - id: dsh-obsidian-wikilink\n      name: dsh-obsidian-wikilink";
        s = (s ? s + "\n\n" : "") + block + "\n";
    }
    return crlf ? s.replace(/\n/g, "\r\n") : s;
}

/** 在 web profile 的 package.json 中声明/移除本地 wikilink 插件依赖（幂等；保留换行风格）。
 *  这样 pnpm install / prune 会保留 node_modules 中的 link，而不是只靠手工 junction。 */
function updateProfileWikilinkDependency(profileDir, enabled) {
    const fsMod = require("fs");
    const pathMod = require("path");
    const pkgPath = pathMod.join(profileDir, "package.json");
    let raw = "";
    try { raw = fsMod.readFileSync(pkgPath, "utf8"); } catch (_e) { raw = ""; }
    let pkg = null;
    if (raw) { try { pkg = JSON.parse(raw); } catch (_e) { pkg = null; } }
    if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) pkg = { name: "dsh-profile-web", private: true };
    if (!pkg.dependencies || typeof pkg.dependencies !== "object" || Array.isArray(pkg.dependencies)) pkg.dependencies = {};
    const spec = "link:./" + DSH_WIKILINK_PLUGIN_ID;
    let changed = false;
    if (enabled) {
        if (pkg.dependencies[DSH_WIKILINK_PLUGIN_ID] !== spec) { pkg.dependencies[DSH_WIKILINK_PLUGIN_ID] = spec; changed = true; }
    } else if (Object.prototype.hasOwnProperty.call(pkg.dependencies, DSH_WIKILINK_PLUGIN_ID)) {
        delete pkg.dependencies[DSH_WIKILINK_PLUGIN_ID];
        changed = true;
    }
    if (changed) {
        let out = JSON.stringify(pkg, null, 2) + "\n";
        if (raw.includes("\r\n")) out = out.replace(/\n/g, "\r\n");
        fsMod.writeFileSync(pkgPath, out, "utf8");
    }
    return { changed, packageJsonPath: pkgPath };
}

/** 安装/更新极简 DSH Web 双链增强 profile 插件（写文件 + node_modules 链接 + package.json 依赖 + cordis.patch.yml 条目）。 */
function installDshWikilinkPlugin(profileDir, vaultRoot, vaultName) {
    const fsMod = require("fs");
    const pathMod = require("path");
    const pluginDir = pathMod.join(profileDir, DSH_WIKILINK_PLUGIN_ID);
    const nodeModules = pathMod.join(profileDir, "node_modules");
    const linkPath = pathMod.join(nodeModules, DSH_WIKILINK_PLUGIN_ID);
    fsMod.mkdirSync(pluginDir, { recursive: true });
    fsMod.mkdirSync(nodeModules, { recursive: true });
    const files = {
        "package.json": buildDshWikilinkPackageJson(),
        "index.mjs": buildDshWikilinkIndexMjs(),
        "config.json": JSON.stringify({ vaultName: vaultName || "", vaultRoot: vaultRoot || "" }, null, 2) + "\n",
    };
    for (const [name, content] of Object.entries(files)) {
        fsMod.writeFileSync(pathMod.join(pluginDir, name), content, "utf8");
    }
    // node_modules 链接：优先 junction/symlink，失败则复制文件（保证 DSH 能 resolve 模块）
    try {
        let st = null;
        try { st = fsMod.lstatSync(linkPath); } catch (_e) { st = null; }
        if (st) {
            if (st.isSymbolicLink() || st.isFile()) fsMod.unlinkSync(linkPath);
            else fsMod.rmSync(linkPath, { recursive: true, force: true });
        }
        try {
            fsMod.symlinkSync(pluginDir, linkPath, process.platform === "win32" ? "junction" : "dir");
        } catch (_e) {
            fsMod.mkdirSync(linkPath, { recursive: true });
            for (const [name, content] of Object.entries(files)) {
                fsMod.writeFileSync(pathMod.join(linkPath, name), content, "utf8");
            }
        }
    } catch (_e) { /* node_modules 链接失败不阻塞主流程 */ }
    const patchPath = pathMod.join(profileDir, "cordis.patch.yml");
    let patchText = "";
    try { patchText = fsMod.readFileSync(patchPath, "utf8"); } catch (_e) { patchText = ""; }
    const nextPatch = patchCordisWikilink(patchText, true);
    if (nextPatch !== patchText) fsMod.writeFileSync(patchPath, nextPatch, "utf8");
    let dep = { changed: false, packageJsonPath: pathMod.join(profileDir, "package.json") };
    try { dep = updateProfileWikilinkDependency(profileDir, true); } catch (_e) { /* 依赖声明失败不阻塞主流程 */ }
    return { ok: true, dir: pluginDir, patchPath, packageJsonPath: dep.packageJsonPath, depsChanged: dep.changed };
}

/** 卸载极简 DSH Web 双链增强 profile 插件（删文件/链接/patch 条目）。 */
function uninstallDshWikilinkPlugin(profileDir) {
    const fsMod = require("fs");
    const pathMod = require("path");
    const pluginDir = pathMod.join(profileDir, DSH_WIKILINK_PLUGIN_ID);
    const linkPath = pathMod.join(profileDir, "node_modules", DSH_WIKILINK_PLUGIN_ID);
    for (const target of [linkPath, pluginDir]) {
        try {
            const st = fsMod.lstatSync(target);
            if (st.isSymbolicLink() || st.isFile()) fsMod.unlinkSync(target);
            else fsMod.rmSync(target, { recursive: true, force: true });
        } catch (_e) { /* 不存在 */ }
    }
    const patchPath = pathMod.join(profileDir, "cordis.patch.yml");
    try {
        const patchText = fsMod.readFileSync(patchPath, "utf8");
        const nextPatch = patchCordisWikilink(patchText, false);
        if (nextPatch !== patchText) fsMod.writeFileSync(patchPath, nextPatch, "utf8");
    } catch (_e) { /* patch 不存在 */ }
    let depChanged = false;
    try { depChanged = updateProfileWikilinkDependency(profileDir, false).changed; } catch (_e) { /* ignore */ }
    return { ok: true, patchPath, depsChanged: depChanged };
}

class DshNativePlugin extends Plugin {
    /** 读取 CA 证书 PEM：空路径返回 null；不可读/非 PEM 时给出明确 Notice 并返回 null（回退系统信任库）。 */
    loadCaCertificate() {
        this.caError = "";
        const raw = String(this.settings.caCertPath || "").trim();
        if (!raw) return null;
        try {
            const pem = fs.readFileSync(raw, "utf8");
            if (/-----BEGIN CERTIFICATE-----/.test(pem)) return pem;
            this.caError = "CA 证书文件不含 PEM 证书：" + raw;
        } catch (e) {
            this.caError = "读取 CA 证书失败：" + raw + "（" + (e && e.message ? e.message : String(e)) + "）";
        }
        new Notice("[DSH] " + this.caError, 8000);
        return null;
    }

    /** 按当前设置重算 activeBaseUrl / CA，并同步到 api / auth / serviceManager。
     *  返回 true 表示地址或 CA 变了（调用方应重连）。 */
    applyTransportConfig() {
        const rawUrl = String(this.settings.serverUrl || "").trim();
        const custom = normalizeServerUrl(rawUrl);
        if (rawUrl && !custom) {
            new Notice("[DSH] 服务器地址无效（需 http:// 或 https:// 开头）：" + rawUrl, 8000);
        }
        const prevBase = this.activeBaseUrl;
        const prevCa = this._appliedCa;
        this.caPem = this.loadCaCertificate();
        this.activeBaseUrl = custom || `http://127.0.0.1:${this.activePort || this.settings.port}`;
        if (custom) this.activeKind = "custom";
        else if (this.activeKind === "custom") this.activeKind = "legacy";
        this._appliedCa = this.caPem || null;
        if (this.api) {
            this.api.baseUrl = this.activeBaseUrl;
            this.api.ca = this.caPem;
        }
        if (this.auth) {
            this.auth.opts.ca = this.caPem;
            if (prevBase !== this.activeBaseUrl || prevCa !== this._appliedCa) this.auth.invalidate();
        }
        if (this.serviceManager) this.serviceManager.opts = this.getServiceOpts();
        return prevBase !== this.activeBaseUrl || prevCa !== this._appliedCa;
    }

    /** 设置页改地址/CA 后调用：配置变了就断开并按新地址重连。 */
    reloadTransport() {
        if (!this.applyTransportConfig()) return;
        this.closeDshWs();
        if (normalizeServerUrl(this.settings.serverUrl)) void this.detectAndConnect();
        else void this.resolveActiveInstance().then(() => this.detectAndConnect());
    }

    async setupDshWebWikilink() {
        try {
            const profileDir = path.join(os.homedir(), ".dsh", "profiles", "web");
            const vaultRoot = this.app && this.app.vault && this.app.vault.adapter ? this.app.vault.adapter.basePath : "";
            const vaultName = this.app && this.app.vault && this.app.vault.getName ? this.app.vault.getName() : path.basename(vaultRoot || "");
            const r = installDshWikilinkPlugin(profileDir, vaultRoot, vaultName);
            if (!r.ok) return r;
            // 若 profile 的 package.json/锁文件尚未包含依赖声明，执行一次 pnpm install 让 lockfile 与 node_modules 同步
            let lockText = "";
            try { lockText = fs.readFileSync(path.join(profileDir, "pnpm-lock.yaml"), "utf8"); } catch (_e) { lockText = ""; }
            const needInstall = !!r.depsChanged || (fs.existsSync(path.join(profileDir, "package.json")) && !lockText.includes(DSH_WIKILINK_PLUGIN_ID));
            if (needInstall && hasBin("pnpm")) {
                const pr = await spawnStep("pnpm", ["install", "--prefer-offline"], { cwd: profileDir, timeout: INSTALL_TIMEOUT_MS, shell: process.platform === "win32" });
                if (!pr.ok) {
                    return { ...r, ok: true, warning: "插件已写入且依赖已声明，但 pnpm install 失败，已回退本地链接：" + String(pr.err || pr.out || "").slice(0, 300) };
                }
                r.depsInstalled = true;
            }
            return r;
        } catch (e) {
            return { ok: false, message: e && e.message ? e.message : String(e) };
        }
    }

    async teardownDshWebWikilink() {
        try {
            const profileDir = path.join(os.homedir(), ".dsh", "profiles", "web");
            const r = uninstallDshWikilinkPlugin(profileDir);
            if (hasBin("pnpm") && fs.existsSync(path.join(profileDir, "package.json"))) {
                await spawnStep("pnpm", ["install", "--prefer-offline"], { cwd: profileDir, timeout: INSTALL_TIMEOUT_MS, shell: process.platform === "win32" });
            }
            return r;
        } catch (e) {
            return { ok: false, message: e && e.message ? e.message : String(e) };
        }
    }

    async onload() {
        try { document.querySelectorAll(".dsh-native-send-btn, .dsh-chat-quote-btn").forEach((el) => el.remove()); } catch (_e) { /* ignore */ }
        await this.loadSettings();
        // activePort/activeKind：本次会话实际连接的实例（由 resolveActiveInstance() 探活后写定）。
        // 先给个临时值（旧版端口），boot() 会先探活再改。
        this.activePort = this.settings.port;
        this.activeKind = "legacy";
        this.caPem = this.loadCaCertificate();
        this._appliedCa = this.caPem || null;
        const customUrl = normalizeServerUrl(this.settings.serverUrl);
        if (String(this.settings.serverUrl || "").trim() && !customUrl) {
            new Notice("[DSH] 服务器地址无效（需 http:// 或 https:// 开头）：" + this.settings.serverUrl, 8000);
        }
        this.activeBaseUrl = customUrl || `http://127.0.0.1:${this.settings.port}`;
        if (customUrl) this.activeKind = "custom";
        this.api = new DshApi(this.activeBaseUrl, { ca: this.caPem });
        this.serviceManager = new ServiceManager(this.getServiceOpts());
        // v012 鉴权链：手动 token（设置项）→ 铸 cookie（credentials 持久密钥）→ 日志 token
        this.auth = new DshAuth({
            home: process.env.USERPROFILE || process.env.HOME || "",
            getManualToken: () => (this.settings && this.settings.authToken) || "",
            ca: this.caPem,
        });
        this.api.bindAuth(this.auth);
        this.flavor = "legacy"; // 当前协议代（detectAndConnect 会刷新）
        this._detectPromise = null; // 在途的协议探测（并发调用复用它，见 detectAndConnect）

        // === 版本指纹（用于诊断"Obsidian 是否加载到新版 main.js"） ===
        // v0.7.6：版本号**从 manifest 派生**，不再硬编码。旧实现写死 "v0.7.0"，
        // 于是装的是 0.7.5、设置页与 last_loaded.txt 却都显示 v0.7.0——
        // 指纹本身成了误导源（对齐 dsh-vscode 0.21.1：身份标识必须反映真实构建）。
        const BUILD_TAG = "dsh-native-v" + ((this.manifest && this.manifest.version) || "0") + "-" + new Date().toISOString();
        console.log("[dsh-native] BUILD_TAG =", BUILD_TAG);
        try {
            require("fs").writeFileSync(
                require("path").join(this.app.vault.adapter.basePath, ".obsidian", "plugins", this.manifest.id, "last_loaded.txt"),
                BUILD_TAG + "\n",
                "utf8"
            );
        } catch (e) { /* ignore */ }
        this._buildTag = BUILD_TAG;

        // ===== WebSocket 事件流状态 + 订阅（主进程级手写 WS 客户端，规避 Chromium 全局 WS 的 Origin 信任拦截） =====
        this.wsConnected = false;
        this.wsFrameCount = 0;
        this.wsChunkCount = 0;
        this.wsReconnectCount = 0;
        this.wsLastFrameTypes = []; // 最近若干帧的 payload.type
        this.wsCloseReason = null; // 最近一次 close 的 code/reason
        this.eventSubs = new Set(); // 收到每条帧时回调
        this.statusSubs = new Set(); // ws 状态变化时回调（立即拿到 getWsStatus）
        this._wsReconnectTimer = null;
        this.ws = null;
        // 协议探测 + WS 桥接（v012→remote.mux 帧协议；legacy→events.mux 原路径）
        this.detectAndConnect();

        this.registerView(VIEW_TYPE, (leaf) => new DshNativeView(leaf, this));

        try { if (typeof addIcon === "function") addIcon("dsh-whale", DSH_WHALE_SVG); } catch (_e) { /* 图标注册失败回退内置 */ }
        this.addRibbonIcon("dsh-whale", "打开 DeepSeek Harness", () => this.activateView());
        this.addCommand({ id: "open-panel", name: "打开面板", callback: () => this.activateView() });
        this.addCommand({ id: "restart-service", name: "重启 DSH 服务", callback: () => this.restartService() });
        this.addCommand({
            id: "open-in-browser",
            name: "在浏览器打开 DSH",
            callback: () => this.openDshInBrowser(),
        });
        this.addCommand({
            id: "send-note-to-dsh",
            name: "发送当前笔记到 DSH",
            callback: () => this.sendCurrentNote(),
        });
        this.addCommand({
            id: "attach-active-context",
            name: "引用选区/笔记到 DSH（Alt+K）",
            callback: () => {
                const view = this.getView();
                if (!view) { new Notice("请先打开 DSH 面板"); return; }
                view.attachActiveContext();
            },
        });

        this.addSettingTab(new DshNativeSettingTab(this.app, this));

        // 已启用 DSH Web 双链增强：每次加载同步最新 index.mjs / config.json（vault 路径或笔记列表变化）
        if (this.settings.dshWebWikilink) { void this.setupDshWebWikilink(); }

        // 笔记编辑器选区右键 → 引用到 DSH 输入框（只注入位置行：文件 + 行:列 + 字数，不含原文，由 DSH 自行读取）
        try {
            this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor) => {
                const sel = editor && editor.getSelection ? editor.getSelection() : "";
                if (!sel || !sel.trim()) return;
                menu.addItem((item) => item.setTitle("引用到 DSH 输入框").setIcon("quote").onClick(() => {
                    const view = this.getView();
                    if (!view) { new Notice("请先打开 DSH 面板"); return; }
                    const active = this.app.workspace.getActiveFile && this.app.workspace.getActiveFile();
                    if (!active || !active.path) { new Notice("无法获取当前笔记路径"); return; }
                    let from = null, to = null;
                    try {
                        from = editor.getCursor ? editor.getCursor("from") : null;
                        to = editor.getCursor ? editor.getCursor("to") : null;
                    } catch (_e) { /* fallback below */ }
                    if (!from || !to) { new Notice("无法获取选区行:列"); return; }
                    const chars = Array.from(String(sel).trim()).length;
                    view.insertReferenceToInput(formatNoteReference(active.path, noteAliasOf(this.app, active), from, to, chars));
                }));
            }));
        } catch (_e) { /* 非致命 */ }
    }

    onunload() {
        try { document.querySelectorAll(".dsh-native-send-btn, .dsh-chat-quote-btn").forEach((el) => el.remove()); } catch (_e) { /* ignore */ }
        this.closeDshWs();
        this.serviceManager.dispose();
    }

    /* ========== WebSocket 事件流桥接（主进程级，手写 WS 客户端） ==========
     * DSH 的 /api/events.mux 是 WebSocket upgrade 端点（普通 GET 返回 426）。
     * 不能用全局 `new WebSocket()`：Obsidian/Chromium 的 WebSocket 自动带页面
     * Origin 头，与 Host 127.0.0.1:3080 不匹配，被 DSH 的 isTrustedApiRequest
     * 信任检查拒绝（403 → 客户端看到 1006）。
     * 这里用 Node 内置 http/crypto 手写 WS 客户端：握手时不带 Origin（或带匹配的
     * Origin），通过信任检查；再自行解析 WS 帧（服务端帧未 mask、单文本帧）。
     * 帧解析与重连自控，view 层订阅接口不变。
     * ================================================= */
    /** 协议探测 → 铸 cookie → 建流。**返回探测结果**（null = 没拿到协议响应）。
     *  在途调用复用同一个 promise：旧的 `if (this._detecting) return` 会让并发调用拿到
     *  undefined 就继续往下跑 —— boot() 正是在探测还没完成时就去调 API，于是在**需要鉴权的
     *  桌面版**上撞 `workspace.list HTTP 401`（flavor 还是 legacy、走一元 /api/、也没 cookie）。
     *  2026-10-08 实测：这正是 0.7.7 之后"连上了但仍初始化失败"的根因。 */
    async detectAndConnect() {
        if (this._detectPromise) return this._detectPromise;
        this._detectPromise = this._detectAndConnectOnce().finally(() => { this._detectPromise = null; });
        return this._detectPromise;
    }

    /** 等 DSH 鉴权服务真正就绪。DSH 启动期 HTTP 端口先监听，host-authentication-token 稍后才注册
     *  provider（隔离最小 profile 实测 ~2.5s）；窗口内即使 cookie 正确也返回 HTTP 401。
     *  这里在「建连阶段」用已铸 cookie 打 session/list，HTTP 200 才算就绪；401/403/503/网络错误
     *  按 250ms 轮询重试，最长 20s。返回 false 时写 _authWaitStatus 供上层给出可诊断的消息。
     *  与请求期的 401 重铸一次分开：运行中真正的凭据失效仍然快速报错，不拖 20 秒。 */
    async waitForAuthReady(base, timeoutMs = 20000) {
        this._authWaitStatus = 0;
        if (!this.auth || !this.auth.cookie) return false;
        const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 30000);
        while (Date.now() < deadline) {
            try {
                const resp = await withTimeout(dshRequest({
                    url: `${base}/api/session/list`,
                    method: "POST",
                    contentType: "application/json",
                    body: JSON.stringify({ type: "client-request", rpcId: rpcId(), method: "session/list", payload: { args: {} } }),
                    throw: false,
                    headers: { accept: "application/json", ...this.auth.cookieHeader() },
                }, this.caPem), 3000);
                this._authWaitStatus = resp.status;
                if (resp.status === 200) return true;
                if (resp.status !== 401 && resp.status !== 403 && resp.status !== 503) return false;
            } catch (_e) { this._authWaitStatus = 0; }
            await delay(250);
        }
        return false;
    }

    async _detectAndConnectOnce() {
        const base = this.activeBaseUrl || `http://127.0.0.1:${this.activePort || this.settings.port}`;
        const detected = await detectFlavor(base, 2500, this.caPem);
        if (!detected) {
            // 服务不在线 / 无协议响应：维持现状，返回 null 让上层判失败（不再静默往下走）
            return null;
        }
        const changed = this.flavor !== detected.flavor;
        this.flavor = detected.flavor;
        this.api.setFlavor(detected.flavor);
        if (detected.flavor === "v012" && detected.needsAuth) {
            await this.auth.ensureCookie(base);
            const authReady = await this.waitForAuthReady(base);
            if (!authReady) {
                console.warn(`[dsh-native] 鉴权服务未就绪（HTTP ${this._authWaitStatus || 0}），暂不建流`);
                return { ...detected, authReady: false };
            }
        }
        if (changed || !this.wsConnected) this.connectDshWs();
        console.log(`[dsh-native] 协议代: ${detected.flavor}${detected.needsAuth ? " (auth)" : ""}`);
        return detected;
    }

    /** 视图切换会话时跟随（v012 必须显式 follow；legacy 全广播无需处理） */
    wsFollow(sessionId) {
        if (this.mux) this.mux.follow(sessionId);
    }

    /** 统一分发：legacy WS 解析帧与 v012 合成帧共用（计数 + 状态 + 订阅回调）。 */
    dispatchMuxFrame(frame) {
        this.wsFrameCount++;
        const ft = frame && frame.payload && frame.payload.type;
        if (ft) {
            this.wsLastFrameTypes.push(ft);
            if (this.wsLastFrameTypes.length > 6) this.wsLastFrameTypes.shift();
            if (ft === "assistant/chunk" || ft === "session/event") this.wsChunkCount++;
        }
        this.notifyStatusSubs();
        for (const cb of this.eventSubs) {
            try {
                cb(frame);
            } catch (e) {
                console.error("[dsh-native] event sub cb err:", e);
            }
        }
    }

    connectDshWs() {
        this.closeDshWs();
        if (this.flavor === "v012") {
            // ---- v012：remote.mux 帧协议，帧经 V012Mux 合成 legacy 形状后走统一分发 ----
            this.wsConnected = false;
            this.mux = new V012Mux({
                baseUrl: this.activeBaseUrl || `http://127.0.0.1:${this.activePort || this.settings.port}`,
                port: this.activePort || this.settings.port,
                ca: this.caPem,
                getCookie: () => (this.auth && this.auth.cookie) || "",
                onFrame: (frame) => this.dispatchMuxFrame(frame),
                onReady: () => {
                    this.wsConnected = true;
                    this.wsCloseReason = null;
                    this.notifyStatusSubs();
                },
                onBroken: () => {
                    this.wsConnected = false;
                    this.notifyStatusSubs();
                },
            });
            this.api.bindMux(this.mux);
            this.mux.start();
            return;
        }
        this.connectLegacyWs();
    }

    /** legacy(0.1.1-rc.x)：/api/events.mux 手写 WS 客户端（原 connectDshWs 实现）。 */
    connectLegacyWs() {
        this.closeDshWs();
        const base = this.activeBaseUrl || `http://127.0.0.1:${this.activePort || this.settings.port}`;
        const u = new URL(base);
        const isHttps = u.protocol === "https:";
        const lib = isHttps ? https : http;
        const port = u.port ? Number(u.port) : (isHttps ? 443 : 80);
        const path = "/api/events.mux";
        const key = crypto.randomBytes(16).toString("base64");
        this._wsBuf = Buffer.alloc(0);
        const reqOpts = {
            hostname: u.hostname.replace(/^\[|\]$/gu, ""),
            port,
            path,
            headers: {
                Connection: "Upgrade",
                Upgrade: "websocket",
                "Sec-WebSocket-Key": key,
                "Sec-WebSocket-Version": "13",
                Host: u.host,
                // 故意不带 Origin —— 规避 DSH isTrustedApiRequest 的 origin 检查（根因）
            },
        };
        if (isHttps && this.caPem) reqOpts.ca = this.caPem;
        const req = lib.request(reqOpts);
        req.on("upgrade", (res, socket, head) => {
            this.wsConnected = true;
            this.wsCloseReason = null;
            this.ws = { req, socket };
            console.log("[dsh-native] WS open:", `${isHttps ? "wss" : "ws"}://${u.host}${path}`);
            this.notifyStatusSubs();
            this._wsBuf = Buffer.concat([this._wsBuf, Buffer.from(head || [])]);
            socket.on("data", (chunk) => this.onWsData(chunk));
            socket.on("close", () => this.onWsDown("ws:close"));
            socket.on("error", () => this.onWsDown("ws:err"));
        });
        req.on("response", (res) => {
            // 非 101（如 403/426）——握手被信任检查拒绝
            console.error("[dsh-native] WS 握手失败:", res.statusCode);
            this.wsCloseReason = `hs:${res.statusCode}`;
            this.notifyStatusSubs();
            res.resume();
            req.destroy();
            this.scheduleDshWsReconnect();
        });
        req.on("error", (e) => {
            console.error("[dsh-native] WS request error:", e && e.message);
            this.wsConnected = false;
            this.wsCloseReason = "ws:reqerr";
            this.notifyStatusSubs();
            this.scheduleDshWsReconnect();
        });
        req.end();
    }

    /** 累积并解析 WS 帧：服务端帧未 mask、单文本帧（opcode 0x1）。 */
    onWsData(chunk) {
        this._wsBuf = Buffer.concat([this._wsBuf, chunk]);
        let buf = this._wsBuf;
        while (buf.length >= 2) {
            const b0 = buf[0];
            const b1 = buf[1];
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f;
            let offset = 2;
            if (len === 126) {
                if (buf.length < 4) break;
                len = buf.readUInt16BE(2);
                offset = 4;
            } else if (len === 127) {
                if (buf.length < 10) break;
                len = buf.readUInt32BE(6); // 帧很小，取低 32 位足够
                offset = 10;
            }
            if (buf.length < offset + len) break; // 等更多数据
            const payload = buf.slice(offset, offset + len);
            buf = buf.slice(offset + len);
            if (opcode === 0x1 || opcode === 0x2) {
                this.deliverWsFrame(payload); // text / binary：DSH 发的是文本 envelope
            } else if (opcode === 0x8) {
                this.onWsDown("ws:close-frame");
                return;
            } else if (opcode === 0x9) {
                this.wsSend(0xa, payload); // ping → 回 pong（echo payload）
            }
            // 0x0 continuation：DSH 单帧发送，忽略
        }
        this._wsBuf = buf;
    }

    /** 解析 envelope 并喂给统一分发（legacy 路径）。 */
    deliverWsFrame(payload) {
        let frame;
        try {
            frame = JSON.parse(payload.toString("utf8"));
        } catch (e) {
            console.warn("[dsh-native] WS frame parse error:", e, payload.slice(0, 100).toString());
            return;
        }
        this.dispatchMuxFrame(frame);
    }

    /** 客户端→服务端发送（必须 mask，RFC 6455）。 */
    wsSend(opcode, data) {
        if (!this.ws || !this.ws.socket) return;
        const sock = this.ws.socket;
        const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
        const len = payload.length;
        let header;
        if (len < 126) {
            header = Buffer.from([0x80 | opcode, 0x80 | len]);
        } else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.alloc(10);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 127;
            header.writeUInt32BE(0, 2);
            header.writeUInt32BE(len, 6);
        }
        const mask = crypto.randomBytes(4);
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
        try {
            sock.write(Buffer.concat([header, mask, masked]));
        } catch (_) { /* ignore */ }
    }

    /** WS 通道断开的统一处理：置状态 + 重连（已是关闭态则跳过，避免重复重连）。 */
    onWsDown(reason) {
        if (this.ws === null) return;
        this.wsConnected = false;
        this.ws = null;
        this.wsCloseReason = reason;
        console.warn("[dsh-native] WS down:", reason);
        this.notifyStatusSubs();
        this.scheduleDshWsReconnect();
    }

    closeDshWs() {
        if (this._wsReconnectTimer) {
            clearTimeout(this._wsReconnectTimer);
            this._wsReconnectTimer = null;
        }
        if (this.mux) {
            try { this.mux.stop(); } catch (e) { /* ignore */ }
            this.mux = null;
        }
        if (this.ws) {
            try {
                this.wsSend(0x8, Buffer.alloc(0)); // 发 close 帧
            } catch (_) { /* ignore */ }
            try {
                if (this.ws.socket) this.ws.socket.destroy();
                if (this.ws.req) this.ws.req.destroy();
            } catch (_) { /* ignore */ }
            this.ws = null;
        }
        this.wsConnected = false;
    }

    scheduleDshWsReconnect() {
        if (this._wsReconnectTimer) return;
        this.wsReconnectCount++;
        this._wsReconnectTimer = setTimeout(() => {
            this._wsReconnectTimer = null;
            if (!this.ws) this.connectDshWs();
        }, 3000);
    }

    wsSubscribe(cb) { this.eventSubs.add(cb); }
    wsUnsubscribe(cb) { this.eventSubs.delete(cb); }
    wsStatusSubscribe(cb) { this.statusSubs.add(cb); }
    wsStatusUnsubscribe(cb) { this.statusSubs.delete(cb); }
    notifyStatusSubs() {
        for (const cb of this.statusSubs) {
            try { cb(); } catch (e) { console.error("[dsh-native] status sub err:", e); }
        }
    }
    getWsStatus() {
        return {
            connected: this.wsConnected,
            reconnectCount: this.wsReconnectCount,
            frameCount: this.wsFrameCount,
            chunkCount: this.wsChunkCount,
            lastFrameTypes: this.wsLastFrameTypes.slice(),
            closeReason: this.wsCloseReason,
        };
    }

    getVaultPath() {
        const vaultRoot = this.app && this.app.vault && this.app.vault.adapter ? this.app.vault.adapter.basePath : "";
        const configured = String(this.settings.vaultPath || "").trim();
        // 失效/陈旧的显式路径（如旧版"一键填入"写进去的 Obsidian 安装目录）直接绕过，回退当前 vault 根目录
        if (configured && isUsableVaultPath(configured)) return configured;
        return vaultRoot;
    }

    getServiceOpts() {
        return {
            port: this.activePort || this.settings.port,
            instanceKind: this.activeKind || "legacy",
            autoOpenDesktop: !!this.settings.openDesktopWhenMissing,
            openDesktop: () => this.openDesktopApp(),
            startupCommand: this.settings.startupCommand,
            startupCwd: this.getVaultPath(),
            autoStart: this.settings.autoStart,
            detached: this.settings.detached,
            pollIntervalMs: this.settings.pollIntervalMs,
            readyTimeoutMs: this.settings.readyTimeoutMs,
        };
    }

    /** 探活并选定实例：显式配置优先；桌面版端口运行时发现（0.2.1+），19387 仅兼容。
     *  结果写进 activePort/activeKind，并同步 api.baseUrl / serviceManager —— 此后所有连接
     *  （REST/WS/浏览器/重启）都用 activePort，不再直接读 settings.port。 */
    async resolveActiveInstance() {
        const picked = await resolveInstance(this.settings);
        this.applyInstance(picked);
        return picked;
    }

    /** 把一次 resolve 结果落成"当前实例"（resolve/wait/重启共用）。 */
    applyInstance(picked) {
        this.activePort = picked.port;
        this.activeKind = picked.kind;
        this.instanceProbe = picked.probed || [];
        this.discoveredPorts = picked.discovered || [];
        const base = picked.baseUrl || `http://127.0.0.1:${picked.port}`;
        if (this.activeBaseUrl !== base && this.auth) this.auth.invalidate();
        this.activeBaseUrl = base;
        this.api.baseUrl = base;
        this.api.ca = this.caPem;
        if (this.auth) this.auth.opts.ca = this.caPem;
        this.serviceManager.opts = this.getServiceOpts();
        console.log("[dsh-native] instance:", picked.kind, base, picked.alive ? "(alive)" : "(offline)",
            "discovered:", (picked.discovered || []).join(",") || "none",
            "probed:", (picked.probed || []).map((p) => `${p.port}:${p.alive ? "up" : "down"}`).join(" "));
    }

    /** 桌面版 App 打开后等"发现到端口 + TCP 通"（0.2.1 起端口每次启动都变，不能等固定端口）。
     *  返回最后一次 apply 过的 picked；超时返回 null。 */
    async waitForDesktopInstance(timeoutMs) {
        const waitMs = timeoutMs || Math.min(this.settings.readyTimeoutMs || 60000, 120000);
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
            const picked = await this.resolveActiveInstance();
            if (picked.alive) return picked;
            await delay(1000);
        }
        return null;
    }

    /** 打开桌面版 App（插件不启动/不 kill 它，只帮忙拉起）。返回是否成功发起。 */
    async openDesktopApp() {
        const exe = desktopAppExe();
        if (!exe) {
            new Notice("没找到桌面版 App（%LOCALAPPDATA%\\Programs\\DeepSeek Harness）");
            return false;
        }
        try {
            // 注意：**不能**用 winSpawnHidden（VBS Run(cmd,0)）——那是给 CLI 防闪窗用的，
            // 对 GUI 程序会把主窗口也藏起来（用户会以为"没反应"）。桌面版要的是普通分离启动、
            // 窗口正常显示、且 Obsidian 退出后它继续跑。
            const child = child_process.spawn(exe, [], {
                cwd: this.getVaultPath(),
                detached: true,
                stdio: "ignore",
                windowsHide: false,
            });
            child.unref();
            new Notice("正在打开桌面版 App…");
            return true;
        } catch (e) {
            new Notice("打开桌面版失败：" + (e && e.message ? e.message : String(e)));
            return false;
        }
    }

    async ensureServiceOnline() {
        // 先定实例（发现端口 + 探活），再谈"在不在线"——否则会在错误的端口上等满超时。
        let picked = await this.resolveActiveInstance();
        if (!picked.alive) {
            if (picked.kind === "custom") {
                // 自定义服务器不归插件管：不拉起桌面版、不跑启动命令，直接给明确失败原因。
                return {
                    kind: "failed",
                    message: `自定义服务器 ${this.activeBaseUrl} 连不上（TCP 端口 ${picked.port} 未监听，或地址/防火墙不对）` +
                        (this.caError ? "；另外 " + this.caError : "") +
                        "——检查设置里的「服务器地址」，点面板上的「诊断 DSH」看详情",
                };
            }
            if (picked.kind === "desktop") {
                // 0.2.1+ 端口每次启动都变：打开 App 后**重新发现**，不能等固定端口。
                if (!this.settings.openDesktopWhenMissing) {
                    return { kind: "failed", message: this.serviceManager.describeOffline() };
                }
                const opened = await this.openDesktopApp();
                if (!opened) return { kind: "failed", message: this.serviceManager.describeOffline() };
                picked = await this.waitForDesktopInstance();
                if (!picked) {
                    return {
                        kind: "failed",
                        message: `已尝试打开桌面版 App，但 ${Math.ceil(Math.min(this.settings.readyTimeoutMs || 60000, 120000) / 1000)}s 内没有发现它的本地端口` +
                            "（端口每次启动都会变；点面板上的「诊断 DSH」看发现结果）",
                    };
                }
            } else {
                // 旧版 dsh web：保留原自动启动链路（端口固定，可等）。
                this.serviceManager.opts = this.getServiceOpts();
                const r = await this.serviceManager.ensureOnline();
                if (r.kind !== "online") return r;
                picked = await this.resolveActiveInstance();
                if (!picked.alive) return { kind: "failed", message: this.serviceManager.describeOffline() };
            }
        }
        // **必须 await**：协议探测 + 铸 cookie 完成后才能让上层调 API。
        // 不 await 的实测后果＝「workspace.list HTTP 401」：flavor 仍是 legacy、
        // 请求走一元 /api/workspace.list 且没带 cookie（2026-10-08）。
        let det = await this.detectAndConnect();
        if (!det) {
            // 端口在监听但协议没应答：给一次短重试（服务/App 刚起来时常见）
            await delay(1200);
            det = await this.detectAndConnect();
        }
        if (!det) {
            return {
                kind: "failed",
                message: `${this.activeBaseUrl} 端口在监听，但没拿到 DSH 协议响应（鉴权失败、CA 不受信任或版本不匹配）` +
                    (this.caError ? `；另外 ${this.caError}` : "") +
                    "——点面板上的「诊断 DSH」看详情",
            };
        }
        if (det.flavor === "v012" && det.needsAuth && det.authReady === false) {
            const noCookie = !this.auth || !this.auth.cookie;
            return {
                kind: "failed",
                message: noCookie
                    ? "DSH 需要鉴权，但 token 与 credentials 均不可用——检查设置里的鉴权 token 或 ~/.dsh/.credentials.yaml"
                    : `DSH 鉴权服务 20s 内未就绪（最后一次 HTTP ${this._authWaitStatus || 0}）：` +
                      "DSH 可能仍在启动；若持续失败说明 credentials/手动 token 无效——点「诊断 DSH」看详情",
            };
        }
        return { kind: "online" };
    }

    getView() {
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
        return leaves.length ? leaves[0].view : null;
    }

    async activateView() {
        const ws = this.app.workspace;
        // v0.7.32：在右侧栏「最上方 tab 组」打开（与 链接/日历 等图标同一行 tab），不再新开分栏/堆到底部。
        const rightLeaves = [];
        try {
            ws.iterateAllLeaves((l) => {
                try {
                    const el = l && l.view && l.view.containerEl;
                    if (el && el.closest && el.closest(".mod-right-split")) rightLeaves.push(l);
                } catch (_e) {}
            });
        } catch (_e) {}
        const topOf = (l) => { try { return l.view.containerEl.closest(".workspace-tabs").getBoundingClientRect().top; } catch (_e) { return 1e9; } };
        rightLeaves.sort((a, b) => topOf(a) - topOf(b));
        const top = rightLeaves[0] || null;
        let leaf = null;
        if (top) {
            const topParent = top.parent || null;
            const existing = rightLeaves.find((l) => {
                try { return l.view && l.view.getViewType && l.view.getViewType() === VIEW_TYPE && (!topParent || l.parent === topParent); }
                catch (_e) { return false; }
            });
            if (existing) {
                leaf = existing;
            } else {
                const parent = top.parent;
                if (parent && typeof ws.createLeafInParent === "function") {
                    try { leaf = ws.createLeafInParent(parent, (parent.children || []).length); } catch (_e) { leaf = null; }
                }
                if (!leaf && typeof top.split === "function") {
                    try { leaf = top.split("vertical", true); } catch (_e) { leaf = null; }
                }
            }
        }
        if (!leaf) {
            try { leaf = ws.getRightLeaf(true); } catch (_e) { leaf = null; }
        }
        if (leaf) {
            let curType = "";
            try { curType = leaf.view && leaf.view.getViewType ? leaf.view.getViewType() : ""; } catch (_e) {}
            if (curType !== VIEW_TYPE) await leaf.setViewState({ type: VIEW_TYPE, active: true });
            ws.revealLeaf(leaf);
        }
    }

    /** 手动点击「启动 DSH」：按启动命令在本机拉起 dsh web（TLS 证书由 profile 提供），
     *  并在自定义服务器 host:port 上等待 TCP 就绪；不自动调用（仅用户点击触发）。 */
    async startCustomDsh() {
        try {
            const base = this.activeBaseUrl || normalizeServerUrl(this.settings.serverUrl);
            const u = new URL(base);
            const port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
            const host = u.hostname.replace(/^\[|\]$/gu, "");
            const opts = {
                ...this.getServiceOpts(),
                port,
                probeHost: host,
                instanceKind: "custom",
                autoOpenDesktop: false,
                openDesktop: () => {},
                autoStart: true, // 手动点击视为授权启动；settings.autoStart 仍保持“不自动启动”
            };
            this.serviceManager.opts = opts;
            if (this.serviceManager.disposed) this.serviceManager.disposed = false;
            const r = await this.serviceManager.ensureOnline();
            return r || { kind: "failed", message: "未返回启动结果" };
        } catch (e) {
            return { kind: "failed", message: (e && e.message) ? e.message : String(e) };
        }
    }

    /** 手动停止本机 DSH 进程：旧版 dsh web 或本机/Tailscale 自定义服务器；桌面版 App 与远程服务器不关闭。 */
    async stopService() {
        const kind = this.activeKind || "legacy";
        if (kind === "desktop") {
            new Notice("桌面版 App 不由插件关闭，请在系统中退出 DeepSeek-Harness");
            return;
        }
        let host = "127.0.0.1";
        let port = this.activePort || this.settings.port;
        if (kind === "custom") {
            let u = null;
            try { u = new URL(this.activeBaseUrl || normalizeServerUrl(this.settings.serverUrl)); } catch (_e) { u = null; }
            if (!u) { new Notice("无法解析自定义服务器地址，停止失败"); return; }
            host = u.hostname.replace(/^\[|\]$/gu, "");
            port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
            if (!isLocalServerHost(host)) {
                new Notice("当前连的是远程自定义服务器 " + this.activeBaseUrl + "，插件不会关闭它");
                return;
            }
        }
        new Notice("正在停止 DSH 服务…");
        await killPort(port);
        try { this.serviceManager.dispose(); } catch (_e) {}
        try { this.serviceManager.reset(); } catch (_e) {}
        new Notice("已停止 DSH 服务（" + host + ":" + port + "）");
        const view = this.getView();
        if (view) {
            try { if (view.closeWs) view.closeWs(); } catch (_e) {}
            try {
                if (kind === "custom") {
                    if (view.boot) await view.boot(); // custom 分支不会自动拉起 → 显示离线 overlay + 「启动 DSH」按钮
                } else {
                    if (view.setStatus) view.setStatus("offline");
                    if (view.showOverlay) view.showOverlay("DSH 服务已停止（" + host + ":" + port + "）——点「重连」重新检测或重新启动", true);
                }
            } catch (_e) {}
        }
    }

    async restartService() {
        // **桌面版实例严禁 kill 端口**：监听端口上跑的是用户正在用的 App（会话/插件的宿主），
        // 杀掉它等于把桌面版整个关掉。这里只做"没起就帮忙打开 + 重新发现 + 重连"。
        if ((this.activeKind || "legacy") === "custom") {
            let u = null;
            try { u = new URL(this.activeBaseUrl || normalizeServerUrl(this.settings.serverUrl)); } catch (_e) { u = null; }
            const host = u ? u.hostname.replace(/^\[|\]$/gu, "") : "";
            const port = u ? (u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80)) : (this.activePort || this.settings.port);
            if (!isLocalServerHost(host)) {
                new Notice("当前连的是远程自定义服务器 " + this.activeBaseUrl + "，插件不重启它，仅重新连接");
                const view1 = this.getView();
                if (view1 && view1.boot) await view1.boot();
                return;
            }
            // 本机自定义服务器（如本机/Tailscale https dsh web）：结束占用该端口的进程，再按启动命令拉起
            new Notice("正在重启 DSH 服务…");
            await killPort(port);
            try { this.serviceManager.dispose(); } catch (_e) {}
            try { this.serviceManager.reset(); } catch (_e) {}
            await delay(400);
            const r = await this.startCustomDsh();
            if (r && r.kind === "online") new Notice("DSH 服务已重启");
            else new Notice("重启失败：" + ((r && r.message) || "未知错误"), 8000);
            const view1 = this.getView();
            if (view1 && view1.boot) await view1.boot();
            return;
        }
        if ((this.activeKind || "legacy") === "desktop") {
            const port = this.activePort;
            if (port && await tcpProbe(port, 800)) {
                new Notice("当前连的是桌面版 App，它由 App 自己管理——插件不重启它，已重新连接");
            } else {
                const opened = await this.openDesktopApp();
                const picked = opened ? await this.waitForDesktopInstance() : null;
                if (picked) {
                    new Notice("桌面版 App 已就绪（端口 " + picked.port + "），已重新连接");
                } else {
                    new Notice(opened ? "已尝试打开桌面版 App，但没发现它的本地端口" : "桌面版 App 没在运行，且未找到安装位置");
                }
            }
            const view0 = this.getView();
            if (view0 && view0.boot) await view0.boot();
            return;
        }
        await killPort(this.activePort || this.settings.port);
        this.serviceManager.dispose();
        this.serviceManager.reset();
        new Notice("DSH 服务已重启");
        const view = this.getView();
        if (view && view.boot) await view.boot();
    }

    /* ===== 在浏览器打开 DSH Web GUI ===== */
    openInBrowser(url) {
        try {
            if (typeof window !== "undefined" && typeof window.open === "function") {
                const w = window.open(url, "_blank");
                if (w) return;
            }
        } catch (e) { /* 降级 electron */ }
        try {
            const electron = require("electron");
            if (electron && electron.shell && typeof electron.shell.openExternal === "function") {
                const p = electron.shell.openExternal(url);
                if (p && typeof p.catch === "function") p.catch(() => {});
                return;
            }
        } catch (e) { /* 降级系统命令 */ }
        try {
            const cp = require("child_process");
            if (process.platform === "win32") cp.execFile("cmd", ["/c", "start", "", url]);
            else if (process.platform === "darwin") cp.execFile("open", [url]);
            else cp.execFile("xdg-open", [url]);
        } catch (e3) { /* ignore */ }
    }
    openDshInBrowser() {
        // 打开**实际连接的**那个实例（桌面版自动发现端口 / 旧版自定义端口），不是设置里的默认端口
        const base = this.activeBaseUrl || `http://127.0.0.1:${this.activePort || this.settings.port}`;
        this.openInBrowser(base.replace(/\/+$/u, "") + "/");
    }

    async sendCurrentNote() {
        const view = this.getView();
        if (!view || !view.sessionId) {
            new Notice("请先打开 DSH 面板并选择会话");
            return;
        }
        const active = this.app.workspace.getActiveFile();
        if (!active) {
            new Notice("没有打开的笔记");
            return;
        }
        let text = await this.app.vault.read(active);
        const sel = this.app.workspace.getActiveViewOfType && null; // placeholder
        // 优先用当前编辑器选区
        const editor = this.app.workspace.activeEditor;
        if (editor && editor.getSelection && editor.getSelection()) {
            text = editor.getSelection();
        }
        const header = `以下是 Obsidian 笔记《${active.path}》的内容，请基于它回答：\n\n`;
        try {
            await this.api.prompt(view.sessionId, header + text.slice(0, 20000));
            new Notice("已发送到 DSH");
            if (this.settings.openPanelOnSend) await this.activateView();
            if (!view.assistantEl) view.beginAssistantBubble();
        } catch (e) {
            new Notice("发送失败：" + e.message);
        }
    }

    async loadSettings() {
        let saved = await this.loadData();
        let migratedFromLegacy = false;
        // v0.8.0 全量改名（id: deepseek-harness-native → deepseek-harbor）：新目录没有 data.json 时
        // 从旧插件目录读一次设置（服务器地址/CA/模型记忆等），避免老用户升级后配置丢失。
        if (!saved || typeof saved !== "object" || Array.isArray(saved) || Object.keys(saved).length === 0) {
            try {
                const base = this.app && this.app.vault && this.app.vault.adapter ? this.app.vault.adapter.basePath : "";
                const oldData = base ? require("path").join(base, ".obsidian", "plugins", LEGACY_PLUGIN_ID, "data.json") : "";
                if (oldData && require("fs").existsSync(oldData)) {
                    const old = JSON.parse(require("fs").readFileSync(oldData, "utf8"));
                    if (old && typeof old === "object" && !Array.isArray(old)) {
                        saved = old;
                        migratedFromLegacy = true;
                    }
                }
            } catch (_e) { /* 迁移失败不阻塞，回退默认设置 */ }
        }
        this.settings = Object.assign({}, DEFAULT_SETTINGS, saved || {});
        // 0.7.4 及更早把「机器专属启动命令」作为默认值存进了 data.json；只改默认值救不了
        // 已经落过盘的机器 → 读到旧值一律按「未设置」处理，交给自动探测。
        if (LEGACY_STARTUP_COMMANDS.includes(String(this.settings.startupCommand || "").trim())) {
            this.settings.startupCommand = "";
        }
        // v0.7.7：实例选择的老配置迁移（对齐 dsh-vscode "显式 baseUrl 最高优先"）。
        // 没写过 instance 字段时：port 还是默认 3080 ⇒ auto（旧默认 = 用户没表态过）；
        // port 是自定义值 ⇒ legacy（用户明确指定过端口，不能被自动探测顶掉）。
        if (!INSTANCE_MODES.includes(String(this.settings.instance || ""))) {
            this.settings.instance = Number(this.settings.port) === LEGACY_WEB_PORT ? "auto" : "legacy";
        }
        // 旧版「一键检测并填入」会把 DSH 启动目录写进 vaultPath（如 D:\Program Files\Obsidian）——
        // 那不是 Obsidian vault，会让插件默认选错工作区。失效路径一律清空，回退当前 vault 根目录。
        const configuredVault = String(this.settings.vaultPath || "").trim();
        if (configuredVault && !isUsableVaultPath(configuredVault)) {
            this.settings.vaultPath = "";
        }
        if (migratedFromLegacy) {
            try { await this.saveData(this.settings); } catch (_e) { /* 写回失败不阻塞 */ }
        }
    }
    async saveSettings() {
        await this.saveData(this.settings);
    }
}

module.exports = DshNativePlugin;
