# V10 任务输入与执行策略

适用于 V2.0 本地任务。协议版本从数字 1 开始，与产品版本和 SQLite 迁移号分别演进。可运行 `pnpm demo:task` 离线验证。

## 提交任务

调用方通过 `@agentos/engine` 的 `createTask` 提交。数据库包内同名函数只负责持久化，供内部迁移和存储测试使用。参赛应用在读取赛事资格之前校验相同的任务格式。

```ts
import { createTask } from '@agentos/engine'

const { task, created } = createTask(db, {
  title: '统计文档标题',
  scope: 'project-a',
  taskKey: 'report-01',
  payload: {
    version: 1,
    type: 'markdown.headings',
    input: { text: '# 报告\n正文\n## 结论', timeoutMs: 5000 },
  },
})
```

同一来源和范围内重复提交相同键，返回原任务。省略键则可独立重复运行。普通任务默认来源为 local。例中成功结果可从 `JSON.parse(current.resultJson).output.headings` 读取，值为 2。查询时用任务 ID 重新读取最新记录。

## 版本 1 执行器清单

|type|input|成功输出|
|---|---|---|
|markdown.headings|必填 text，最多 256000 个 UTF-16 代码单元。可指定 timeoutMs。|output.headings 为非负整数。仅统计行首连续井号后接空格的行，不解析完整 Markdown 语法。|
|node.version|空对象或仅指定 timeoutMs。|output.node 为本机 Node 版本字符串，如 v22.21.1。|
|web.pipeline|必填 task。网页任务规范见下文。|保留网页流程的顶层 verdict、rounds、rolesCompleted、artifactCommit、usageTotal、cost、routing、reconciliation、reason、workspace。|

三个执行器都拒绝未声明字段。timeoutMs 为 1 到 3600000 的整数。普通命令超时默认 60000 毫秒，网页流程沿用角色执行器默认值。程序路径和参数由 Worker 生成。正文经标准输入传递。任务不得附加环境变量或指定可执行文件。

网页任务沿用 [P3](../P3.md) 的 title、goal、constraints、sources 和 requirements。kind 可省略或取 game。至少一条约束和 1 至 30 条需求，同组 ID 唯一。算法路由仍可用于规划，暂不接受执行。可选字段如下。

- models、fallbackModels 和 efforts 只能引用七个已知角色。模型名须符合标识符规则。推理强度支持 none、minimal、low、medium、high 和 xhigh，具体模型的可用值以实际执行结果为准。
- maxAttemptsPerRole 为 1 至 5，maxRounds 为 1 至 10。超出上限直接拒绝，不静默截断。
- deadline 使用包含时区的 ISO 时间。minRemainingMs 为 0 至 86400000 的整数。原有应用截止约束继续生效。

定义在 [执行器清单](../../packages/engine/src/contracts.ts)、[网页协议](../../packages/roles/src/contracts.ts)和 [Worker 分派](../../apps/worker/src/execution.ts)。增加执行器时同时补充输入输出校验、固定分派及拒绝测试。

## 两次检查与失败处理

1. 对外建单入口校验完整 payload。失败抛出 ContractError，不写入任务。调用方可按 code 展示错误。
2. Worker 领取后先解析已存储内容，再创建工作区。若任务损坏，Worker 将本次运行与任务标记失败，并记录带 runId 的 executor.rejected 事件。缺失规格沿用 executor.spec_missing。拒绝事件仅带版本和错误码，不复制原始输入。
3. 执行后校验成功结果，再登记产物和完成状态。CLI 的任务结果与产物均含 version、type 和 output。网页任务在原有报告上增加 version 和 type。网页通过需要七个角色完成、有交付提交且无失败原因。失败或暂停继续保留原流程的状态和证据。

|错误码|处理|
|---|---|
|execution_spec_missing|补齐任务内容后重新建单。|
|execution_spec_invalid|检查 JSON、版本、顶层字段或旧命令结构。|
|execution_type_unknown|改用已登记的执行器。|
|execution_input_invalid|检查对应类型的必填字段、参数范围和角色名。|
|execution_command_denied|旧命令未得到精确授权。优先改为具名执行器。|
|execution_output_invalid|输出与约定不符。检查执行器实现，不发布成功产物。|

## 升级旧队列

- 新建任务必须提供版本。旧队列中无 version 的 p3 任务经网页规范复验，保留任务原字段顺序以兼容检查点。未知 type 和带错误版本的内容均不会回退到命令执行。
- 旧命令只默认允许当前 Node 绝对路径搭配单个 -v 或 --version 参数，且不得携带标准输入。其他旧任务上线前需检查，未授权任务会进入失败终态。
- 如必须兼容已审核的旧任务，可在受信任的 Worker 启动环境设置 AGENTOS_LEGACY_CLI_ALLOWLIST。值为 JSON 数组，每项必须完整指定 source、scope、command 绝对路径、args 参数数组和可选 input。大小写、参数顺序与标准输入须完全一致。无通配匹配，配置无效即禁用所有自定义规则。修改后重启 Worker。旧配置中的 env 一律拒绝。不要在规则中存放凭据。授权前还应核对程序文件和依赖的可信性。
- 兼容规则只适用于无版本的存量命令格式。生产者无法通过新版任务自行开启兼容策略。底层数据库写权限及服务启动环境仍属于受信任边界。实际运行还受 [V16 工具权限](PERMISSIONS.md) 限制。旧脚本需显式声明 readScript，旧命令不再把标准输出及错误输出写入报告。
