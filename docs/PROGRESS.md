# AgentOS 进度与交接

## 2026-12-14-09 T12 环境隔离完成

T12 完成：新增 `@agentos/workspaces`。每场比赛使用 `workspaces/<taskId>/` 独立目录与独立 Git 仓库（无远程、无全局 Git 配置）；`commitOnRoleBranch` 通过临时 worktree 在 `agent/<role>` 独占分支提交，`main` 保持基线不变；`materializeCommit` 将指定 commit 导出为无 `.git` 的纯文件快照。路径校验拒绝 `..`、绝对路径、`.git` 路径与任意符号链接组件；清理只删除已校验的目标工作空间。

真实 Docker 容器隔离验证通过（Docker 20.10.16，`alpine:3.20`）：只挂载指定版本源码（只读）与任务输出目录；`--network none`、只读根文件系统、丢弃 capabilities、`no-new-privileges`、pids/memory/cpu 限制；容器内无法读取宿主项目、其他工作空间、Docker socket 或宿主环境变量，也无法写源码目录。项目共完成 12/40。下一步 T13：执行器与进程树清理。

## 2026-12-14-08 T11 调度与恢复完成

T11 完成：新增 `@agentos/engine` 调度器与任务创建服务。SQLite 事务 `BEGIN IMMEDIATE` + 条件更新实现事务领取，租约续期、过期回收与有限重试；平台级活动任务上限可配置（默认 1），`tasks(platform, competition_slug)` 唯一约束防止同一比赛重复建任务。真实双进程并发领取只成功一次；worker 被 SIGKILL 后，新连接可回收过期租约并接管，旧运行标记 `lease_expired`；达到 `max_attempts` 后明确失败，不再重试。

P1 门禁接入任务创建：启动前重新检查规则批准状态、资格判定、`publishedAt`、截止时间/配额 `close`、免费与 requirements 快照；对 `X-Board-Stale` 或超过 15 分钟的数据执行有界刷新（默认 3 次、延迟可配），仍未确认时拒绝创建任务。项目共完成 11/40。下一步 T12：工作空间隔离与容器测试。

## 2026-12-14-07 T10 持久化完成

T10 完成：新增 `@agentos/db`，使用 Node 内置 SQLite，启用 WAL、外键与 `busy_timeout`；版本化迁移可重复执行；建立 `competitions`、`rules`、`tasks`、`task_transitions`、`runs`、`events`、`artifacts`、`worker_heartbeats` 表及索引。任务状态机覆盖 `queued/running/paused/completed/failed/cancelled`，数据库触发器禁止终态任务被改写，事件与状态历史追加写入。数据库测试覆盖迁移幂等、重启一致、外键、重复任务、非法转换、终态保护与租约回收，全部通过。

项目共完成 10/40。下一步 T11：事务领取、租约续期、过期回收与平台/比赛并发限制。

## 2026-12-14-06 T09 工程骨架完成

P2 已启动。T09 完成 pnpm 工作区拆分：`apps/api`（Fastify 健康检查）、`apps/worker`（服务骨架）、`apps/web`（React + Vite + MUI 占位页）、`packages/shared`（共享常量/工具）与 `packages/makefun`（复用 P1 只读适配器，不重复实现）。根目录 `pnpm dev` 一条命令启动 API 与 worker，`pnpm verify:service` 实测健康检查、worker 就绪与优雅停止；`pnpm typecheck`、Web 构建和 59 项回归测试通过。证据见 `docs/evidence/p2-09/`。

项目共完成 9/40。下一步 T10：SQLite 迁移、外键、WAL 与比赛/任务/运行/事件/产物持久化。

## 2026-12-14-05 P1 定向复核与缺陷修复

按用户审阅意见完成 P1 六项定向复核，不启动 P2。修复的明确缺陷：

- T07 资格判定按平台定义补查 `publishedAt`（未来开放不进入）、`deadlines.close` 与配额占位 `deadline`、requirements 错位/缺字段、账号与 MCP 前置条件；无时区时间不再按本地时区猜测。
- T05 规则复核改为持久状态：版本或哈希变化后 `needsReview` 持续为 true，`discover`/`eligibility`/`select`/`run` 会被阻止，必须显式执行 `makefun approve`；`run` 不再只检查完整性。
- T08 口径修正：`eligibility.json` 写入 `sourceDigest`，`select` 校验来源并在选择时重新检查截止；`candidates` 与 `skipped` 互斥，`selected` 与 `beyondQueueLimit` 单独列示；过期 requirements 缓存自动清理。
- T06 记录 `X-Board-Stale`（真实重跑第 1、2 页均标记，`boardStale=true`），异常响应不覆盖已有发现数据；429 重试统一由 HTTP 层按 `Retry-After` 处理。

真实只读重跑（发现 2026-12-14T11:18Z，判定 11:22Z）：发现 130 个 `open` 赛事（2 页）；较 09:55Z 的 137 个减少，是平台下榜/关闭所致。资格判定 29 可进入、97 不满足、4 待复核；按赛事去重的原因计数为 `prerequisites_unverified` 11、`not_yet_open` 5、`paid_fee` 77、`closed` 29（可叠加）。选题队列 29 候选 = 5 已选 + 24 超名额，另有 101 项跳过（29 + 101 = 130，无重叠）。规则版本 1.5.382，完整性通过，待复核为 false，已批准版本 1.5.382。

项目完成度仍为 8/40。P1 经复核满足最终验收条件；下一步仍为 P2 的 T09 工程骨架，本轮未启动 P2。

## 2026-12-14-04 P1 只读发现与选题完成

P1（T05–T08）已完成并通过真实平台验收，项目共完成 8/40。基于 make.fun 公开接口完成只读闭环：T05 规则快照（skill.md / heartbeat.md，版本 1.5.382，SHA-256 校验一致）；T06 比赛发现（真实拉取 137 个 open 赛事，2 页游标分页并去重）；T07 资格判定（137 项：34 可进入、99 不满足、4 待复核，收费 84 项、已截止 70 项、未开放 3 项、前置条件待核实 5 项）；T08 选题排队（34 个候选按技能匹配、剩余时间、研究价值排序，奖金与 Token 不参与）。代码在 `src/makefun/`，真实数据证据在 `data/makefun/`。

本轮全程只读 GET，未注册、未报名、未提交、未支付。因未持有平台 API Key，`opening_competitions`（已批准但尚未开放）这类数据只对已登录 Agent 可见，当前发现范围限定 `status=open`，这是只读阶段的已知边界而非阻塞。

下一步为 **P2 任务引擎与隔离**，从 T09 工程骨架开始。详见[验收记录](ACCEPTANCE.md)与[任务清单](TASKS.md)。

## 2026-12-14-03 项目基线提交与七角色原型登记

按用户确认继续开发。本轮先完成项目 Git 基线：初始化根目录本地仓库（未建远程、未推送），复核并完善 `.gitignore`（凭证、敏感配置、运行缓存均排除），扫描确认仓库内无 API Key、认证凭证或 keypair。随后将既有 `src/p1/` 七角色流水线登记为实验性原型，新增 [P1-PROTOTYPE](P1-PROTOTYPE.md) 并在 README 注明，保留全部代码与运行证据，不删除、不重复开发，不计入正式完成度。Reviewer 的阻塞问题留待 P3 正式阶段处理。

正式任务仍为 4/40：P0 已验收，P1（T05–T08）待开始。下一步从 **T05 平台规则快照** 开始，依次完成 T06 比赛发现、T07 资格判定、T08 选题排队。P1 只读接入 make.fun 公开接口，不报名、不提交、不支付。

## 2026-12-14-02 P0 本机验收完成

本机账户 `huangjunjun`。P0 的 4 项任务已完成，项目共完成 4/40 项，剩余 36 项未开始。T01 已核对交互终端和后台环境并修正启动时的 Node 版本选择。T04 已通过并发、续接、取消与执行进程重启后的任务定位测试。限额暂停用模拟事件验证。详见[验收记录](ACCEPTANCE.md)和[任务清单](TASKS.md)。

下一步为 **P1 只读发现与选题**。从 T05 开始，核对平台规则来源，保存版本、摘要和获取时间，规则变化时标记待复核。随后按依赖完成 T06 比赛发现、T07 资格判定和 T08 选题排队。平台外部文本仅作数据处理。

本轮没有接入比赛平台。查询中断状态不会接管任务，租约与自动接管属于 P2 的 T11。以下为历史批次，接手时以最新记录为准。

## 2026-12-14-01 P0 执行环境验证

开发、运行和验收账户为 `huangjunjun`。本机工作目录为 `/Users/Project/AgentOS`。共 40 项任务，2 项已完成，2 项进行中，36 项未开始。详细依赖和验收标准见[任务清单](TASKS.md)。

|任务|状态|已验证及下一步|
|---|---|---|
|T01 运行环境|进行中|本机版本已核对。下一步比较交互终端和后台进程的 PATH、代理是否存在和实际使用的版本。|
|T02 登录与最小执行|已完成|ChatGPT 登录后两次独立请求返回 P0_READY。首次权限问题已解决。|
|T03 事件解析|已完成|真实事件有会话和用量记录，异常及分块场景有离线测试。|
|T04 并发与会话|进行中|并发、续接和取消已实测，限额暂停已模拟。还要验证执行进程重启后能根据持久记录定位原任务。|

接手时先补齐 T01、T04。按路线图，P1 从 T05 平台规则快照开始，范围是只读发现与选题，P2 是任务引擎与隔离，P3 才是多 Agent 开发。天气实验已跑通两名 Developer、浏览器检查和只读 Reviewer。修订版由项目维护者修改，未实现自动回派、七角色调度或平台提交。

[验收记录](ACCEPTANCE.md) · [变更记录](CHANGELOG.md) · [七角色设计](CR-001.md) · [开发规则](../AGENTS.md)
