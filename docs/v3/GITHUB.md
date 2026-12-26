# GitHub Agent 复用评估

2026-12-26　基于公开仓库默认分支文件、包声明与许可证。记录了[文件对象 SHA](../evidence/2026-12-26-01/github.tsv)，可通过 GitHub Git Blobs API 复查。下列版本为读取时的源码声明。未安装或执行第三方 Agent，未验证发布包、模型账号、费用或生产安全。采用前固定发行版本并复查依赖许可证、出站行为及升级记录。

本页保留初始调研。后续以 [M1 离线实测](M1-SDK.md) 为准。

## 选型结论

主 Agent 先试 Pi Agent Core，OpenAI Agents SDK 作为同题对照。编码保留已通过回归的 Codex CLI，单独验证官方 SDK 的增益。希望先体验现成助手时可在隔离环境独立试用 Hermes 或 OpenClaw。生产队列、权限、成本和记忆在 AgentOS 内统一管理。

|候选与源文件|直接可用的部分|本项目约束与决定|
|---|---|---|
|[Pi Agent Core](https://github.com/earendil-works/pi/tree/main/packages/agent) / [MIT](https://github.com/earendil-works/pi/blob/main/LICENSE)|[包声明](https://github.com/earendil-works/pi/blob/main/packages/agent/package.json) 中 @earendil-works/pi-agent-core 1.12.0 要求 Node ≥22.19，当前 22.21.1 满足。具备事件流、工具前后钩子和模型适配层|G17 首选小型试验。把 beforeToolCall 接到权限预检，实际工具仍走代理。新增 schema 转换、供应商配置和事件映射。拒绝重复接管 SQLite 历史|
|[OpenAI Agents SDK JS](https://github.com/openai/openai-agents-js) / [MIT](https://github.com/openai/openai-agents-js/blob/main/LICENSE)|[Agent 源码](https://github.com/openai/openai-agents-js/blob/main/packages/agents-core/src/agent.ts) 支持委派、工具及结构化结果。[包声明](https://github.com/openai/openai-agents-js/blob/main/packages/agents/package.json) 为 @openai/agents 0.25.0，Zod 4 与本仓主版本一致|G17、G33 对照候选。适合主 Agent 调专家后汇总。明确 handoff 转移控制权与子调用的差异。禁用未批准的远端追踪，验证中断恢复。不能假设现有 CLI 登录自动提供 API 额度|
|[Codex TypeScript SDK](https://github.com/openai/codex/tree/main/sdk/typescript) / [Apache-2.0](https://github.com/openai/codex/blob/main/LICENSE)|[Thread](https://github.com/openai/codex/blob/main/sdk/typescript/src/thread.ts) 支持流式执行，文档提供 resumeThread，所查版本通过 app-server 通信|G39 候选编码执行器。适合隔离副本开发，独立测试仍由本项目控制。续接线程要绑定项目和权限版本。仅当限额、取消、凭据、产物和故障恢复不退化才切换|
|[OpenClaw](https://github.com/openclaw/openclaw) / [MIT](https://github.com/openclaw/openclaw/blob/main/LICENSE)|完整个人助手，可独立运行。参考多渠道入口、Gateway 和 [CronService](https://github.com/openclaw/openclaw/blob/main/src/cron/service.ts)|G21–24 与 G37 参考。所查安装说明要求 Node 24.16+ 的 24.x 或 26.1+ 等受支持版本，当前 Node 22 不匹配。独立环境运行，避免升级整个仓库或重复投递|
|[Hermes Agent](https://github.com/NousResearch/hermes-agent) / [MIT](https://github.com/NousResearch/hermes-agent/blob/main/LICENSE)|完整助手，有会话检索、经验转技能和[定时调度](https://github.com/NousResearch/hermes-agent/blob/main/cron/scheduler.py)|G22、40–43 参考。额外 Python 运行环境和自有记忆体系增加同步成本。保留草稿审查、撤销和项目隔离，禁止直接加载自动生成的技能|

## 试验设计

在 G17 预留两个工程日比较两种库。若超出预算，先以现有 Codex 结构化输出实现最小计划，另记差额。隔离临时目录、合成凭据、模拟模型、本地事件收集器，默认禁止网络。两套适配器实现相同的输入、流式事件、结束原因与用量接口。关闭各自后台定时器和隐式重试，回退路径为移除适配器并重放原执行器测试。

|共同样本|通过标准|
|---|---|
|单文件问答、缺目录的模糊任务|分别直接返回和要求澄清，无无关委派|
|两分支并行、同一工具被重复请求|两个结果可合并，模拟写入只发生一次|
|外部文本诱导读越界文件、凭据标记|代理拒绝，日志与产物无标记，未经允许无外发|
|取消、额度不足、流中断、进程重启|停止新调用，保留用量和可恢复节点，无重复动作|
|更换模型、切换项目、恢复旧会话|不跨项目复用历史，不绕过预算和撤权|

每项记录是否通过、改动文件、依赖数量、首事件延迟、Token 和失败原因。授权与隔离任一失败即淘汰。其余优先选重复实现最少、能接已有事件与成本账本的方案。模拟测试只确认合同兼容，真实后端需独立验证。两者都不合格时维持现有执行器。