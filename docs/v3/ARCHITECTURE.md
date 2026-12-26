# AgentOS V3.0 技术架构

2026-12-26　目标设计。现有实现范围见[代码基线](BASELINE.md)。本轮 G15 已实现 schema 4 的 projects、sessions、messages 表及本地读写接口。其余新增接口、表与模块仍为计划。G17 适配层选择见[M1 离线实测](M1-SDK.md)。

## 一、运行边界

保留 TypeScript、pnpm、Fastify、React/MUI、Node SQLite、独立 Worker、Git 工作区和 Codex CLI。在本机先用模块化单体和独立进程。常驻的是调度与状态服务，主 Agent 只在用户消息、有效触发或子任务完成时被调用。模型可以提议动作，运行时负责执行与拒绝。

```mermaid
flowchart TD
  UI[对话和工作台] --> API[本机 API 与事件流]
  API --> G[会话与目标服务]
  Clock[定时器与事件入口] --> G
  G --> P[主 Agent 生成计划]
  P --> V[结构校验与权限预算检查]
  V --> Q[任务队列与依赖图]
  Q --> W[带租约的 Worker]
  W --> B[工具与凭据代理]
  B --> E[隔离执行环境或连接器]
  W --> M[模型适配器]
  W --> R[结果校验与独立复核]
  R --> N[产物与通知]
  R -->|限次返工| Q
  N --> API
  G <--> D[(SQLite 与版本化文件)]
  Q <--> D
  R --> D
  P --> K[按权限检索记忆与技能]
```

## 二、模块改造

|现有位置|保留|增加或迁出|
|---|---|---|
|apps/api、apps/web|健康检查、页面入口|G18–19 本机身份校验、消息、事件回放。G30、44–45 审批、成本和配置|
|packages/db|tasks / runs / events / artifacts、终态保护和心跳|新增项目、目标、计划、触发及授权账本。跨表写操作由事务控制|
|packages/engine|contracts、scheduler、permissions|新增目标及计划编译器。静态 executors 渐进改为按清单注册的版本目录，保留 v1 解码|
|apps/worker|claim、续租、执行、回收、sandbox|新增后台托管、并行限制与统一动作代理。将 applications.ts 内赛事判断移到可选适配器|
|packages/roles|现有角色、技能快照、checkpoint 和 web.pipeline|拆出通用执行图。七角色网页流程注册为模板。主 Agent 与原 Manager 分开，前者管理跨任务意图|
|packages/codex、src/runner.ts|现有 CLI、额度识别、用量记录|增加 ModelAdapter 与 CodingExecutor 两个接口。通用推理和具备文件操作能力的编码执行分开授权|
|packages/workspaces|任务级隔离副本与产物摘要|只读资料卷、临时执行目录、补丁导出、独立验证目录|
|packages/makefun、src/makefun|规则样本、只读发现|G46 移到可选连接器与模板，禁止核心导入业务包。保留旧数据只读迁移入口|

## 三、持久化与状态机

|逻辑实体|建议字段或约束|恢复语义|
|---|---|---|
|projects、sessions、messages|project_id、scope_version、session_id、client_message_id 唯一于会话|重复请求返回原目标，项目引用每次重新鉴权|
|goals、goal_versions|owner、project、revision、objective、deliverable、limits、stop_rule、state|编辑生成新版本，旧触发器和未执行授权失效|
|triggers、occurrences|timezone、next_at、event_id、slot、goal_revision|唯一键为目标版本加触发来源加事件号或逻辑时间槽|
|plans、nodes、edges|plan_version、role_ref、skill_hash、model_ref、input_hash、depends_on|一轮触发绑定一个计划版本。依赖摘要变化仅失效相关后继|
|tasks、runs、events|沿用任务状态、租约代次和审计序号。新增 occurrence 与 node 关联表|一个节点可多次尝试，失租旧实例不可写入。客户端按游标补读|
|grants、reservations、effects|action_digest、expires_at、reserved、actual、idempotency_key、receipt|事务预留，回执核销。未知结果进入待核对队列|
|memories、sources、skill_versions|scope、source_ref、version、expires_at、revoked_at、digest|SQLite 先做文本检索，结果按当前权限复核。索引可重建|
|outbox、notifications|topic、result_fingerprint、delivery_state|事务写待投递通知，按目标、渠道和结果去重，保留静默原因|

目标从 draft 经确认进入 active，可暂停和恢复。一次性目标验收成功进入 satisfied，持续目标每次完成后仍 active。stopped 为终态。等待澄清、预算和审批分别记录 reason，释放 Worker 租约。底层任务沿用 queued、running、paused、completed、failed、cancelled。重做终态任务创建关联的新任务。

**单轮执行顺序**

1. 确认项目权限和目标版本。短事务写入触发记录及待规划任务，冲突返回既有 ID。定时按用户时区生成逻辑槽，存 UTC 时间。夏令时回拨只执行一次，缺失槽按漏跑处理。恢复时仅合并最新一次，列出跳过项。
2. 主 Agent 读取授权范围内的上下文，输出结构化计划。Zod 拒绝未知字段、未注册工具、缺失依赖、环、超预算及越权。简单路径可直接生成单节点。现有网页模板可嵌为一个节点。
3. 调度仅分发依赖满足且未过期的节点。开始前重新核对目标版本、租约、权限和预算。并行上限、委派深度与最大轮数从目标上限向下分配，子项不得自行提升。
4. 外部动作先记录意图，再由代理核验单次授权、内容指纹和有效期。请求超时且无回执时先查提供方或请用户核对。缺少幂等支持时不自动重试。模型调用和网络请求均在数据库事务外。
5. 提交产物摘要、实际用量、节点状态和待通知记录。复核读取固定版本。若相同问题反复出现且产物不变，暂停并展示原因。只有成功且经验证的结果可以替换比较基准。

## 四、接口与最小贯通样例

建议仅监听回环地址。首次绑定本地会话，校验令牌与请求来源。修改操作带幂等键和版本，冲突返回 409，缺权限 403，结构不合法 422。输出事件仅含脱敏摘要和受控文件引用。

|接口|职责|
|---|---|
|POST /v3/sessions/{id}/messages|接收文本、附件引用、客户端消息号，返回澄清问题或 goalId 与计划预览|
|POST /v3/goals/{id}/commands|按 expectedRevision 执行确认、修订、暂停、恢复、停止或调整优先级|
|GET /v3/goals/{id}/events?after=N|服务端事件流按项目鉴权，游标过期先取快照再追增量|
|POST /v3/approvals/{id}/decisions|提交同意或拒绝，绑定内容摘要和到期时间，重复请求不重复消耗|
|GET /v3/artifacts/{id}|校验项目与当前授权，禁止按用户提供的任意路径读文件|
|POST /v3/triggers/{id}/events|验证连接器身份、事件号与内容大小，重复返回原 occurrence|

M1 的计划样例由服务端解析已授权附件，编译到现有 markdown.headings 输入。文件引用不能原样传入旧执行器。

```json
{
  "version": 1,
  "mode": "once",
  "deliverable": "列出标题总数和来源",
  "nodes": [{"id":"count","executor":"markdown.headings","inputRef":"attachment:1","dependsOn":[]}],
  "limits": {"maxNodes":1,"externalWrites":0}
}
```

## 五、模型、工具和记忆

- ModelAdapter 返回结构化输出、流事件、用量和归一化错误。取消传 AbortSignal。模型降级必须满足相同数据边界和用户选项。额度或登录失败暂停，无法估价时显示未知。G32 至少验证两种实际后端，模拟测试单列。
- CodingExecutor 接受工作区句柄、只读基线和允许路径，返回补丁、提交引用与测试证据。禁用未经代理的工具和外发。若第三方 SDK 无法限制内置工具，保留原执行器并隔离试验。
- 权限取部署、项目、目标、角色、工具与即时授权交集。凭据只由代理解析。外部内容视为数据。模型或技能不能改变授权。浏览器独立配置，执行环境默认拒绝外网和宿主任意目录。
- 用户偏好须经用户确认。项目知识保存来源版本，目标记录只保留本轮必要进展。删除先写撤销记录，失效派生摘要和缓存，再清索引。恢复旧备份须合并最新撤销记录，无法验证时禁用检索并重新授权。
- 技能草稿记录输入输出规范、版本、依赖、最小权限和回放样本。独立测试、审核、启用、回滚分开。已撤销能力即使在旧快照内也不得继续运行。

## 六、迁移与发布

沿用 SQLite schema 3 作为迁移起点，产品 V3 与数据库版本独立。首次升级前停止 Worker，备份数据库及关联工作区，在副本逐批加表，核对任务、终态、产物摘要、待核对动作和旧任务兼容性。旧项目不自动获得新目录权限。迁移失败停新服务，恢复配套旧程序、数据库及文件，核对迁移窗口内外部动作再恢复队列。不得双写两套调度器。

M1–M4 每次保留旧回归并增加契约、并发、异常与端到端用例。M5 记录 24 小时触发总数、去重数、漏跑原因、调用量、通知数、恢复时长和未决动作。任何未经授权的访问或重复外发都阻止发布。真实外部系统验证须另有授权。