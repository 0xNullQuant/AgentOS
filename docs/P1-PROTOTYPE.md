# 七角色开发流水线实验原型

## 性质与范围

这是一份**实验性原型**，对应正式计划里 P3「多 Agent 开发」范围（T14–T19、T36–T40）中「离线单文件网页任务」的早期验证，**不构成任何正式任务的完成度**，尤其不计入 P1（只读发现与选题）。登记目的仅为了在后续开发中保留代码与证据、避免重复开发，并按计划在对应正式阶段再继续。

## 位置

- 流水线代码：[src/p1](/Users/Project/AgentOS/src/p1)
- 七个角色 Skill：[skills](/Users/Project/AgentOS/skills)（agentos-manager / researcher / product / designer / developer / tester / reviewer）
- 本地样例任务：[examples/p1/task.json](/Users/Project/AgentOS/examples/p1/task.json)
- 运行入口：`bash scripts/agentos.sh p1 ...`

## 当前状态

2026-12-14 的真实演练中，Manager → Researcher → Product → Designer → Developer → Tester 六步已跑通，样例任务「山野读书会」的 15 项离线浏览器测试全部通过；Reviewer 两次评审均判 `block`，指出的问题为二次收起、320px 布局与离线运行缺少可复核证据。当前批次停留在 Tester 之后，等待 Reviewer 复跑。相关运行记录保留在 `.runs/p1-Cxhk2R`（含 `manifest.json`、各角色产物与截图），未纳入 Git 跟踪。

## 处置决定

按本轮接管后的安排：保留现有代码与测试证据，不删除、不重复开发，**暂不修复 Reviewer 的 block 问题**，留待 P3 正式阶段（T14–T19、T39–T40）统一处理。
