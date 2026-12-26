# V16 工具权限与运行边界

本轮范围是单机受信任 Worker。任务提供数据，执行器选择固定工具。权限来自 Worker 的启动环境与内置角色定义。模型回复、任务内容、Skill 文本和应用描述不得增加权限。V10 的[输入协议](EXECUTION.md)继续生效。

## 权限清单

|动作|内置使用者|限制|
|---|---|---|
|workspace.read、workspace.write|Worker|分配本次任务工作区，读取历史记录并写入产物。任一权限缺失都拒绝建工作区。|
|process.run|Worker|运行已登记的本地程序及基础设施。网页流水线也需要该权限。|
|process.fork|旧 CLI 的 Worker|同时要求旧命令精确授权规则指定 allowFork。只能再次执行同一程序，继承当前系统限制。|
|model.invoke|网页流水线的七个角色|在每次模型尝试前检查，包括重试。模型服务连接属于受信任后端，禁止模型自行调用联网工具。|
|repository.commit|Developer|仅通过内置开发工具提交本地任务仓库，不推送。|
|browser.offline|Tester|离线浏览器只响应指定本地测试页，禁止下载、外部请求和 Service Worker。|
|network.request、external.write|无|不向任何现有角色或执行器开放。配置中列出这两项也不会启用联网、发布、支付或提交。|

## 设置范围

Worker 启动环境变量 `AGENTOS_TOOL_POLICY` 接受 JSON 数组。以任务的 source 和 scope 精确匹配一条规则，当前 scope 是队列范围，项目身份与成员鉴权由 V22 继续完善。

以下示例仅允许 local 来源下 docs 范围的本地任务运行。网页模型调用将被拒绝。

```json
[
  {
    "source": "local",
    "scope": "docs",
    "allow": ["workspace.read", "workspace.write", "process.run"]
  }
]
```

以下示例允许网页流程使用模型及离线浏览器，同时禁止 Developer 提交。即使给 Reviewer 增加 repository.commit，该角色也不会获得提交权。

```json
[
  {
    "source": "local",
    "scope": "preview",
    "allow": ["workspace.read", "workspace.write", "process.run", "model.invoke", "repository.commit", "browser.offline"],
    "roles": {
      "Developer": ["model.invoke"]
    }
  }
]
```

- 未设置变量时使用内置权限，以兼容已登记任务。设置后，空数组或找不到匹配范围会拒绝执行。格式错误、未知角色、未知权限或匹配项重复均拒绝。策略只会缩小权限。
- 未单列的角色沿用内置权限与范围权限的交集。若配置了某个角色，它还须通过对应的角色清单。空角色清单表示拒绝该角色的工具调用。
- 每次领取重新计算有效权限。变更配置应先暂停分派，停止相关 Worker，更新后重启。已经启动的任务不会自动读取其他进程的环境变量。
- 仅可信的本地维护者可配置服务、模型程序、项目范围及旧命令清单。直接调用底层库、修改 SQLite 或替换本地安装文件均超出任务 API 的信任边界。

## 文件与进程

已存在的工作区在重新打开时校验目录树，拒绝符号链接及悬空链接。截图引用须位于本任务输出目录。发布报告前再次校验目录，并通过当前租约写入新文件。

在 macOS 上，Worker 的 CLI 任务使用系统 sandbox-exec。默认禁止网络与子进程。允许必要的系统库、元数据、指定程序与已批准脚本读取，以及本次运行 repo 目录内的普通文件读写。禁止访问其中的 .git。系统限制不可用时不回退到无隔离的旧命令。其他系统只运行固定的内置 CLI，拒绝自定义旧命令。该后端在本机 macOS 验证，其他系统尚未实测。

旧版 `AGENTOS_LEGACY_CLI_ALLOWLIST` 的每条规则可额外声明 readScript 和 allowFork。readScript 必须是第一项参数所指的绝对 JS 脚本路径，只授予该脚本的读取权。默认不允许派生进程。需要在工作区外写临时文件的旧程序应先调整输出位置。旧 CLI 的成功结果仅记录 completed，报告不再返回 stdoutTail、stderrTail 或原始子进程事件类型。

## 凭据与审计

- 模型、Git、Chrome、Docker 和 CLI 使用精简环境。模型登录由本地受信任后端管理。模型角色的原始回复只在内存中处理，写入角色产物前检查常见凭据格式和已知敏感环境值。此检测无法识别任意编码或未标识的秘密。禁止将真实凭据放进任务、命令参数和策略。
- 任务创建前识别到敏感内容会抛出 PermissionDenied，此时没有任务编号。已领取任务的策略拒绝以 permission_denied 失败，事件 permission.denied 记录 runId、actor 和 action，不保存输入、命令、目标路径或凭据。V10 的格式错误和未知执行器仍按原拒绝事件处理。
- 子进程因权限错误退出并报告标准拒绝诊断时，Worker 记录 process.sandbox。系统阻止后由子进程自行捕获并吞掉的操作不会逐一出现在应用事件中。任务级策略记录不等同于内核系统调用日志。
- 本轮没有开放外部写入授权流程，没有验证生产模型网络隔离。宿主进程、Git、模型客户端及其配置均属于受信任基础设施。示例仅限本地和模拟验证。
