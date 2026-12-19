# yakumo 0.8.0 · Linux x64 测试版

让多位 AI 在同一份代码改动上分别找问题，再把交叉复核报告带回你正在使用的会话。

## 第一次使用

需要 Linux x86_64、Git 和至少一个已安装、已登录的命令行客户端。支持 Codex（`codex`）、Claude Code（`claude`）和 Antigravity（`agy`）。包内有 Node.js 24。单机联审无需中心机账号、设备配对或管理员权限。模型调用使用你自己的客户端和额度。

在解压出的 `yakumo-review` 目录里打开终端，运行两行命令。

```bash
./install.sh
cd "$(./demo.sh)"
```

第一行自动安装已检测到的客户端入口。若只想安装一个，可改用 `./install.sh codex`、`./install.sh claude` 或 `./install.sh antigravity`。已有的同名 MCP 注册会保留。第二行在你的主目录新建独立 Git 样例，进入样例目录。用 `pwd` 查看它的位置。

**在这个样例目录里打开新的 AI 会话**，输入以下两句话。第一句只预览，第二句才开始调用评审模型。

> 让 Yakumo 联审当前改动。批量大小必须是 1 到 32 的整数，包含两个端点。先只预览，告诉我文件和评审者，等我确认。

> 确认，开始联审。等两份独立意见和交叉复核都完成后，在这里告诉我结论、文件行号和联审 ID。不要改文件。

如果只有一个客户端，第一句话加上「请用两个独立的 Claude Code 会话」，将名称换成你已登录的客户端。也可以明确指定多位评审和轮数，例如「让 Codex、Claude Code 和 Antigravity 审三轮」。出现工具确认时，核对文件范围和所选成员。

| 当前会话 | 显式调用 | 默认的两位评审 |
| --- | --- | --- |
| Codex | `$yakumo 联审当前改动` | Codex、Codex |
| Claude Code | `/yakumo 联审当前改动` | Claude Code、Codex |
| Antigravity | `/yakumo 联审当前改动` | Antigravity、Codex |

## 如何判断成功

- 预览中只有 `batch.js`，能看到预览 ID。
- 两位评审读的是同一份差异。最终报告应定位到第 2 行，指出合法上界 32 被错误拒绝。原文件保持不变。
- 想测试过期提醒，可在样例中修改 `batch.js`，再问「检查这次联审 ID 对应的报告是否还适用」。若评审失败，可在文件未变时指定原 ID 重试。
- 将结果填入同目录的 `反馈模板.md`，回给邀请你测试的人。

实际项目默认只看相对 HEAD 的已跟踪改动，包含暂存与未暂存部分。审查新文件时在请求中点明文件清单。每次最多 96 KiB 的 UTF-8 文本差异。选定的差异会发送给所选模型。单机联审记录位于 `~/.local/state/yakumo/reviews`，本包不会开启自进化。

## 在面板查看联审

安装并配对桌面助手后，重新打开客户端会话。正式启动的联审会同步到个人「项目工作台 → 项目动态 → 评审」，并出现在侧栏。只预览不会创建记录。个人面板保存目标、文件清单、进度、意见与报告，原始 Git 差异不随进度同步。可要求「这次只在本机联审」。旧记录可说「把联审 ID … 补到我的个人面板」。

要跨机联审，请在两台本人的电脑登记同一项目，打开目标机的「我的设备 → 接受本人其他设备的同项目只读联审」，在请求中点明设备和客户端。只有点名跨机时，所选差异才通过 Hub 传给远端评审。

## 找不到入口

在终端运行对应的命令确认服务，再打开新会话。若已有同名服务，确认其指向可用的 Yakumo。

```bash
codex mcp get yakumo
claude mcp get yakumo
agy mcp list
```

如需移除本次新增的入口，分别使用 `codex mcp remove yakumo`、`claude mcp remove -s user yakumo` 或 `agy mcp remove yakumo`，并移除对应的技能目录。默认目录是 `~/.codex/skills/yakumo`、`~/.claude/skills/yakumo`、`~/.gemini/config/skills/yakumo`。自定义配置目录沿用客户端设置。

## 可选的团队桌面助手

只测试单机联审可以跳过这一节。团队测试另需管理员提供的 Hub HTTPS 地址、公开 PEM 证书和可登录的团队账号。使用支持 systemd 用户服务的 Linux 图形桌面。Ubuntu 需要 Git、xdg-utils、desktop-file-utils、zenity、python3-gi、gir1.2-gtk-3.0 和 libayatana-appindicator3-1。

在解压目录运行以下命令，将示例地址和文件替换成团队提供的值。

```bash
./install-team.sh https://hub.example.org:9443 ./cert.pem
```

在浏览器核对设备码，确认绑定。进入要登记的项目目录，运行 `~/.local/bin/collab .`。团队助手独立于单机联审，沿用自己的设备授权。此包不包含 Hub 服务端。
