// 传输层回归（issue #3：自定义服务器地址 / HTTPS / 私有 CA）
// 用法：node scripts/transport-regress.mjs
//
// 本回归求值**真 main.js**（obsidian 模块用最小桩件替换），验证：
//  1) normalizeServerUrl / shouldUseNodeHttp 纯函数边界；
//  2) 默认 loopback http 仍走 Obsidian requestUrl（不破坏既有桩回归）；
//  3) 自签 CA 的 https 服务：不传 ca 必失败（严格校验证书），传 ca 成功，传错 CA 失败；
//  4) V012Mux 走 wss（baseUrl=https + ca）能完成 WS 握手，且带 cookie、Host 为 u.host。
// 证书为测试专用自签夹具（CA + 127.0.0.1/localhost 服务器证书），与生产无关。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require2 = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(here, "..", "main.js");

const CA = "-----BEGIN CERTIFICATE-----\nMIIC3TCCAcWgAwIBAgIUL7Tb8Qvp64sVkPEEVPMLzvyReHcwDQYJKoZIhvcNAQEL\nBQAwFjEUMBIGA1UEAwwLRFNIIFRlc3QgQ0EwHhcNMjYxMjE0MDgwNjM5WhcNMzYx\nMjEyMDgwNjM5WjAWMRQwEgYDVQQDDAtEU0ggVGVzdCBDQTCCASIwDQYJKoZIhvcN\nAQEBBQADggEPADCCAQoCggEBAO79rjkBrh4F+vdklsbVznZGFNFYZ4lKSaip0Sxa\njXqeILwQCmEIRbAIbwo4tRpNyu+omE/KcXkbucbYyJ4JjKZF5rITYV4lhONH3wbL\nCZ8c0/JW8fdRdU0I5GHb4lvLkXvDYVXEUnxDtv5r4OzUe7SqA66e+ydJqD/4uWUy\nGd8I0JV19Q5p3t7PmgCumPXQ+/w9RjDwsXzCdqlH4kB0GRmteQdsip7Mv9ojAiDR\nPUb4t9MWUXn/pdkXx0i4VEhG/k5PFJekjrdyZ2O+13nmE1swiuhtcjyZHzwdhoBe\nZ52enmyfrxLPpcc5VdfynhZGnlC2F5PtMX/JVYVL3teZ/tsCAwEAAaMjMCEwDwYD\nVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAYYwDQYJKoZIhvcNAQELBQADggEB\nAKyMaN8pwlZ9JMnpPmJp+IXmbionUmvE/Q/LfO0PLbu3QT0OPoXZDeMXmlFmcxiL\nvfUsdYhFbftoslCZ7OlGjTRm6Jvho2LbU5/Qm4kZHd/AGaia7twNVTW4K9PKyBwA\n8o18EngPPb9vlbm5vJv0RKFLGKaX+8QAhVXPDLwqPlgGlrXcsu9Aef0j17/1YzV4\nnl29DnyYPSrCHuiNbtftL2yNQwWDXtbLVAEOf0593GgtJKvxrRYOXzWblanU0Jt7\n/TlSeAGaSXK14kz/IiazEyf/t+ME89yxevzb7LVPyirI/EWdwLcFaQpQKcDm/avV\n8m3Fi9Yl792I1lpIUdN5juQ=\n-----END CERTIFICATE-----\n";
const WRONG_CA = "-----BEGIN CERTIFICATE-----\nMIIC3zCCAcegAwIBAgIUERzRtldITW1UxzC8tUh8d5lrt2MwDQYJKoZIhvcNAQEL\nBQAwFzEVMBMGA1UEAwwMRFNIIFdyb25nIENBMB4XDTI2MTIxNDA4MDYzOVoXDTM2\nMTIxMjA4MDYzOVowFzEVMBMGA1UEAwwMRFNIIFdyb25nIENBMIIBIjANBgkqhkiG\n9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqubQf4sNzpf9MnWieZix2NikqTEuLa9oyvNr\ncOvAlh53egOsy5aAdP+nTDtz5DuIoDjHnmS8CqIRcwIhUnSwMGx+AZ/NCjZwlvMS\n4/f7g+EMbbqKtw+VzUPmWZzn73Pnm0sgy/yQFLvdE0+VySyMk5i+BbReqnUUjsJw\nG6hYQpShTYmR8FnHzDMA1RkIlJPhKqWYN8XOSbMMIExCU8BMoHMDn6z6guU329o9\nfr+qYcTzxDTzyvPHxn0GEuCxa4JBxuO/hrq3Vy41yo1/BVUlaTdZzCp2xiZT7KVx\nrY86PsDzLugXwhL6tqOTrExZ+5AfGjgbxOjZFygc4YLHqWKsHQIDAQABoyMwITAP\nBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0BAQsFAAOC\nAQEAO/OQkeN0htbHz6234XyeC9LFarVuXx0U1YChohyy38HrnYWzJsdKIAocu7xZ\n5sgUR5n1BBIS2lPMRf8+DlU+WvW3NMjrjE2/k7tYdDN/9edqJrCqhFPveTehvFeO\nNWV4O1uByDXfzXO+OXA9HxOfDAajvDxqcx2t4KIVXKnTskdyIR3N+q6yjEvw7rZf\n5x2mm7A2J1SUIMCEgTAWz7wnYJ+nnvIuQb8x+C/nvYl+Iwv9yBYIerTbbx2yfSjM\n7vgQ30HcLTrXATySBI4eA887fcaFFAhZEJJY9tY6MG28xz/zq3ODUZJsMwD4DPC+\nSHsIxQj5OzykNJuiHmyok4ai/A==\n-----END CERTIFICATE-----\n";
const SRV_CERT = "-----BEGIN CERTIFICATE-----\nMIIC5DCCAcygAwIBAgIUBVGnpVI56wk+HCoTIp5KsQ2yZnkwDQYJKoZIhvcNAQEL\nBQAwFjEUMBIGA1UEAwwLRFNIIFRlc3QgQ0EwHhcNMjYxMjE0MDgwNjQwWhcNMjcx\nMjE1MDgwNjQwWjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwggEiMA0GCSqGSIb3DQEB\nAQUAA4IBDwAwggEKAoIBAQDWp8roYSfIWzeLDnRZ5Ki1HsgWj3+/78jw1IkpfQC9\n23ZtsTQkvRJoFj2/lP2HBq8jAlTxhB9Pseyqf395FNadW+guurJNo3zGPa2+E6gR\nzXPnIxGqF97cbO+66Ut5XzhBgDW3doE6pHF+JSJxUmUCKwb6f0YbZsUiCo1iys/B\ntBHKAhX1HB8Y1kkJMbT7MpNUWdEZYKqZ8n9eMN3p5iCh0+1wjkuVvz6INQN8TdCF\ncQXeNnmEfdAA54WNVo5n3bzoIzZCMp2mSF2PGC8QYte4koHvC8ZghDRsAf8tSLpM\nEatU2yoPiqTjIjdMzkU33RHpiDA2JextOnDYrGgd3mUDAgMBAAGjLDAqMBoGA1Ud\nEQQTMBGHBH8AAAGCCWxvY2FsaG9zdDAMBgNVHRMBAf8EAjAAMA0GCSqGSIb3DQEB\nCwUAA4IBAQB3J4gRjqXpmgwxyFG2OfGuRUULglWtLXUgK43Lhqbw2RDX6WxxaNQc\n52qep50l3crtoHaQb1UhHoDR3iYS+nj98iUlCuJxVBwaEDeX9yUDGuwGvXpMfetD\nhYvXqUvIDuif1/VkFgTXFn4l4FW6/P3xFaMvy90H7fM/b1NGnljT8mjYJ7sMe1g+\nfcy4aN5BId+hV7YcZ1vWrLRuPEJOpAt6Hfxc7Fizlfh/ae7hyyh9VIeqvCfQP0dA\nt9ApQggRGSUGXaKUEkXeDn5e2EuWtu65KiUQ+A2wOMXE54D18DQzMuPAMSPWtcNp\nuL6Hqy+HDJ2/gbFeMcjlPXO5Ac1rw+0P\n-----END CERTIFICATE-----\n";
const SRV_KEY = "-----BEGIN RSA PRIVATE KEY-----\nMIIEogIBAAKCAQEA1qfK6GEnyFs3iw50WeSotR7IFo9/v+/I8NSJKX0Avdt2bbE0\nJL0SaBY9v5T9hwavIwJU8YQfT7Hsqn9/eRTWnVvoLrqyTaN8xj2tvhOoEc1z5yMR\nqhfe3GzvuulLeV84QYA1t3aBOqRxfiUicVJlAisG+n9GG2bFIgqNYsrPwbQRygIV\n9RwfGNZJCTG0+zKTVFnRGWCqmfJ/XjDd6eYgodPtcI5Llb8+iDUDfE3QhXEF3jZ5\nhH3QAOeFjVaOZ9286CM2QjKdpkhdjxgvEGLXuJKB7wvGYIQ0bAH/LUi6TBGrVNsq\nD4qk4yI3TM5FN90R6YgwNiXsbTpw2KxoHd5lAwIDAQABAoIBAAhlCX9rBUZFovdy\nOkSlt59Vs9eGByX3d7FLbo3L0LKcGZaSnoptRoIBlKqgZgXY0hKZbb8APsU8HRhR\n4idXFEmVJZBmRsDYivGpydisJh+EHGtGqNMxGcsfC4UQyJ3XhnixTeh93vHvKm0X\ngLBT25VpH12+inxZ2Y3KQdtCOTvG/7EafSG75cesFf8ggNTFOwERiMKDKiF/bKCK\nwKi3w9WcjDEarMQvSSfy3x2JG3vlr3cbzJeVNOie4Jy1tS9oy4h2toh6ushZKoys\nk4U/XAoFP0rceZJAYrOhhTqNtJ4pNFl5ISXd+8eYTrjAzmDGZKhyHVMEtP7fLg+M\nbXSWRikCgYEA7EGm0yI+YwuS+9G1IfKTFAqJ3ANOmtaRux6kqlCtMq4b3fS4hmjq\nH3VF6WDC/BoFOF/O5u2aSIKcv1l47o+hR4mXQ1tSpNSO24X2DCASzcyaTLhLNb3G\n60asSrZttRhwZd1B7ZbDt1Q9IklnLLyfjuYL0Oh1ngrTn3ALwsNHp/cCgYEA6JgF\nI3AtyhQRfjzuJTwoD0ooeIcLtGduI3Cm8zoXad6BcbQVG+M2rEj3yQ/VcLxoxR/J\n/LoRU5JKQGaTBbatbo0q3OiL8bhCdSquc9yMPVLSBXWAfy76t+oU/quAHBaU70zm\nlV4x8BjspD1IN/yC/K/oEa5fTLp7GdnYlHjhYFUCgYB9KcrX0Cx9DISyJEdx1LFW\nzL58cMQUA9jw6SsTj+oyD0t0K1IW4z4lrFt9aGXkaWSamSdj8DzsbUXdmekXecBX\nxez9IkSGTpXgdvgDNHrBzMNyIbC2p/PacXaVnlBAwNHLJYzn8hd96IL6xyiB6uwd\nKILaCk1FjTbQIOwaIpqzwQKBgF3qM/jxLKvxmnacZ5QFTC+QQ/MWpDU9pg0NSXvg\nMt/+hcnBatyNy9+YvuQiTo5spOkjQs2W27Qg13ZVdHvUHQcMXQhBpW/+dGcWysXh\ngYapUEAAB9hSwc1M6RlDakDtJUnShTA+jm9hwPs3+1cP0FvzMwMgoz459cakXXzl\nqirZAoGAJTFDEoZ1FxNdfVB1PoYNZ3+nhasg7MpjRNCnAwGrAMxFdqL4X0UJdGmd\niQM6hwx15xNvMoNCdx8j1jRnAzW3PRvZOtrkR/p5oo3355y54AVGGYWdrNqMZ+70\nddxK2nL95/hNUBGIh1YmIBnA81FjKewI41JghPit2mi/rZt1ILE=\n-----END RSA PRIVATE KEY-----\n";

let requestUrlCalls = [];
function obsidianStub() {
    class Plugin { constructor(app, manifest) { this.app = app; this.manifest = manifest; } async loadData() { return {}; } async saveData() {} }
    class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
    class Setting { setName() { return this; } setDesc() { return this; } addText() { return this; } addToggle() { return this; } addDropdown() { return this; } addButton() { return this; } addTextArea() { return this; } addSlider() { return this; } }
    class ItemView { constructor(leaf) { this.leaf = leaf; } }
    class Notice { constructor() {} }
    class Component { load() {} unload() {} }
    class Modal { constructor(app) { this.app = app; } }
    class MarkdownView {}
    function requestUrl(opts) {
        requestUrlCalls.push(opts && opts.url);
        return Promise.resolve({ status: 200, headers: {}, text: "stub", json: () => ({ stub: true }) });
    }
    return { Plugin, PluginSettingTab, Setting, ItemView, Notice, MarkdownRenderer: {}, Component, Modal, MarkdownView, requestUrl };
}

let T;
try {
    const src = fs.readFileSync(MAIN, "utf8");
    const mod = { exports: {} };
    const req = (id) => (id === "obsidian" ? obsidianStub() : require2(/^node:/.test(id) ? id.slice(5) : id));
    new Function("require", "module", "exports", "__filename", "__dirname",
        src + "\n;module.exports.__T = { normalizeServerUrl, shouldUseNodeHttp, nodeHttpRequest, dshRequest, V012Mux, authAuthorityOf, DshNativePlugin };\n",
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
const expect = (name, got, want) => check(name, got === want, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

// ---- 0. authAuthorityOf（DSH 0.3+：https 用 origin，http 用 host）----
expect("https audience = origin", T.authAuthorityOf("https://100.64.0.10:3080"), "https://100.64.0.10:3080");
expect("http audience = host", T.authAuthorityOf("http://127.0.0.1:3080"), "127.0.0.1:3080");
expect("https 带路径仍取 origin", T.authAuthorityOf("https://host:3080/dsh"), "https://host:3080");

// ---- 1. normalizeServerUrl ----
expect("空串 → 空", T.normalizeServerUrl(""), "");
expect("纯空白 → 空", T.normalizeServerUrl("   "), "");
expect("无协议补 http://", T.normalizeServerUrl("100.64.0.10:3080"), "http://100.64.0.10:3080");
expect("https 去尾斜杠", T.normalizeServerUrl("https://100.64.0.10:3080/"), "https://100.64.0.10:3080");
expect("保留路径并去尾斜杠", T.normalizeServerUrl("https://host/dsh/"), "https://host/dsh");
expect("非 http(s) 协议拒绝", T.normalizeServerUrl("ftp://host"), "");
expect("非法 URL 拒绝", T.normalizeServerUrl("http://not a url"), "");

// ---- 2. shouldUseNodeHttp ----
expect("https 走 Node", T.shouldUseNodeHttp("https://h:3080/api/x", null), true);
expect("有 CA 即使 http 也走 Node", T.shouldUseNodeHttp("http://127.0.0.1:3080", CA), true);
expect("默认 loopback http 仍走 requestUrl", T.shouldUseNodeHttp("http://127.0.0.1:3080/api/x", null), false);
expect("localhost 走 requestUrl", T.shouldUseNodeHttp("http://localhost:3080/", null), false);
expect("非回环 http 走 Node", T.shouldUseNodeHttp("http://100.64.0.10:3080/api/x", null), true);

// ---- 3. 默认通道仍是 requestUrl ----
requestUrlCalls = [];
{
    const r = await T.dshRequest({ url: "http://127.0.0.1:3080/", method: "GET" }, null);
    check("dshRequest 默认 loopback 调 requestUrl", requestUrlCalls.length === 1 && r.status === 200, JSON.stringify(requestUrlCalls));
}

// ---- 4. 自签 CA 的 https：严格校验 ----
const server = https.createServer({ key: SRV_KEY, cert: SRV_CERT }, (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
});
let upgradeSeen = null;
server.on("upgrade", (req, socket) => {
    upgradeSeen = { url: req.url, host: req.headers.host, cookie: req.headers.cookie || "" };
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    socket.on("data", () => {});
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `https://127.0.0.1:${port}`;

try {
    // 4.1 不传 ca：必须失败（严格校验证书）
    let errNoCa = null;
    try { await T.nodeHttpRequest({ url: base + "/", method: "GET" }, undefined); }
    catch (e) { errNoCa = e && e.message ? e.message : String(e); }
    check("https 自签不传 ca → 失败（不关闭证书校验）", !!errNoCa, errNoCa || "未抛错");

    // 4.2 传正确 CA：成功
    const rOk = await T.nodeHttpRequest({ url: base + "/hello", method: "GET" }, CA);
    check("https 传正确 CA → 200 且内容正确", rOk.status === 200 && JSON.parse(rOk.text).path === "/hello", rOk.text);
    check("nodeHttpRequest 响应形状对齐 requestUrl（json 是对象非函数）", rOk.json && typeof rOk.json === "object" && rOk.json.path === "/hello", typeof rOk.json);

    // 4.3 传错误 CA：失败
    let errWrong = null;
    try { await T.nodeHttpRequest({ url: base + "/", method: "GET" }, WRONG_CA); }
    catch (e) { errWrong = e && e.message ? e.message : String(e); }
    check("https 传错误 CA → 失败", !!errWrong, errWrong || "未抛错");

    // 4.4 dshRequest 带 CA 走 Node 通道并成功（requestUrl 桩不被调用）
    requestUrlCalls = [];
    const rD = await T.dshRequest({ url: base + "/", method: "GET" }, CA);
    check("dshRequest https+ca 走 Node 通道", rD.status === 200 && requestUrlCalls.length === 0);

    // 4.5 V012Mux wss 握手
    const ready = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 4000);
        const mux = new T.V012Mux({
            baseUrl: base,
            ca: CA,
            getCookie: () => "dsh-auth-test=cookievalue",
            onFrame: () => {},
            onBroken: () => {},
            onReady: () => { clearTimeout(timer); resolve(mux); },
        });
        globalThis.__mux = mux;
        mux.start();
    });
    check("V012Mux wss 握手成功（baseUrl+ca）", !!ready);
    if (ready) {
        check("V012Mux 升级路径 /api/remote.mux", upgradeSeen && upgradeSeen.url === "/api/remote.mux", JSON.stringify(upgradeSeen));
        check("V012Mux Host = u.host", upgradeSeen && upgradeSeen.host === `127.0.0.1:${port}`, upgradeSeen && upgradeSeen.host);
        check("V012Mux 升级携带 cookie", upgradeSeen && upgradeSeen.cookie.includes("dsh-auth-test=cookievalue"), upgradeSeen && upgradeSeen.cookie);
        ready.stop();
    }
} finally {
    try { globalThis.__mux && globalThis.__mux.stop(); } catch (_e) { /* ignore */ }
    await new Promise((resolve) => server.close(resolve));
}

// ---- 5. DshNativePlugin.applyTransportConfig / loadCaCertificate ----
const os = require2("node:os");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-transport-regress-"));
try {
    const caPath = path.join(tmpDir, "rootCA.pem");
    fs.writeFileSync(caPath, CA, "utf8");
    const mkPlugin = (settings) => {
        const p = Object.create(T.DshNativePlugin.prototype);
        p.app = { vault: { adapter: { basePath: tmpDir } } };
        p.settings = settings;
        p.activePort = 3080;
        p.activeKind = "legacy";
        p.api = { baseUrl: "http://127.0.0.1:3080", ca: null };
        p.auth = { opts: {}, invalidated: 0, invalidate() { this.invalidated++; } };
        p.serviceManager = { opts: {} };
        return p;
    };
    const p1 = mkPlugin({ serverUrl: "https://100.64.0.10:3080/", caCertPath: caPath });
    const changed = p1.applyTransportConfig();
    check("applyTransportConfig：custom 地址规范化 + 落 api.baseUrl", changed && p1.activeBaseUrl === "https://100.64.0.10:3080" && p1.api.baseUrl === "https://100.64.0.10:3080", p1.activeBaseUrl);
    check("applyTransportConfig：CA PEM 同步到 api/auth", p1.api.ca === CA && p1.auth.opts.ca === CA && p1.activeKind === "custom");
    check("applyTransportConfig：地址/CA 变更使旧 cookie 失效", p1.auth.invalidated === 1, String(p1.auth.invalidated));
    const p2 = mkPlugin({ serverUrl: "", caCertPath: "" });
    p2.applyTransportConfig();
    check("留空回退 loopback 与系统信任库", p2.activeBaseUrl === "http://127.0.0.1:3080" && p2.api.ca === null && p2.auth.opts.ca === null, p2.activeBaseUrl);
    const p3 = mkPlugin({ serverUrl: "", caCertPath: path.join(tmpDir, "missing.pem") });
    p3.applyTransportConfig();
    check("CA 不可读 → 明确错误并回退系统信任库（不抛异常）", !!p3.caError && p3.caPem === null && p3.api.ca === null, p3.caError);
    const badPath = path.join(tmpDir, "not-a-cert.pem");
    fs.writeFileSync(badPath, "hello", "utf8");
    const p4 = mkPlugin({ serverUrl: "", caCertPath: badPath });
    p4.applyTransportConfig();
    check("CA 非 PEM → 明确错误并回退系统信任库", !!p4.caError && /PEM/.test(p4.caError) && p4.caPem === null, p4.caError);
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
