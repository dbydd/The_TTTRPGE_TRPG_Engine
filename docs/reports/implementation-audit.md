# TTTRPGE 实现审计

本次审计以单实例、单战役为前提。战役目录由启动参数指定，`init` 负责在指定目录建团。结论来自入口、调用方和现有测试源码的静态核对。

## 已确认的设计

- **快照读取采用 RCU 口径。** 一次推演可以持有开始时的战役快照。回档是否正确，以正常完成一系列操作后，恢复指定版本并重新加载的结果为准。
- **桌边和舞台各自持有会话。** OOC 玩家拥有工具、笔记和自主停机权，IC 人偶按角色知情范围演出。亲演模式由玩家掌握自己的角色。待检定时自由麦交还控制权，现有测试明确断言了这项行为。 [双区设计](../REQUIREMENTS.md#L23) · [亲演模式](../REQUIREMENTS.md#L335) · [待检定测试](../../apps/server/src/services/__tests__/directorStack.test.ts#L370)
- **检定之后有三种推进方式。** AI PL 结算后将裁决交回 KP，KP 可以主动代骰，人类按钮可以直接把结果写成旁白并触发顺演。人类按钮与离线旁白是卡局时的强制推进手段。共用骰娘、可见性规则和舞台发布即可保留三种玩法。 [AI PL 结算](../../apps/server/src/engine/piSessionHub.ts#L847) · [KP 代骰](../../apps/server/src/engine/piSessionHub.ts#L1273) · [人类点击结算](../../apps/server/src/routes/tableRoutes.ts#L383)
- **文件与 SQLite 混合存储。** 战役设定、命令约定和笔记用可直接编辑的文件，高频消息和关系数据用 SQLite。版本应覆盖两边在同一个检查点的状态。 [目录约定](../PROJECT_SPEC.md#L29)

## 单目录启动与项目切换退役

现有 `--project-dir` 只决定初始战役。代码仍会记住目录的父级，并在运行期间通过项目 ID 选择 `ProjectStore`。收口到 CLI 指定的绝对目录后，请求、素材读取、文件监听和实时推送均可直接使用同一 `ProjectStore`。`project.json#id` 继续作为战役标识，供团录命名和 Hindsight 分库使用。 [启动装配](../../apps/server/src/index.ts#L98) · [目录选择](../../apps/server/src/db/projectManager.ts#L874) · [团录命名](../../apps/server/src/engine/exporter.ts#L9) · [记忆分库](../../apps/server/src/engine/hindsightRag.ts#L34)

| 层 | 可退役的路径 |
| --- | --- |
| CLI | `--projects-dir`、`TTTRPGE_PROJECTS_DIR`、目录扫描和自动选择战役。`init` 当前借用 `ProjectManager`，会把目标目录名转成 slug，且父目录没有战役时会先写入默认演示团。建团可直接对指定目标目录使用模板。 [CLI](../../apps/server/src/index.ts#L68) · [发现与自动建团](../../apps/server/src/db/projectManager.ts#L890) · [建团命名](../../apps/server/src/db/projectManager.ts#L965) |
| 服务端 | `/api/projects` 的列表和新建、`/api/projects/switch`、路由及静态资源的 `?project=` 路由参数、`activeProjectId` 与按 ID 选库。WS 和 `/api/campaign` 响应也可以省去项目列表。 [项目路由](../../apps/server/src/routes/campaignRoutes.ts#L38) · [请求分发](../../apps/server/src/index.ts#L250) · [静态资源](../../apps/server/src/http/responses.ts#L29) · [实时快照](../../apps/server/src/services/realtimeHub.ts#L29) |
| 前端 | 顶栏和设置中的项目下拉、`switchProject` 与 `createProject` 的 VM/API、`projectsList` 及对应测试替身。`NewProjectModal` 当前已无挂载点。顶部可直接展示战役名，KP、PL、观战视角保留为团内操作。 [顶栏](../../apps/web/src/App.tsx#L70) · [设置](../../apps/web/src/components/SettingsModal.tsx#L911) · [工作台 VM](../../apps/web/src/viewmodels/workspaceViewModel.ts#L116) · [闲置建团弹窗](../../apps/web/src/components/ProjectRosterModals.tsx#L15) |

**目录路径与战役 ID 需要脱钩。** 现在把已初始化的团目录改名，再用 `--project-dir` 启动，首次读取走新目录名，加载出的 `campaign.id` 仍取自原元数据。广播、顺演等路径再以该 ID 选库，有机会打开旧目录。CLI 路径应决定读写位置，移动目录后仍可沿用原战役标识。切换退役后，CLI 帮助与两份项目规范的启动示例也需对齐。 [快照身份](../../apps/server/src/db/projectManager.ts#L509) · [按 ID 选库](../../apps/server/src/db/projectManager.ts#L948) · [广播取库](../../apps/server/src/services/realtimeHub.ts#L45) · [内嵌规范](../../apps/server/src/specDoc.ts#L7) · [项目规范](../PROJECT_SPEC.md#L18)

## 回档、重置与版本边界

1. **回到存档后，后来新增的文件仍会被加载。** `restoreCheckpoint` 将旧快照交给 `save`。SQLite 内的消息、演出等记录会按快照重建，文件侧逐项覆盖现有条目。存档后新建的人偶、世界书、任务、组件和工作区笔记仍留在目录，下一次 `load()` 会再次读到它们。UI 和 `kp_checkpoint` 共用这一恢复方法。 [文件读取](../../apps/server/src/db/projectManager.ts#L371) · [文件保存](../../apps/server/src/db/projectManager.ts#L574) · [恢复实现](../../apps/server/src/db/projectManager.ts#L813) · [UI 回档](../../apps/server/src/routes/campaignRoutes.ts#L304) · [KP 回档](../../apps/server/src/engine/piSessionHub.ts#L1377)
2. **历史设定与长期记忆目前各走一条时间线。** 检查点存 `CampaignSnapshot` 和 Pi `.jsonl`，人类或 KP 编辑的 `.context/*.md`、玩家 `AGENTS.md` 和人偶 `PUPPET.md` 仍取当前磁盘版本。启用 Hindsight 时，召回库按战役和角色标识固定，回档仍可能召回后来留存的记忆。导演栈已经有合理的恢复方式，`pending_check` 根据恢复后的检定卡重建，自由麦和顺演等运行中流程在回档时结束。 [会话存档](../../apps/server/src/db/projectManager.ts#L706) · [快照字段](../../apps/server/src/types.ts#L368) · [设定补齐](../../apps/server/src/engine/contextFiles.ts#L245) · [记忆库命名](../../apps/server/src/engine/hindsightRag.ts#L96) · [导演栈恢复](../../apps/server/src/services/campaignDirectorService.ts#L115)
3. **重置普通战役会再次走建团路径。** 动物园模板的原始 ID `zoo-rules-01` 有专门的重置分支，其余团走 `blank`。原目录还保留 `project.json`，`createProject` 会选带后缀的新目录，之后又把新快照写回旧目录。自定义名称的动物园团因此会变成空白模板，普通团也会产生第二个目录。重置应在当前目录恢复开局版本。 [重置入口](../../apps/web/src/components/SettingsModal.tsx#L1927) · [重置实现](../../apps/server/src/db/projectManager.ts#L1333) · [模板分支](../../apps/server/src/db/projectManager.ts#L1391) · [建团后缀](../../apps/server/src/db/projectManager.ts#L973)

建议扩展现有检查点为战役版本。一次保存用同一版本 ID 记录 SQLite 业务快照、受管文件的路径清单与内容，以及 Pi 会话记录。恢复时按清单还原同一批文件，移出目标版本之后新增的受管条目，最后重建会话和导演栈、发出状态同步。UI 的「回溯此点」和 `kp_checkpoint` 应共用这条恢复流程，KP 发起回档时可以继续采用回合收尾后重载自己的 Pi 会话。 [检查点索引](../../apps/server/src/db/projectManager.ts#L780) · [KP 会话收尾](../../apps/server/src/engine/piSessionHub.ts#L2684)

建议把战役内容和部署配置的恢复范围分别写清。将提示词文件、组件、工作区与素材索引纳入团务版本，素材文件随其引用保留。模型密钥和主机配置由当前部署提供。Hindsight 的已留存记忆与待写队列应按版本或分支隔离，或者在回档说明中明确长期记忆的恢复范围。旧检查点以实际保存过的数据标注可恢复范围。第一项验收可以在存档后新增一个人偶和组件、编辑一份身份卡并继续跑一轮，再回档、重启，核对目录、界面和会话是否都读到同一版本。 [部署与快照字段](../../apps/server/src/types.ts#L342) · [记忆写入队列](../../apps/server/src/engine/hindsightRag.ts#L232)

## 仍需修复的日常流程

1. **团内可见性在多个出口失效。** 角色切换是有意提供的工作台能力，PL 视角仍应只收到其可见内容。当前 `/api/campaign` 与 WS 发送整团快照，频道栏列出全部频道，暗骰私有字段也随快照传给前端。部分团录格式还直接输出私有导演指令。浏览器快照、团录和实时 Trace 应按各自接收者做服务端投影。启用 Hindsight 后，显式记忆工具还需要在应用侧落实分库读写权限，当前可见范围取决于后端令牌。 [团内隐私约定](../REQUIREMENTS.md#L342) · [快照与 Trace 广播](../../apps/server/src/services/realtimeHub.ts#L39) · [频道栏](../../apps/web/src/components/TablePane.tsx#L297) · [暗骰数据](../../apps/server/src/services/diceMaidenService.ts#L121) · [团录](../../apps/server/src/engine/exporter.ts#L118) · [记忆库选择](../../packages/pi-hindsight-s1enhanced/extensions/banks/bank-selection.ts#L4)
2. **暗骰的机械推进旁白会泄露点数。** 没有叙事模型或模型失败时，兜底文本直接拼入含点数与判定结果的 `verdictBanner`，再作为公开演出发布。保留这条推进路线，公开旁白只叙述可感知的后果。该旁白的模型调用还固定走 `/v1/chat/completions`，可复用主路线的协议解析，让已配置的 Anthropic 或 OpenAI Responses 也能完成自动旁白。 [兜底文本](../../apps/server/src/routes/tableRoutes.ts#L454) · [舞台发布](../../apps/server/src/routes/tableRoutes.ts#L500) · [旁白模型调用](../../apps/server/src/services/stageOrchestrator.ts#L96) · [协议解析](../../apps/server/src/engine/piSessionHub.ts#L303)
3. **「重跑」误将真人 KP 发言视为 AI 回复。** 真人 KP 和 AI KP 都写入 `authorKind: 'kp'`。按钮以作者角色判断，服务端再依作者 ID 找到 AI。原发言会被替换，部分桥接提示也会进入同一路由。前后端应以消息是否源于可重试的 AI 回合来判断。 [真人发言](../../apps/server/src/routes/tableRoutes.ts#L151) · [重跑按钮](../../apps/web/src/components/TablePane.tsx#L488) · [重跑路由](../../apps/server/src/routes/tableRoutes.ts#L235)
4. **重演和换版后，舞台与模型读到的历史不同。** SQLite、前端和导出读取新的 `activeSwipe`。常驻会话仍持有首发台词，人偶补历史也只按段落 ID 去重。选定新版时应沿现有舞台同步链明确哪段演出已被替换，供下一轮接戏使用。候选生成与正式选版各自有清楚的入口。 [换版与重演](../../apps/server/src/routes/stageRoutes.ts#L301) · [人偶历史补同步](../../apps/server/src/engine/piPuppetHub.ts#L818) · [桌边会话舞台注入](../../apps/server/src/engine/piSessionHub.ts#L2455)
5. **配置开关和实际执行有偏差。** 人偶 Hub 在有 URL 和模型时直接调用 Pi，即使全局和人偶 `liveEnabled` 都关闭。设置页保存任意配置时又固定写入两区的在线模式。世界书也有同类偏差，关键词扫描排除了已禁用条目，语义召回仍会把它送进相关度判断，命中时会注入人偶提示。模型模式应在选路处生效，两种召回应使用同一份可用条目。 [人偶选路](../../apps/server/src/engine/piPuppetHub.ts#L949) · [设置保存](../../apps/web/src/components/SettingsModal.tsx#L554) · [关键词筛选](../../apps/server/src/engine/sillytavern.ts#L215) · [语义筛选](../../apps/server/src/engine/systemOne.ts#L904) · [合并注入](../../apps/server/src/engine/piPuppetHub.ts#L994)

## 死路径与合并机会

- **有定义、无调用方的内部实现。** 旧 `AgentInspectorModal` 已由 `AgentWorkbenchModal` 接替。`decideStagePuppetsToReact` 是逐拍选角前的批量接口，`describeAgentFsPolicy` 是手写的权限说明副本。`formatPendingCheckHint`、`findExplicitlyMentionedAgents`、`clearStopFreeChat` 与 `isFreeChatStopRequested` 也只有定义。 [旧检视器](../../apps/web/src/components/Inspectors.tsx#L984) · [当前入口](../../apps/web/src/components/WorkbenchModals.tsx#L97) · [批量选角](../../apps/server/src/engine/systemOne.ts#L754) · [权限说明](../../apps/server/src/engine/fsPolicy.ts#L525) · [检定提示](../../apps/server/src/services/diceMaidenService.ts#L264) · [桌边遗留方法](../../apps/server/src/services/tableOrchestrator.ts#L81)
- **仍能直接调用的遗留 HTTP 路线。** `/api/table/demo-turn` 只有闲置的 `runDemoTurn` 客户端封装，另外维护了一套推进时钟和请求模型的逻辑。项目内的推进已由 `kp_narrate`、人工旁白和顺演覆盖。`setPhase` 客户端则指向没有 handler 的 `/api/phase`。 [演示推进路由](../../apps/server/src/routes/tableRoutes.ts#L581) · [客户端封装](../../apps/web/src/api/client.ts#L257) · [阶段切换封装](../../apps/web/src/api/client.ts#L105) · [主路线推进](../../apps/server/src/engine/piSessionHub.ts#L1063)
- **演示仍是运行模式，旧线上执行器可退役。** 桌边按 `demo` 选中旧执行器，旧执行器再按项目全局模式决定是否发旧协议请求或启动 `pi --print`。这使桌边在线回合的工具和副作用分散在两套实现。收口后由 Pi SDK 执行在线回合，演示入口只生成演示结果。人偶的旧直连分支已不可达，唯一调用方明确缺 URL 或模型才进入旧路径，旧直连要求两者齐全。 [桌边分流](../../apps/server/src/services/tableOrchestrator.ts#L690) · [旧执行器分流](../../apps/server/src/engine/piAgentRuntime.ts#L1042) · [人偶调用点](../../apps/server/src/engine/piPuppetHub.ts#L953) · [旧直连](../../apps/server/src/engine/puppetEngine.ts#L118)
- **统一发布与挂载动作。** 人工演出、AI KP、人偶顺演和检定后机械推进都在构造舞台条目后自行安排保存、广播和会话注入。将发布收进 `StageOrchestrator` 可以统一顺序、公开字段和版本同步，入口保有各自的生成与裁决策略。组件下拉和「切换」也应共用持久化的挂载动作。现在下拉只改本地 `activeWidgetId`，下一次同步会跳回。Pi 两个 Hub 的协议参数整理可复用同一段逻辑，同时保留各自的推理等级默认值。 [人工演出](../../apps/server/src/routes/stageRoutes.ts#L170) · [AI KP](../../apps/server/src/engine/piSessionHub.ts#L1110) · [顺演](../../apps/server/src/services/stageOrchestrator.ts#L284) · [组件选择](../../apps/web/src/viewmodels/canvasViewModel.ts#L111) · [组件挂载](../../apps/server/src/routes/entityRoutes.ts#L744) · [桌边模型参数](../../apps/server/src/engine/piSessionHub.ts#L1806) · [人偶模型参数](../../apps/server/src/engine/piPuppetHub.ts#L622)
