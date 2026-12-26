# AgentOS 变更记录

## 2026-12-26-02 M1 新增本机项目与会话

packages/db 增加 schema 4、项目和会话绑定、消息幂等与游标、顶层附件读取。旧任务结构不变，更新迁移数量测试与 README。experiments/m1 独立 npm 锁文件用于 SDK 验证，生产依赖不变。新增深度求索开发指令、实测报告，更新 V3 架构说明与工作簿 G15、G17。

## 2026-12-26-01 切换 V3.0 计划

根据长期个人助手定位新增 docs/v3 和 AgentOS_V3.0.xlsx。保留 V2 工作簿、需求及 docs/TASKS-V2.0.md 快照。更新 README、AGENTS.md 和 scripts/handoff.py，改按 G 编号检查任务、依赖、批次和剩余人日。运行时、数据库和旧队列未修改。

## 2026-12-16-05 V16 工具权限与凭据保护

- 新增 packages/engine/src/permissions.ts、packages/shared/src/permissions.ts 和 apps/worker/src/sandbox.ts。Worker 按来源与范围加载权限，角色只可在内置能力和部署规则共同允许的范围内操作。配置错误拒绝执行。运行级权限拒绝事件受租约保护。
- 修复旧命令可访问任务外目录、执行报告记录原始输出、重开工作区未校验产物目录链接的问题。macOS CLI 使用受限进程，外部联网与写入默认拒绝。非 macOS 上自定义旧命令停用。旧脚本和子进程需额外授权。测试夹具改在本次运行目录写入进程号。
- 网页流水线在每次模型尝试、开发提交与浏览器测试前校验权限。限制截图引用路径、校验敏感输入和模型返回值、缩小子进程环境。结构化角色原始输出不再保存到 state.json，旧 CLI 不再保存 stdoutTail 和 stderrTail。面向本机受信任服务，不提供生产级第三方代码托管。
- 更新 README、架构和执行说明，新增[权限配置与边界](v2/PERMISSIONS.md)。工作簿仅调整 V16 的状态、证据和批次说明，任务数量与依赖保持不变。

## 2026-12-16-04 V10 任务输入与执行策略

- packages/engine/src/contracts.ts 新增版本 1 执行器清单与对外建单校验。packages/roles/src/contracts.ts 复用现有网页任务规范并补充模型、轮次、用量和结果校验。packages/makefun 建单同样检查 payload。更新工作区依赖及锁文件。
- apps/worker/src/execution.ts 将接收的任务转换为固定执行计划。worker.ts 在创建工作区前验明任务规格，取消未知类型回退到原始命令的逻辑。未通过的输出不能发布为成功结果。标题计数改用固定脚本，正文只经标准输入传入。
- 兼容性变化见 [V10 说明](v2/EXECUTION.md)。外部新建任务须提供 version、type、input。Worker 保留已入队的合规 p3 任务并兼容原哈希顺序。除受限的 Node 版本查询外，旧命令需要启动环境显式授权，禁止任务覆盖 env。旧算法执行请求改为启动前拒绝，原路由计划不变。
- 更新 README、P3 说明、架构、示例及测试。旧进程树测试由对应的测试 Worker 授权固定测试程序，生产策略未添加测试例外。未修改数据库结构。V10 状态与证据更新到 V2.0 计划和四份交接记录。

## 2026-12-16-03 V2.0 平台定位与通用任务首轮改造

- 根据用户确认，AgentOS 定位为通用多 Agent 协作平台。新增 docs/v2 的需求、架构、基线和 AgentOS_V2.0.xlsx。保留 V1.1 及 T 系列快照。更新 README、AGENTS、docs/P2 和 scripts/handoff.py，校验编号、证据、依赖环、完成前置和平台与应用间的依赖方向。
- V07 在 packages/db 增加第 3 版迁移和通用标识，保留旧调用字段及终态保护。重建 tasks 前应停旧进程并备份。旧程序不可直接打开新库。
- V08 在 packages/engine 和 apps/worker 按来源与范围限制并发，增加来源注册和停用开关。对外导入方式变化，createTaskForCompetition 由 @agentos/engine 迁至 @agentos/makefun，MAKEFUN_PLATFORM 也迁入该包。原平台并发配置仍可用。A02 仅部分完成。
- V09 增加 scripts/demo-task.mjs 和 tests/v2.tasks.test.ts。服务自检使用独立内存库，避免意外领取本地业务任务。同步工作区依赖、锁文件、迁移版本及参赛入口测试。

## 2026-12-16-02 F01 修正额度判断与自定义 CLI 参数

T03、T04 涉及 src/runner.ts、tests/fixture.mjs、tests/fixtures/codex-fake.mjs 和 tests/f01-stream.test.ts。标准错误分行处理，长行按 8192 字符窗口检查，保留 256 字符重叠区。识别后只保留分类，不写原始日志。成功响应允许普通提示，明确的额度错误会暂停。AGENTOS_CODEX_BIN 指定的程序现接收完整 CLI 参数，现有自定义包装程序需兼容这些参数。未改 F02–F04、数据库或任务状态。

## 2026-12-16-01 F01–F04 第二次补修

- `src/runner.ts` 用 `failureRank` + `pickFailure` 统一 stdout/stderr/protocol/spawn/stdin 的错误优先级：stderr 中的额度错误不再被 stdout 普通错误覆盖；`spawn`/`stdin` 事件改用同优先级合并；成功判定要求 stderr 错误分类低于不可忽略级别。新增 `AGENTOS_CODEX_BIN` 测试注入，真实 Worker 可用本地模拟 CLI 完成端到端验证。
- `packages/roles/src/invoke.ts` 将 `unsupported`（含 `model_not_found`）纳入不可重试集合，与 `login`/`permissions` 一致，禁止升级；`packages/roles/src/pipeline.ts` 的失效处理改为一次 `guarded(applyTruncation(...))`，`reconcileCheckpoint` 只诊断，轮次/截断/历史/反馈单次原子保存；`packages/roles/src/checkpoint.ts` 新增 `deriveRound`，旧 manifest 缺 `round` 时从 attempts/history/rework 推导。
- `packages/db/src/repo.ts` 拆分 `registerWorkerHeartbeat`（启动时无条件替换当前实例）与 `updateWorkerHeartbeat`（按 `(worker_id, instance_id)` 更新），保留 `upsertWorkerHeartbeat` 别名兼容旧调用；`isRunLevelEventKind` 增加 `role.`/`pipeline.` 前缀，六类运行事件省略 `runId` 被拒绝。
- `apps/worker/src/worker.ts` 启动用注册语义、运行中与退出用心跳更新语义；`docs/P3.md` 第 30 行修正为限额/不支持不可重试、网络可有限重试。
- 新增 `tests/f01-f04-round2.test.ts` 11 项与 `tests/fixtures/codex-fake.mjs`；更新 `tests/f01-f04.test.ts` 的 F03 用例到注册/更新语义。
- 影响任务：无正式 40 项任务状态变化，完成度保持 22/40。兼容性：全量 153 项测试通过，Docker/Chrome 真实执行。

## 2026-12-15-03 F01–F04 补修

- `src/runner.ts` 增加错误分类优先级，`limit/quota/model_paused` 归一为不可重试的暂停语义，后续普通错误不再覆盖。`packages/roles/src/invoke.ts`、`pipeline.ts` 同步限制/额度/暂停停止语义；`apps/worker` 的 P3 暂停原因加入 `limit`。
- `packages/roles/src/checkpoint.ts` 增加持久化 `round` 字段与 `setCurrentRound`，检查点失效、返工截断与中断恢复保持一致，避免轮次倒退。
- `packages/db` 增加迁移 v2 `worker_heartbeats.instance_id`；`upsertWorkerHeartbeat` 按实例隔离旧实例心跳；worker 启动生成 `instanceId`。
- `packages/db/src/repo.ts` 区分任务级/运行级事件，`recordArtifact` 强制有效 `runId`，运行级事件/产物校验有效运行身份。
- 新增 `tests/f01-f04.test.ts` 6 项，扩展 `tests/fixture.mjs` 的模拟 CLI 事件；`tests/p2.db.test.ts` 迁移与产物 FK 断言按新语义更新。
- 影响任务：无正式 40 项任务状态变化，完成度保持 22/40。

## 2026-12-15-02 R01–R03 补丁落库与本机验收

- 应用预开发补丁 `AgentOS-R01-R03.patch`：事务化收尾与回滚、租约代次与同名 Worker 防护、按运行 ID 分区的 CLI/P3 结果、取消/停机清理、截止与额度暂停、返工中断恢复；新增 `tests/r01-r03.test.ts` 与相关回归测试。
- 本机真实 Chrome 与 Docker 全量回归 136 项全部通过（0 失败、0 跳过）；无需额外源码修改。
- 更新工作簿与交接记录：T19 恢复已完成，T11 保持待验收（R04 资格门禁），T40 阻塞（P5），合计 22/40；新增本机证据 `docs/evidence/2026-12-15-02/`，保留作者环境失败证据 `2026-12-15-01/`。

## 2026-12-15-01 P3.5 首轮修复，影响 T11、T13、T19

- packages/db、packages/engine 将终态、Run 收尾、事件和产物指针合并为单事务。撤掉独立 completeRun，使用 finishClaim。续租调用由 taskId 改为完整 ClaimedTask。通用 transition 只用于控制面暂停、恢复和取消。人工恢复已耗尽次数的暂停任务才增加一次机会，记录 task.resume_granted。自动回收不加次数。
- apps/worker 统一管理心跳和中止信号。CLI 工作仓库改为 attempts/运行 ID/repo，结果的 repository 指向该目录。P3 结果文件及测试截图目录带运行 ID。使用数据库登记的路径，不再读取固定 p3-result.json。旧记录不迁移，切换前应先停止旧 Worker，不能混跑。
- packages/roles、src/p1/web.ts 每次重试前检查截止和取消，限额、临近截止、无进展及返工轮次耗尽暂停，过期明确失败。返工反馈与保留前缀同一次重命名写入。复用既有运行 ID，无数据库结构变更。
- tests/r01-r03.test.ts、P2 和 P3 相关测试增加真实进程、事务故障及模拟角色复验。原低层测试迁移到新 API，固定时钟用例收尾也使用同一个时间轴。

## 2026-12-14-13 T39 路由、检查点失效、重试升级与成本账本

- 新增 `routing.ts`：持久化启用角色、跳过原因、依赖与输入版本；`checkpoint.ts` 增加 `reconcileCheckpoint`、`history` 归档、`attempts` 调用账本、`rework` 反馈与 `summarizeCost`。
- 流水线修复：上游/产物/Skill/commit 变化使下游失效；多 blocker 取最早责任角色；返工反馈传给受影响角色；`no_progress` 与 `deadline` 保护；Developer 相同 HTML 复用 commit；模型无效输出/超时有限重试并按 `fallbackModels` 升级。
- worker 在 P3 流水线未通过时正确标记任务失败，并将成本写入事件与结果；`scripts/p3-rework-demo.mjs` 增加真实定向返工验证入口。
- 新增 `tests/p3.review.test.ts`、`tests/p3.t40-regression.test.ts`、`tests/p3-invoker.ts` 并扩充既有 P3 测试；`pnpm test` 改为串行执行以保证 Chrome 多实例稳定。
- 影响任务：T39 已完成，总进度 23/40；T40 因原路线图归属 P5 且依赖 T23/P5 演练，标记阻塞。

## 2026-12-14-12 P3 角色协议、流水线与返工

- 新增 `packages/roles`：`types/skills/workflow`（角色与 Skill 版本固定）、`invoke`（模型调用与严格校验）、`develop`（Developer/Tester 的 Git 与 Playwright 集成）、`checkpoint`（配置哈希、产物与运行记录、截断历史）、`pipeline`（七角色流水线与定向返工）。
- `apps/worker` 新增 `type: p3` 任务分支；`src/runner.ts` 支持按角色 `model_reasoning_effort`，并移除会破坏 DeepSeek 认证的 `--ignore-user-config`（仍禁用 shell/unified_exec/web_search）。
- 新增 `scripts/p3-demo.mjs` 真实端到端入口；`tests/p3-fixtures.ts` 与 `tests/p3.{roles,pipeline,worker}.test.ts` 共 14 项新测试。
- 影响任务：T14–T19、T36–T38 已完成，总进度 22/40。兼容性：P0/P1/P2 全量 103 项测试通过；算法任务执行 harness 未实现，路由保留。

## 2026-12-14-11 工作簿行映射修正

- 修正 V1.1 工作簿“任务清单”T09–T13 行映射：T09–T13（第 13–17 行）标记已完成并填入对应证据，T14–T17（第 18–21 行）恢复未开始且清空证据。
- 重新生成 `docs/TASKS.md`；路线图与总进度保持 13/40。无源码、数据或测试变更。

## 2026-12-14-10 T13 执行器与 worker 集成，P2 完成

- 新增 `packages/codex`：无 shell CLI 执行器，支持 stdin、JSONL 事件、取消、超时、进程组 SIGTERM→SIGKILL 清理与最小环境变量白名单。
- `apps/worker` 接入 DB 调度、独立工作空间、执行器事件/产物落库、租约续期与优雅停止释放；新增真实测试夹具 `tests/fixtures/p2-exec-fixture.mjs`、`tests/p2.executor.test.ts`、`tests/p2.worker-e2e.test.ts`。
- 新增 [P2 说明](P2.md)，更新 README 的 P2 运行与验证说明；工作簿 T13 与路线图更新为 13/40，P2 阶段完成。
- 影响任务：T13 已完成，P2 阶段完成；总进度 13/40。兼容性：保留 P0/P1 实现与脚本，未启动 P3。

## 2026-12-14-09 T12 环境隔离

- 新增 `packages/workspaces`：`paths.ts`（安全段、相对路径、符号链接与根目录越界校验）、`workspace.ts`（独立 Git 仓库、角色独占分支、指定 commit 快照、无远程确认、安全清理）、`container.ts`（Docker 探测与受限容器运行）。
- 容器的源码挂载只读、输出目录单独挂载，禁用网络并限制容器权限与资源；`dockerEnv` 仅在子进程检测本机 Docker Desktop socket，不修改全局配置。
- 新增 `tests/p2.workspace.test.ts` 4 项测试（含真实容器隔离）；根 `package.json` 增加 `@agentos/workspaces` 依赖。
- 影响任务：T12 已完成，总进度 12/40。兼容性：`workspaces/` 已加入 `.gitignore`，任务工作空间不纳入 AgentOS 仓库。

## 2026-12-14-08 T11 调度与恢复

- 新增 `packages/engine`：`TaskScheduler`（领取、续期、回收、完成、失败、释放与状态转换）与 `createTaskForCompetition`（门禁后建任务并记录比赛）。
- `@agentos/makefun` 新增 `task-gate.ts`：规则批准、新鲜度/摘要、资格、开放/截止、免费、requirements 复核；陈旧数据有界刷新，失败返回 `STALE_PLATFORM_DATA`。
- `apps/worker` 改为打开 SQLite、写 worker 心跳并周期回收过期租约；支持 `--once` 与优雅退出。
- 新增 `tests/p2.scheduler.test.ts`、`tests/p2.task-gate.test.ts` 及真实子进程夹具 `tests/fixtures/p2-worker-child.mjs`。
- 影响任务：T11 已完成，总进度 11/40。兼容性：未修改 T08 排序策略；未执行外部写操作。

## 2026-12-14-07 T10 SQLite 持久化

- 新增 `packages/db`：`database.ts`（WAL、外键、busy_timeout、事务封装）、`migrations.ts`（版本化幂等迁移与触发器）、`repo.ts`（比赛、任务、运行、事件、产物、租约与心跳仓储）。
- `@agentos/shared` 增加任务状态与合法转换校验；`tasks` 以 `(platform, competition_slug)` 唯一约束防重复创建，终态任务由触发器禁止修改。
- 新增 `tests/p2.db.test.ts` 7 项测试；根 `package.json` 增加 `@agentos/db` 工作区依赖。
- 影响任务：T10 已完成，总进度 10/40。兼容性：纯新增包与表结构，不修改 P0/P1 功能。

## 2026-12-14-06 T09 pnpm 工作区骨架

- 新增 `pnpm-workspace.yaml`、`pnpm-lock.yaml`，根目录升级为工作区并为 P2 增加 `dev`/`start`/`verify:service`/`build` 脚本；随 pnpm 迁移移除已失效的 `package-lock.json`，README 安装命令改为 pnpm。
- 新增 `apps/api`（Fastify `/health`）、`apps/worker`（worker 骨架与优雅退出）、`apps/web`（React + Vite + MUI 占位页）、`packages/shared`、`packages/makefun`（复用 `src/makefun`，不重复实现）；新增 `scripts/dev.mjs`、`scripts/verify-p2-service.mjs` 与 `tests/p2.scaffold.test.ts`。
- `.gitignore` 增加数据库运行文件、`workspaces/`、Web 构建产物与 pnpm 日志；根 `tsconfig.json` 纳入工作区并开启 `skipLibCheck`。
- 影响任务：T09 已完成，总进度 9/40。兼容性：P0/P1 的 `src/`、`tests/` 与 npm 脚本保留，全量回归通过。

## 2026-12-14-05 P1 定向复核修复

- T05：`rules.ts` 增加持久化批准字段（`approvedVersion`/`approvedSkillSha256`/`approvedAt`）与 `approveRules`/`assertRulesReady`；变化后 `needsReview` 不再因重复快照自动清除；`discover`/`eligibility`/`select`/`run` 在未复核时中止。CLI 新增 `approve`。
- T06：`discover.ts` 记录 `x-board-stale` 响应头到 `boardStale`/`stalePages`；移除绕过 Retry-After 的额外重试；异常响应不覆盖既有 `discovered.json`/`seen.json`。
- T07：`eligibility.ts` 与 `types.ts` 检查未来 `publishedAt`、配额 `close` 及占位截止时间、requirements slug/字段完整性、必填账号与 MCP 前置条件、软件平台限制；缺失 `entry_fee` 不再默认为免费；严格解析带时区 ISO 时间；去重同原因条目；写入来源摘要并清理过期 requirements 缓存。`http.ts` 统一 `Retry-After` 为毫秒并记录响应头。
- T08：`selection.ts` 校验 `discovered.json` 与 `eligibility.json` 来源摘要、拒绝重复 slug、选择时复查截止时间；`candidates` 与 `skipped` 改为互斥集合，新增 `selected`/`beyondQueueLimit`，不改变排序策略与奖金无关原则。
- 新增/更新测试：`tests/makefun.http.test.ts` 及 `makefun.{rules,discover,eligibility,selection}.test.ts`。刷新 `data/makefun/` 真实平台证据，工作簿证据列与 README 同步。
- 影响任务：T05–T08（仍为已完成），总进度 8/40 不变。兼容性：`queue.json` 的统计字段由游离文本改为结构化集合；旧的 `eligibility.json`（无 `sourceDigest`）会被 `select` 明确拒绝，需要重新运行 `eligibility`。

## 2026-12-14-04 P1 只读发现与选题

- 新增 `src/makefun/` 模块：`types.ts`（zod 结构与常量）、`http.ts`（只读 GET、超时、429 Retry-After 与错误分类）、`store.ts`（JSON 持久化）、`rules.ts`（T05 规则快照与完整性校验）、`discover.ts`（T06 分页发现与去重）、`eligibility.ts`（T07 资格判定）、`selection.ts`（T08 选题排队）、`cli.ts`（命令入口）。
- 新增 `tests/makefun.*.test.ts` 17 项离线测试；`scripts/agentos.sh` 与 `package.json` 增加 `makefun` 入口。
- 真实平台证据写入 `data/makefun/`：规则快照、发现结果、资格判定、选题队列与候选 requirements。
- 影响任务：T05–T08 已完成，工作簿“任务清单”H/I 列与“路线图”汇总已更新（8/40）。
- 兼容性：纯新增，不改动 `src/p0.ts`、`src/p1/`、`src/runner.ts` 等既有实现。

## 2026-12-14-03 项目基线提交与七角色原型登记

- 初始化项目根目录 Git 仓库，建立本地基线，不创建远程、不推送。
- 完善 `.gitignore`：保留原有 `node_modules/`、`.runs/`、`.env*`、`*.log`、`.DS_Store`，新增 `*.key`、`*keypair*.json`、`.codex/`、`.agents/`、`.aws/`、`coverage/`、`*.tsbuildinfo`、`.idea/`、`.vscode/`。扫描确认仓库内无 API Key、认证凭证或 keypair。
- 将 `src/p1/` 七角色流水线登记为实验性原型：新增 [P1-PROTOTYPE](P1-PROTOTYPE.md)，README 增加说明。保留代码与 `.runs` 证据，不删除、不重复开发，不计入正式完成度。
- 影响任务：无正式任务状态变化。兼容性：不改动 `src/p1/`、`src/runner.ts` 等既有实现。

## 2026-12-14-02 T01、T04 运行环境与任务定位

- T01。后台登录 shell 默认 Node 16.15.1，无法直接运行项目。新增 `scripts/node-env.sh` 读取 .nvmrc，供 `check-p0.command` 和 `scripts/agentos.sh` 复用。新增 `scripts/environment.mjs` 比较终端和后台工具、PATH 顺序及代理变量名。未修改系统或用户配置。
- T04。`src/runner.ts` 在新记录中保存执行器和子进程 PID，按 ID 续接时校验原记录身份，仅允许续接已完成的任务。新增 `src/recover.ts` 只读查询和 `tests/recovery.test.ts`。旧记录仍可读取，无法确定进程状态时显示 unverified。记录损坏时单独报告，不覆盖源文件。
- 更新 [运行说明](../README.md)、[P0 报告](P0.md)、V1.1 任务表和交接文件。新增证据在 `docs/evidence/p0-02/`，此前记录保留。

## 2026-12-14-01 CR-002 统一账户与开发交接

- 根据用户确认，开发、运行、测试和验收统一使用 `huangjunjun`。两份工作簿的路线图、T01 和技术架构已同步。V1 保留原任务范围，V1.1 记录当前进度。
- 新增根目录 [AGENTS.md](../AGENTS.md) 和四份交接记录。新增 `scripts/handoff.py`，用 Python 3 标准库从工作簿生成任务清单并核对批次。项目执行器及其登录方式不变。
- 根据本机复测更新 T01 至 T04，首次失败证据保留在 `docs/evidence/initial/`。修正了阶段说明，P1 负责只读选题，七角色开发属于 P3。

## 早期记录

[CR-001](CR-001.md) 将七角色协作纳入开发计划。[P0 实验](P0.md) 验证了执行器和两版天气页面，包含原稿、评审及修订结果。
