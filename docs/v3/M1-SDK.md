# G17 主 Agent SDK 离线对照

2026-12-26-02　基线 6724bed　[程序](../../experiments/m1/compare.mjs) / [原始结果](../evidence/2026-12-26-02/sdk.txt)

## 选择

优先把 @openai/agents 0.25.0 放在 G17 的 PlannerAdapter 后面，保留 Pi Agent Core 1.12.0 作为对照。现有 Codex CLI 和任务系统继续负责执行。规划器只返回计划，不持有工具授权。这个结论适用于当前 Node 22.21.1、Zod 4.6.7 的 M1 结构化规划需求。它修订了[最初静态选型](GITHUB.md)中的试验优先级。

两套 SDK 都实际运行了本地工具循环，各通过 12 项。OpenAI 的 outputType 可直接接现有严格 Zod 契约，maxTurns 可限制循环。Pi 这次由适配器解析最终文本并校验，beforeToolCall 可直接返回拒绝和终止。若后续需要适配多个非 OpenAI 后端，应在 G32 重测两套方案。运行时仍需独立控制预算、作用域及外发。

在两个空目录分别使用同版本 Zod 加对应直接依赖，执行 npm install --offline --package-lock-only --ignore-scripts，统计锁文件 packages 条目减根目录。OpenAI 27，Pi 87。该值受平台、安装器、缓存与可选依赖影响，不能直接换算成运行速度、安装体积或安全程度。

## 方法和观察

使用实际 npm 包、相同工具和确定性模型桩。macOS sandbox-exec 拒绝网络，清空用户环境并关闭 SDK tracing。模型不做真实语义理解，direct 和 clarify 是预设输出。calls 计脚本决策次数，cancel 在决策前中断。peak 计并发工具数。effects 仅为本地 Set 写入标记。无外部请求、付费推理或真实文件改动。

|场景|结果与解释|
|---|---|
|validPlan、invalidPlan|两者分别接收正确计划、拒绝未知执行器。OpenAI 直接输出对象，Pi 外层解析|
|direct、clarify|两者都只走一次决策，工具调用 0 次|
|single、parallel|均能读单个虚拟文档，双工具峰值均为 2。未验证多 Agent 调度|
|duplicate、replay|两库都会调两次重复工具，共享代理只登记一次结果。新实例回放沿用进程内集合，新增结果为 0。持久幂等仍由 G28 实现|
|denied|最终两者都只决策一次，拒绝一次，工具执行 0 次|
|quota、interrupted、cancel|均能传递模拟错误并响应取消。未测真实 429、网络半包和跨进程恢复|

初次 OpenAI 仅在工具函数内部拒绝，进入一次回调且有第二轮决策。改用 inputGuardrails 后，首次捕获因 ToolCallError 包装失败，修正为同时识别 error.error 中的 ToolInputGuardrailTripwireTriggered。异常对象可能携带运行状态，禁止原样写日志。Pi 在工具前钩子拒绝并终止。两者均需保留实际代理处二次检查。

## 复现

```sh
cd experiments/m1
npm ci --ignore-scripts --no-audit --no-fund
env -i PATH="$PATH" HOME=/var/empty /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' node compare.mjs
```

安装需要包源或缓存。实验目录不加入 pnpm 工作区。不得从演示用内存去重推断外部操作绝对不会重复。真实模型可用性、不同供应商、首响应时间、Token 开销、持久化恢复和跨项目上下文仍未比较。此次只做适配层选型，G17 保持进行中。