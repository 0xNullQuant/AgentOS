# AgentOS 变更记录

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
