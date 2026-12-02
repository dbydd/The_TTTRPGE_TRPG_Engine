# TTTRPGE 跑团项目目录约定与上下文组装规范

> 本规范面向项目作者与自动化 Agent：引擎采用**单进程单战役目录模型**，任何符合以下目录结构的文件夹都可直接通过 `--project-dir` 挂载运行（物理目录路径与 `project.json#id` 解耦，重命名文件夹不影响读写）。

---

## 1. 命令行初始化与启动方式

### 初始化新跑团项目（支持用户或 Agent 脚本化调用）
```bash
# 创建空白原创跑团项目
bun run init-project ./projects/arkham-rain --title "阿卡姆雨夜档案" --subtitle "COC 7th" --location "米斯卡托尼克图书馆"
```

### 通过启动参数注入单个战役目录启动引擎
```bash
bun apps/server/src/index.ts --project-dir /你的路径/arkham-rain --port 3490
```

---

## 2. 项目目录构成约定（混合存储：文件映射 + 关系型 SQLite）

每个跑团项目均为自包含目录 `<project-dir>/`，原则是**配置、设定、文档与 Agent 私有笔记映射为真实文件；高频消息流与关系表落盘到 `runtime.sqlite`**：

```text
<project-dir>/
├── project.json                    # 项目元信息（标题、模板、地点、时间、进度时钟、分支 headCheckpointId、部署模型路由、成员排序）
├── .context/                       # 【项目级可编辑稳定前缀 · 常驻不压缩，经 Pi SDK agentsFilesOverride 注入】
│   ├── SYSTEM.md                   # 桌边 OOC 引擎协议（两套身份卡隔离、反入戏铁律、工具与骰娘协议）
│   ├── KP_SYSTEM.md                # KP 专属 GM 工作手册（仅挂载给 KP，对 AI PL 与人偶物理隔离）
│   ├── RULES.md                    # 本团桌边共守规则与全桌真实玩家名录（人类 vs LLM ↔ 虚构人偶映射）
│   └── STAGE_SYSTEM.md             # 戏内 IC 舞台纯演绎协议（仅挂载给人偶，零 OOC/数值/剧透）
├── runtime.sqlite                  # 关系型 SQLite (WAL)：channels / stage_entries / table_messages / bridge_logs / self_edit_logs / checkpoints / director_frames
├── .checkpoints/                   # 版本化内容寻址检查点（blobs/<sha256>）：保存受管文件清单与 Pi 会话叶节点；回档时精确清理分支后新增文件、经 Pi SessionManager.branch() 非破坏性回溯会话树，保留部署 API 密钥与各 Agent 独立的 Hindsight 长期记忆
├── assets.json                     # 素材库清单索引
├── assets/
│   └── uploads/                    # 本项目上传的头像、换装立绘、三视图与酒馆 PNG 角色卡
├── stickers/                       # 本地表情包图库（支持 png/jpg/gif/webp/svg，聊天室直接读取或上传）
├── puppets/
│   ├── <puppet_id>.json            # 每个角色人偶一个 JSON（酒馆 V2/V3 字段 + 换装衣橱 outfits + 独立 llmConfig + 数值 stateProjection）
│   └── <puppet_id>/
│       └── PUPPET.md               # 【人偶纯戏内稳定前缀 · 可编辑】该人偶的纯 IC 角色卡（零 OOC，常驻不压缩）
├── players/
│   └── <agent_id>/
│       ├── profile.json            # 玩家个人主页（头像、昵称、头衔、签名、绑定人偶、独立 llmConfig、allowSelfEdit、Pi 插件列表）
│       ├── AGENTS.md               # 【玩家 OOC 稳定前缀 · 可编辑】该玩家的 OOC 玩家身份卡（常驻不压缩）
│       └── workspace/              # 【动态按需读取区】玩家隔离工作区（Agent 运行中通过 read/write/edit/grep 按需读写）
│           ├── clues.md            # 示例：推理草稿
│           └── ...                 # 任意 .md / .json / .txt 笔记文件
├── lore/
│   └── <lore_id>.json              # 四层世界书条目（L1_public / L2_discovered / L3_puppet / L4_kp_secret，兼容酒馆关键词与递归逻辑）
├── quests/
│   └── <quest_id>.json             # 任务卡（主线/支线/私密、配图、可勾选目标清单）
├── handouts/
│   └── rules.json                  # 规则手账 / 守则条款
├── map/
│   └── zones.json                  # 迷雾探索地图区域坐标与状态
└── widgets/
    ├── <widget_id>.meta.json       # 动态 UI 沙箱组件元信息
    └── <widget_id>.html            # 动态 UI 沙箱组件源码（运行于 sandbox="allow-scripts" iframe）
```

---

## 3. 双区上下文文件分层矩阵（稳定前缀 vs 动态按需读取）

| 实例角色 | 稳定前缀（常驻不压缩 · KV-Cache 友好 · 可直接编辑） | 动态按需读取区（运行中按需工具检索） | 物理隔离边界 |
| :--- | :--- | :--- | :--- |
| **主持人 KP (`kp-core`)** | `.context/SYSTEM.md` + `.context/RULES.md` + `.context/KP_SYSTEM.md` + `players/kp-core/AGENTS.md` | 项目根目录战役文件（`puppets/`、`lore/`、`quests/`、`handouts/`、`map/`、`widgets/`、`.context/`、`players/kp-core/workspace/`），写入即经 `ProjectWatcherService` 热同步/热挂载画布组件 | 禁止读写 `project.json`、`players/*/profile.json`、`runtime.sqlite*`、`.checkpoints/` 与其他玩家目录；`KP_SYSTEM.md` 与 `L4_kp_secret` 对 PL 和人偶物理不可见 |
| **普通 AI 玩家 (`ai_pl`)** | `.context/SYSTEM.md` + `.context/RULES.md` + `players/<id>/AGENTS.md` | 统一工作目录为 `<project-dir>`，经 Host `fsPolicy` 动态投影：只读 `handouts/rules.json`、`map/zones.json`、L1/已解锁 L2/自身 L3 `lore/*.json`、公开 `quests/*.json`、己方 `puppets/<boundId>/PUPPET.md`、`widgets/`、`stickers/`；可写 `players/<id>/workspace/*`、`handouts/rules.json` 及（开启自改时）`players/<id>/AGENTS.md` | 绝不挂载 `KP_SYSTEM.md` 与 `PUPPET.md`；`tool_call` + `tool_result` 双层拦截并过滤 `ls`/`find`/`grep` 输出，彻底隐藏未解锁世界书、暗线、他人目录与 API 凭据 |
| **戏内人偶 (`puppet`)** | `.context/STAGE_SYSTEM.md` + `puppets/<id>/PUPPET.md` | 零文件系统工具（`noTools: 'builtin'`），仅只读 `search_stage_history` / `read_stage_window` / `search_my_lore` + 命中的 L1/已解锁 L2/所属 L3 世界书 | **严禁接触**任何 `.context/{SYSTEM,KP_SYSTEM,RULES}.md`、`players/`、OOC 消息与 `L4_kp_secret` |

---

## 4. 上下文组装流水线（双区独立编译）

### 4.1 玩家区（Agent / OOC）原生 Pi SDK 会话架构（`apps/server/src/engine/piSessionHub.ts`）
每位 AI 玩家与 KP 均为一个常驻、持久化的 **`@earendil-works/pi-coding-agent` `AgentSession`**（`.jsonl` 会话树存放在 `players/<id>/.pi-sessions/`）：
1. **框架托管能力**：多步工具调用循环、上下文管理、自动压缩（`compaction`）、自动重试（`retry`）、思考等级（`thinkingLevel`）与实时事件流（`session.subscribe`）完全交由 Pi SDK 原生托管。
2. **自定义消息注入（`session.sendCustomMessage`）**：
   - 桌边聊天消息（含位图表情包原生 `ImageContent`）通过 `customType: "trpg_table_message"` 仅注入同一频道成员（严格遵守频道防火墙）；
   - 人偶舞台新演出通过 `customType: "trpg_stage_event"` 静默同步给各 Agent。
3. **Host ACL 角色文件投影 + 响应式文件监听 + 瘦身永久工具面**：
   - 所有 Agent 拥有 Pi 原生文件工具（`read` / `edit` / `write` / `ls` / `find` / `grep`）及 **Pi 原生 `codemode`（QuickJS-WASI 安全沙盒脚本编排）**，统一以 `<project-dir>` 为根目录，由 **`fsPolicy.ts`** 在 `tool_call` 与 `tool_result` 双钩子中实施宿主机级角色 ACL 与目录/搜索结果过滤（同样覆盖 CodeMode 内嵌套调用）：无 VFS 开销，直接以真实文件系统作为单一事实源。
   - **响应式文件监听服务（`ProjectWatcherService`）**：同时监听 OS `fs.watch({ recursive: true })` 与 Agent `write`/`edit` 工具回调（带 `ProjectStore.save()` 回声抑制），支持：
     - **组件热生成/热挂载**：KP 或外部编辑器直接写入 `widgets/<id>.html` 时自动补全 `<id>.meta.json`、切换 `activeWidgetId` 并向前端推送 `campaign_sync` 挂载 iframe；
     - **上下文文件热重载**：编辑 `.context/*.md`、`players/<id>/AGENTS.md` 或 `puppets/<id>/PUPPET.md` 时选择性重建对应 Pi 会话（保留 `.jsonl` 历史）；
     - **战役数据热同步**：编辑 `puppets/*.json`、`lore/*.json`、`quests/*.json`、`handouts/rules.json`、`map/zones.json` 或 `players/*/workspace/*` 即时刷新状态并广播全端（同时触发人偶监听钩子 `syncPuppetStateHooks`）。
   - **分层 MCP（Pi 原生 `createMcpExtension`）**：按 4 层叠加合并 `<project-dir>/.pi/mcp.json` → `project.json#modelConfig.mcpServers` → `players/<id>/.pi-agent/mcp.json` → `profile.json#mcpServers`；支持 stdio / Streamable HTTP / OAuth，支持 `exposure: "codemode" | "deferred" | "direct" | "hidden"` 及单 Agent 覆写/禁用全局 MCP。
   - **原生 Pi 插件与 Skills 兼容**：通过 `DefaultResourceLoader` 真实加载 `<project-dir>/.pi/extensions`、`.pi/skills`、单 Agent `.pi-agent/extensions` / `skills`、配置路径及可选继承 `~/.pi/agent/`；所有无头能力（自定义工具、生命周期钩子、MCP 注册、Skills、Prompt Templates、CodeMode、Tool Search）100% 兼容（仅 TUI 终端专属组件在 Web 无头模式下为空操作）。
   - **发送聊天消息本身是一个一等工具（`post_table_message`）**；Agent 自主决定是否探索文件、跑脚本、调 MCP/工具、发言，或不发消息自然停机。
4. **双层同构可组合 Director 栈（`directorStack.ts` + `sessionDirectors.ts` + `campaignDirectorService.ts`）**：
   - **单会话级 `SessionDirectorStack`**（原生挂载 Pi 1.7.0 `before_provider_request` 外→内 与 `agent_before_settle` 内→外）：支持 `Pass / Continue / Yield / Push / Done / Fail` 六原语，内置 `ForceToolDirector`（被点名未调 `post_table_message` 时在停机前拦截补调）、`KpAdjudicationDirector`（KP 调完 `kp_dice(mode="roll")` 自动入栈确保公布裁决/推舞台）、`WidgetQualityDirector`（KP 写 `widgets/*.html` 自动校验 HTML 与 `postMessage` 桥接）、`PuppetIcGuardDirector`（挂载人偶会话 `agent_before_settle`，拦截 OOC/L4 剧透并走原生续跑重写）。
   - **战役级 `CampaignDirectorStack`**（落盘至 `runtime.sqlite#director_frames` 并随 `kp_checkpoint` 自动快照与回档）：统一编排 `table_cascade`（桌边接力）、`free_chat`（自由开麦）、`pending_check`（KP 抛待检定卡自动压栈暂停外层自由麦/接力，结算后自动 `Done` 弹栈）与 `stage_beat`（舞台逐拍顺演），前端桌边顶部实时展示导演栈面包屑并支持一键弹栈。

### 4.2 人偶区（Puppet / IC）受限 Pi SDK 会话与监听钩子（`apps/server/src/engine/piPuppetHub.ts`）
每个人偶同样是一个持久化但严格受限工具权限的 **`@earendil-works/pi-coding-agent` `AgentSession`**（`.jsonl` 会话树存放在 `puppets/.pi-sessions/<puppet_id>/`）：
1. **严格工具隔离（`noTools: 'builtin'`）**：零文件系统 / Bash 权限，绝不接触 `players/`、桌边 `table_messages` 或 `L4_kp_secret`。
2. **纯戏内只读记忆探索工具**：装备 3 个只读戏内工具，允许人偶随时自主回溯历史剧情与允许知晓的世界观：
   - `search_stage_history(query, limit?)`：按关键词/人物/地点搜索完整舞台演出历史；
   - `read_stage_window(fromIndex, count?)`：按序号窗口翻阅任意一段早期舞台前后文；
   - `search_my_lore(query?)`：仅检索 `L1_public` + 已解锁 `L2_discovered` + 自身 `L3_puppet`（硬过滤 `L4_kp_secret` 与他人 `L3`）。
3. **状态变化监听钩子（`syncPuppetStateHooks`）与实时舞台流**：
   - 引擎监听每次状态变更，自动对比人偶的换装（`activeOutfitId`）、体力/认知、即时体感、随身物品、技能专长、场景位置以及新解锁的可感知线索，一旦变化即自动通过 `sendCustomMessage({ customType: "puppet_state_update" })` 注入到该人偶会话；
   - 新产生的舞台旁白与同场演出通过 `customType: "stage_beat"` 实时推送，避免重复注入。
4. **混合世界书与出戏守卫**：每轮结合 SillyTavern 关键词扫描 + System One 语义召回（`selectSemanticLore`），并在发布前经 System One OOC/剧透守卫（`auditPuppetPerformance`）审计（命中违规时自动触发一次纯戏内重写）。

### 4.3 System One 统一快速决策层（`apps/server/src/engine/systemOne.ts`）
基于 `@earendil-works/pi-ai` 内置分类器接口（`typesafe-system-one` / `openai-decisions` + 通用结构化 Noul/Choice 回退），覆盖 6 个影响跑团流程的高摩擦判断节点：
1. **桌边多 Agent 唤醒与麦权回收（`decideAgentsToWake` + `yield_to_human`）**，支持 `@全体成员` / `@all` 及排除过滤语法 `@all![KP]` / `@all![阿哲,小满]` / `@全体成员![KP]`（被排除成员直接跳过 System One 唤醒且在当轮自由接力中锁定屏蔽）
2. **舞台逐拍顺序导演（`decideNextStagePuppet`）**：KP 公告或舞台推进后，逐拍评估 `end_scene_beat`、`next_speaker` 与各在场人偶 `react_<id>`，按戏剧顺序调度包括我方人偶在内的全部在场角色依次接戏（`亲演` 模式下自动跳过我方人偶把写作权留给人类）
3. **托演意图分流（`decideTableAutoActIntent`：区分纯 OOC 闲聊 / 戏内行动 / 找 KP 裁决）**
4. **L2 线索解锁与任务目标达成判定（`evaluateStageProgression`，取代易误判正则）**
5. **语义级世界书相关度召回（`selectSemanticLore`）**
6. **人偶出戏 / L4 绝密剧透守卫（`auditPuppetPerformance`）**

### 4.4 Hindsight 长期记忆 RAG 层（`packages/pi-hindsight-s1enhanced` + `apps/server/src/engine/hindsightRag.ts`）
迁入并升级维护自 `@dbydd/pi-hindsight-s1enhanced`（已移除 OMP 兼容层，全面升级适配 Pi SDK 1.7.0 与多 Agent 无头隔离）：
- **三层严格分库隔离**（绝不污染宿主 `~/.pi/agent/hindsight.json`）：
  - 公共库 `tttrpge-<projectId>-public`：L1/已解锁 L2 公共设定与公开舞台史（KP 可读写，AI 玩家与人偶只读）；
  - 玩家/KP 私有库 `tttrpge-<projectId>-agent-<agentId>`：每位玩家与 KP 各自独立读写（`kp-core` 秘密永不泄漏给 PL）；
  - 人偶角色库 `tttrpge-<projectId>-puppet-<puppetId>`：仅存角色纯戏内经历与 L3 记忆，零 OOC 访问。
- **System One 决策路由 + 无痕 Ephemeral Recall**：每轮推演前经 `context` 钩子自动召回（不污染 `.jsonl` 转录），轮末经独立 JSONL 队列异步 Retain，同时直接暴露 `hindsight_recall` / `hindsight_retain` / `hindsight_reflect` / `hindsight_status` 驻留工具（冷路径管理类工具保持 `deferred` 供 `tool_search`/`codemode` 按需调用）。

---

## 5. 瘦身永久工具面与文件系统热同步对照表（The Harness Playbook 极简深原语原则）

### 5.1 所有玩家共有能力（AI PL 共 4 个永久领域工具 + 6 个受控文件原语）

| 人类界面控件 | Agent 侧工具 / 文件原生路径 | 实际效果 |
| :--- | :--- | :--- |
| 聊天室输入发言 / 表情包 / `@` 艾特 | `post_table_message(channelId, body, stickerName?)` | 在当前频道发言或附带本地/内置表情包（支持 `ls stickers` 查本团自定义表情）；支持 `@全体成员` / `@all![除外成员]` 与定向 `@` 唤醒 |
| 聊天室待检定卡 `执行权威掷骰` | `resolve_pending_check(channelId, messageId?)`（仅 AI PL） | 仅允许结算 KP 发给自己的待检定卡，由「🎲 骰娘 · 权威判定」以 CSPRNG 统一裁定成败并广播通知（暗骰结果仅密送 KP） |
| 聊天室 `+ 拉私聊 / 群聊` | `create_channel(kind, memberNames, name?, openingMessage?)` | 发起或复用一对一私聊或自定义分队群聊，频道外物理隔离 |
| 左栏舞台 `导演指令` + `换装` | `direct_puppet(intent, puppetName?, switchOutfit?)` | 驱动绑定人偶（KP 可指定 NPC）走人偶模型登台演出，可选顺带解锁并切换衣橱造型 |
| 右栏 `规则手账` 标红 | 原生 `edit` 修改 `handouts/rules.json` | 玩家与 KP 均可直接编辑规则手账 JSON 标红并批注疑点，`ProjectWatcherService` 实时热同步前端画布 |
| 个人 `私有工作区` / `身份卡自改` | 原生 `read`/`edit`/`write`/`ls`/`find`/`grep` 操作 `players/<id>/workspace/*` 与（开启 `allowSelfEdit` 时）`players/<id>/AGENTS.md` | 零自定义包装工具；`AGENTS.md` 修改后自动热重载稳定前缀 |

### 5.2 KP 专属能力（仅 `kind === 'kp'` 放行，KP 共 6 个永久领域工具 + 文件热同步）

| 场景能力 | KP 工具 / 文件原生路径 | 实际效果 |
| :--- | :--- | :--- |
| 推进剧情 / 写舞台旁白 | `kp_narrate(narration, advanceMinutes?, advanceClock?, location?, wakePuppets?, ...)` | 推进时间与时钟、向舞台区写入旁白并经 System One 顺序唤醒在场人偶接戏 |
| 发起待检定卡 / 召唤权威骰娘裁定 | 统一深工具 `kp_dice(mode: "request" \| "roll", ...)` | `request` 抛出待检定卡；`roll` 立即召唤权威骰娘为任意角色/NPC 出点（支持 d100 低出、d20/DC 高出、纯点数及暗骰密送 KP） |
| 时间线检查点 / 存档与回档 | 统一深工具 `kp_checkpoint(action: "save" \| "list" \| "restore", ...)` | 创建检查点、列出回退点或一键回溯整场战役状态与全员/人偶 `.pi-sessions` |
| 改角色卡 / 解锁世界书 / 推进任务卡 / 切地图 | 原生 `read`/`edit`/`write` 直接改 `puppets/<id>.json`、`lore/<id>.json`、`quests/<id>.json`、`map/zones.json` | 落盘即由 `ProjectWatcherService` 自动热同步到前端画布、角色 ACL 投影与人偶监听钩子 |
| 右栏 `KP 热生成组件` | 原生 `write` 直接写入 `widgets/<id>.html`（含 `<title>` 与 `postMessage`） | 文件监听自动补全 `.meta.json`、切换 `activeWidgetId` 并热挂载隔离 iframe 到动态画布 |

---

## 6. 代码分层架构约定（前端 MVVM + 后端 Service/Route 分层）

为便于人工维护与 LLM 局部精准演进，前后端均强制遵守清晰分层边界：

### 6.1 前端 MVVM 分层（`apps/web/src/`）
- **响应式内核（`mvvm/observableStore.ts`）**：零第三方依赖的纯 TS `ObservableStore<T>` + 基于 React 19 `useSyncExternalStore` 与浅比较快照缓存的 `useStoreSelector`。
- **Model 层（`models/`，严禁引入 React）**：`appStore.ts` 持有单一权威应用状态，`campaignRepository.ts` 统一封装 REST (`trpgApi`) 与 `/ws` 实时同步。
- **ViewModel 层（`viewmodels/`，严禁引入 React）**：按业务域拆分为 `workspaceViewModel` / `stageViewModel` / `tableViewModel`（含 `@all![除外成员]` 补全状态机）/ `canvasViewModel` / `managementViewModel` / `modelPickerViewModel`（OMP 风格多 Provider 模型拉取与筛选）/ `agentWorkbenchViewModel`（Pi 进程实时思路、Trace 过滤与 MCP 覆写），暴露纯派生视图状态与语义化命令，支持 `bun test` 无 DOM 毫秒级单测（`viewmodels/__tests__/mvvm.test.ts`）。
- **View 层（`App.tsx` + `components/`，严禁直接调用 `fetch` / `WebSocket` / `trpgApi`）**：纯声明式 TSX，含 OMP 风格三栏 `ModelPickerModal` 与一等观测配置工作台 `AgentWorkbenchModal`，只绑定对应 ViewModel 的派生属性与命令动作。

### 6.2 后端服务与路由分层（`apps/server/src/`）
- **薄装配入口（`index.ts`）**：仅负责 CLI 参数（`--help` / `spec` / `init`）、依赖注入装配与 `Bun.serve` 路由分发。
- **HTTP 工具层（`http/responses.ts`）**：CORS、JSON 响应与 `/assets/*` 静态资源安全映射。
- **领域服务层（`services/`）**：`context.ts`（DI 上下文与纯助手）、`realtimeHub.ts`（WS 广播、状态钩子与实时 `agent_trace` 推流）、`stickerService.ts`（表情包目录与多模态图注）、`stageOrchestrator.ts`（System One 逐拍顺演导演与中止控制）、`tableOrchestrator.ts`（桌边多 Agent 接力与自由开麦）、`modelCatalogService.ts`（基于通用供应商注册表并发探测 `openai-completions` / `openai-responses` / `anthropic-messages` `/v1/models`，零硬编码厂商预设）、`piObservatoryService.ts`（解析 Pi `.jsonl` 思维链与工具 Trace、Context Files、MCP 能力与防火墙脱敏）。
- **领域路由层（`routes/`）**：`campaignRoutes.ts`、`stageRoutes.ts`、`tableRoutes.ts`、`entityRoutes.ts`。
