/**
 * Embedded project specification bundled directly into the server binary/runtime.
 * Printable via: `bun apps/server/src/index.ts --help spec` or `GET /api/spec`.
 */
export const PROJECT_SPEC_TEXT = `# TTTRPGE 跑团项目目录约定与上下文组装规范

> 单进程单战役模型：任何符合以下目录结构的文件夹都可直接通过 --project-dir 挂载启动（物理目录名与 project.json#id 解耦，重命名文件夹不影响读写）。

## 1. 命令行初始化与启动方式

### 初始化新跑团项目（支持用户或 Agent 脚本化调用）
  bun run init-project <目标目录路径> --title "项目名" [--subtitle "副标题"] [--location "开场地点"]

### 通过启动参数注入单个战役目录启动引擎
  bun apps/server/src/index.ts --project-dir <单个跑团项目目录> [--port 3490]
  bun apps/server/src/index.ts --help spec    # 打印本完整规范文档

环境变量等价参数：
  TTTRPGE_PROJECT_DIR   挂载的单个跑团项目目录（默认：./projects/default-campaign）
  TTTRPGE_PORT          服务端口（默认：3490）

## 2. 项目目录构成约定（混合存储：文件映射 + 关系型 SQLite）

<project-dir>/
├── project.json                    # 项目元信息（标题、模板、地点、时间、时钟、分支 headCheckpointId、部署模型路由、成员排序）
├── .context/                       # 【项目级可编辑稳定前缀 · 常驻不压缩，经 Pi SDK agentsFilesOverride 注入】
│   ├── SYSTEM.md                   # 桌边 OOC 引擎协议（双身份卡隔离、反入戏铁律、工具与骰娘协议）
│   ├── KP_SYSTEM.md                # KP 专属 GM 工作手册（仅挂载给 KP，对 AI PL 与人偶物理隔离）
│   ├── RULES.md                    # 本团桌边共守规则与全桌真实玩家名录（人类 vs LLM ↔ 人偶映射）
│   └── STAGE_SYSTEM.md             # 戏内 IC 舞台纯演绎协议（仅挂载给人偶，零 OOC/数值/剧透）
├── runtime.sqlite                  # 关系型 SQLite (WAL)：channels / stage_entries / table_messages / bridge_logs / self_edit_logs / checkpoints / director_frames
├── .checkpoints/                   # 内容寻址版本化分支检查点（blobs/<sha256>）：记录全量受管文本文件清单与 Pi 会话叶节点；回档时按精确清单清理新增文件并调用 Pi SessionManager.branch() 非破坏性分支回溯，保留部署密钥与各 Agent 独立的 Hindsight 长期记忆
├── assets.json                     # 素材库清单索引（落盘至 assets/uploads/ 的图像由监听器与 MCP tool_result 自动收录）
├── assets/
│   └── uploads/                    # 共享素材库目录（所有 Agent 与 MCP 生图工具可直接写入，Web URL 为 /assets/uploads/<文件名>）
├── llmwiki/                        # 本地 LLM Wiki 知识库入口（INDEX.md + LOG.md + 结构化 Markdown 页面，支持外部本地路径挂载 modelConfig.llmwikiDir）
├── stickers/                       # 本项目本地表情包图库（任意 .png/.jpg/.gif/.webp/.svg 自动扫描）
├── puppets/
│   ├── <puppet_id>.json            # 每个角色人偶一个 JSON（酒馆 V2/V3 字段 + 换装衣橱 outfits + 独立 llmConfig + 数值 stateProjection）
│   └── <puppet_id>/
│       └── PUPPET.md               # 【人偶纯戏内稳定前缀 · 可编辑】人偶独立身份卡（零 OOC，常驻不压缩）
├── players/
│   └── <agent_id>/
│       ├── profile.json            # 玩家个人主页（头像、昵称、头衔、签名、绑定人偶、独立 llmConfig、allowSelfEdit、Pi 插件）
│       ├── AGENTS.md               # 【玩家 OOC 稳定前缀 · 可编辑】本玩家独立 OOC 身份卡（常驻不压缩）
│       └── workspace/              # 【动态按需读取区】玩家隔离工作区（Agent 运行中通过 read/write/edit/grep 按需读写）
├── lore/
│   └── <lore_id>.json              # 四层世界书条目（L1_public / L2_discovered / L3_puppet / L4_kp_secret）
├── quests/
│   └── <quest_id>.json             # 任务卡（主线/支线/私密、配图、可勾选目标清单）
├── handouts/
│   └── rules.json                  # 规则手账 / 守则条款
├── map/
│   ├── zones.json                  # 探索地图区域坐标与状态（KP 维护）
│   └── board.json                  # 交互大地图画板：底图 backgroundUrl、可拖拽图钉 pins、贴标签 labels、实时画笔路线 strokes（支持热同步与 kp_only 暗钉）
└── widgets/                        # 右侧可编程自定义画布区（新项目默认完全空白，预制模板按需挂载，每个组件直接注册为右侧顶级标签页）
    ├── <widget_id>.meta.json       # 动态 UI 沙箱组件元信息（含可选 templateId）
    └── <widget_id>.html            # 动态 UI 沙箱组件源码（运行于 sandbox="allow-scripts" iframe，支持与左侧聊天区/人偶区双向事件消息）

## 3. 双区上下文组装流水线与信息防火墙

### 3.1 玩家区（Agent / OOC）原生 Pi SDK 会话架构 (piSessionHub.ts)
  - 每位 AI 玩家与 KP 均运行独立的 @earendil-works/pi-coding-agent AgentSession（持久化于 players/<id>/.pi-sessions/）
  - 上下文管理、自动压缩、自动重试、模糊 edit/read/write/ls/find/grep、CodeMode（QuickJS-WASI）与分层 MCP 全部交给 Pi SDK 原生托管；默认不硬编码输出 token 上限与上下文窗口预算，自动沿用上游模型默认配置（/v1/models 元数据与 Pi 内置注册表），仅在用户显式配置覆盖值时才主动限制
  - 权限沙箱（Host fsPolicy.ts 在 Pi tool_call + tool_result 双钩子中实施，同样覆盖 CodeMode 内调用与可选 Bash 终端）：
      * 统一根目录为 <project-dir>，零 VFS 开销，直接由宿主机按角色实施读写权限投影与 ls/find/grep 输出过滤
      * 双重开关：CodeMode 沙箱与 Bash 终端均支持「全局启用/关闭 + 单 Agent 独立覆写（跟随全局 / 启用 / 禁用）」；Bash 开启时仍受凭据/SQLite/跨角色防火墙保护
      * 全局硬禁止：project.json / players/*/profile.json（含 API 凭据）/ runtime.sqlite* / .checkpoints/ / .pi/ / **/.pi-sessions/
      * KP 可读写 puppets/ lore/ quests/ handouts/ map/ widgets/ assets/ llmwiki/ .context/ 及自身 workspace/；AI 玩家可按需只读公开与已解锁设定、自身 PUPPET.md，并可写入自身 workspace/、assets/uploads/*（生图自动收录素材库）、llmwiki/*、handouts/rules.json、map/board.json 与（开启自改时）自身 AGENTS.md
  - 跨团共享人物卡与记忆目录（sharedAgentVault.ts）：支持将任意 Agent 的人物卡（AGENTS.md + 绑定人偶 + workspace + Hindsight 记忆）导出为便携 JSON 包，或发布到本机指定共享目录（默认 ~/.tttrpge/shared-agents，可在 modelConfig.sharedAgentsDir 指定），在其他战役中一键以「实时共享引用（sharedRef，跨团共享 AGENTS.md、工作区与 Hindsight 记忆库）」或「独立副本」挂载！
  - 响应式文件监听（ProjectWatcherService）：监听 OS fs.watch 与 Agent write/edit 回调，写入 widgets/<id>.html 自动补全 .meta.json 并直接注册为右侧画布标签页；编辑 .context/*.md / AGENTS.md / PUPPET.md 自动选择性重载会话；编辑 JSON 数据实时热同步前端与人偶监听钩子
  - 分层 MCP：.pi/mcp.json -> project.json -> players/<id>/.pi-agent/mcp.json -> profile.json（支持 stdio/HTTP 与单 Agent 覆写/禁用）
  - 原生 Pi 插件/Skills 兼容：自动加载 .pi/extensions & .pi/skills 与单 Agent 插件目录（无头扩展 100% 兼容，TUI 专属 UI 为空操作）
  - 桌边消息 / 表情包原图 / 舞台演出均通过 Pi 原生 sendCustomMessage (trpg_table_message / trpg_stage_event) 注入，严格按频道成员隔离
  - 发言本身是 Loop 内的原生工具 post_table_message，Agent 自主决定何时发言或自然停机
  - 双层可组合 Director 栈（directorStack.ts + sessionDirectors.ts + campaignDirectorService.ts）：
      * 单会话层挂载 Pi 1.7.0 原生 agent_before_settle / before_provider_request（ForceTool / KpAdjudication / WidgetQuality / PuppetIcGuard）
      * 战役层统一 table_cascade / free_chat / pending_check / stage_beat，落盘至 runtime.sqlite#director_frames，随 kp_checkpoint 自动快照/回档，并支持前端观测胶囊一键弹栈（/api/directors/pop）

### 3.2 人偶区（Puppet / IC）受限 Pi SDK 会话与监听钩子 (piPuppetHub.ts)
  - 每个人偶均运行独立的受限 @earendil-works/pi-coding-agent AgentSession（持久化于 puppets/.pi-sessions/<id>/）
  - 零文件系统/Bash 权限（noTools: 'builtin'），仅挂载 3 个只读戏内工具：search_stage_history / read_stage_window / search_my_lore（严禁 L4_kp_secret 与 OOC）
  - 响应式状态监听钩子（syncPuppetStateHooks）：换装/体力/认知/持物/技能/场景/已解锁 L2 变化时自动注入 puppet_state_update CustomMessage；自定义画布推送至人偶区的戏内事件通过 widget_stage_event CustomMessage 注入
  - 实时舞台推进通过 stage_beat 注入；支持多轮来回顺演（allowReentry + 可选 1拍 / 4拍 / 8拍 / 持续自动对戏，随时中断）；每轮结合关键词 + System One 语义世界书召回，并经 System One 出戏守卫审计

### 3.3 System One 统一快速决策层 (systemOne.ts)
  - 基于 @earendil-works/pi-ai（typesafe-system-one / openai-decisions + 通用结构化 Noul/Choice 回退）
  - 覆盖 6 大跑团关键判断：桌边多 Agent 唤醒（含 @全体成员/@all 及 @all![除外成员] 排除过滤）与 yield_to_human 麦权回收、舞台逐拍顺序选角导演（decideNextStagePuppet，支持单轮接戏与多轮来回对戏）、托演 OOC/IC 意图分流、L2 线索与任务推进判定、语义世界书召回、人偶出戏/剧透守卫

### 3.4 Hindsight 长期记忆 RAG 层 (packages/pi-hindsight-s1enhanced + hindsightRag.ts)
  - 基于升级至 Pi 1.7.0 的 @dbydd/pi-hindsight-s1enhanced（纯 Pi 架构，已移除 OMP 兼容）
  - 三层严格分库隔离与显式 ACL 强制校验（resolveOperationBank）：公共库 tttrpge-<id>-public（KP 读写 / 玩家与人偶只读，拒绝越权写入或跨库读取）、玩家私有库 tttrpge-<id>-agent-<id>、人偶库 tttrpge-<id>-puppet-<id>
  - 支持 System One (decider-fast) 决策路由分库、context 钩子无痕 Ephemeral Recall 与独立 JSONL 队列 Retain；游戏检查点回档不回滚 Agent 独立 Hindsight 长期记忆

### 3.5 服务端视角投影（visibilityProjection.ts）
  - 所有 HTTP REST、WebSocket (campaign_sync / agent_trace / widget_event) 与导出接口均按 viewerRole（human_pl / human_kp / spectator，通过 ?role=、X-TTTRPGE-Role 或 WS set_role 指定）在服务端先行裁剪
  - 对 PL 与观战者物理剥离未加入私聊频道与消息、暗骰 kpOnlyVerdict 与真实点数、L4_kp_secret 与未解锁 L2 世界书、他人私有工作区与非己方临时导演意图

## 4. 瘦身永久工具面（极简深原语 + 文件热同步）
  - AI 玩家永久领域工具（共 5 个 + 6 个受控文件工具 read/edit/write/ls/find/grep）：
    post_table_message（桌边发言与表情包）
    resolve_pending_check（仅允许响应 KP 发给自己的待检定卡，召唤「🎲 骰娘 · 权威判定」统一结算成败）
    direct_puppet（导演绑定人偶登台演出，可选 switchOutfit 顺手换装）
    create_channel（发起或复用私聊/分队群聊）
    dispatch_widget_event（向右侧自定义画布标签页实时推送结构化事件）
    ※ 标红规则、写笔记、自改设定均直接通过原生 edit/write 修改 handouts/rules.json、players/<id>/workspace/*、players/<id>/AGENTS.md 并热同步！
  - KP 专属永久领域工具（共 7 个 + 6 个受控文件工具）：
    post_table_message / direct_puppet / create_channel / dispatch_widget_event
    kp_narrate（推进时间/时钟/舞台旁白并经 System One 顺序唤醒人偶接戏）
    kp_dice（mode="request" 抛待检定卡 | mode="roll" 立即召唤权威骰娘为任意角色/NPC 出点并支持暗骰）
    kp_checkpoint（action="save" | "list" | "restore" 统一管理时间线检查点与全员/人偶 .pi-sessions 快照）
    ※ 改角色卡、解锁 L2 世界书、更新任务卡、切换地图、热生成画布标签页均直接用原生 read/edit/write 操作 puppets/、lore/、quests/、map/、widgets/*.html，落盘即自动热同步/注册为右侧标签页！
`;
