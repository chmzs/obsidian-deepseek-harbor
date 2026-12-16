# DeepSeek Harbor（中文说明）

> English README: [README.md](./README.md)

**DeepSeek-Harness (DSH) 的原生 Obsidian 侧边栏 —— 让你的笔记库停靠一只鲸鱼。**

[![GitHub release](https://img.shields.io/github/v/release/chmzs/obsidian-deepseek-harbor)](https://github.com/chmzs/obsidian-deepseek-harbor/releases)
[![License](https://img.shields.io/github/license/chmzs/obsidian-deepseek-harbor)](./LICENSE)
[![Min Obsidian](https://img.shields.io/badge/Obsidian-%E2%89%A51.7.2-7c3aed)](https://obsidian.md)
[![Desktop only](https://img.shields.io/badge/platform-desktop-2563eb)](#系统要求)
[![Obsidian Community](https://img.shields.io/badge/Obsidian%20Community-View%20plugin-7c6ce7?logo=obsidian&logoColor=white)](https://community.obsidian.md/plugins/deepseek-harbor)

**[在 Obsidian 社区查看 DeepSeek Harbor →](https://community.obsidian.md/plugins/deepseek-harbor)**

![DeepSeek Harbor 宣传图](docs/assets/promo-hero.png)

## 界面截图

![DeepSeek Harbor 功能总览](docs/assets/promo-features.png)

![DeepSeek Harbor 连接方式与底栏控件](docs/assets/promo-connections.png)

DeepSeek Harbor 是一个 Obsidian 桌面插件：它不套网页 iframe，而是用 Obsidian 原生 UI 直连本地 **DeepSeek-Harness（DSH）** 服务，把 DSH 的智能体对话、工具执行、文件操作和技能系统直接嵌进你的笔记工作流。

在侧边栏里和 DSH 对话，聊天中的 `[[wikilink]]` 可以直接点开对应笔记；选中的文字、当前笔记、图片和文件可以一键引用进输入框；DSH 没启动时插件会自己发现桌面版实例或拉起本地服务，也支持连接你自己的 HTTPS 服务器。

> 隐私：默认只连接本机 DSH，或你在设置里显式配置的服务器。插件不含遥测，不向任何第三方发送数据。

## 亮点

### 原生对话体验
- **原生侧边栏**：在 Obsidian 右侧栏打开，每次可新建分栏；适配明暗主题。
- **完整回合渲染**：流式输出、多步回合、思考过程折叠（懒渲染，点开才渲染）、工具调用分组/活动卡、回合分隔线、分叉（Fork）会话、回到消息底部按钮。
- **消息目录**：按用户消息与回合标题列出会话大纲，点击跳转。
- **代码块优化**：等宽字体、横向滚动、正确的复制按钮位置（悬停显示，不挡文字）。
- **Markdown 渲染**：标题、列表、表格、引用、链接、图片缩放、`dsh-ui` 富卡片（表格/图表/时间线/Mermaid/函数图等）。

### 模型 · 权限 · 模式
- **可检索模型选择器**：从 DSH 的模型目录加载，支持搜索、分组与模型名称显示；会话真实模型按会话记忆，不串工作区。
- **思考强度**：当前模型声明了 `reasoning.efforts` 时才显示，跟随模型自动切换。
- **会话级权限预设**：只读 / 工作区可写 / 完全访问 / 自动，按会话生效，切换后以 DSH 投影为准。
- **发送模式**：`queue`（排队）或 `steer`（运行中插队/引导）。
- **底栏统计**：轮数、步数、生成速度、缓存命中率、输入/输出 token、上下文占用百分比。

### 会话与工作区
- 新建、切换、历史分页、行内重命名、分叉、归档会话。
- 按 Obsidian 当前 vault 自动匹配 DSH 工作区（不存在则创建）；支持切换工作区、查看子代理与后台任务。
- 时间线面板（任务树/进度报告）、导出会话为 Markdown（可配置保存目录，默认 `DSH导出`）。
- 审批请求、用户提问、方案审阅卡片直接嵌入对话流，支持跨会话来源徽标。

### 与 Obsidian 深度桥接
- **聊天内双链**：`[[笔记]]` / `[[笔记|别名]]` 可点击打开；无法解析的断链用黄色虚线下划线标出。可选在 DSH Web 页面也启用双链增强。
- **引用选中文本**：在聊天区或编辑器里选中文字 → 悬浮「引用文本」按钮或右键「引用到 DSH 输入框」，以 Markdown blockquote 形式插入输入框。
- **笔记与附件**：`@` 引用 vault 文件、发送当前笔记、粘贴/上传图片和文件附件。
- **会话导出**：保存到 vault 指定目录，方便进入知识库。

### 连接与自动管理
- **实例选择**：`自动`（优先发现桌面版 App，其次旧版 `dsh web`）/ `桌面版 App` / `旧版 dsh web`。
- **桌面版端口自动发现**：DSH 0.2.1+ 桌面版每次启动端口随机变化时，运行时自动发现并连接。
- **服务自动拉起**：旧版 `dsh web` 可自动启动；桌面版未运行时可自动打开 App 并等待端口就绪；全程不接管/不强杀桌面版进程。
- **自定义服务器 / HTTPS / 私有 CA**：支持显式服务器地址、严格校验证书、私有 CA PEM（不需要关闭 TLS 验证）；支持从凭据自动铸 cookie 或手动 token 兜底。
- **启动竞态处理**：识别 DSH 启动期端口先开、鉴权 provider 后注册、服务尚未激活等窗口，自动重试到就绪，减少「点重连才好」。

## 系统要求

| 项目 | 要求 |
|---|---|
| Obsidian | 桌面版 ≥ 1.7.2（不支持移动端） |
| DeepSeek-Harness (DSH) | 已在本机或可访问的服务器安装并配置好模型/API Key |
| 系统 | Windows、macOS、Linux（重点验证环境：Windows 11 + DSH 0.3.0-rc.2） |

> 本插件只是 DSH 的 Obsidian 界面，不包含 DSH 引擎和模型 API Key。使用前请先安装并配置 [DeepSeek-Harness](https://github.com/deepseek-ai/deepseek-harness.git)。

## 安装

### 方式一：Obsidian 社区插件市场

在 Obsidian 中打开 **设置 → 第三方插件 → 浏览**，搜索 **DeepSeek Harbor** 并安装启用（提交审核通过后可见）。

### 方式二：BRAT

1. 安装并启用 BRAT。
2. 打开 BRAT 设置 → **Add a beta plugin**。
3. 填入仓库地址：

   ```text
   https://github.com/chmzs/obsidian-deepseek-harbor
   ```

4. 启用插件；以后可在 BRAT 中检查更新。

### 方式三：手动安装

1. 从 [Releases](https://github.com/chmzs/obsidian-deepseek-harbor/releases) 下载最新版本的 `main.js`、`manifest.json`、`styles.css`。
2. 在 vault 的 `.obsidian/plugins/` 下新建目录 `deepseek-harbor/`，把三个文件放进去。
3. 重启 Obsidian 或重新加载应用，然后在 **设置 → 第三方插件 → 已安装** 启用 **DeepSeek Harbor**。

> 插件目录名必须是 `deepseek-harbor`（与 manifest 的 id 一致），否则 Obsidian 无法识别。

## 快速开始

1. 确保本机已安装 DSH（推荐桌面版 App，或旧版 `dsh web`）。
2. 打开插件：点击左侧 ribbon 的鲸鱼图标，或命令面板执行「打开面板」。
3. 在输入框提问，Enter 发送，Shift+Enter 换行。
4. 底部可选：排队/引导、模型、思考强度（仅支持的模型）、权限预设、引用当前选区/笔记。
5. 在设置中按需选择「连接的 DSH 实例」、服务器地址、CA 证书与导出目录。

### 连接不上时

1. 插件设置 → 常用 → 确认「连接的 DSH 实例」为 **自动**，或选对应模式。
2. 点击面板或设置里的 **诊断 DSH**：会列出发现的桌面版端口、各候选探活结果与建议。
3. 自定义 HTTPS 服务器：确认地址可达、CA 路径填的是根证书 PEM，且端口是 DSH 实际监听端口。

## 设置项

设置页分为 **常用**、**快捷操作**、**高级** 三部分：

| 位置 | 项目 | 说明 |
|---|---|---|
| 常用 | DSH 安装状态 | 检测本地 DSH 安装；旧版 CLI 形态可一键克隆安装 |
| 常用 | 服务器地址（可选） | 如 `https://100.64.0.10:3080`；留空则走本机实例自动发现 |
| 常用 | CA 证书 PEM 路径（可选） | 私有 CA 的根证书路径；严格校验证书 |
| 常用 | 连接的 DSH 实例 | `自动` / `桌面版 App` / `旧版 dsh web` |
| 常用 | 自动打开桌面版 / 自动启动 | 连接不上时是否帮忙拉起本地 DSH |
| 常用 | 发送模式 | 排队 / 引导 |
| 常用 | 发送后自动打开面板 | 交互开关 |
| 常用 | DSH Web 双链增强 | 可选：给 DSH Web 页面加 `[[wikilink]]` 可点击支持（需重启 DSH Web） |
| 常用 | 导出 Markdown 保存位置 | vault 内相对目录，默认 `DSH导出` |
| 快捷操作 | 在浏览器打开 DSH / 重启 DSH 服务 / 停止 DSH 服务 | 重启/停止仅对旧版或本机自定义服务器生效；桌面版与远程服务器不杀端口 |
| 高级 | 启动命令 / Vault 路径 / 安装目标目录 / 等待时间 / 独立常驻 / 安装地址 / 鉴权 Token | 通常不用改；启动命令留空即自动探测 |

## 开发与回归测试

本仓库无构建链：`main.js` 即源码（CommonJS），`styles.css` 为样式。改完需通过语法检查与回归：

```bash
node --check main.js
for s in fold view render question fence model stats perm instance startup transport link workspace feature; do
  node scripts/$s-regress.mjs
done
node scripts/args-audit.mjs
```

- 离线回归覆盖折叠、渲染、公式/围栏、模型/权限/统计、实例发现、传输/CA、链接、工作区与特性契约。
- 真机回归（需要运行中的 DSH）：`auth-regress.mjs`、`wsgroup-regress.mjs`、`execute-regress.mjs`（支持 `DSH_CA_CERT=<rootCA.pem> https://host:port`）。
- 更详细的架构约束与踩坑记录见仓库内 [AGENTS.md](./AGENTS.md)。

## 许可证与致谢

[MIT](./LICENSE) © wupang；DeepSeek Harbor © chmzs。

DeepSeek、DeepSeek-Harness 与 Obsidian 是其各自所有者的商标。
