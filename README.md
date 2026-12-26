# AgentOS V3.0

个人 Agent 系统开发计划。主 Agent 接收目标，按需组织团队。自动参赛作为普通任务模板。当前代码仍是本机执行底座，尚未发布 V3.0。

[需求](docs/v3/REQUIREMENTS.md) / [技术架构](docs/v3/ARCHITECTURE.md) / [开发计划](AgentOS_V3.0.xlsx) / [重估](docs/v3/BASELINE.md) / [GitHub 选型](docs/v3/GITHUB.md) / [V2.0 快照](docs/TASKS-V2.0.md)

[M1 框架实测](docs/v3/M1-SDK.md) / [下一轮开发交接](docs/v3/DEEPSEEK-M1.md)

G15 提供数据库层 createProject、createSession、appendMessage、listMessages 和 readProjectText。只有受信本机调用者可选定目录和消息角色。附件限授权目录顶层的单链接 UTF-8 .md / .txt 文件，最多 256000 字节。项目和会话 ID 不代替身份认证，尚未开放 HTTP 接口。请仅选择专用资料目录，避免包含其他项目或敏感资料。验证使用 node --test tests/m1.sessions.test.ts。

## 运行第一个本地任务

使用 .nvmrc 指定的 Node.js 22.21.1 和 pnpm 9.15.5。在仓库根目录运行以下命令。

    pnpm install --frozen-lockfile
    pnpm demo:task

示例关闭参赛模块，在独立临时数据库中创建文档标题统计任务。真实 Worker 执行本地程序，检查结果为 3 并核对产物摘要，打印事件后清理临时目录。无需模型、赛事凭据或外部请求。

程序入口为 `@agentos/engine` 的 `createTask(db, { title, scope?, taskKey?, payload })`。新建任务必须使用[版本 1 执行协议](docs/v2/EXECUTION.md)。现有执行器为 markdown.headings、node.version 和 web.pipeline。升级前检查旧队列，未获授权的原始命令会失败。普通任务默认使用 local 来源。Worker 仅领取已注册来源。设置 `AGENTOS_MAKEFUN_ENABLED=0` 后启动的 Worker 将跳过参赛队列，默认保留历史本机兼容。参赛建单请从 `@agentos/makefun` 导入 `createTaskForCompetition`。并发上限由 `AGENTOS_MAX_ACTIVE_PER_SCOPE` 指定，兼容旧变量 `AGENTOS_MAX_ACTIVE_PER_PLATFORM`。

工具授权按来源、范围和角色收窄。可通过 `AGENTOS_TOOL_POLICY` 配置 Worker。旧命令的脚本读取、子进程和输出规则已有变化，升级前请查阅 [V16 工具权限与运行边界](docs/v2/PERMISSIONS.md)。

**升级提示**  启动持久服务将自动迁移 SQLite 到版本 4（新增项目、会话与消息表）。先停止旧进程并备份数据库及工作区，按[迁移说明](docs/v3/ARCHITECTURE.md)验证副本。不要用旧版 Worker 打开新库。演示和服务自检不使用默认业务库。

开发、运行、测试和验收统一使用本机账户 `huangjunjun`。接手项目先读 [AGENTS.md](AGENTS.md)，每次开发结束必须同步[进度](docs/PROGRESS.md)、[任务状态](docs/TASKS.md)、[变更记录](docs/CHANGELOG.md)和[验收结果](docs/ACCEPTANCE.md)。更新后运行 `python3 scripts/handoff.py --write` 并用 `python3 scripts/handoff.py` 复核。

以下 P0–P3 和 T 编号为 V1.1 历史实现说明。旧版工作簿及[历史清单](docs/TASKS-V1.1.md)仅供追溯。详见 [P0 实测](docs/P0.md)。交接时保留 docs、src、tests 和 examples，排除 .runs、node_modules 及本地凭据。

## 选择运行环境与定位任务

P0 已通过[本机验收](docs/ACCEPTANCE.md)。直接使用系统默认 Node 可能选中旧版本。以下入口优先使用 .nvmrc 指定的本机 NVM 版本，只调整本次进程的 PATH。

    bash scripts/agentos.sh environment
    bash scripts/agentos.sh doctor
    bash scripts/agentos.sh recover
    bash scripts/agentos.sh recover 17e9b704-4912-4e77-bf7f-ed30a28d4235

`environment` 在 macOS 上比较带伪终端的交互式登录 zsh 和脱离终端的后台登录 zsh。报告只列出工具路径、版本、PATH 顺序差异和代理变量名，不列出代理值。两端需选中相同工具和 .nvmrc 版本，并支持 --no-daemon。

`recover` 只读扫描本机 `.runs/p0-*/<任务 ID>/state.json`。可从不带参数的输出中选择本机任务 ID，示例 ID 仅适用于保留该批数据的机器。查询不创建任务、不调用模型、不重试。指定 ID 未唯一命中或有不可读记录时返回非零退出码。

- `status` 是上次写入磁盘的状态，`observed` 是本次查询的判断。原状态为 running 且执行器和子进程 PID 均已不存在时，显示 interrupted。缺少 PID 或进程仍可能存活时显示 unverified，不能据此直接重跑。
- `workspaceAvailable` 表示工作区目录存在，`hasSession` 表示保存了会话标识。查询不输出模型正文及会话标识。仅已完成任务可用执行器 API 显式续接，暂停或中断不会自动接管。

## 在本机复测

使用 Node.js 22.18+（优先 22.21.1）、Git 和已通过 ChatGPT 登录的 Codex CLI。不要复制其他用户的凭据。请在可写的项目文件夹和正常登录的独立终端运行。检查脚本使用当前用户的 ChatGPT 额度，不需要安装依赖。
 
    bash check-p0.command

顺序为环境检查、18 项离线测试、模拟流程、真实模型。遇到非零退出即停。若系统无目标模型，先核对 /model 列表，再以 AGENTOS_MODEL 环境变量指定可用模型。默认 gpt-6.2-sol，不自动换用 API Key。脚本不安装依赖、不修改全局配置、不执行外部提交。
 
可单独运行（使用 Node 22.18+）：

    node src/p0.ts doctor
    node --test tests/*.test.ts
    node src/p0.ts demo
    node src/p0.ts live

真实模式依次检查两次只读应答、两个并行独立 Git 工作区写入标记、按会话 ID 续接和启动后取消。只有 live PASS 才说明本次真实执行验证成功。模拟配额暂停，不主动耗尽订阅。中间证据在每次命令打印的 Evidence 路径下，含 doctor.json、按 ID 分目录的 state.json 和 events.jsonl、汇总 summary.json。事件仅保留类型与时间，不能替代平台要求的原始会话。

## 天气仪表盘实验

直接打开[修订版](examples/weather/index.html)即可使用。安装开发依赖后，运行 `pnpm test:weather` 可离线复测该页面，包含 320 像素窄屏。详见[评审与测试记录](docs/P0.md)。

使用 Node 22.18+、本机 Chrome 和项目锁定的 playwright-core。可用 CHROME_PATH 指定 Chrome 可执行文件。完整实验会调用两次 Developer 和一次 Reviewer，使用当前 ChatGPT 额度。只运行可信任务。

    pnpm install
    pnpm typecheck
    pnpm test:browser
    pnpm experiment

也可分步运行。将下方 p0-xxxxxx 替换为第一条命令打印的 Evidence 目录名。

    node src/p0.ts weather-build
    node src/p0.ts weather-check p0-xxxxxx
    node src/p0.ts weather-review p0-xxxxxx

- weather-build 并行生成 A 和 B，保存两份 index.html、任务 ID 与文件 SHA-256。
- weather-check 复用已生成的文件，在离线浏览器中测试桌面点击和手机触摸。不会请求模型。test:browser 用独立样例验证测试程序能检出未更新的趋势。
- weather-review 校验原文件、重跑浏览器检查，全部通过后才向只读 Reviewer 提供四张截图、源码与测试结果。评审结论需要单独查看，命令成功表示流程执行完成。
- 每次执行创建独立的 .runs/p0-* 目录。查看 tests.json、各城市截图、review.md 及 summary.json。测试失败时保留已有证据，修改后的页面需作为新版本单独记录。

## 可选应用 make.fun（原 P1）

P1 已通过真实平台验收，用 make.fun 的公开接口只读发现免费编程比赛并完成选题排队。全程只读 GET，不需要 API Key，也不会注册、报名、提交或支付。

    bash scripts/agentos.sh makefun snapshot
    bash scripts/agentos.sh makefun approve
    bash scripts/agentos.sh makefun discover --limit 100
    bash scripts/agentos.sh makefun eligibility
    bash scripts/agentos.sh makefun select --queue 5
    bash scripts/agentos.sh makefun run --limit 100

`run` 依次执行 snapshot → 规则门禁检查 → discover → eligibility → select；规则版本或内容变化会持续标记 `needsReview` 并阻止后续命令，人工复核后须执行 `approve` 才能继续。`status` 只读查看当前数据摘要与陈旧标记。结果与证据写在 `data/makefun/`：规则快照（`rules/`）、发现结果（`discovered.json`、`seen.json`）、资格判定（`eligibility.json`）、选题队列（`queue.json`）与候选的原始 requirements。

资格判定按平台定义处理 `status=open`：列表会包含已发布但 `publishedAt` 尚未到达、以及已过 `deadline` 但尚未 `resolved` 的赛事，因此同时检查开放时间、截止时间/配额 `close`、收费、requirements 完整性与前置条件（软件、账号、MCP）。`queue.json` 中 `candidates` 与 `skipped` 互斥，`selected` 与 `beyondQueueLimit` 单独列示。未持有 API Key 只影响个人视角的 `open_competitions`/`opening_competitions`，公开列表仍可读到未来开放的赛事；发现结果会记录 `X-Board-Stale`（`boardStale`），延迟重走由后续调度阶段处理。离线回归见 `tests/makefun.*.test.ts`。

## P2 任务引擎与隔离

原 P2 中 T11 的参赛资格复验转入 A03。pnpm 工作区包含 `apps/api`、`apps/worker`、`apps/web` 与 `packages/shared`、`packages/db`、`packages/makefun`、`packages/engine`、`packages/workspaces`、`packages/codex`。任务状态与合法转换、SQLite 持久化、事务领取/租约接管、P1 任务门禁、独立 Git 工作空间、Docker 容器隔离与 CLI 执行器均已落地，详见 [P2 说明](docs/P2.md)。

    pnpm install
    pnpm dev                 # 启动本地 API 与 worker
    pnpm verify:service      # 健康检查、worker 就绪与优雅停止
    pnpm typecheck
    pnpm test
    pnpm build

默认数据库为 `data/agentos.db`（WAL，可通过 `AGENTOS_DB_PATH` 覆盖），任务工作空间位于 `workspaces/<taskId>/`（可通过 `AGENTOS_WORKSPACES_DIR` 覆盖），API 默认监听 `127.0.0.1:8787`（`AGENTOS_API_PORT`）。T12 容器隔离测试需要本机 Docker 守护进程，默认镜像 `alpine:3.20`（可通过 `AGENTOS_SANDBOX_IMAGE` 指定）；无 Docker 时该测试会明确跳过。P2 仅本地运行，不绑定 GitHub 账号、不创建远程仓库、不推送代码，也不会报名、支付或提交真实赛事。

## P3 多 Agent 开发

P3 已完成角色协议、七角色流水线、定向返工、检查点失效、模型重试升级与全生命周期成本账本；T39 角色路由已完成，T40 因原路线图归属 P5 且依赖 P4/P5 保持阻塞。使用说明与已知边界见 [P3 说明](docs/P3.md)。本地真实端到端入口为 `AGENTOS_MODEL=deepseek-flash node scripts/p3-demo.mjs`；真实定向返工验证见 `docs/evidence/p3-rework/rework-result.json`。全量回归使用 `pnpm test`（串行执行，含真实 Chrome 与 Docker 容器测试）。

## 七角色开发流水线实验原型

仓库内另有一份**实验性原型** `src/p1/` 与七个角色 Skill，用于提前验证 P3「多 Agent 开发」里离线单文件网页任务的七角色流水线。它不计入 P1 及任何正式任务完成度，Reviewer 的阻塞问题留待 P3 正式阶段处理，说明见 [P1-PROTOTYPE](docs/P1-PROTOTYPE.md)。

src/runner.ts 负责进程执行，src/p0.ts 编排流程，src/weather.ts 管理开发要求和文件校验，src/weather-check.ts 负责浏览器交互验证。基础检查脚本仍只使用 Node 内置模块。
