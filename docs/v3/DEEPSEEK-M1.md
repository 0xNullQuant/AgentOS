# 给 DeepSeek 的下一轮开发指令

你是 AgentOS V3.0 的开发工程师。在 /Users/Project/AgentOS 使用当前本机账户工作，执行 M1 第二批 G16 和 G18 的最小消息入口。先检查 git status、git log -3，确认存在 packages/db/src/sessions.ts、schema 4、tests/m1.sessions.test.ts 和 docs/v3/M1-SDK.md。若只看到老版本，停止并报告缺少本地 M1 基线，不从头重写，不覆盖未提交文件。

先读 AGENTS.md、README.md、docs 下的 PROGRESS、TASKS、CHANGELOG、ACCEPTANCE，以及 docs/v3 的 REQUIREMENTS、ARCHITECTURE 和 M1-SDK。按 AgentOS_V3.0.xlsx 维护状态。使用 Node 22.21.1 和 pnpm 9.15.5。所有测试使用临时库与临时目录，禁止接触真实业务库、密钥和外部账户。不要推送、发布、参赛或调用付费模型。

## 第一优先级 G16

1. 先写失败测试，再实现 GoalSpec v1 严格 Zod 联合类型。一次性、定时、事件三种模式分别校验目标、交付物、项目、允许的附件引用、停止条件和预算。定时模式校验有效时区与规则，事件模式只接受注册来源。歧义或缺范围返回明确的 clarification，不创建可执行任务。拒绝未知字段、任意命令、外部 URL 和模型自行扩权。
2. 在 packages/db 新增加法迁移，定义 goals、goal_versions 和来源消息外键。复用项目、会话、客户端消息号及 scopeVersion。用户正文及目标在同一事务写入。当前 appendMessage 自带 BEGIN IMMEDIATE，先拆出事务内方法或调整边界，禁止嵌套事务。相同消息与相同输入返回同一目标，内容不同返回冲突，不同项目互不可见。保存草稿不自动授权或派单。
3. 设计 PlannerAdapter 接口和确定性假实现，输入为授权范围和脱敏消息，输出计划或澄清。G17 优先试 OpenAI Agents SDK，实际接入留到本批通过之后。禁止把 experiments/m1 依赖直接引入生产。保留 Codex CLI 与现有执行契约。
4. 补齐旧库升级、注入失败回滚、重开数据库、双连接重复消息、跨项目附件、目标版本不可覆盖、缺失权限、恶意字段和合成密钥测试。如更新 schema，核对迁移计数和 README，保留原始断言强度。

## 第二优先级 G18

G16 通过后，在 Fastify 增加 POST /v3/sessions/:id/messages 和按游标读取会话。只监听回环，本机会话鉴权、Origin 校验、输入大小与项目归属校验必须先于写入。身份和角色由服务端确定，禁止客户端指定 assistant 身份或目录根。错误返回 403、409、422，不泄露路径、正文和密钥。保留 /health。使用 Fastify inject 验证合法、重复、冲突、越权、跨域、重连和无残留写入。没有完成幂等建单及事件游标回放时 G18 保持进行中。

## 交付与验收

运行新增专项、pnpm typecheck、pnpm verify:service、pnpm demo:task、pnpm test、git diff --check。现有回归若失败先复现，禁止删测、跳过或放松约束。依 AGENTS.md 使用新的北京时间批次，将脱敏证据放到 docs/evidence，更新工作簿 H、I、L 列及四份记录，执行 python3 scripts/handoff.py --write 和 python3 scripts/handoff.py。输出改动清单、实际命令、通过及失败数、未验收项和下一步。暂不扩展到长期调度、真实外部动作、完整前端或参赛业务。