# The TTTRPGE（Tabletop True-TRPG Engine）产品需求文档（PRD）

> **文档状态**：v1.1（核心决策已确认，进入原型与架构阶段）  
> **创建日期**：2026-12-01  
> **核心定位**：玩家（Agent）与角色（人偶）彻底解耦的双层 AI 跑团引擎（优先 Web 端，原生提供桌面端与手机竖屏两套独立布局）  
> **关键参考**：
> - 人偶区与世界书机制对标：[SillyTavern](file:///Users/dbydd/manual_install_pkgs/SillyTavern)
> - 玩家区与 KP Agent 底座：`@earendil-works/pi-durable` 及直接嵌入完整 Pi 实例（复用 Pi 插件与 Skills/MCP 生态）

---

## 1. 项目愿景与核心范式

### 1.1 背景与痛点

现有的 AI 角色扮演（RP）软件（以 SillyTavern 为代表）围绕“单层沉浸式对话”设计：LLM 直接扮演角色本身，用户扮演 `{{user}}`。这种范式非常适合轻度文字 RP，但在**真正的 TRPG（桌上角色扮演游戏 / 跑团）**场景下存在根本性结构缺陷：

1. **玩家与角色混为一谈**：传统 RP 中没有“桌边玩家（PL）”的概念。LLM 要么完全沉浸在角色里导致不会讨论战术、不懂规则、无法查资料和推理；要么为了推进游戏频繁出戏（OOC），破坏戏剧沉浸感。
2. **缺乏真正的 Agent 能力**：现实中跑团的玩家可以一边聊天，一边翻规则书、做推理笔记、画关系图、甚至上网查 1920 年代波士顿的火车时刻表或武器口径；而传统 RP 对话模型本质上是无状态文本续写器，缺乏持久工作区、联网检索和工具调用能力。
3. **缺少权威主持人（KP/GM）与信息隔离**：跑团需要 KP 掌握隐藏模组信息、执行暗骰、裁决检定、管理游戏数值并在分头行动时维持信息壁垒（防止超游 / Meta-gaming）。
4. **桌面表现力固化**：不同 TRPG 规则（COC、DND、赛博朋克、无限流、规则怪谈）需要的桌面辅助工具千差万别（调查员卡、线索板、战术地图、报纸讲义、SAN 值波动表、黑客终端），传统聊天框难以承载。

### 1.2 核心设计哲学：双层解耦 + KP 桥接

TTTRPGE 将一次跑团会话严格拆分为**两个独立但通过 KP 协同的空间**：

| 维度 | **桌上层 / Agent 区（OOC：玩家聊天室）** | **戏内层 / 人偶区（IC：角色剧场）** |
| :--- | :--- | :--- |
| **参与主体** | 人类玩家 + AI 玩家（PL Agents） + KP（真人或 AI Agent） | PC 人偶 + NPC 人偶 + KP（以传统 RP 中 `{{user}}`/旁白身份出场） |
| **认知视角** | 桌边上帝视角（受各自信息权限限制）：知道规则、骰子、战术、现实常识与模组进程 | 严格角色视角（IC）：只知道角色经历、人设与当前所见所闻，**严禁超游** |
| **核心能力** | 完整 **Pi Durable** 实例：长程持久状态、独立笔记工作区、联网搜索、工具调用、MCP/Skills 扩展 | 借鉴 **SillyTavern** 生态：角色卡、世界书、正则宏、群聊互动、Swipe 重生成、极佳文风演出 |
| **模型与成本策略** | 强推理 / 强工具调用模型，追求策略深度、长程记忆与稳定性 | 不强求 KV Cache 命中，按当前镜头动态拼装上下文；**原生友好本地模型**（如 `omlx` / Ollama / llama.cpp）及云端模型混合部署 |
| **主要产出** | 战术讨论、闲聊吐槽、行动声明、检定掷骰、数值结算、**导演指令（Acting Direction）**、动态 UI 组件 | 沉浸式文学对话、神态动作描写、角色间自然羁绊与戏剧冲突 |

> **关键亮点 — “玩家性格”与“人偶人设”分离**：  
> 一个喜欢在桌边吐槽、疯狂做 Excel 推理表格的理科生 AI 玩家（PL Agent），完全可以操控一个沉默寡言、优雅冷酷的维多利亚时代神秘学女侦探（Puppet）。两者互不串台，既保留了跑团的桌边欢乐，又保证了故事文本的高级感。

### 1.3 KP 的双重身份：沟通两区的唯一桥梁

KP（Keeper / Game Master）是整个系统的核心枢纽，同时横跨两个空间：

- **在 Agent 区（玩家聊天室）**：KP 是真正的跑团主持人。它掌握秘密模组、回答玩家提问、裁定是否过检定、发起明骰/暗骰、结算角色状态变化、维护世界时钟，并动态操作 UI 画布向桌面投放线索、地图和状态面板。
- **在人偶区（角色剧场）**：KP 扮演传统 SillyTavern 中 **`{{user}}`（旁白 / 世界环境 / 命运裁决者）** 的角色，负责抛出场景描写、推进外部事件、将检定成功/大失败转化为戏内客观后果，并在需要时随时召唤/接管任意 NPC 人偶与 PC 人偶对戏。

### 1.4 支持的游玩模式

系统设计需原生支持以下开团组合（无缝切换，无需换架构）：

1. **单人带玩模式（主推核心）**：1 名人类 PL + 1 名 AI KP + 2~4 名 AI PL（人类像真人跑团一样加入桌边，随时开一桌高质量团）。
2. **人类带团模式**：1 名人类 KP + 2~5 名 AI PL（人类享受当 KP 折磨/引导一群有思想、会讨论、会整活的 AI 玩家）。
3. **人类 + AI 副 KP 协同模式**：人类主导剧情与大方向，AI Co-KP 负责繁琐的规则计算、NPC 调度、世界书维护和动态 UI 生成。
4. **全 AI 观战 / 导演模式**：全员 AI 自运转跑团，人类作为观众随时暂停、修改走向、客串 NPC 或打赏提示。
5. **（远期扩展）多真人混玩模式**：多名真人玩家与多名 AI 玩家同桌联机。

---

## 2. 系统总体架构与核心工作流

### 2.1 双层架构拓扑

```mermaid
flowchart TB
    subgraph UI["前端工作台（Workbench UI）"]
        StageUI["人偶舞台区\n(Stage Theatre / IC)"]
        TableUI["玩家聊天室\n(Agent Table Chat / OOC)"]
        CanvasUI["动态组件画布区\n(Dynamic Generative UI Sandbox)"]
    end

    subgraph Core["TTTRPGE 核心引擎（Engine Runtime）"]
        EventBus["事件总线与回合调度器"]
        DiceState["权威掷骰器 & 规则无关状态库"]
        Firewall["信息隔离防火墙\n(Visibility & Anti-Metagaming)"]
        LoreEngine["分层世界书引擎\n(SillyTavern 兼容 + 迷雾解锁)"]
        WidgetHost["动态 UI 宿主桥\n(Schema + Sandboxed iframe)"]
    end

    subgraph AgentZone["Agent 区（Pi Durable Harness）"]
        KPAgent["KP Agent\n(Pi Durable 实例 + 秘密模组工作区)"]
        PL1["AI 玩家 1\n(Pi Durable + 联网/工具/私有笔记)"]
        PL2["AI 玩家 2\n(Pi Durable + 联网/工具/私有笔记)"]
        HumanPL["人类玩家 / 人类 KP"]
    end

    subgraph PuppetZone["人偶区（Stage Engine — 类 SillyTavern）"]
        PuppetRuntime["动态 Prompt 组装器\n(角色卡 + 世界书 + 导演指令 + 戏内历史)"]
        ModelRouter["模型路由器\n(本地 omlx/Ollama + 云端 API)"]
        PC1["PC 人偶 1"]
        PC2["PC 人偶 2"]
        NPCs["NPC 人偶池"]
    end

    UI <--> EventBus
    CanvasUI <--> WidgetHost
    WidgetHost <--> DiceState

    AgentZone <--> EventBus
    KPAgent <--> Firewall
    KPAgent <--> DiceState
    KPAgent <--> WidgetHost
    KPAgent -- "以 {{user}}/旁白身份驱动舞台" --> PuppetRuntime
    PL1 -- "下发本轮表演意图 (Acting Direction)" --> Firewall
    PL2 -- "下发本轮表演意图 (Acting Direction)" --> Firewall
    Firewall --> PuppetRuntime

    LoreEngine --> PuppetRuntime
    LoreEngine --> AgentZone
    PuppetRuntime --> ModelRouter
    ModelRouter --> PC1 & PC2 & NPCs
    PC1 & PC2 & NPCs -- "戏内演出文本回传" --> Firewall
    Firewall -- "经可见性过滤后同步给桌边" --> TableUI
    Firewall --> AgentZone
```

### 2.2 标准跑团回合生命周期（OOC ↔ IC 闭环）

```mermaid
sequenceDiagram
    participant KP as KP (Agent/人类)
    participant Table as 玩家聊天室 (OOC)
    participant PL as 玩家群 (AI Pi / 人类)
    participant Engine as 引擎 (骰子/状态/UI)
    participant Stage as 人偶舞台区 (IC)
    participant Puppet as PC/NPC 人偶模型

    Note over KP,Puppet: 阶段 1：场景抛出（KP 桥接双区）
    KP->>Stage: 以 {{user}}/旁白 发布环境描写与危机事件
    KP->>Table: 同步当前局势，询问“各位准备怎么做？”
    KP->>Engine: (可选) 更新动态 UI（如展示场景平面图/线索卡）

    Note over KP,Puppet: 阶段 2：桌边讨论与行动声明（纯粹 OOC）
    PL->>PL: Pi Agent 查笔记 / 联网考据 / 查阅公开世界书
    PL->>Table: 讨论战术、吐槽、提问、正式声明行动意图
    KP-->>PL: (可选) 密聊频道发送单独情报

    Note over KP,Puppet: 阶段 3：规则裁决与结算
    KP->>Engine: 要求检定 / 执行暗骰
    PL->>Engine: 调用权威掷骰工具 (如 1d100 侦查)
    Engine->>Table: 广播检定结果（大成功/困难成功/大失败）
    KP->>Engine: 原子更新角色数值 (HP/SAN/物品) & 解锁世界书条目

    Note over KP,Puppet: 阶段 4：下发导演指令并上戏（OOC → IC）
    KP->>Stage: 以 {{user}}/旁白 描写检定后的客观环境变化
    PL->>Stage: 向自己绑定的人偶发送私有“表演意图”\n(例: 强装镇定推开门，结果脚滑绊倒，顺便嘴硬)
    Stage->>Puppet: 动态组装 Prompt (角色卡 + 触发世界书 + 当前状态 + 表演意图)
    Puppet->>Stage: 演绎纯粹 IC 对话与神态描写（不泄露任何 OOC）
    KP->>Puppet: (可选) 召唤 NPC 人偶接戏回应

    Note over KP,Puppet: 阶段 5：舞台回传（IC → OOC）
    Stage->>Table: 将本轮舞台演出实录/摘要按在场权限同步回玩家聊天室
    Note over KP,Puppet: 进入下一轮循环（或切入人偶区自由闲聊模式）
```

### 2.3 两种演出节奏模式

1. **标准跑团模式（Directed Turn Mode）**：严格走上述 `OOC 决策 → 检定结算 → 导演意图下发 → IC 演出 → 回传` 闭环，适用于调查、解谜、战斗、关键剧情节点。
2. **自由演戏模式（Freeform Stage Banter Mode）**：在酒馆休整、车厢赶路、营地闲聊等无需过检定的轻松桥段，玩家或 KP 可一键开启“人偶自由互动”（类似 SillyTavern 群聊），让人偶们基于角色卡与世界书自主聊上 3~5 轮；玩家或 KP 随时可以点击“切回桌边 / 暂停”或由 KP 插入突发事件打断。

---

## 3. 人偶区需求规格（Stage / Puppet Zone）

人偶区的核心设计原则是：**充分吸收 SillyTavern 经过社区多年验证的 RP 资产标准与 Prompt 编排能力，同时针对“非 Cache 依赖 + 玩家导演驱动 + 本地模型演出”做现代化重构。**

### 3.1 角色人偶卡（Puppet Card）

#### 3.1.1 SillyTavern 资产兼容（必须支持）
参考 [char-data.js](file:///Users/dbydd/manual_install_pkgs/SillyTavern/public/scripts/char-data.js) 与 [character-card-parser.js](file:///Users/dbydd/manual_install_pkgs/SillyTavern/src/character-card-parser.js)：
- **导入/导出格式**：
  - PNG 图片嵌入元数据（同时兼容 V2 `chara` 与 V3 `ccv3` tEXt chunk，读取时 V3 优先）。
  - 纯 JSON（Character Card V2 / V3 规范）与 CharX 压缩包（基础元数据与资源提取）。
- **核心兼容字段**：
  - `name`、`description`、`personality`、`scenario`、`first_mes`、`alternate_greetings`、`mes_example`、`creator_notes`、`tags`、`system_prompt`、`post_history_instructions`、`character_book`（角色内置世界书）。
  - `extensions.talkativeness`（群聊活跃度）、`extensions.depth_prompt`（深度注入提示词）、`extensions.regex_scripts`（正则文本清洗/格式美化脚本）。

#### 3.1.2 TTTRPGE 特色扩展字段（存于 `data.extensions.tttrpge`）
在不破坏酒馆兼容性的前提下，为每张人偶卡扩展 TRPG 专用能力：
- **`role_type`**：`pc`（玩家角色）/ `npc`（KP 控制的非玩家角色）/ `narrator`（环境旁白模板）。
- **`owner_player_id`**：当前绑定控制该人偶的玩家 ID（支持战团中途换人托管或临时交给 KP 接管）。
- **`acting_contract`（表演契约）**：
  - 叙事人称约束（第一人称/第三人称）、语言风格、单轮字数偏好、严格禁止词汇/出戏禁令（如禁止主动替别人行动、禁止说出骰子点数或“HP 减 3”等 OOC 术语）。
- **`knowledge_tags`（认知边界标签）**：
  - 声明角色出身背景、掌握的语言、专业知识与**私有秘密**，配合世界书决定角色“应该懂什么、不该懂什么”。
- **`state_projection`（状态投影模板）**：
  - 将游戏引擎中的结构化数值（如 `HP: 3/12`, `SAN: 28/65`, `状态: 右臂骨折、极度恐惧`）自动翻译为自然语言生理/心理状态提示注入人偶 Prompt，让模型无需看懂规则书就能演得活灵活现。
- **`model_override`（人偶独立模型配置）**：
  - 可为每个角色单独指定模型端点、采样参数（Temperature、Top-P、Min-P、Repetition Penalty 等）及预设模板（支持主机本地 `omlx`/Ollama 模型或云端模型）。
- **`visual_assets`（视觉表现与剧情换装）**：
  - 角色头像、多情绪差分立绘（Expression Sprites）、**人设三视图（Character Turnaround / Reference Sheet）**、**多套剧情服装造型（Outfits / Costumes）**与绑定任务卡配图，支持在跑团推进中实时切换当前穿着（例如雨衣、伪装员工制服、战损状态），舞台区头像与状态面板同步更新。
  - 统一接入全局**素材库（Asset Library）**：支持本地图片上传、分类管理（玩家头像、角色立绘、三视图、剧情服装、任务卡/线索图、场景背景图）并一键绑定至玩家、人偶或场景。

### 3.2 世界书系统（World Info / Lorebook）

#### 3.2.1 完整复刻酒馆世界书机制
参考 [world-info.js](file:///Users/dbydd/manual_install_pkgs/SillyTavern/public/scripts/world-info.js)，完整支持酒馆世界书生态导入导出及触发引擎：
- **匹配机制**：
  - 主关键词（`keys`）与次关键词（`secondary_keys`），支持普通子串、全词匹配（`match_whole_words`）、大小写敏感（`case_sensitive`）及正则表达式（`/pattern/flags`）。
  - 次关键词逻辑组合：`AND_ANY`、`NOT_ALL`、`NOT_ANY`、`AND_ALL`。
  - 扫描范围控制：全局与条目级 `scan_depth`、支持选择性扫描角色描述/性格/场景字段。
- **递归与去重控制**：
  - 支持递归触发（`recursive`、`max_recursion_steps`）以及条目级防递归控制（`exclude_recursion`、`prevent_recursion`、`delay_until_recursion`）。
  - 支持互斥分组（`group`、`group_weight`、`group_override`、`use_group_scoring`）与概率触发（`probability` / `useProbability`）。
- **注入与预算控制**：
  - 常驻条目（`constant`）与启停开关（`enabled`）。
  - 注入位置（角色卡前/后、作者注前/后、指定聊天深度 `depth` 与角色 `system`/`user`/`assistant`）。
  - 按 `insertion_order` 排序、Token 预算上限（`budget` / `budget_cap`）与插入优先级策略（`character_first` / `global_first` / `evenly`）。

#### 3.2.2 TRPG 专属增强：四层可见性与战争迷雾
传统酒馆世界书是全员扁平可见的，跑团必须支持**真相隔离与动态解锁**：

| 世界书层级 | 谁可触发/读取 | 典型内容 | 变更方式 |
| :--- | :--- | :--- | :--- |
| **L1：公共常识书（Public）** | 所有 PL、KP、人偶 | 时代背景、公开地理、常见组织、公开规则设定 | 开团前导入，全局生效 |
| **L2：探索解锁书（Discovered）** | 仅已解锁的 PL 与对应人偶（及 KP） | 调查后才知晓的真相、邪教仪式细节、密室机关原理 | 初始为 `locked`，剧情中由 KP 调用 `lore_unlock` 对全体或指定玩家解锁 |
| **L3：角色私有书（Puppet Private）** | 仅特定人偶及其所属 PL（及 KP） | 角色暗藏的家族秘史、失忆片段、个人人际关系网 | 绑定于角色卡 `character_book` 或指定 `owner_puppet_id` |
| **L4：KP 秘密模组书（KP Secret）** | **仅 KP Agent / 人类 KP** | 真凶身份、幕后黑手计划、陷阱参数、未出场 Boss 数值 | 严禁注入任何人偶区或 PL Agent 上下文 |

### 3.3 动态上下文组装与本地模型适配

用户明确指出“人偶区可以不用考虑 cache 命中问题，实在不行让本地模型去演”，这给予了人偶区极大的架构自由度：

1. **按镜头精准拼装（Per-Turn Dynamic Prompt Assembly）**：
   - 不必为了维持前缀不变而塞入冗长过时的历史；每一轮生成都可以针对当前发言人偶动态编译最优上下文：
     - `[System]` 表演契约 + 舞台叙事规范
     - `[World Info]` 本轮触发的 L1/L2/L3 世界书条目
     - `[Character]` 当前发言人偶卡 + 在场其他角色简要外观/当前状态摘要
     - `[State Projection]` 当前角色的实时生理/理智/持物自然语言描述
     - `[Stage History]` 最近 $N$ 轮戏内舞台实录（结合早期幕次摘要）
     - `[KP Narrator Turn]` 本轮 KP 发出的最新场景/检定结果描写（以 `user` 角色呈现）
     - `[Ephemeral Acting Direction]` **本轮来自所属玩家的私有导演指令**（仅在本次推理时临时注入最末深度，**演出完毕即销毁，绝不写入公共舞台历史**，防止污染后续或其他角色记忆）。
2. **多后端与本地推理一线支持**：
   - 统一支持 OpenAI Compatible API（无缝对接本机 `omlx`、Ollama、LM Studio、vLLM、llama.cpp）、Anthropic、Google Gemini、OpenRouter 等。
   - 支持 **Prompt Inspector（提示词透视器）**：用户可随时查看任意一条人偶发言实际发给模型的完整 Prompt 与触发的世界书列表，方便调试人设与本地模型效果。
3. **经典 RP 交互体验保留**：
   - 流式输出（Streaming）、单条重生成/多候选切换（Swipe）、人工直接编辑台词、删除/截断回退、局部正则美化（Markdown 渲染过滤与 Prompt 预处理分离）、宏替换（兼容 `{{char}}`/`{{user}}` 并扩展 `{{acting_direction}}`/`{{puppet_state}}`/`{{scene_location}}`）。

---

## 4. 玩家区 / Agent 区需求规格（Player / Agent Zone）

玩家区的核心原则是：**AI 玩家和 AI KP 不是简单的“多轮 Chat 角色”，而是运行在完整 Pi Durable 底座上、具备真实行动力、工具链、长期工作记忆与崩溃恢复能力的自主 Agent。**

### 4.1 Pi Durable 运行时架构

1. **一角色一完整 Pi 实例（Per-Participant Durable Harness）**：
   - 每一名 AI 玩家（PL）与 AI KP 均由 `@earendil-works/pi-durable` 托管为独立的持久化 Agent 会话（SQLite Storage Backend）。
   - **长团断点续跑（Crash-Safe & Pause-Safe）**：所有思考轨迹、工具调用、上下文状态实时事务化落盘。无论是中途关机睡觉、重启服务端还是进程异常退出，重新打开战役即可原样恢复每一名 AI 玩家的思维与记忆，支持连续跑完长达数十次 Session 的大型战役。
   - **会话分支与回档**：利用 Pi Durable 的会话树/快照能力，配合引擎状态存档点，支持“回档重开某场关键战斗”而不导致 Agent 记忆错乱。

2. **独立沙箱工作区（Per-Agent Isolated Workspace）**：
   - 为每个 Agent 分配物理隔离的工作目录：
     - `campaigns/<campaign_id>/agents/<pl_id>/workspace/`（PL 私有：线索笔记、时间线推导、角色关系草图、个人备忘录）
     - `campaigns/<campaign_id>/agents/kp/workspace/`（KP 私有：完整模组 Markdown/PDF 文本、隐藏地图、事件日程表、NPC 幕后状态）
     - `campaigns/<campaign_id>/shared/`（全桌只读共享区：公开讲义、已解锁线索图片、规则速查表）
   - 引擎在 Pi 的文件读写/命令执行工具层强制实施路径沙箱：任何 PL Agent **绝无法越权访问** KP 或其他 PL 的工作区。

3. **完整 Agent 能力与高可定制性**：
   - **联网搜索能力**：配置 Web Search / Fetch 工具（可选开关，也可按战役设定是否允许“玩家上网查资料”）。例如玩家在 1920s 跑团时可以自己搜索历史上的某艘轮船结构、毒药症状或密码解法。
   - **读写笔记与代码计算**：使用 Pi 原生文件读写与受控执行能力整理线索文件、计算掷骰期望、破解密码谜题。
   - **原生 Pi 扩展生态（Skills / Extensions / MCP）**：
     - 用户可以直接给某个 AI 玩家挂载自定义 Pi Skill、System Prompt 模板或 MCP Server（例如给规则律师玩家挂一个本地规则书检索 MCP，给考据玩家挂一个维基搜索工具，或接入记忆插件）。
   - **玩家个人信息主页与装扮（Player Profile Customization）**：
     - 区别于“人偶卡”，每位玩家（人类与 AI 玩家）拥有独立的个人信息界面，支持自定义：
       - 玩家头像（从素材库选取或上传）、个性签名、桌边名片样式、自定义昵称与偏好骰子配色
       - 选用的 LLM 模型（Provider + Model ID + Reasoning Effort）
       - 桌边性格与跑团风格（如：逻辑推理控 / 热血行动派 / 戏精沉浸党 / 规则严谨派 / 爱吐槽乐子人）
       - 活跃度与协作偏好（话痨程度、是否喜欢和队友商量、是否爱主动试探）
       - 绑定的 PC 人偶 ID（支持一人控多角，或中途换卡）
       - 启用的 Pi Tools / Skills / MCP 列表。

### 4.2 玩家聊天室（OOC Table Chatroom）

完全独立于人偶舞台区，模拟真实跑团的桌边/Discord 交流体验：

1. **多频道体系**：
   - **`#table-main`（公共主桌）**：所有玩家与 KP 都在这里聊天、讨论、声明行动、查看公开骰点与舞台同步播报。
   - **`#whisper-kp-<pl>`（KP 密聊频道）**：每个玩家与 KP 拥有一对一秘密通道，用于暗骰结果通报、秘密侦查发现、内心阴谋沟通（其他 AI 玩家的上下文中完全看不到此频道内容）。
   - **`#party-<group>`（分队临时频道）**：队伍分头行动（Split the Party）时，KP 可创建临时分队频道，确保 A 队讨论和经历不会泄露给 B 队。
2. **桌边消息富类型**：
   - 普通 OOC 对话消息（支持 `@提及`、引用回复）
   - **行动声明卡片（Action Declaration）**：结构化标明“我想让我的角色尝试什么动作 + 预期目标”
   - **检定请求与骰子结果卡片（Roll Card）**：显示表达式、原始骰值、修正值、成功等级（大成功/极难/困难/普通/失败/大失败），暗骰仅对 KP（及指定对象）显示具体数值
   - **舞台回传摘要卡片（Stage Sync Card）**：点击可一键跳转定位到人偶区对应的精彩演出段落
   - **Agent 思考与工具调用过程折叠条**：默认折叠，展开可看到 AI 玩家“正在查阅笔记 `clues.md`”“正在联网搜索……”的鲜活过程，极具“和活人/聪明伙伴一起玩”的乐趣。
3. **发言调度与防 AI 无限内耗机制**：
   - **调度策略可配**：
     - *响应模式*：人类或 KP 发言后，轻量路由器/举手信号判断哪些 AI 玩家有发言意愿，按序（或最多 $K$ 人）回应，避免 4 个 AI 同时刷屏。
     - *@点名必应*：被 `@` 到的 AI 玩家（或 KP）强制唤醒响应。
     - *桌边闲聊上限*：可配置“无人插话时 AI 之间最多连续互聊 $N$ 轮”，达到上限后自动静默等待人类或 KP 拍板，防止 AI 们无止境开会不推进剧情。
   - **人类最高优先级（Human Preemption）**：人类玩家在输入框打字或点击“暂停讨论”时，系统立即挂起/取消正在排队等待的 AI 发言；人类发出消息后重新评估上下文。

### 4.3 引擎提供给 Pi Agents 的核心工具集

所有游戏动作必须通过结构化工具执行（严禁靠纯文本“口胡”改数值或伪造骰点）：

#### 玩家（PL）可用工具
| 工具名 | 功能描述 |
| :--- | :--- |
| `table_say` | 向公共主桌、允许的分队频道或 KP 密聊频道发送 OOC 消息 |
| `table_declare_action` | 提交结构化行动声明给 KP 等待裁决 |
| `dice_roll` | 响应 KP 检定请求或主动投掷公开/私密骰子（真随机引擎执行） |
| `puppet_direct` | 向自己绑定的 PC 人偶发送本轮私有“表演指令”（意图、语气、动作要点、保密红线） |
| `puppet_read_stage` | 读取自己可见范围内的人偶舞台最新演出记录 |
| `lore_search` | 在当前自己有权限访问的世界书（L1 + 已解锁 L2 + 个人 L3）中检索设定 |
| `sheet_read` | 查看自己角色卡完整数值，以及其他角色的公开可见状态 |
| `ui_post_note_widget` | （若 KP 授权）在动态 UI 区发布/更新玩家自建的线索板或草稿组件 |

#### KP 专属特权工具
| 工具名 | 功能描述 |
| :--- | :--- |
| `stage_narrate` | **核心桥接工具**：以传统 RP 中 `{{user}}`/旁白身份向人偶区输出场景、氛围、事件及检定后果 |
| `stage_invoke_puppet` | 触发指定 PC 人偶（结合其玩家下达的指令）或 NPC 人偶在舞台区发言演出 |
| `stage_set_scene` | 切换当前舞台场景（地点、时间、背景图、在场角色列表，用于分队可见性隔离） |
| `stage_sync_to_table` | 将舞台区刚演完的片段/摘要同步播报到玩家聊天室（支持按在场角色自动过滤私密内容） |
| `npc_manage_puppet` | 从角色库拉入已有 NPC 人偶，或现场动态创建新 NPC 人偶加入本场舞台 |
| `dice_request_check` | 向指定玩家发起检定请求（指定技能、难度、奖惩骰、是否暗骰）或由 KP 直接执行暗骰 |
| `state_update` | 原子修改角色属性（HP/SAN/MP/技能/物品/Buff）、战役全局变量或进度时钟 |
| `lore_manage` | 解锁（`unlock`）或动态新增世界书条目（如根据玩家创造的新事件沉淀世界设定） |
| `ui_widget_mount / update / remove` | **动态 UI 操控工具**：向动态画布区挂载、更新或移除声明式组件或自定义沙箱代码组件 |

---

## 5. KP 桥梁协议与人机角色互换细则

### 5.1 双区身份与上下文映射

为确保“KP 在人偶区是传统 RP 的 `user`，在 Agent 区是 KP”不产生任何语义混乱，系统严格规定：

1. **人偶区视角（IC）**：
   - 在发给人偶模型的 Chat Messages 数组中，KP 通过 `stage_narrate` 发出的环境/事件/裁决推进消息，映射为标准的 `role: "user"`（显示名称可自定义为“旁白 / 命运 / KP”），角色人偶的历史发言映射为 `role: "assistant"`（多人同场时保留清晰角色前缀，复用酒馆群聊格式）。
   - 这意味着**几乎所有现成的 SillyTavern 角色卡和预设 Prompt 都能零违和感地直接响应 KP 的场景推进**！
2. **Agent 区视角（OOC）**：
   - KP Agent 看到的完整输入包括：玩家聊天室消息、密聊消息、骰子与状态变更日志、人偶舞台区的完整实录、以及它自己的私有模组工作区。
   - KP Agent 的职责被明确拆分为两步：先在桌边做规则沟通与结算（OOC），再决定何时调用 `stage_narrate` 和 `stage_invoke_puppet` 让故事在舞台上真正上演（IC）。

### 5.2 人类玩家操控人偶的三种自由姿势

当人类作为普通玩家（PL）参与跑团时，在人偶区提供三种可随时切换的操控模式：
1. **导演模式（默认推荐，与 AI 玩家同构）**：人类在玩家聊天室聊完后，只需给自己的 PC 人偶写一句简短的导演意图（例如：“表面冷静点头，其实手在桌子底下发抖，顺便套一下管家的话”），由人偶区的 RP 模型帮人类写出文采斐然的角色演出（不满意还能 Swipe 重生成！）。
2. **亲身上阵模式（Manual IC）**：人类直接接管自己的 PC 人偶，在人偶区输入框亲自手打角色台词与动作描写。
3. **自动托演模式（Auto-Act）**：人类只在玩家聊天室说话，系统自动把人类在桌边的行动声明提炼成导演指令驱动人偶演出，省心流畅。

### 5.3 信息隔离与防超游（Anti-Metagaming Firewall）

系统在数据流层强制实施三道硬防火墙（而非仅靠 Prompt 叮嘱 LLM“请假装你不知道”）：

1. **模组秘密防火墙（KP ↛ PL）**：KP 私有工作区、L4 秘密世界书、暗骰真实点数、KP 思考链，绝不进入任何 PL 的上下文或前端网络包（当人类是 PL 时，前端甚至不应下发加密前的秘密数据，保证人类自己也不被剧透！）。
2. **桌戏分离防火墙（OOC ↛ IC）**：玩家聊天室里的吐槽、查资料结果、规则争论、数学计算，**绝不写入人偶区历史**。跨区传递的唯一合法载体只有：KP 的 `stage_narrate`（客观世界事实）与玩家的 `puppet_direct`（且仅作为单轮临时导演提示，不入历史）。
3. **分队视野防火墙（Scene Visibility）**：当场景处于分头行动状态（如 A 组在地下室、B 组在阁楼），舞台区支持多活跃分镜（Scene Channels），未在场的 PL Agent 及其人偶不会收到另一分镜的实时推送，直至角色汇合后通过对话交换信息。

---

## 6. 规则无关的桌面核心（Tabletop Core）

### 6.1 权威掷骰引擎（Dice Engine）
- 所有骰点均在服务端由可审计的伪随机数生成器（CSPRNG / 可记录种子）执行，结果签名并写入事件流。
- 支持主流 TRPG 表达式：
  - 基础与算术：`1d100`, `2d6+3`, `1d20-1`
  - 保留/丢弃：`4d6kh3`（取高三）、`2d20kl1`（劣势取低）
  - 规则特色语法：COC 7th 奖励骰/惩罚骰（`1d100b1`, `1d100p2`）、爆炸骰（`1d6!`）、成功数池（`5d10>=7`）。
- 支持可见性级别：`public`（全桌可见）、`kp_only`（纯暗骰）、`whisper_to_player`（仅 KP 与指定玩家可见）。

### 6.2 可插拔规则包（Ruleset Packs）
引擎本体保持**规则无关（Rule-Agnostic）**，通过声明式规则包定义数据结构与判定辅助：
- **内置首批模板**：
  1. **通用自由叙事（Freeform / Light-RP）**：极简状态标签 + 自定义骰子，零上手门槛。
  2. **COC 7th（克苏鲁的呼唤）**：标准属性、HP/MP/SAN/幸运、技能表、困难/极难/大成功/大失败自动判定与狂躁状态提示。
  3. **DND 5e（龙与地下城）**：六维属性、熟练加值、AC/HP/法术位、先攻列表与优劣势判定。
- 支持用户自定义 JSON Schema 创建任意自制规则（如无限流、规则怪谈、赛博朋克、武侠门派系统）。

### 6.3 统一存档、时间线回溯与团录导出
- **事务级快照（Campaign Checkpoint）**：任意时刻一键保存或自动在每个大场景切换时打点，同步记录：双区聊天记录 + 引擎游戏状态 + 世界书解锁状态 + 动态 UI 快照 + 各 Pi Durable Session 的分支点指针。支持随时回档并创建平行分支（Fork）。
- **多形态团录导出（Log / Novel & Short-Drama Export）**：
  - **纯小说版（Markdown / TXT）**：仅导出人偶区（IC）的旁白与角色演出，自动按场景分章、清洗元信息，可直接作为长短篇小说初稿。
  - **短剧 / 分场剧本版（Screenplay Markdown）**：自动提取出场人物表、换装造型标注、场景时间地点、对话台词与动作提示，直接适配短剧/漫剧/有声剧创作素材。
  - **完整跑团战报版（Dual-Layer Markdown / JSON）**：双区对照（IC 演出 + OOC 桌边吐槽 + 骰子检定 + 任务卡与线索变动），适合复盘与视频 Replay 制作。

---

## 7. 用户界面与动态组件生成区（UI/UX & Dynamic Generative UI）

### 7.1 整体工作台布局

面向桌面端浏览器（响应式适配大屏/超宽屏与普通笔记本），采用**可自由调整比例与停靠的三区工作台**：

1. **人偶舞台区（Stage Theatre）**：
   - 视觉聚焦于沉浸式阅读体验：支持场景背景图切换、角色头像/立绘差分、对话气泡或小说排版模式切换、Swipe 左右翻页、单条编辑/重新演绎。
   - 底部控制条：当人类作为 PL 时，提供“导演意图输入 / 亲身发言”快速切换；当人类作为 KP 时，提供“旁白输入 / 召唤指定人偶 / 切换自由群聊”快捷入口。
2. **玩家桌边聊天室（Agent Table Chat）**：
   - 左侧/顶部精简频道栏（`#主桌`、`#KP密聊`、分队频道）、在线玩家状态灯（显示每个 AI 玩家当前状态：空闲 / 思考中 / 联网检索中 / 写笔记中 / 正在导演人偶）。
   - 消息流内嵌折叠式 Agent 工具轨迹、行动声明卡、交互式骰子卡。
   - 顶部节奏控制台：一键暂停/恢复 AI 桌边讨论、单步唤醒、当前阶段指示灯（讨论中 / 结算中 / 舞台演出中）。
3. **动态组件画布区（Dynamic Generative UI Canvas）**：
   - 位于界面独立分栏（支持多标签页 Tabs、分屏 Grid、放大全屏、一键收起）。
   - 承载一切由 KP Agent、授权 PL Agent 或用户实时生成的动态跑团桌面组件。

### 7.2 动态组件生成区（Dynamic Generative UI）详细设计

这是本项目的标志性创新功能之一。由于 Agent 区运行着完整的 Pi Coding Agent 实例，Agent 天然具备极强的界面与可视化代码生成能力。

#### 7.2.1 双轨组件引擎
为兼顾“极速稳定”与“无限创造力”，动态组件区采用双轨机制：

1. **轨道 A：声明式内置组件（Declarative JSON Widgets）**
   - 引擎内置一套高颜值、零报错风险的 TRPG 标准化基础组件，Agent 只需输出轻量 JSON 即可秒级挂载与增量更新：
     - **调查员/冒险者角色卡面板**（血条、理智条、状态徽章、技能快速点击发起检定）
     - **战斗先攻条 / 行动顺序轮盘**
     - **进度时钟（Clocks / Countdown）**（如“邪教仪式倒计时 4/6”）
     - **线索卡片与图文讲义（Handouts）**（复古报纸、手写日记、病历单样式）
     - **状态一览表 / 背包清单**
2. **轨道 B：自由生成代码组件（Generative Sandboxed Widgets）**
   - 当标准组件无法满足特殊玩法时，KP Agent（或获授权的 PL Agent）可以直接编写自包含的前端组件代码（HTML + CSS + JS / Canvas / SVG / 轻量预置前端运行时，如 React/Preact + Tailwind + Mermaid/Cytoscape 等离线内置依赖），由引擎挂载到受控沙箱中渲染。
   - **典型应用场景**：
     - 带有战争迷雾、可拖拽角色 Token、带距离测量的战术/探索平面图
     - 可连线、可拖动便签的侦探线索关系墙
     - 赛博朋克黑客入侵小游戏面板 / 密码锁转盘解谜机关
     - 动态变化的心电图/SAN 值视觉扭曲效果、火车时刻表交互查询器

#### 7.2.2 双向宿主通信协议（Widget Bridge API）
沙箱内动态组件绝非“死图”，而是能与整个跑团引擎双向联动：
- **Host → Widget（状态注入）**：
  - 宿主通过 `postMessage` 向组件推送其声明订阅的游戏状态切片（经权限过滤，防止组件泄露未授权秘密）与 UI 主题变量。
- **Widget → Host（交互回传）**：
  - 组件内用户点击按钮（例如点击地图上的“调查书架”、转动密码锁输入 `4-8-1-5`、点击角色卡上的“侦查检定”），通过受控 SDK（如 `window.tttrpge.emitAction(type, payload)`）发回宿主。
  - 宿主校验合法性后，将其转为标准玩家行动/掷骰/事件推送到 Agent 区与 KP。

#### 7.2.3 沙箱安全与自愈机制
- **强隔离沙箱**：代码组件运行在严格受限的 `<iframe sandbox="allow-scripts">`（不赋予 `allow-same-origin`、无 Cookie/LocalStorage 越权访问，CSP 默认禁止任意外联网络请求，所有外部资源/图标需走宿主代理或内置离线包）。
- **错误捕获与自动修复（Self-Healing）**：
  - 组件发生语法或运行时异常时，前端 Error Boundary 捕获错误堆栈并优雅降级，同时自动将错误信息回传给生成该组件的 Pi Agent，允许 Agent 自动修复代码并热更新重挂。
- **持久化与模板收藏**：
  - 所有挂载的动态组件代码与数据随战役持久化保存（刷新页面不丢失）；用户觉得某个 KP 生成的组件特别好用，可一键“收藏为复用组件模板”，在以后的新团中直接调用。

---

## 8. 非功能性需求

### 8.1 性能与体验
- **双区并行无阻塞**：Agent 区复杂推理/联网搜索耗时较长（数秒至数十秒），不得阻塞人偶区的阅读、编辑、Swipe 浏览或动态 UI 交互；所有 LLM 输出与工具执行状态均需通过 WebSocket / SSE 实时流式推送。
- **人偶区低延迟友好**：支持并发或快速串行驱动本地推理引擎（如 Apple Silicon 本机 `omlx`），并提供请求队列管理与取消生成（Abort）按钮。

### 8.2 模型分层路由与成本可控
- 系统提供统一的 Model Profile 管理，允许按角色粒度独立配置模型：
  - 例如：KP Agent 使用强综合/推理云端模型，AI 玩家 Agent 使用均衡型模型，人偶区 PC/NPC 使用本地高性能模型（如本机大内存运行量化模型）或低成本高文笔模型。
- 实时统计并展示本场战役的 Token 消耗（按 Agent 区 / 人偶区 / 单个角色拆分），支持配置单轮/单场预算提醒与熔断保护。

### 8.3 本地优先、隐私与安全
- **Local-First 存储**：战役数据、聊天记录、角色卡、世界书、Pi Durable SQLite 状态、动态组件全部存储在本地项目数据目录，无强制云端依赖，方便备份与 Git 管理。
- **密钥安全**：各 LLM Provider 与搜索工具的 API Key 本地安全存储，绝不注入给 Agent Prompt 或暴露到前端动态组件沙箱。
- **Pi Agent 工具安全边界**：
  - 明确区分“联网只读搜索”、“沙箱内文件读写”、“受控代码计算”三类权限，每个玩家可单独勾选启停；
  - 默认禁止 Agent 执行访问宿主机敏感目录或破坏性系统命令。

### 8.4 生态兼容与可扩展性
- **资产迁移零阻力**：支持直接指向或导入用户本地 [SillyTavern](file:///Users/dbydd/manual_install_pkgs/SillyTavern) 目录中的角色卡、世界书、正则预设。
- **Pi 生态原生兼容**：Agent 的技能（Skills）、扩展（Extensions）与 MCP 配置遵循标准 Pi 规范，可直接复用用户已有的 Pi 插件（例如本地记忆插件等）。

---

## 9. 演进路线图（Roadmap）

### Phase 0：核心闭环原型（PoC）
- 跑通 `@earendil-works/pi-durable` 多实例宿主（1 KP + 2 AI PL，SQLite 持久化验证重启恢复）。
- 跑通最小人偶区调用（读取酒馆 V2/V3 角色卡 + 调用本地/云端 OpenAI 兼容模型）。
- 验证 KP 双向桥接核心闭环：桌边聊天 → 掷骰 → 玩家下发表演意图 → KP 以 `user` 发旁白 → 人偶演出 → 回传桌边。

### Phase 1：MVP —— 完整跑完一个短模组
- **人偶区完整基础能力**：V2/V3 角色卡管理、完整酒馆世界书导入与核心触发引擎、Regex/Macro、Swipe 重生成与消息编辑。
- **玩家区完整基础能力**：公共主桌 + KP 密聊频道、权威掷骰器、Pi Agent 独立工作区（笔记本）+ 联网搜索工具、人类 PL（支持导演模式/手打模式）与人类 KP 模式切换。
- **动态 UI 画布 V1**：内置声明式角色卡/线索卡组件 + Sandboxed iframe 代码组件挂载与双向 `postMessage` 联动。
- **基础持久化**：战役存档与刷新/重启无损恢复。

### Phase 2：V1.0 —— 深度 TRPG 引擎体验
- **完整信息隔离**：L1~L4 四层世界书解锁机制 + 分队行动多场景视野隔离（Split Party）。
- **智能桌边节奏控制**：AI 举手发言调度、人类打断优先、防无限开会熔断、自由演戏模式（人偶群聊）一键切换。
- **动态 UI 增强**：错误捕获自愈、多标签/分屏工作台、组件模板收藏库、开箱即用的 COC 7th / DND 5e 规则包。
- **高级存档与导出**：统一时间线回档/分支（含 Pi Session 同步分支）+ 双形态团录导出（纯小说版 / 双区战报版）。

### Phase 3：V2.0 —— 生态与沉浸增强
- 模组导入向导（解析 PDF/Markdown 模组自动拆分 KP 私有笔记、NPC 人偶卡、L2/L4 世界书与初始地图）。
- 多媒体沉浸：人偶语音 TTS、场景 BGM/音效触发、AI 动态生成场景背景图与线索手绘图（Handout Image）。
- 多真人联机支持（多位真人朋友 + 多位 AI 玩家同桌开团）。

---

## 10. 已确认的关键设计决策（Confirmed Decisions）

以下 5 项决策已与项目发起人对齐确认，作为后续 SSoT 建模、架构设计与工程实现的基线约束：

1. **人偶区实现方式（已确认：选项 A）**：
   - 以 TypeScript 全新轻量复刻酒馆人偶区核心（兼容 V2/V3 角色卡解析、世界书引擎、正则/宏、Prompt 编排与本地/云端多模型路由），与 Pi Durable 共享统一后端类型与状态层。
2. **技术栈与端形态（已确认：Web 优先 + 双布局）**：
   - 后端：`Node.js / Bun + TypeScript + SQLite`；前端：`React + TypeScript + Vite + WebSocket/SSE`。
   - **双套 UI 布局强制要求**：必须原生设计并验证**桌面端三区工作台**与**手机竖屏专用交互布局**两套独立布局，而非简单缩放挤压。
3. **动态 UI 组件生成与 Agent 可编程接口（已确认）**：
   - 面向全功能 Agent 暴露标准**可编程 UI 接口（Programmable Widget API）**：兼顾声明式组件与隔离 `<iframe sandbox="allow-scripts">` 代码沙箱，内置轻量离线前端运行时，并通过 `postMessage` 宿主桥与游戏状态双向联动。
4. **AI 玩家 Pi 实例与宽松插件生态（已确认）**：
   - Agent 区直接嵌入完整 Pi / Pi Durable 实例，给予较宽松的工具与插件权限，原生复用完整 Pi 插件/Skills/MCP 生态（同时保持 KP 秘密模组与玩家工作区的数据隔离）。
5. **首个验证题材与演示场景（已确认：动物园规则怪谈）**：
   - Phase 0 / 交互原型采用**《市动物园游客守则》（动物园规则怪谈）**：规则轻量但几乎覆盖引擎全部核心能力（规则书讲义与矛盾点排查、迷雾世界书解锁、认知污染数值与闭园时钟、KP 密聊与暗骰、动态地图/应急校验器组件、桌边推理与舞台沉浸演出的强反差）。
