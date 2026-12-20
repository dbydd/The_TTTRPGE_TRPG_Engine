# TTTRPGE — 双区 AI 跑团引擎

> **人类和 AI 同桌跑团。** 桌边（OOC）用来聊天、掷骰，舞台（IC）上是人偶在演戏，右侧还有一块可编程画布。整个战役就是一个目录，可以直接读、改、进版本管理。
>
> *Filesystem-first, Pi-SDK-native multi-agent TRPG tabletop engine with strict OOC Player / IC Puppet isolation, programmable canvas tabs, authoritative CSPRNG Dice Maiden, Hindsight + LLMWiki memory, shared Agent Vault and live token/cost telemetry.*

<p align="center">
  <img src="docs/screenshots/desktop-workbench.png" alt="桌面端三栏工作台" width="100%">
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/desktop-kp-view.png" alt="人类 KP 视角"></td>
    <td width="50%"><img src="docs/screenshots/desktop-appearance.png" alt="外观与动效面板"></td>
  </tr>
  <tr>
    <td align="center">人类 KP 视角（并行检定 / 舞台微操）</td>
    <td align="center">液态玻璃外观与动效调节</td>
  </tr>
</table>

<table>
  <tr>
    <td width="25%"><img src="docs/screenshots/mobile-stage.png" alt="竖屏 · 剧场"></td>
    <td width="25%"><img src="docs/screenshots/mobile-table.png" alt="竖屏 · 桌边"></td>
    <td width="25%"><img src="docs/screenshots/mobile-canvas.png" alt="竖屏 · 画布"></td>
    <td width="25%"><img src="docs/screenshots/mobile-sheet.png" alt="竖屏 · 操作面板"></td>
  </tr>
  <tr>
    <td align="center">竖屏 · 剧场</td>
    <td align="center">竖屏 · 桌边</td>
    <td align="center">竖屏 · 画布</td>
    <td align="center">竖屏 · 视角与操作</td>
  </tr>
</table>

## 亮点

- **双区隔离与分队分镜**：玩家在桌边商量、掷骰，人偶在舞台上演出。人偶各自只有有限视角，看不到 OOC 聊天、KP 的秘密和骰子数值；分队场景支持 `presentPuppetIds` 分镜视野隔离，不在场人偶的舞台内容对玩家自动隐藏。
- **双区实时流式与行内微调**：桌边与舞台均支持实时流式输出，支持对台词进行行内编辑与非破坏式截断重演。
- **AI 当真正的牌友**：AI KP 和 AI 玩家各有一份 `AGENTS.md` / `SYSTEM.md` / `RULES.md`，在主桌、私聊和分队频道里跟人类平等对话。
- **权威骰娘**：用 CSPRNG 掷骰，支持 CoC 7th 百分骰、对称八档、PF2e 四档、d20 过阈、批量并行掷骰和 KP 暗骰。
- **可编程画布**：`widgets/*.html` 是热重载的 iframe 标签页，通过双向 Widget Bridge 和桌边、舞台互通。内置六个模板：规则手账、任务板、剧情时钟、探索地图、白板、空白画布。
- **记忆与知识**：本地 LLMWiki、可选的 Hindsight 向量/图记忆，以及可跨战役复用的共享 Agent Vault。
- **成本透明**：每个 agent 都显示上下文占用、Prompt Cache 命中率、累计 token 和 USD 估算。压缩上下文时不丢历史，agent 可以自己检索原文。
- **可编排液态玻璃工作台**：桌面端支持可拖拽调宽、折叠与全屏切换的三栏工作台，内置纯玩家防剧透锁；配合玻璃折射、指针高光、弹簧动效与流光极光背景。竖屏有底部液态 Dock 和手势切页，可随时减弱动效。详见 [docs/FRONTEND_LIQUID_GLASS.md](docs/FRONTEND_LIQUID_GLASS.md)。

## 架构

一场跑团拆成**三块同步面板**，背后是一个自包含的战役目录（`project.json` + `runtime.sqlite` + 可读的 Markdown/JSON 文件）：

1. **人偶舞台区（IC Stage）**
   - 每个角色（PC / NPC）运行在独立、受限的 Pi `AgentSession` 中（`puppets/.pi-sessions/<id>/`），只有有限视角。
   - 支持导演模式、亲演、单拍或多拍（1/4/8）自动演出，连续演出可以随时打断，输出实时流式上屏，台词支持行内微调与截断。
   - 支持分队分镜视野隔离（按场景在场人偶列表过滤），以及 SillyTavern 角色卡（PNG/JSON）和世界书（L1 公开 / L2 已发现 / L3 人偶 / L4 KP 秘密）。
2. **桌边玩家聊天室（OOC Table）**
   - 有主桌、私聊和分队频道，实时流式显示，当前轮次的新消息会高亮并提供跳转到首条新消息的按钮；三栏支持拖拽、折叠、全屏与纯玩家防剧透锁。
   - 每个 agent 有实时遥测：上下文条、缓存命中、费用估算，上下文压缩时会发系统提示。
   - 压缩不丢历史：每个 AI 都有只读的 `search_my_history` / `read_my_history` 工具，只能查自己的记录。
3. **可编程画布（Canvas）**
   - 默认是空白的标签条。`ProjectWatcherService` 负责热重载，Widget Bridge 双向打通 `widget ⇄ table/stage/agent`。

**Agent Harness**

- `fsPolicy`：文件系统读写防火墙，按角色划分，全局和单个 agent 两级控制，覆盖 CodeMode（QuickJS WASI）沙箱和受控 Bash。
- 素材库自动入库：agent 或 MCP 工具生成的图片会自动登记到 `assets.json`。
- 不硬编码上限：上下文窗口、输出 token 和价格都从供应商的 `/v1/models` 和 Pi 内置目录里自动获取。
- 版本化存档：内容寻址快照，加上 Pi `SessionManager.branch()` 的非破坏式时间线回滚。

## 快速开始

### 依赖
- [Bun](https://bun.sh/) `>= 1.3`
- 可选：任意 OpenAI / Anthropic / Gemini 兼容的模型网关（OpenRouter、Ollama 等）
- 可选：[Hindsight](https://github.com/vectorize-io/hindsight)，提供长期记忆

### 开发模式
```bash
bun install
bun run dev
```
- 后端 API 和 WebSocket：`http://127.0.0.1:3490`
- 前端 Vite：`http://127.0.0.1:5173`

### 接入模型

**方式一：ACP（Agent Client Protocol）智能体直连（免 Key）。** 除 OpenAI / Anthropic / Ollama 等 HTTP API 外，引擎原生支持符合官方 ACP 标准的本地智能体 CLI（例如 `omp --mode=acp`）。在首次打开的「30 秒开团向导」或「项目设置 → 模型路由」中即可一键探测本机预设并拉取可用模型与模式，桌边 KP、AI 玩家与舞台人偶均可独立挂载。

**方式二：在界面里配置 HTTP API。** 顶栏打开「成员与模型」或「项目设置 → 模型路由」，添加自定义 OpenAI / Anthropic / Ollama 兼容端点，填 Base URL、模型 ID 和 Key。

**方式三：建战役时用环境变量预填。** `init` 会把下面三项写进新战役，KP、AI 玩家和人偶都会默认用这个模型：

```bash
export TTTRPGE_LLM_BASE_URL=https://openrouter.ai/api/v1
export TTTRPGE_LLM_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free   # 任意 :free 模型都可以试
export TTTRPGE_LLM_API_KEY=sk-or-...                              # 你的 OpenRouter key
bun run init-project ./my-campaign --title "雾港疑云" --location "旧码头"
bun apps/server/src/index.ts --project-dir ./my-campaign
```

> [!NOTE]
> 免费模型通常有限流，而且响应偏慢，一轮 KP 叙事加人偶反应可能要 1~3 分钟。拿来体验和调试够用，正式开团建议换成付费或本地模型。

### 编译独立 CLI（`tttrpge`）
```bash
bun run install:cli
```
这一步会构建 Web UI，把它连同 QuickJS WASI 和 codemode worker 编译成单个原生二进制，并安装到 `~/.local/bin/tttrpge`。

```bash
tttrpge init ./my-campaign --title "My Campaign" --location "Starting Town"
tttrpge --project-dir ./my-campaign
```

### 测试与类型检查
```bash
bun test apps/server apps/web
bun run typecheck
```

## 目录结构

```text
├── apps/
│   ├── server/                 # Bun HTTP/WS 服务、Pi SDK Agent 与 Puppet Hub、SQLite/FS 存储
│   └── web/                    # React + Vite MVVM 前端（models / viewmodels / components）
├── packages/
│   └── pi-hindsight-s1enhanced/# Pi 扩展：隔离的 Hindsight RAG 与 System One 路由
├── scripts/
│   ├── build-cli.ts            # 单文件二进制编译（Bun + 内嵌 QuickJS WASI）
│   └── install-cli.sh          # 本地 CLI 安装脚本
└── docs/                       # 需求、架构规格、前端设计说明、审计报告
```

## 文档

- [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)：产品需求与路线图
- [docs/PROJECT_SPEC.md](docs/PROJECT_SPEC.md)：架构规格
- [docs/FRONTEND_LIQUID_GLASS.md](docs/FRONTEND_LIQUID_GLASS.md)：液态玻璃前端设计与后端对接约定
- [docs/reports/](docs/reports/)：实现审计报告

## License

[MIT](./LICENSE) © 2026 dbydd
