# 2026-12-14 驱动联调

主仓库在中心机。按本机已有登录分配角色，未复制凭据。两个程序都在新建的临时目录发起会话。以下命令从仓库根执行。

| 执行机 | 运行环境 | 实测结果 |
| --- | --- | --- |
| 笔记本 | Node 24.23.0、Codex CLI 0.177.4 | `pnpm smoke:codex --record` 两轮匹配，第三轮通过本地 MCP 读回随机任务 ID，调用一次，退出码 0 |
| 中心机 | Node 24.21.0、dsh 0.2.2-rc.5 | `pnpm smoke:dsh --record` 两轮匹配，第三轮同样读回任务 ID，调用一次，退出码 0 |

第一轮发送 64 位随机标记，第二轮只有复述要求。工具测试的任务 ID 在独立进程外生成，不进入提示词。协议样本见 tests/fixtures 下各自的 events.json，仅保留事件名、状态、版本与权限。普通运行不传 `--record`，避免改写样本。

- Codex 的 initialize / initialized 之后，thread/start 返回 thread.id。每次 turn/start 传同一 threadId，用 turn.id 匹配 turn/completed，取最后一个 agentMessage。thread/unsubscribe 返回 unsubscribed。sandbox.type 为 dangerFullAccess，approvalPolicy 为 never，记为 confirmed。
- dsh 用 ACP v1，session/new 返回 sessionId。session/prompt 按 sessionId 串行提交，拼接 agent_message_chunk，等待 stopReason 为 end_turn。session/close 后关闭标准输入。只对子进程设置 DSH_PERMISSION_MODE，ACP 未给出实际权限模式，记为 requested。
- 两端均以 stdio 连接本地 MCP，Node 用每个会话独立的 Unix 套接字绑定工具上下文。原生会话 ID 不上报 Hub。
- `node apps/node/src/lifecycle.ts codex` 实测 turn/steer 在同一轮改变回答，turn/interrupt 可中断。将最后一次启动的测试进程组强制结束，进行中的请求收到退出错误。
- `node apps/node/src/lifecycle.ts dsh` 实测 session/cancel 中断，异常退出能终止请求。首次异常测试延迟 400 ms 时回复已完成，改为发送后立即终止该专用进程组，复测通过。
