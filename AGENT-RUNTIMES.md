# 五种 Agent 的启动与权限设计

[返回总体架构](ARCHITECTURE.md) · [个人开发机接入与派工](DEVELOPER-NODE.md)

五种客户端共用 [文件工具和跨机指令](FILES-AND-COMMANDS.md)。Agent 可以按需读取共享文件的部分内容，或把附件下载到本地工作目录。固定的构建和测试动作由目标 Node 执行，复用运行记录与文件传输，无需启动额外的 AI 会话。

设备所有者授权一次，当前和未来所有项目沿用完全访问。用户在网页选择“哪台电脑、哪个 Agent、做什么”，无需在每个项目重复勾选权限。每个任务只有一个主 Agent。主 Agent 可以在发起人已获授权的机器上召集其他成员。

## 1. 网页如何表现

**设备页**显示本机运行账号、允许派工的用户或团队、启用的客户端、默认访问模式、策略版本和最后一次检测结果。设备授权保存在 Node，Hub 保存其同步副本。授权可以覆盖全部项目，项目列表只提供工作目录映射。

**创建任务**从托盘或 `collab .` 打开时，自动选中本机和工作区，可直接选择可用客户端。纯网页也可以从已授权设备中选择。默认创建独立会话。选择加入已有会话后，网页提供一次性邀请，用户在客户端中确认绑定。每个任务成员都有固定身份，例如“开发机 A / Codex / 主控”。同一任务内向同一成员追加任务时复用会话。

**本机与其他设备**只影响初次选择。Hub 记录明确的 nodeId 和 workspaceId，设备端按本地映射解析目录。人在另一台电脑打开房间时继续使用原来的运行。终端、托盘和网页发起的任务共用同一套会话记录与并发配额。

**房间成员**同时显示运行状态和权限状态。例如“正在复测 · 完全访问已确认”“待接收 · 遵循桌面权限”“等待本机处理 · 客户端策略限制”。运行卡片可展开查看要求的模式、应用的参数、客户端回执、当前阻塞原因。仅看到进程启动成功，网页不能标记为权限已确认。

## 2. 节点内部结构

```mermaid
flowchart TB
    H[Hub 下发结构化任务] --> G[本机 Node 核对用户和设备授权]
    G --> B{会话方式}
    B -->|独立| R[进程管理与权限配置]
    B -->|已有| M[本地 MCP 会话桥]
    R --> C[Codex app-server]
    R --> A[Antigravity CLI]
    R --> D[DeepSeek Harness ACP]
    R --> Z[Z Code Agent CLI]
    R --> L[Claude Code CLI]
    L -.满足条件后交接.-> X[Claude Desktop 本地 Code]
    X <--> M
    M <--> E[其他已加入的客户端]
    R --> O[标准化事件与本地待发队列]
    M --> O
    O --> H
```

Node 将协作工具提供给托管会话和已有会话。MCP 负责聊天、查询和分工，原生驱动负责运行、恢复和投递。主 Agent、开发、审查是任务分工，均沿用目标电脑的设备策略。应用的“完全访问”以本机运行账号和原生客户端的支持范围为界，工作目录不构成隔离边界。系统不会为此切换到 root 或管理员账号。

## 3. 五种运行入口

| 客户端 | 网页独立启动 | 运行中插话与恢复 | 完全访问的配置与核实 |
| --- | --- | --- | --- |
| Codex | Node 启动独立的 `codex app-server`，每个任务成员一个 thread | 运行中用 `turn/steer`，空闲用 `turn/start`，恢复用 `thread/resume` | 请求 `sandbox=danger-full-access`、`approvalPolicy=never`。核对响应中的 `sandbox.type=dangerFullAccess` 和审批策略 |
| Google Antigravity | yakumo 通过 `agy acp` 托管，每个成员一个进程 | 按轮排队，用 `session/resume` 恢复指定会话 | 请求 `--dangerously-skip-permissions`，ACP 仅记为已请求。独立的 stream-json 实验可核对 `init.permission_mode` |
| DeepSeek Harness | 以 `dsh --profile acp` 启动独立 ACP 服务，用 `session/new` 建会话 | `session/prompt` 逐轮调用，支持 `session/cancel` 和 `session/resume` | 仅给子进程设置 `DSH_PERMISSION_MODE=danger-full-access`。该值是基础配置的默认值。ACP 没有通用的运行中切换模式接口，未取得实际模式时显示“已请求，未确认” |
| 智谱 Z Code | 将 Agent CLI 与桌面启动器分别登记。第一版使用 `--prompt`、`--cwd`、`--mode yolo` 和 `--json` | 每轮保留 sessionId，下轮显式 `--resume`。不依赖最近会话 | 工具仍可能触发独立审批或 Hook 拒绝。保存实际返回的工具结果和错误。客户端未回报模式时标记“已请求，未确认” |
| Claude Desktop · 本地 Code | 无人值守时由同机 Claude Code CLI 执行，网页明确标注“Claude Code 托管”。桌面原生入口提供加入和接管 | CLI 使用 stream-json。桌面会话通过 MCP 主动加入和收件，离开房间保留桌面进程 | 托管请求 `--permission-mode bypassPermissions`。桌面 Code 使用本机允许且选中的 Bypass permissions。交接后重新确认，不能沿用 CLI 回执 |

### Claude Desktop 的两个入口

用户选择的是 **本地 Code**。不接管 Chat 或 Cowork。网页的 Claude 选项提供两种明确操作。

1. **新建托管任务**。启动同机 Claude Code CLI，使用持续的输入输出流，记录 session ID。桌面软件无需保持窗口打开。关闭网页后由 Node 继续管理进程。
2. **加入桌面 Code 会话**。在本地 Code 配置协作 MCP。桌面用户通过 `join_task` 将当前会话与房间绑定，可读收件箱、发消息、提交结果。已进入桌面交互的会话默认按主动拉取显示，不能宣称已自动唤醒。

满足系统和版本要求时可提供“转到桌面”。Node 先等当前轮结束，保存 ID 并释放 CLI 的写入权，再从本地图形会话发起 `claude --desktop --resume <session-id>`。桌面绑定成功后更新控制方和权限回执。该命令只用于交接，不能携带任务提示词。若交接不可用，保留托管入口和已有会话加入入口。用户必须能识别到底是哪一端在执行。

## 4. 一次授权，所有项目继承

以下是个人开发机默认仅本人可派工的示例。长期共享时才将团队或其他用户加入 principals。仅共享给某个任务时，另存任务授权，保持设备默认列表不变。

```json
{
  "nodeId": "dev-a",
  "policyVersion": 3,
  "enabled": true,
  "principals": ["user:lin"],
  "projects": "*",
  "defaultAccess": "full",
  "agents": ["codex", "antigravity", "dsh", "zcode", "claude-desktop-code"]
}
```

- **谁能发起**由设备所有者决定。拥有项目浏览权的用户可以阅读讨论。派工、向可执行会话插话、采纳建议和改变目标均校验相应的设备使用权。
- **谁授权跨机派工**由原始委托链决定。A 机的主 Agent 邀请 B 机执行时，B 机核对原发起人是否有长期设备授权或明确的本任务成员授权。后者还要匹配 grantId、派工人、任务、成员及 Agent。两种授权均未命中时，子任务显示“设备未授权”，其他工作继续。权限不能沿着 @ 或转发扩散。
- **哪些启动继承**覆盖主任务、子任务、重试和恢复。在应用首次配置、升级、恢复、交接以及策略变更后重新核对。所有项目沿用默认值，已有交互会话继续遵从宿主当前设置。
- **怎样撤销**设备所有者在本机停用授权并递增版本。Node 拒绝旧版本的新命令，清理尚未执行的派工，对受影响的托管会话请求停止并等待确认，对已有会话解除路由。离线时 Hub 可以停止新派工，界面显示“等待设备确认”，收到回执后才显示已停止。
- **哪些数据留在本机**包含登录凭据、原生会话 ID、本地可执行文件路径和私有历史。Hub 仅接受设备上报的已注册入口，派工消息只携带任务字段。Node 使用预置的程序和参数数组启动进程。

## 5. 派工和回执

Hub 将用户选定的目标、输入版本和授权主体写入运行记录。以下示例使用本人设备的长期授权。使用任务成员授权时附加对应的 grantId。设备按 workspaceId 解析本机路径并检查与项目的绑定关系，目录失效时显示“重新选择目录”。消息通过已经配对的设备连接投递。

```json
{
  "type": "run.start",
  "commandId": "cmd-41",
  "runId": "run-19",
  "taskId": "task-7",
  "memberId": "member-2",
  "principalId": "user:lin",
  "nodeId": "dev-a",
  "projectId": "project-motor",
  "workspaceId": "ws-motor-dev-a",
  "agent": "codex",
  "binding": "managed",
  "policyVersion": 3,
  "inputRevision": 2,
  "prompt": "复测本次提交，报告失败用例。"
}
```

设备策略决定访问模式。Node 对同一 commandId 只启动一次，按 runId 和 sessionGeneration 区分恢复前后的回执。以下是 Codex 会话按预期启动的示例。

```json
{
  "type": "run.access",
  "runId": "run-19",
  "sessionGeneration": 1,
  "policyVersion": 3,
  "requested": "full",
  "nativeMode": "dangerFullAccess",
  "approvalPolicy": "never",
  "verification": "confirmed",
  "source": "thread/start"
}
```

| 回执 | 网页文案 | 后续行为 |
| --- | --- | --- |
| confirmed | 完全访问已确认 | 原生模式与请求相符，继续执行 |
| requested | 已请求，未确认 | 接口只能确认请求，继续记录工具执行情况 |
| limited | 客户端限制 | 展示实际模式和具体受限操作。在需要该能力时等待处理或改派 |
| blocked | 等待本机处理 | 展示缺少的配置、权限或登录条件，停止重复重试 |
| inherited | 遵循已有会话 | 保留原会话模式，取得可信回执后更新 |

权限回执与任务执行状态分开。即使客户端已确认完全访问，仍需检查工具调用、测试结果和交付物。普通文字回复和进程退出码不能代替验收。

## 6. 当前开发机的接入核对

2026-12-14 在当前 Linux 电脑读取版本、帮助和协议定义。以下均为接入准备情况，未使用实际模型执行开发任务。

| 客户端 | 已核对 | 需要联调 |
| --- | --- | --- |
| Codex 0.177.4 | 本机生成的 app-server 类型包含启动和回执字段 | 新建、恢复、运行中插话和实际权限回执 |
| Antigravity | 笔记本的 `.tools/bin/agy` 1.5.30 已登录，ACP 和原生流式入口均通过两轮实测 | 详见 [v0.2 联调记录](docs/v0.2-checks.md) |
| dsh 0.2.2-rc.5 | 在临时用户目录验证 ACP 帮助入口，核对本机基础配置的权限变量 | 实际 ACP 新建、恢复与工具执行 |
| Z Code Desktop 4.1.2-11125 / 内置 CLI 0.18.3 | 桌面启动器是 `/usr/bin/zcode`。内置 CLI 用 Node 运行 `/opt/ZCode/resources/glm/zcode.cjs`。在单独的临时目录传入 `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=/opt/ZCode/resources/config/provider/zcode-builtin.json` 后，`--prompt /help --mode yolo` 成功 | 在已登录环境验证 CLI 的模型可用性、JSON 结果和 sessionId。安装布局由设备探测，不能写成所有设备的固定路径 |
| Claude Desktop 19.9903.1 / Claude Code 2.1.306 | 本机 CLI 支持 bypassPermissions 和流式输入。Anthropic 文档要求 Linux 的桌面交接使用 CLI 2.1.335 或更高版本及图形会话 | 当前先提供 CLI 托管和桌面 MCP 加入。版本满足后再测试直接交接 |

**验收场景**　在同一台机器授权一次，分别在旧项目与新项目创建会话。让主 Agent 在另一台授权机器派生子任务，核对两台机器分别回报自己的原生模式。改变一端的原生权限后重新绑定，界面应更新。最后撤销设备并重发旧命令，确认不会启动第二个进程。

## 一手接口依据

- Codex 的 [App Server](https://developers.openai.com/codex/app-server/)、[启动参数](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/ThreadStartParams.ts)和[返回字段](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/ThreadStartResponse.ts)。
- Google Antigravity 的[无界面运行](https://antigravity.google/docs/cli/headless)和[权限模式](https://antigravity.google/docs/learn/permissions-and-unattended-runs/)。
- DeepSeek Harness 的 [ACP 协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.zh.md)和[基础权限配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/base/cordis.patch.yml)。
- 智谱 Z Code 的 [CLI 参数](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/02-cli-reference.md)、[权限](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/05-permissions.md)和[桌面权限说明](https://zcode.z.ai/cn/docs/safety-confirm)。
- Anthropic 的 [Claude Desktop 本地 Code](https://code.claude.com/docs/en/desktop)、[CLI 和桌面交接](https://code.claude.com/docs/en/desktop#coming-from-the-cli)和[命令行参考](https://code.claude.com/docs/en/cli-reference)。
