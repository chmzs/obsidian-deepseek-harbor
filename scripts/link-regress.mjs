// 聊天内 wikilink 点击回归（issue #2）
// 用法：node scripts/link-regress.mjs
//
// 本回归求值**真 main.js**，验证聊天内 a.internal-link 点击委托：
//  data-href 优先 / href 兜底解码、别名与锚点原样传给 openLinkText、
//  sourcePath 取点击时活动笔记、ctrl/meta 与中键新标签、右键与非链接忽略。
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
        mainSrc + "\n;module.exports.__T = { wikilinkClickTarget, wikilinkFallbackRender, rewriteWikilinksInMarkdown, formatQuoteText, formatNoteReference, noteAliasOf, DshNativeView };\n",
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

function makeAnchor(attrs) {
    return { getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null) };
}
function makeEvent(type, attrs, extra = {}) {
    const anchor = attrs ? makeAnchor(attrs) : null;
    const ev = {
        type,
        button: extra.button != null ? extra.button : (type === "auxclick" ? 1 : 0),
        ctrlKey: !!extra.ctrlKey,
        metaKey: !!extra.metaKey,
        prevented: false,
        stopped: false,
        preventDefault() { this.prevented = true; },
        stopPropagation() { this.stopped = true; },
        target: {
            closest: (sel) => (sel === "a.internal-link" ? anchor : null),
        },
    };
    return ev;
}
function makeView(activePath = "folder/当前笔记.md") {
    const v = Object.create(T.DshNativeView.prototype);
    v.calls = [];
    v.app = {
        workspace: {
            getActiveFile: () => (activePath == null ? null : { path: activePath }),
            openLinkText: (href, sourcePath, newLeaf) => v.calls.push({ href, sourcePath, newLeaf }),
        },
    };
    return v;
}

// 1. 左键 wikilink（带别名与锚点）：data-href 优先，原样传 openLinkText
{
    const v = makeView();
    const ev = makeEvent("click", { "data-href": "笔记A#小节|别名", href: "something-else" });
    v.handleChatLinkClick(ev);
    check("左键点击 → openLinkText(data-href, 当前笔记, false)",
        v.calls.length === 1 && v.calls[0].href === "笔记A#小节|别名" && v.calls[0].sourcePath === "folder/当前笔记.md" && v.calls[0].newLeaf === false,
        JSON.stringify(v.calls));
    check("链接点击已 preventDefault + stopPropagation", ev.prevented && ev.stopped);
}

// 2. data-href 缺失时用 href 兜底并做 URI 解码
{
    const v = makeView();
    const ev = makeEvent("click", { href: encodeURIComponent("目录/子笔记|别名") });
    v.handleChatLinkClick(ev);
    check("href 兜底解码 → 目录/子笔记|别名", v.calls.length === 1 && v.calls[0].href === "目录/子笔记|别名", JSON.stringify(v.calls));
}

// 3. ctrl / meta 新标签
for (const mod of ["ctrlKey", "metaKey"]) {
    const v = makeView();
    v.handleChatLinkClick(makeEvent("click", { "data-href": "笔记B" }, { [mod]: true }));
    check(mod + " + 点击 → newLeaf=true", v.calls.length === 1 && v.calls[0].newLeaf === true, JSON.stringify(v.calls));
}

// 4. 中键 auxclick → 新标签；右键 auxclick 忽略
{
    const v = makeView();
    v.handleChatLinkClick(makeEvent("auxclick", { "data-href": "笔记C" }, { button: 1 }));
    check("中键 → newLeaf=true", v.calls.length === 1 && v.calls[0].href === "笔记C" && v.calls[0].newLeaf === true, JSON.stringify(v.calls));
    const v2 = makeView();
    const ev2 = makeEvent("auxclick", { "data-href": "笔记C" }, { button: 2 });
    v2.handleChatLinkClick(ev2);
    check("auxclick 右键忽略", v2.calls.length === 0 && !ev2.prevented);
}

// 5. click button=2（右键）与非链接点击都忽略
{
    const v = makeView();
    const ev = makeEvent("click", { "data-href": "笔记D" }, { button: 2 });
    v.handleChatLinkClick(ev);
    check("click button=2 忽略", v.calls.length === 0 && !ev.prevented);
    const v2 = makeView();
    const ev2 = makeEvent("click", null);
    v2.handleChatLinkClick(ev2);
    check("非链接点击不拦截", v2.calls.length === 0 && !ev2.prevented && !ev2.stopped);
}

// 6. 没有活动笔记时 sourcePath 为空串
{
    const v = makeView(null);
    v.handleChatLinkClick(makeEvent("click", { "data-href": "笔记E" }));
    check("无活动笔记 → sourcePath=''", v.calls.length === 1 && v.calls[0].sourcePath === "", JSON.stringify(v.calls));
}

// 7. 空目标忽略
{
    const v = makeView();
    const ev = makeEvent("click", { "data-href": "  ", href: "" });
    v.handleChatLinkClick(ev);
    check("空 data-href/href 忽略", v.calls.length === 0 && !ev.prevented);
}

// 8. 纯函数直接判定
{
    const hit = T.wikilinkClickTarget(makeEvent("click", { "data-href": "X" }));
    check("wikilinkClickTarget 返回 {href,newLeaf}", hit && hit.href === "X" && hit.newLeaf === false, JSON.stringify(hit));
}

// 9. wikilinkFallbackRender：[[target|alias]] 文本 → a.internal-link
function makeDoc() {
    const TN = (v) => ({ nodeType: 3, nodeValue: v, parentNode: null });
    class El {
        constructor(tag) { this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.childNodes = []; this.parentNode = null; this.className = ""; this.attrs = {}; this._text = ""; }
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        set textContent(v) { this._text = String(v); this.childNodes = []; }
        get textContent() { return this._text || this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join(""); }
        appendChild(c) { this.childNodes.push(c); c.parentNode = this; return c; }
        replaceChild(nc, oc) {
            const i = this.childNodes.indexOf(oc);
            if (i >= 0) this.childNodes.splice(i, 1, nc); else this.childNodes.push(nc);
            nc.parentNode = this;
        }
    }
    return {
        createTextNode: (v) => TN(String(v)),
        createElement: (tag) => new El(tag),
        createDocumentFragment: () => new El("#fragment"),
    };
}
function textNode(v) { return { nodeType: 3, nodeValue: v, parentNode: null }; }
function el(tag, cls = "") { const e = makeDoc().createElement(tag); e.className = cls; return e; }

{
    const doc = makeDoc();
    const root = el("div");
    const p = el("p");
    p.appendChild(textNode("见 [[2010_程波_KEY-VM52TK7C|程波, 2010]] 与 [[2017_Li_KEY-CD3TKH5A]] 结尾"));
    root.appendChild(p);
    const n = T.wikilinkFallbackRender(root, doc);
    const links = [];
    const walk = (x) => { for (const c of x.childNodes || []) { if (c.nodeType === 1 && c.tagName === "A") links.push(c); if (c.childNodes) walk(c); } };
    walk(root);
    check("兜底：文本内两个 wikilink 转成 a.internal-link", n === 2 && links.length === 2, `count=${n}`);
    check("别名/目标解析：data-href=目标，文本=别名",
        links[0].getAttribute("data-href") === "2010_程波_KEY-VM52TK7C" && links[0].textContent === "程波, 2010" &&
        links[1].getAttribute("data-href") === "2017_Li_KEY-CD3TKH5A" && links[1].textContent === "2017_Li_KEY-CD3TKH5A",
        JSON.stringify(links.map((l) => [l.getAttribute("data-href"), l.textContent])));
    check("a 带 internal-link class 且 href=data-href", links[0].className === "internal-link" && links[0].attrs.href === links[0].attrs["data-href"]);
}

// 10. 跳过区：code/pre/A/dui 卡片内不转换
{
    const doc = makeDoc();
    const root = el("div");
    const code = el("code");
    code.appendChild(textNode("[[in-code]]"));
    const pre = el("pre"); pre.appendChild(code);
    const card = el("div", "dui-wrap"); card.appendChild(textNode("[[in-card]]"));
    const a = el("a", "internal-link"); a.appendChild(textNode("[[in-anchor]]"));
    const plain = el("p"); plain.appendChild(textNode("ok [[plain]] ok"));
    root.appendChild(pre); root.appendChild(card); root.appendChild(a); root.appendChild(plain);
    const n = T.wikilinkFallbackRender(root, doc);
    const links = [];
    const walk = (x) => { for (const c of x.childNodes || []) { if (c.nodeType === 1 && c.tagName === "A") links.push(c); if (c.childNodes) walk(c); } };
    walk(root);
    const converted = links.filter((l) => l.getAttribute("data-href"));
    check("code/pre/A/dui-* 内不转换，正文正常转换", n === 1 && converted.length === 1 && converted[0].getAttribute("data-href") === "plain", `count=${n}`);
}

// 11. 已是链接的文本不重复转换（幂等）
{
    const doc = makeDoc();
    const root = el("div");
    const p = el("p"); p.appendChild(textNode("x [[A|别名]] y"));
    root.appendChild(p);
    const n1 = T.wikilinkFallbackRender(root, doc);
    const n2 = T.wikilinkFallbackRender(root, doc);
    check("二次调用幂等（不重复转换）", n1 === 1 && n2 === 0, `n1=${n1} n2=${n2}`);
}

// 12. 空别名退回目标名；非法 [[ ]] 不转
{
    const doc = makeDoc();
    const root = el("div");
    const p = el("p");
    p.appendChild(textNode("[[目标|]] 和 [[]] 结束"));
    root.appendChild(p);
    const n = T.wikilinkFallbackRender(root, doc);
    const links = [];
    const walk = (x) => { for (const c of x.childNodes || []) { if (c.nodeType === 1 && c.tagName === "A") links.push(c); if (c.childNodes) walk(c); } };
    walk(root);
    check("空别名用目标名；空目标不转换", n === 1 && links[0].textContent === "目标" && links[0].getAttribute("data-href") === "目标", `count=${n} links=${JSON.stringify(links.map(l=>[l.textContent,l.getAttribute("data-href")]))}`);
}

// 12b. rewriteWikilinksInMarkdown：渲染前改写（含无别名 [[note]]）
{
    const md = "见 [[石笋]] 与 [[笔记A#节|别名]] 结束";
    const out = T.rewriteWikilinksInMarkdown(md);
    check("无别名 [[石笋]] 改写为 a.internal-link",
        out.includes('<a class="internal-link" data-href="石笋" href="石笋">石笋</a>'), out);
    check("别名链接保留别名文本与目标",
        out.includes('<a class="internal-link" data-href="笔记A#节" href="笔记A#节">别名</a>'), out);
    check("普通文本不含 [[ 时原样返回", T.rewriteWikilinksInMarkdown("普通文本") === "普通文本");
}

// 12c. rewriteWikilinksInMarkdown：跳过行内代码与围栏代码
{
    const md = "行内 `[[石笋]]` 与正文 [[冰芯]]\n```\n[[代码块]]\n```\n[[尾部]]";
    const out = T.rewriteWikilinksInMarkdown(md);
    check("行内代码里的 [[石笋]] 不改写", out.includes("`[[石笋]]`"), out);
    check("围栏代码块里的 [[代码块]] 不改写", out.includes("[[代码块]]"), out);
    check("代码外正文 [[冰芯]] 与 [[尾部]] 正常改写", out.includes('data-href="冰芯"') && out.includes('data-href="尾部"'), out);
}

// 12d. rewriteWikilinksInMarkdown：属性转义
{
    const out = T.rewriteWikilinksInMarkdown('[[a"b<c>&d|x<y]]');
    check("目标/别名 HTML 转义", out.includes('data-href="a&quot;b&lt;c&gt;&amp;d"') && out.includes(">x&lt;y</a>"), out);
}

// 13. formatQuoteText：对齐 DSH message-quotes 的 Markdown blockquote 格式
{
    check("多行引用每行加 '> '，CRLF 归一化，尾部换行去掉",
        T.formatQuoteText("第一行\r\n第二行\n") === "> 第一行\n> 第二行",
        JSON.stringify(T.formatQuoteText("第一行\r\n第二行\n")));
    check("空行也保留 '> '", T.formatQuoteText("a\n\nb") === "> a\n> \n> b", JSON.stringify(T.formatQuoteText("a\n\nb")));
    check("空白文本返回空串", T.formatQuoteText("  \n ") === "");
    check("formatQuoteText 可选来源标注（文件/行号）", T.formatQuoteText("原文", "[[a.md|a]] L12-L15") === "> 原文\n>\n> — [[a.md|a]] L12-L15", JSON.stringify(T.formatQuoteText("原文", "[[a.md|a]] L12-L15")));
    check("formatNoteReference 输出精确行:列 + 字数，不含原文", T.formatNoteReference("01_wiki/a.md", "a", { line: 11, ch: 4 }, { line: 13, ch: 17 }, 86) === "> 引用 [[01_wiki/a.md|a]] L12:C5-L14:C18 · 86 字", JSON.stringify(T.formatNoteReference("01_wiki/a.md", "a", { line: 11, ch: 4 }, { line: 13, ch: 17 }, 86)));
    check("formatNoteReference 单行选区为 L行:C起-C止", T.formatNoteReference("a.md", "a", { line: 11, ch: 4 }, { line: 11, ch: 7 }, 3) === "> 引用 [[a.md|a]] L12:C5-C8 · 3 字");
    check("formatNoteReference aliases 为空时输出不带别名双链", T.formatNoteReference("01_wiki/笔记.md", "", { line: 11, ch: 4 }, { line: 13, ch: 17 }, 86) === "> 引用 [[01_wiki/笔记.md]] L12:C5-L14:C18 · 86 字", JSON.stringify(T.formatNoteReference("01_wiki/笔记.md", "", { line: 11, ch: 4 }, { line: 13, ch: 17 }, 86)));
    check("formatNoteReference 附件/图片路径保持 [[file]]", T.formatNoteReference("Cheng2013_p6_fig4.png", "", { line: 0, ch: 0 }, { line: 0, ch: 1 }, 1) === "> 引用 [[Cheng2013_p6_fig4.png]] L1:C1-C2 · 1 字");
    const fmApp = { metadataCache: { getFileCache: () => ({ frontmatter: { aliases: ["别名一", "别名二"] } }) } };
    const strApp = { metadataCache: { getFileCache: () => ({ frontmatter: { aliases: "A, B" } }) } };
    const noneApp = { metadataCache: { getFileCache: () => ({ frontmatter: {} }) } };
    check("noteAliasOf 取 frontmatter aliases 首个别名（数组/字符串/空）", T.noteAliasOf(fmApp, {}) === "别名一" && T.noteAliasOf(strApp, {}) === "A" && T.noteAliasOf(noneApp, {}) === "");
}

// 14. insertQuoteToInput：插入到光标处、blockquote 格式、触发 input 事件
{
    const v = Object.create(T.DshNativeView.prototype);
    let inputEvt = 0;
    v.inputEl = {
        value: "", selectionStart: 0, selectionEnd: 0, focused: false,
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
        dispatchEvent() { inputEvt++; },
        focus() { this.focused = true; },
    };
    const ok = v.insertQuoteToInput("第一行\n第二行\n");
    check("insertQuoteToInput 写入 DSH 引用格式并聚焦",
        ok && v.inputEl.value === "> 第一行\n> 第二行\n\n" && v.inputEl.focused && inputEvt === 1,
        JSON.stringify(v.inputEl.value));
    check("插入后光标在引用之后", v.inputEl.selectionStart === v.inputEl.value.length);
    const v2 = Object.create(T.DshNativeView.prototype);
    let ev2 = 0;
    v2.inputEl = { value: "", selectionStart: 0, selectionEnd: 0, setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}, dispatchEvent(){ev2++;}, focus(){} };
    const ok2 = v2.insertReferenceToInput("> 引用 [[a.md|a]] L12:C5-C8 · 3 字");
    check("insertReferenceToInput 只写入位置行（无原文）", ok2 && v2.inputEl.value === "> 引用 [[a.md|a]] L12:C5-C8 · 3 字\n\n" && ev2 === 1 && v2.inputEl.selectionStart === v2.inputEl.value.length, JSON.stringify(v2.inputEl.value));
}

// 15. 引用入口去重：聊天悬浮按钮 + 笔记选区浮动「引用到 DSH」（不再挂 contextmenu / editor-menu 重复项）
{
    const dedup = /this\.messagesEl\.addEventListener\("contextmenu"/.test(mainSrc) &&
        /app\.workspace\.on\("editor-menu"/.test(mainSrc) &&
        /this\.insertQuoteToInput\(text\)/.test(mainSrc) &&
        /view\.insertReferenceToInput\(formatNoteReference\(active\.path, noteAliasOf\(this\.app, active\), from, to, chars\)\)/.test(mainSrc) &&
        !/registerDomEvent\(document, "mouseup", refreshQuoteBtn\)/.test(mainSrc) &&
        !/registerDomEvent\(document, "mouseup", onSel\)/.test(mainSrc) &&
        !/insertQuoteToInput\(selText/.test(mainSrc) &&
        !/this\.sendCurrentNote\(\)/.test(mainSrc.slice(mainSrc.indexOf('app.workspace.on("editor-menu"'), mainSrc.indexOf('app.workspace.on("editor-menu"') + 1800));
    check("引用入口统一为右键菜单（聊天/笔记编辑器），不再挂选区悬浮按钮", dedup);
}

// 9. 接线检查：messagesEl 同时监听 click 与 auxclick
{
    const wired = /this\.messagesEl\.addEventListener\("click", onChatLink\)/.test(mainSrc) &&
        /this\.messagesEl\.addEventListener\("auxclick", onChatLink\)/.test(mainSrc);
    check("messagesEl 同时注册 click 与 auxclick 委托", wired);
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
