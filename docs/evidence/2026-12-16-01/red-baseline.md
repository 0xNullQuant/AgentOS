# 2026-12-16-01 修复前红色基线（复现证据）

基线：`a53e6e4`（P3.5 F01–F04 第一次补修）。ChatGPT 第二次架构复审确认原有四项复现场景已修复，但扩展测试发现以下问题仍然存在，其中 F02 引入新的严重回归。

## 根因与复现结论

### F01 错误传播

`src/runner.ts` 第 141 行用 `failure || reason(stderr)` 短路选择，stdout 普通错误 `request failed`（分类为 `cli`）会先占位，导致 stderr 中的 `usage_limit_reached`（应为 `limit`，暂停且不重试）被忽略。

红色测试 `tests/f01-f04-round2.test.ts` 的 `F01 runner stderr 中的额度错误不被 stdout 普通错误覆盖`：

```text
actual: 'failed'
expected: 'paused'
```

证据：`red/red-f01-runner.txt`。

### F02 检查点轮次与租约保护

`packages/roles/src/pipeline.ts` 第 172 行与第 423 行 `setCurrentRound` 未经过租约保护；检查点截断与轮次更新分两次持久化；旧 manifest 缺少 `round` 时直接初始化为 1。

红色测试（独立复现 C，Worker A 在 `pipeline.reconcile_invalidated` 回调中租约过期，Worker B 合法写入 `attempts=6`，A 恢复执行后被拒绝）：

```text
actual: 5
expected: 6
```

证明 A 在租约失败前用内存中的旧 manifest 把 B 的检查点从 6 覆盖回 5。

证据：`red/red-f02.txt`。

### F03 Worker 心跳实例隔离

`packages/db/src/repo.ts` 的 `upsertWorkerHeartbeat` 仅比较 `started_at >= 原 started_at`，同毫秒启动的实例无法区分；旧实例延迟写入 `stopped` 会覆盖新实例。

红色测试 `red F03`：

```text
actual: 'a'
expected: 'b'
```

证据：`red/red-f03-f04.txt`。

### F04 运行级事件保护

`role.started`、`role.event`、`role.retry`、`role.completed`、`pipeline.rework`、`pipeline.reconcile_invalidated` 可省略 `runId` 写入数据库，绕过运行身份校验。

红色测试 `red F04`：

```text
error: 'Missing expected exception.'
```

即 `appendEvent` 未抛 `requires runId`。

证据：`red/red-f03-f04.txt`。

## 红色基线执行方式

分别将对应源码文件暂存回退到 `a53e6e4`（`git stash push -- <file>`），运行新增回归测试后恢复（`git stash pop`），再对同一批测试在全量回归中验证绿色通过。回退期间未改动任何测试断言。
