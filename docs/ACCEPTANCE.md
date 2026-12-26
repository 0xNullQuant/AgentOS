# AgentOS 验收记录

## 2026-12-26-02 G15 通过，G17 仅完成离线框架试验

macOS 本机 huangjunjun，Node 22.21.1、pnpm 9.15.5。node --test tests/m1.sessions.test.ts 4/4，含真实临时 SQLite 重开、跨项目同名附件、链接与授权根替换、迁移失败回滚。pnpm typecheck、pnpm verify:service、pnpm demo:task 和 pnpm test 198/198 通过，无失败或跳过。[回归证据](evidence/2026-12-26-02/regression.txt)

[SDK 离线对照](v3/M1-SDK.md)使用真实包、模拟模型与合成工具，修正 OpenAI 前置拒绝的包装异常处理后双方各 12 项通过。[原始输出](evidence/2026-12-26-02/sdk.txt)。未调用真实模型、生产业务库或外部写工具。未验收 G17。

## 2026-12-26-01 V3 规划基线与旧功能回归

本机 macOS，账户 huangjunjun。pnpm typecheck、pnpm verify:service、pnpm demo:task 和 pnpm test 通过，离线标题统计为 3，194 项通过、0 失败、0 跳过。见[实测摘要](evidence/2026-12-26-01/regression.txt)。Excel 回读并核对 50 项，状态变更和清空编号可重算。交接脚本按新任务编号核验。GitHub 仅[静态审阅](v3/GITHUB.md)，未运行新框架、付费模型、真实参赛或 24 小时演练。新增需求不计已验收。

## 2026-12-16-05 V16 工具权限本机验收通过

基线为本地 2026-12-16-04 工作区，macOS 账户 huangjunjun，Node 22.21.1、pnpm 9.15.5。测试使用临时工作区和数据库。修复前 3 项复现失败，分别为子进程输出进入报告、空策略未阻止执行、工作区输出目录链接未拦截。见[失败记录](evidence/2026-12-16-05/baseline.txt)。

|验证范围|结果|
|---|---|
|策略与角色|运行 `node --test --test-concurrency=1 tests/v16*.test.ts`，12/12 通过。模拟模型测试覆盖越权拒绝、范围不匹配、无效配置、禁止 Manager 调用模型、禁止 Developer 提交及禁止 Tester 启动浏览器。[专项结果](evidence/2026-12-16-05/focused.txt)|
|真实进程与目录|macOS 下真实子进程读写外部临时文件、创建子进程、连接本机回环端口均被拒绝。允许在本次运行目录写入证明文件。拒绝产物目录链接、悬空链接和未绑定运行的权限事件。未处理的越界写入错误产生运行级拒绝记录。|
|凭据与产物|通过合成标记检查宿主环境、模型输出、CLI 报告、任务结果、事件和工作区 JSON。未向真实服务发送凭据。实际本地 CLI 完成文档标题统计并校验产物摘要。[演示记录](evidence/2026-12-16-05/demo.json)|
|回归|`pnpm typecheck` 和 `pnpm verify:service` 通过。`pnpm test` 194 项通过、0 失败、0 跳过，含真实 Chrome、Docker、进程超时、取消和接管。[类型与服务](evidence/2026-12-16-05/checks.txt)、[回归摘要](evidence/2026-12-16-05/regression.txt)|

本轮未使用真实付费模型、未对外发布或参赛、未验证其他操作系统。敏感信息检测使用已知格式和环境值，不能保证识别任意编码的凭据。应用记录与内核审计的差异见[运行边界](v2/PERMISSIONS.md)。

## 2026-12-16-04 V10 任务输入与执行策略通过

本机 macOS，账户 huangjunjun，Node 22.21.1，pnpm 9.15.5。基线为 2026-12-16-03 本地 V07–V09 工作区。测试使用临时队列、独立工作区和内存服务库。

|验收项|验证方式与实测结果|
|---|---|
|修复前|未知 type 携带有效的本机版本查询命令被错误标记为 completed。[修复前失败记录](evidence/2026-12-16-04/baseline.txt)|
|建单与领取|运行 `node --test --test-concurrency=1 tests/v10*.test.ts tests/p3.worker.test.ts tests/p2.task-gate.test.ts`。20 项通过。无效版本、类型、角色、输入和命令均被拒绝，未创建执行工作区。模拟篡改或老队列时，拒绝事件关联运行且不回显输入。[定向结果](evidence/2026-12-16-04/focused.txt)|
|兼容与输出|验证旧命令精确授权、配置损坏或不匹配时拒绝、网页截止保护和旧需求顺序。畸形 JSON、额外字段和缺少交付提交的通过报告均被拒绝。运行 `node scripts/demo-task.mjs`，真实本地进程统计出 3 个标题并通过摘要检查。[演示结果](evidence/2026-12-16-04/demo.json)|
|回归|`pnpm typecheck`、`pnpm verify:service` 通过，API 与 Worker 正常退出。`pnpm test` 共 182 项通过，0 失败、0 跳过，包含真实 Chrome 和 Docker。首次类型检查发现旧建单夹具缺少新版输入，迁移后复验通过。[服务与类型](evidence/2026-12-16-04/checks.txt)、[全量结果](evidence/2026-12-16-04/regression.txt)|

角色模型与赛事数据使用本地替身或样本。本轮未调用真实付费模型、外部发布、报名、支付或提交。未验证 V16 运行期权限，也未实施完整应用安装与卸载。

## 2026-12-16-03 V2.0 通用任务 V07–V09 验收通过

在本机 macOS 账户 huangjunjun 下使用 Node 22.21.1、pnpm 9.15.5，基线 b37af76。仅本地验证。工作簿和手写文档按新范围计数，旧记录保留。

|范围|实际验证与结论|证据|
|---|---|---|
|V07 迁移|从 v2 结构构造含终态任务及四类关联记录的测试库，验证迁移、重复执行、终态保护、旧键去重、同名普通任务和注入失败回滚。另在本地数据库备份副本上完成 v2 → v3 完整性与外键检查，该副本没有任务，非空数据由测试夹具覆盖。未升级原业务库。|[副本结果](evidence/2026-12-16-03/upgrade.json)、[定向测试](evidence/2026-12-16-03/focused.txt)|
|V08 应用边界|真实 Worker 在删除赛事表的临时库完成普通任务，停用的高优先级参赛任务保持排队。验证来源与范围限流、旧资格检查和网页任务截止保护。|[定向测试](evidence/2026-12-16-03/focused.txt)|
|V09 本地任务|运行 `pnpm demo:task`，执行真实本地子进程，统计出 3 个标题，核对完成事件及产物 SHA-256 后清理临时目录。|[示例结果](evidence/2026-12-16-03/demo.json)|
|类型与服务|`pnpm typecheck`、`pnpm verify:service` 通过，API 健康，Worker 启动及退出正常。|[检查结果](evidence/2026-12-16-03/checks.txt)|
|全量回归|`pnpm test` 共 173 项通过，0 失败、0 跳过，包括实际 Chrome 和 Docker。上一批受限环境的 15 项浏览器失败与 1 项容器跳过在本机已复验。|[全量摘要](evidence/2026-12-16-03/regression.txt)|

定向命令为 `node --test --test-concurrency=1 tests/v2.tasks.test.ts tests/p2.task-gate.test.ts tests/p3.worker.test.ts`，17 项通过，其中新增 6 项。初次使用系统旧 Node 时未能启动测试，切换到 .nvmrc 指定版本后复验。模型故障与平台样本采用本地模拟，未调用真实付费模型、报名、支付、提交作品或发布代码。完整应用生命周期、通用工具授权、非网页多 Agent 工作流均未验收。

## 2026-12-16-02 F01 专项通过，全量环境复验待完成

基线 `d4c5292`，macOS 独立副本，Node 22.21.1、pnpm 9.15.5。本批次未调用付费模型。以下文件保留脱敏测试结果与错误摘要。

- 修复前，`node --test tests/f01-stream.test.ts` 首批 12 项中 8 项失败。长日志导致二次启动，普通提示干扰成功结果，自定义 CLI 参数为空。见 [失败记录](evidence/2026-12-16-02/baseline.txt)。
- 后补窗口交界和简短限流消息 2 项，共新增 14 项。运行 `node --test --test-concurrency=1 tests/{runner,f01-stream,f01-f04,f01-f04-round2,r01-r03}.test.ts`，57 项全部通过。真实 Worker 启动本地模拟 CLI，验证网络失败依次使用 flash 和 pro，限额仅启动一次，子进程收到模型、推理强度、沙箱、工具开关和输出约束。见 [定向结果](evidence/2026-12-16-02/focused.txt)。
- `pnpm typecheck` 与 `pnpm verify:service` 通过。见 [服务和类型检查](evidence/2026-12-16-02/checks.txt)。
- `pnpm test` 未全绿。保留原 153 项，合计 167 项，151 通过，15 项在 Chrome 启动阶段失败，Docker 套接字访问被拒导致 1 项跳过。与基线在同一受限环境下的失败类别相同，宿主机仍需复验。见 [回归结果](evidence/2026-12-16-02/regression.txt)。
- 只补充工作簿 T03、T04 证据，项目状态保持 22/40。本次未执行 R04–R06、P4、OpenClaw 接入或外部发布。

## 2026-12-16-01 F01–F04 第二次补修验收通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Google Chrome、Docker 20.10.16。基线：`a53e6e4`。

|验收项|结果|实测方法及证据|
|---|---|---|
|F01 错误传播|通过|stderr `usage_limit_reached` 不被 stdout `request failed` 覆盖，真实 Worker + 本地模拟 CLI 端到端任务 `paused`、仅调用 1 次、不使用 `fallbackModel`；`model_not_found` 不重试不升级；网络失败按 `maxAttemptsPerRole=2` 有限重试并升级到 `pro`。见 [test.txt](evidence/2026-12-16-01/test.txt) 中 `F01 真实 Worker` 三例。|
|F02 检查点租约与轮次|通过|复现 A：reconcile 事件处中断不产生部分轮次，重启继续第 2 轮；复现 B：删除 `round` 字段的旧 manifest 从 attempts 推导为 2；复现 C：A 在失效回调租约过期、B 写入 `attempts=6` 后 A 被拒绝，manifest 保持 6、B 的 session 与 4 个上游产物不被覆盖。|
|F03 Worker 心跳隔离|通过|同毫秒启动的 A/B 按 `instance_id` 隔离，A 延迟退出与重复心跳均不覆盖 B；数据库迁移兼容，`instance_id` 列存在且注册/更新可用。|
|F04 运行事件保护|通过|`role.started/role.event/role.retry/role.completed/pipeline.rework/pipeline.reconcile_invalidated` 省略 `runId` 均被拒绝；`task.gate_verified`、`task.note`、`task.created` 等任务级事件保留；错误任务绑定被拒绝。|
|类型检查|通过|`pnpm typecheck` 退出码 0，见 [typecheck.txt](evidence/2026-12-16-01/typecheck.txt)。|
|全量回归|通过|`pnpm test` 153 项全部通过、0 失败、0 跳过（Chrome 与 Docker 容器隔离真实执行，T12 容器隔离与 T16/T17 真实浏览器均实跑），见 [test.txt](evidence/2026-12-16-01/test.txt)。|
|本地服务|通过|`pnpm verify:service` 健康检查与 worker 就绪/退出码 0，见 [verify-service.txt](evidence/2026-12-16-01/verify-service.txt)。|
|红色基线|已保留|四项问题分别回退源码后红色复现：F01 `failed≠paused`、F02 `5≠6`、F03 `a≠b`、F04 `Missing expected exception`，见 [red-baseline.md](evidence/2026-12-16-01/red-baseline.md) 与 `red/`。|

正式 40 项任务状态未变化，完成度 22/40。未启动 R04–R06 或 P4，未执行真实付费模型、报名、支付、提交或远程推送。

## 2026-12-15-03 F01–F04 修复验收通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Google Chrome、Docker 20.10.16。基线：`38b388a`。

|验收项|结果|实测方法及证据|
|---|---|---|
|F01 额度错误传播|通过|修复前红色测试 6 项全部失败；修复后 `limit-then-generic` 序列保持 `paused/limit` 不被 `request failed` 覆盖，`stderr` 网络失败、通用失败与 `model_paused` 均正确分类；额度/暂停不升级模型，仅停止流水线。见 [red.txt](evidence/2026-12-15-03/red.txt)、[green.txt](evidence/2026-12-15-03/green.txt)。|
|F02 检查点轮次持久化|通过|第一轮 Designer 完成、Developer 中断；失效 Designer 后第二轮 Designer 再中断；第三次启动继续第二轮，`Designer.round=2`、`manifest.round=2`，不退回第一轮。|
|F03 Worker 心跳实例隔离|通过|同名 Worker 的 A/B/C 实例按 `started_at` 隔离，旧实例延迟退出不覆盖新实例，新实例 PID、状态与启动时间正确。|
|F04 运行级登记保护|通过|任务级事件可无 `runId`；运行级事件/产物省略 `runId` 被拒绝；错误任务绑定、过期运行与同名接管后的旧 `runId` 均被拒绝；合法写入成功。|
|类型检查|通过|`pnpm typecheck` 退出码 0，见 [typecheck.txt](evidence/2026-12-15-03/typecheck.txt)。|
|全量回归|通过|`pnpm test` 142 项全部通过、0 失败、0 跳过（Chrome 与 Docker 真实执行），见 [tests.tap](evidence/2026-12-15-03/tests.tap)。|
|本地服务|通过|`pnpm verify:service` 健康检查与 worker 就绪/退出码 0，见 [service.json](evidence/2026-12-15-03/service.json)。|

正式 40 项任务状态未变化，完成度 22/40。未启动 R04–R06 或 P4，未执行真实付费模型、报名、支付、提交或远程推送。

## 2026-12-15-02 R01–R03 本机全量验收通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Google Chrome（`/Applications/Google Chrome.app`）、Docker 20.10.16。基线：`3e11ac6`。

|验收项|结果|实测方法及证据|
|---|---|---|
|补丁兼容与应用|通过|`git apply --check AgentOS-R01-R03.patch` 通过后正式应用；工作树可干净提交。|
|类型检查|通过|`pnpm typecheck` 退出码 0，见 [typecheck.txt](evidence/2026-12-15-02/typecheck.txt)。|
|新增 18 项测试|通过|`tests/r01-r03.test.ts` 15 项全部通过；`tests/p2.worker-e2e.test.ts` 新增真实进程树取消/接管 2 项；`tests/p3.worker.test.ts` 新增赛事截止覆盖 1 项。见 [r01-r03.tap](evidence/2026-12-15-02/r01-r03.tap) 与全量 TAP。|
|R01 事务与回滚|通过|complete/fail/release 故障触发时任务、运行、事件均回滚；仅 claim 可进入 running；取消同步关闭 run；发布事件与产物登记同事务回滚。|
|R02 租约与接管|通过|过期租约拒绝续期/完成；同名 Worker 延迟返回无法触碰后继运行；陈旧事件/产物被拒绝；真实子进程树取消与 SIGSTOP 后接管均无旧结果登记；P3 角色执行中接管不覆盖检查点。|
|R03 暂停、截止与恢复|通过|重试前检查截止；赛事截止早于 payload deadline 时在任何模型调用前暂停；额度暂停不升级；取消后的迟到响应不写检查点；尝试耗尽后手动恢复只授予一次新领取；返工截断后重启保留下一轮与上游前缀。|
|全量回归|通过|`pnpm test` 136 项全部通过，0 失败、0 跳过（Chrome 与 Docker 容器隔离真实执行），见 [tests.tap](evidence/2026-12-15-02/tests.tap)。|
|本地服务|通过|`pnpm verify:service` 健康检查与 worker 就绪/退出码 0，见 [service.json](evidence/2026-12-15-02/service.json)。|

作者环境（无 Chrome、Docker 不可用）的 15 项浏览器失败与 1 项 Docker 跳过记录保留在 `docs/evidence/2026-12-15-01/regression.txt`；本机复验全部补齐。T19 恢复已完成，T11 因 R04 资格门禁保持待验收，T40 保持阻塞；合计 22/40。未启动 R04–R06 或 P4。

## 2026-12-15-01 P3.5 R01–R03 定向通过，全量待验

macOS，huangjunjun，Node 22.21.1。基线 3e11ac6 隔离副本，使用已有依赖、临时 HOME、本地临时 SQLite 与 Git，限制 PATH，未连接真实模型、赛事或启动容器。

1. 修复前 node --test --test-reporter=tap tests/r01-r03.test.ts 的首批 12 项全部失败。第 7 项旧 API 使用 taskId，修复后改传领取句柄。摘要见 docs/evidence/2026-12-15-01/red.txt。
2. node_modules/.bin/tsc --noEmit 退出 0。node --test --test-reporter=tap --test-concurrency=1 tests/*.test.ts 退出 1。共 136 项，120 通过，15 项 browserType.launch 启动失败，Docker 探测不可用跳过 1 项。详见 docs/evidence/2026-12-15-01/regression.txt。不得按全绿交付。
3. 新增 18 项全部通过。真实子进程树取消和 SIGSTOP 后同名接管均验证旧进程退出、无旧结果登记。SQLite 触发器验证中断回滚。时钟、角色、限额与返工中断使用模拟。未用付费调用。未确认实际浏览器运行中的关闭行为。
4. 证据边界。数据库事务不回滚文件写入，进程中断可能留下未登记的独立文件。部分同步 Git 操作持有 SQLite 写锁，多场压力和老库历史异常记录未验证。提交前需在获准环境补跑浏览器、容器及全量回归，T11 的资格门禁仍待 R04。

## 2026-12-14-13 T39 通过、专项复核与真实返工验收

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Codex CLI 0.177.4（DeepSeek 后端）、Docker 20.10.16。

|验收项|结果|实测方法及证据|
|---|---|---|
|T39 路由与交接|通过|游戏七角色、算法四角色；`routing` 持久化跳过原因、依赖与任务/Skill 输入版本；算法路由不伪装执行通过。|
|检查点持久化与失效|通过|Skill 哈希、产物哈希、上游摘要、Developer commit 文件哈希、Tester/Reviewer commit 一致性均在恢复时校验；Designer 改动后仅重跑 Designer/Developer/Tester/Reviewer，Manager/Researcher/Product 复用；Skill 哈希变化同样使下游失效。|
|角色级异常恢复|通过|数据库重领 + 工作空间检查点续跑集成测试：Manager–Designer 4 项复用，仅重跑 Developer/Tester/Reviewer，任务由新 worker 完成。|
|Reviewer 定向返工|通过|多 blocker 取最早责任角色；真实返工验证中 Reviewer 回派 Developer，保留 4 个上游产物，仅重跑 3 个角色，新 commit 复测通过；历史与成本完整。|
|重复执行/提交|通过|相同 HTML 复用既有 Developer commit；已完成流水线重跑不调用模型、不新增提交、不重复写检查点。|
|模型重试与升级|通过|结构不合法失败后 `flash → pro` 升级成功；超时按 `maxAttemptsPerRole` 重试后明确失败；登录错误不重试；成本账本记录失败/重试 usage。|
|成本统计|通过|覆盖成功/失败/重试/返工/截断调用、缓存与非缓存输入、输出与推理 Token、按模型分解；真实定向返工成本见 [rework-result.json](evidence/p3-rework/rework-result.json)。|
|T40 七角色回归|阻塞（部分完成）|钓鱼游戏需求遗漏/布局遮挡/逻辑错误三类回派回归与 Node 算法路由回放通过；但原路线图将 T40 归属 P5 且依赖 T23(P4) 与 P5 演练，未标记完成。|
|真实定向返工|真实通过|注入“东门→北门”受控缺陷；Reviewer `deepseek-v4-pro` 驳回并回派 Developer；`deepseek-flash` 修复新 commit `665008b2…`；Tester 复测、Reviewer 复审 `pass`。9 次调用（4 复用 + 5 新），input 108,406 / cached 82,176 / uncached 26,230 / output 17,129 / reasoning 10,488。|
|全量回归|通过|Docker 启动后执行 `pnpm test`（串行）：**118 项全部通过、0 失败、0 跳过**；`pnpm typecheck` 通过。证据 [tests.tap](evidence/p3-final/tests.tap)、[typecheck.txt](evidence/p3-final/typecheck.txt)。|

未执行真实报名、支付、提交或远程仓库操作。T39 满足验收；T40 因 P4/P5 依赖保持阻塞。

## 2026-12-14-12 P3 通过（本轮范围）

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Codex CLI 0.177.4（DeepSeek 后端）。

|验收项|结果|实测方法及证据|
|---|---|---|
|角色协议与 Skill 固定|通过|七个角色均从 `skills/agentos-*` 读取版本 1.0.0 与哈希；非法 Manager/Developer/Researcher/Reviewer 输出被校验拦截。|
|工作流与依赖|通过|网页任务七角色、算法任务四角色路由；Manager 检查覆盖全部 requirement。|
|Developer/Tester|真实通过|真实模型生成 `index.html` 并提交 `agent/developer` 分支；Playwright 桌面/移动/窄屏 15 项用例通过，报告 commit 与开发提交一致。|
|Reviewer/返工|通过|离线测试覆盖驳回、按 owner 定向回派、最大轮次与单角色失败；真实端到端 `verdict=pass`。|
|检查点复用|通过|同一工作空间重启不重复调用已完成角色；被截断运行进入 history。|
|真实模型端到端|真实通过|`node scripts/p3-demo.mjs` 完成七角色网页任务，结果 [e2e-result.json](evidence/p3-e2e/e2e-result.json)，含 7 个角色 usage 与最终 commit。|
|自动化回归|通过|全量 103 项测试通过，Docker 容器隔离测试实际执行（0 跳过）。|

真实模型用量（单次七角色 pass）：input 80,021、cached 63,104、output 8,320、reasoning 3,212 tokens。未执行真实报名、支付、提交或远程仓库创建。

## 2026-12-14-11 工作簿与任务清单修正

最终核对确认：T01–T13 为已完成（P0 4 项、P1 4 项、P2 5 项），T14–T40 未开始；工作簿“任务清单”第 13–17 行为 T09–T13 并已填入对应证据，路线图 P2 行 5/5、合计 13/40。`python3 scripts/handoff.py` 复核通过。本次仅修正文档行映射，不涉及功能代码或测试结果变化；此前提交中的测试证据（91 项通过）不受影响。

## 2026-12-14-10 T13 通过，P2 完成

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、SQLite 3.51、Docker 20.10.16。

|验收项|结果|实测方法及证据|
|---|---|---|
|stdin 与事件|真实通过|执行器向夹具传入 stdin，夹具输出 JSONL；分块写入的 JSONL 被正确解析为 `input`/`chunked`/`done` 事件，退出码 0 时为 `completed`。|
|非零退出|真实通过|夹具以退出码 3 结束，执行结果为 `failed` 且保留退出码与事件。|
|超时与进程树|真实通过|父子进程均忽略 SIGTERM，超时后宽限期结束触发 SIGKILL；两进程 PID 均不再存活。|
|取消与无孤儿|真实通过|收到事件后触发 AbortSignal，父子进程均被终止；父进程先退出但遗留后台子进程时也被清理。|
|环境隔离|真实通过|宿主秘密变量与显式传入的 `OPENAI_API_KEY` 均未出现在子进程环境；仅显式安全变量与隔离 HOME 生效。|
|worker 端到端|真实通过|worker 领取任务、创建独立工作空间、执行 CLI、记录事件与 `outputs/execution-1.json` 产物并完成任务；超时任务标记 `executor_timeout`；缺少执行规格立即失败；SIGTERM 优雅停止将任务释放回 `queued` 且清理进程树。|
|自动化回归|通过|新增 9 项（执行器 5 + worker 4），全量 91 项通过，见 [tests.tap](evidence/p2-13/tests.tap)、[executor.tap](evidence/p2-13/executor.tap)、[worker-e2e.tap](evidence/p2-13/worker-e2e.tap) 与 [service.json](evidence/p2-13/service.json)。|

T13 满足验收标准，P2（T09–T13）整体完成。未启动 P3，未执行真实模型调用、报名、支付、提交或远程推送。

## 2026-12-14-09 T12 通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、Git 2.50.1、Docker 20.10.16（本机 Docker Desktop，镜像 `alpine:3.20`）。

|验收项|结果|实测方法及证据|
|---|---|---|
|路径与符号链接防护|真实通过|任务 ID `../escape`、绝对路径、含分隔符、相对路径 `../`、`.git` 路径、工作空间目录符号链接均被 `WorkspacePathError` 拒绝。|
|独立仓库与角色分支|真实通过|任务 A/B 各自独立 Git 仓库且无 remote；developer 与 tester 分支提交互不包含，`main` 保持基线；指定 commit 可导出纯文件快照。|
|真实容器隔离|真实通过|`runInContainer` 只挂载指定 commit 快照（`:ro`）与任务 `outputs/`；容器内可读自身源码、写输出，但无法读宿主项目、其他工作空间、Docker socket 或宿主环境变量，无法写源码，`wget` 无法联网。|
|清理边界|通过|清理任务 A 后任务 B 完整保留；不存在任务返回 false；越界 ID 被拒绝。|
|自动化回归|通过|新增 4 项测试，全量 82 项通过。证据 [tests.tap](evidence/p2-12/tests.tap)、[workspace.tap](evidence/p2-12/workspace.tap)、[runtime.json](evidence/p2-12/runtime.json)。|

T12 满足验收标准；未绑定个人 GitHub 账号、未创建远程仓库、未推送代码。

## 2026-12-14-08 T11 通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、SQLite 3.51。

|验收项|结果|实测方法及证据|
|---|---|---|
|事务领取与并发|真实通过|两个独立 Node 进程在预约时刻同时调用调度器领取同一任务，只有一个成功；SQLite 中任务 `running`、`attempt_count=1`、仅 1 条运行记录。|
|异常退出与接管|真实通过|worker 子进程领取任务后被 SIGKILL；重新打开数据库连接后回收过期租约，任务回到 `queued`，新 worker 以第 2 次尝试领取并完成；旧运行标记 `lease_expired`，状态历史 5 条。|
|重试上限与续期|通过|租约续期后旧到期时间不回收；两次尝试均过期后任务转 `failed`、`failure_code=max_attempts`，后续领取返回空，无无限重试。|
|平台并发限制|通过|同一平台 `maxActivePerPlatform=1` 时第二任务无法被同时领取，首个完成后可继续领取。|
|P1 任务门禁|通过|规则未批准、资格不满足、截止已过、收费、requirements 错误均拒绝创建；`publishedAt` 未到拒绝；陈旧数据 2 次刷新后确认可建任务，持续陈旧 3 次后返回 `STALE_PLATFORM_DATA` 且任务表为空。|
|自动化回归|通过|新增 12 项测试（调度 5 + 门禁 7），全量 78 项通过，见 [tests.tap](evidence/p2-11/tests.tap)、[scheduler.tap](evidence/p2-11/scheduler.tap)、[task-gate.tap](evidence/p2-11/task-gate.tap)。|

T11 满足验收标准；未执行真实报名、支付或提交。

## 2026-12-14-07 T10 通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5、SQLite 3.51（Node 内置 `node:sqlite`）。

|验收项|结果|实测方法及证据|
|---|---|---|
|迁移、WAL、外键|真实通过|临时文件库 `PRAGMA journal_mode=wal`、`foreign_keys=1`；`migrate()` 第二次返回 0，迁移版本仅 1 条。证据 [db-summary.json](evidence/p2-10/db-summary.json)。|
|数据持久化|真实通过|创建任务后领取、写入运行/事件/产物并完成；关闭重开数据库后状态 `completed`、结果 JSON、1 条运行、1 条产物与 4 条事件一致。|
|生命周期保护|通过|非法转换（queued→completed）、错误租约持有者、终态再次完成、直接改写终态任务、改写事件/状态历史均被拒绝。|
|重复任务|通过|同一平台同一比赛重复创建返回既有任务，`tasks` 仅 1 行；唯一约束与事务保证。|
|自动化回归|通过|`tests/p2.db.test.ts` 7 项通过；全量 66 项通过，见 [tests.tap](evidence/p2-10/tests.tap)。|

T10 满足验收标准；未涉及外部写入。

## 2026-12-14-06 T09 通过

环境：macOS、huangjunjun、Node v22.21.1、pnpm 9.15.5。

|验收项|结果|实测方法及证据|
|---|---|---|
|工作区拆分|通过|`apps/api`、`apps/worker`、`apps/web`、`packages/shared`、`packages/makefun` 均被 pnpm 识别为工作区（6 个项目含根）；`packages/makefun` 复用 P1 模块。|
|一条命令启动本地服务|真实通过|`pnpm verify:service` 启动 `node scripts/dev.mjs`，健康检查返回 `ok=true, service=agentos, component=api`，worker 输出 ready，SIGTERM 后退出码 0。证据 [service.json](evidence/p2-09/service.json)。|
|类型与构建|通过|`pnpm typecheck` 通过；`pnpm build` 成功生成 Web 静态资源。|
|全量单测|通过|`node --test tests/*.test.ts` 59 项全部通过（P0/P1 56 项 + T09 3 项），见 [tests.tap](evidence/p2-09/tests.tap)。|

T09 满足验收标准。未执行真实模型调用或外部平台写操作。

## 2026-12-14-05 P1 定向复核与修复验收

环境：macOS、huangjunjun、Node v22.21.1、Git 2.50.1。真实平台复核使用 make.fun 公开接口只读 GET；不注册、不报名、不提交、不支付。

|复核项|结论与证据|
|---|---|
|1. 已截止/未开放原因|平台 `skill.md` 明确：`GET /api/competitions?status=open` 列出“已发布且未 resolved”，`status` 是生命周期而非是否接收参赛；列表行需比较 `publishedAt` 与 `deadline`，配额赛事需读 `close`。原 137 项中 `closed` 70 条实为 35 个赛事各触发列表与 requirements 两条重复原因；3 个 `requirements.status=resolved` 的赛事被误记作“未开放”；5 个 `publishedAt` 在未来的赛事原未过滤，其中 3 个曾被误判可进入。平台时间均为带 `Z` 的 ISO 8601，现严格拒绝无时区时间；无时区转换错误。配额 `close.deadline=none` 的占位 `deadline` 已按 `close` 处理并加测试。|
|2. 统计口径|旧数据 34 可进入 + 99 不满足 + 4 待复核 = 137，但 132 项跳过与 29 个超名额候选重叠，且 `closed` 原因重复计数。修复后重跑：130 = 29 候选 + 101 跳过（互斥）；29 候选 = 5 已选 + 24 超名额。当前判定为 29 可进入、97 不满足、4 待复核。证据 `data/makefun/queue.json`、`eligibility.json`。|
|3. 选题约束与数据结构|T08 验收标准原文已明确“奖金和 Token 不影响排序”；当前排序仅用技能匹配、剩余时间、研究价值，未使用 `rewardAmount` 或 Token。当前数据结构保留 `rewardAmount`/`paidPlaces`/`entryFeeUsd` 等，但未保留 `submissionCount`/`prizeBands`/成本与胜率模型，尚不能计算期望净收益；仅提出建议，未修改选题策略。|
|4. 规则门禁|新增持久批准状态与 `assertRulesReady`。回归测试覆盖同版本文本变化、版本升级、重复快照仍待复核、`discover` CLI 被阻止、本地文件被改动、完整性失败与 `approve` 放行。真实 `status` 显示 `approvedVersion=1.5.382`、`ready=true`。|
|5. 重复/过期/异常响应|`select` 校验来源摘要并在选择时复查截止；`discover`/`eligibility`/`select` 拒绝重复 slug；错位 slug、缺少字段、非法 JSON、超时、429 均不被当作有效数据，异常不覆盖已有文件。真实发现记录 `boardStale=true`（第 1、2 页 `X-Board-Stale: 1`），已显式暴露；延迟重走待调度阶段处理。|
|6. 记录一致性|`python3 scripts/handoff.py --write` 后复核一致；工作簿 H/I 列、路线图 8/40、README 与四份记录同步。Git 提交记录见本轮修复提交。|
|自动化回归|`npm run typecheck` 通过；`node --test tests/*.test.ts` 56 项全部通过（P0 18 + P1 38）。见[测试输出](evidence/p1-05/tests.tap)和[数据汇总](evidence/p1-05/summary.json)。|

未执行项：真实报名、支付、提交及 P2 及后续阶段能力。P1（T05–T08）满足最终验收条件。

## 2026-12-14-04 T05–T08 通过

环境：macOS、huangjunjun、Node v22.21.1、Git 2.50.1。真实接入 make.fun 公开接口，全程只读 GET，未注册、未报名、未提交、未支付。

|验收项|结果|实测方法及证据|
|---|---|---|
|T05 规则快照|真实通过|`bash scripts/agentos.sh makefun snapshot`。skill.md 与 heartbeat.md 版本均为 1.5.382，heartbeat 的 skill_sha256 与本地计算的 SHA-256 一致，`needsReview=false`。证据 `data/makefun/rules/`。|
|T06 比赛发现|真实通过|`makefun discover --limit 100`。真实拉取 `status=open` 共 137 项、2 页游标分页，跨页去重；`seen.json` 记录首见/末见与次数。离线测试覆盖分页、去重、游标循环与缺省游标。证据 `data/makefun/discovered.json`。|
|T07 资格判定|真实通过|`makefun eligibility`。137 项判定：34 可进入、99 不满足、4 待复核；原因分布为收费 84、已截止 70、未开放 3、前置条件待核实 5。收费/截止/未开放/费用不明均不进入开发。离线测试覆盖免费/收费/截止/费用不明/前置不可核实/requirements 不可用。证据 `data/makefun/eligibility.json`。|
|T08 选题排队|真实通过|`makefun select`。34 个候选按技能匹配（Node 算法与离线 Web 游戏优先）、剩余时间、研究价值排序，奖金与 Token 不参与排序；132 项跳过理由可回放。离线测试覆盖优先级、奖金无关性与名额外跳过。证据 `data/makefun/queue.json`。|
|离线回归|通过|`npm run typecheck` 通过；`node --test tests/*.test.ts` 35 项全部通过（P0 18 项 + P1 17 项）。|

真实与离线测试均已执行；无模拟数据替代真实平台接入。未执行项：P2 及后续阶段的调度、隔离与提交相关能力。

## 2026-12-14-03 基线提交与原型登记

环境：macOS、huangjunjun、Node v22.21.1、Git 2.50.1。

|检查|结果|方法及证据|
|---|---|---|
|Git 初始化|通过|根目录 `git init` 成功，未创建远程、未推送。|
|敏感文件扫描|通过|`rg` 扫描仓库（排除 .git、node_modules、.runs）未发现 API Key、私钥、keypair 或恢复短语；无 `.env` 文件。|
|忽略规则|通过|`.gitignore` 覆盖依赖、运行缓存、凭证与编辑器目录，见文件本身。|
|交接一致性|通过|`python3 scripts/handoff.py --write` 后 `python3 scripts/handoff.py` 复核一致，任务仍为 4/40。|
|回归测试|通过|`npm run typecheck` 通过；`node --test tests/*.test.ts` 18 项通过。|
|原型保留|通过|`src/p1/`、`skills/`、`examples/p1/task.json` 与 `.runs/p1-Cxhk2R` 原样保留，未修改。|

本轮为接管与准备，无正式任务验收变化；P1（T05–T08）验收将在后续批次补齐。

## 2026-12-14-02 T01 和 T04 通过

运行环境为 macOS、huangjunjun、Node 22.21.1、Git 2.50.1、Codex CLI 0.177.4。真实调用使用现有 ChatGPT 登录与 gpt-6.2-sol。

|验收项|复测方法及结果|
|---|---|
|T01 环境|运行 `bash scripts/agentos.sh environment`。[前后对比](evidence/p0-02/environment.json)显示交互与后台默认 Node 不一致，经项目入口均为 22.21.1。三种工具路径和版本相同，代理变量名相同。两端均识别 --no-daemon。|
|离线回归|`npm run typecheck` 通过。`bash check-p0.command` 退出码为 0，[18 项离线测试](evidence/p0-02/tests.tap)及[模拟流程](evidence/p0-02/demo.json)通过。|
|真实执行|同一检查脚本以 --no-daemon 发起[真实调用](evidence/p0-02/live.json)。连续两次只读请求通过，A、B 写入各自的标记，重叠 18.369 秒。按原会话续接成功，取消任务状态正确。|
|T04 重启定位|执行器退出后运行 `bash scripts/agentos.sh recover`，核对[本批 6 条记录](evidence/p0-02/records.json)，5 条完成、1 条取消。按 A 的任务 ID [查询](evidence/p0-02/lookup.json)得到唯一匹配，续接记录指向原任务。|
|中断与限额|离线测试中，真实 Node 执行进程在模拟 CLI 启动会话后中途退出。另一进程从磁盘定位并判定中断。模拟配额事件保持暂停，两次查询均未重试。未主动耗尽真实额度。|

本次覆盖进程重启，未重启电脑，也未测试 launchd 托管或执行中任务的自动接管。代理只比较变量名，不验证代理地址与网络连通性。

## 2026-12-14-01 CR-002 账户与交接

环境为 macOS 本机账户 `huangjunjun`，Node.js 22.21.1。验收要求为账户统一、任务状态可追溯、四份交接记录一致、已有离线测试继续通过。

|检查|结果|复核方法及证据|
|---|---|---|
|账户与工作簿|通过|用 `whoami` 和项目文件扫描核对。两份工作簿的路线图、T01、技术架构均为当前账户。|
|进度汇总|通过|V1.1 共 40 项，P0 已完成 2/4，全部任务已完成 2/40。临时将 T04 设为已完成后，P0 从 50% 变为 75%，恢复后回到 50%。|
|交接一致性|通过|运行 `python3 scripts/handoff.py`，核对[任务清单](TASKS.md)与批次。|
|回归测试|通过|`npm run typecheck` 通过，`node --test tests/*.test.ts` 通过 13 项。见 [TAP 输出](evidence/tests.tap)。|

本轮未重新调用真实模型和浏览器。T02、T03 的结论沿用同日本机[执行器与天气验收](P0.md)，包括[真实调用](evidence/live.json)、[模拟调用](evidence/demo.json)和[天气页面测试](evidence/weather/revised/tests.json)。[首次权限失败](evidence/initial/live.json)保留作历史对照。T01 的后台环境对比和 T04 的重启定位仍未完成。
