# yakumo

[![yakumo · 点击观看 24 秒联审演示](media/cover.png)](media/yakumo.mp4)

让两位 AI 独立检查同一份代码改动，再由第三个会话对照原文复核。你会拿到一份标明文件、行号和修改建议的报告。也可以通过网页组织跨设备群聊、分派任务和跟踪进度。

[观看宣传片](media/yakumo.mp4) · [单机联审指南](docs/v0.7.md) · [系统架构](ARCHITECTURE.md) · [MIT 许可](LICENSE)

## 在本机试用

准备 Linux x64、Git、Node.js 24 和已登录的 Codex CLI。在源码根目录运行以下命令。

```bash
scripts/install-review.sh codex
```

在要评审的 Git 仓库中新开 Codex 会话，输入以下请求。

> $yakumo 联审当前改动，重点检查边界条件。

默认使用两个独立的 Codex 会话。影片演示了同时使用 Codex 和 Claude Code 的例子，需要在本机安装并登录两个客户端。

## 团队工作台

以下示例使用 192.0.2.10 作为中心机地址，请替换为自己的局域网地址。

## 从空目录安装

两台 Linux 电脑分别准备 Git、OpenSSL、Node.js 24、pnpm 10.34.7，检出同一份源代码。以下命令均在仓库根目录执行。Hub 与 Node 可以同机，也可以分开。模型凭据由各自的本机客户端管理。

1. 两端运行 `pnpm install --frozen-lockfile`。在 Codex 端确认 `codex login status`，在 dsh 端确认 `dsh --version` 且已经配置模型。当前中心机使用项目专用安装，执行 `export PATH="$PWD/.tools/bin:$PATH"` 可直接运行 dsh。如果要在新机器准备同版客户端，执行以下命令，再在该机完成 dsh 的模型配置。

   ```bash
   npm install --prefix .tools @deepseek-ai/dsh@0.2.2-rc.5
   mkdir -p .tools/bin
   ln -s ../node_modules/.bin/dsh .tools/bin/dsh
   export PATH="$PWD/.tools/bin:$PATH"
   ```

2. 中心机生成网页、证书和账号。将下例 IP 换成中心机的局域网地址。证书生成命令会显示 SHA-256 指纹，私钥保留在中心机。账号命令从标准输入读取新密码。

   ```bash
   pnpm build
   scripts/cert.sh 192.0.2.10
   read -rsp 'yakumo 密码 ' PASS
   printf '%s' "$PASS" | node apps/hub/src/user.ts demo
   unset PASS
   HOST=192.0.2.10 PORT=9443 pnpm hub
   ```

3. 在开发笔记本取回公钥证书，核对两端指纹。浏览器访问 [中心网页](https://192.0.2.10:9443) 时核对并信任该自签证书。命令行用 NODE_EXTRA_CA_CERTS 指向同一文件。

   ```bash
   mkdir -p .data
   scp user@192.0.2.10:workspace/collab/.data/tls/cert.pem .data/cert.pem
   openssl x509 -in .data/cert.pem -noout -fingerprint -sha256
   ```

4. 两端分别运行 `mkdir -p .data` 和 `scripts/sample.sh .data/csv`。初始提交应为 `714f44fabbad3c4fecb3d4c4f17e6bf531414eb9`。进入目录运行 `node --test test.mjs` 应出现中文回归失败。要重演时使用新的目录和新的项目名称，避免覆盖已有修改。

5. 登录网页，在「我的设备」生成配对码。每台设备使用一个新码，5 分钟内一次有效。配对后该账号可向已登记的工作区派工，Node 以该系统用户身份请求完全访问。项目标识要在两端明确填写相同值，工作区别名可以不同。

   中心机另开终端执行，保持上一步的前台 Hub 运行至两端配对完成。

   ```bash
   export NODE_EXTRA_CA_CERTS="$PWD/.data/tls/cert.pem"
   read -rp '中心机配对码 ' CODE
   pnpm run node pair https://192.0.2.10:9443 "$CODE" 中心机 dsh
   pnpm run node register CSV 独立复测 .data/csv
   pnpm run node manager dsh
   pnpm run node action CSV 独立复测 csv.test 1 "$(command -v node)" --test test.mjs
   ```

   开发笔记本执行

   ```bash
   export NODE_EXTRA_CA_CERTS="$PWD/.data/cert.pem"
   read -rp '开发机配对码 ' CODE
   pnpm run node pair https://192.0.2.10:9443 "$CODE" 开发机 codex
   pnpm run node register CSV 中文导出 .data/csv
   scripts/install-services.sh laptop
   ```

6. 两端配对后在中心机按 Ctrl+C 停止前台 Hub。在仓库根目录运行 `scripts/install-services.sh center 192.0.2.10`。安装脚本会检查用户常驻状态，并启用 Hub 和 Node。确认网页显示两台在线。选择 CSV、开发机的 Codex，点击「填入 CSV 示例」和「开始任务」。主 Agent 可通过 list_agents 自主选择协作者。右侧查看版本、成员、分工、运行记录和回执。验收区只列本次提交的附件。普通消息发给主 Agent，选择接收人可以定向插话。调整目标时填写新版本的完整条件。

7. 两端在已配对的源码目录执行 `scripts/install-desktop.sh`，安装 CLI、系统链接处理器与托盘。中心机在生成证书后执行 `scripts/package-assistant.sh`，生成其他电脑可下载的安装包。

## 维护

- 新目录直接运行 `collab .`，无需重启。也可离线用 `pnpm run node register <项目标识> <本机别名> <绝对路径>` 登记，再重启 Node。重启前先等待当前运行结束。当前版本保存任务记录，Node 重启后，后续消息按已保存的原生 ID 和工作目录恢复普通托管会话，未确认的写任务标记待核对，不自动重跑。主管按账号记忆与最近对话重建上下文。
- 查看服务用 `systemctl --user status collab-hub collab-node`。查看日志用 `journalctl --user -u collab-node -f`，中心日志将单元名替换成 collab-hub。只运行一个服务的设备使用对应单元名。
- 暂停服务用 `systemctl --user stop collab-node` 和 `systemctl --user stop collab-hub`。用相应的 `systemctl --user start` 命令恢复。在运行中重载中心用 `systemctl --user restart collab-hub`。Hub 重连按命令和事件 ID 去重。
- 需要前台开发时，停止对应服务。在中心机执行 `HOST=192.0.2.10 PORT=9443 pnpm hub`，在各执行机设置好 NODE_EXTRA_CA_CERTS 和 PATH 后执行 `pnpm run node start`。网页修改后执行 `pnpm build`。
- 网页撤销设备授权会递增策略版本。离线设备重连后先处理撤销，确认释放前网页显示等待。设备凭据保存在 `.data/node/config.json`。测试可用 COLLAB_NODE_DIR 指向独立数据目录。
- 附件以 SHA-256 寻址，按 1 MiB 分块断点传输。Git 补丁须基于工作区根目录的 HEAD，复测时校验基线和摘要后应用到独立克隆。输入副本在 `.data/node/inbox`，复测目录在 `.data/node/runs`。并行 Git 任务自动分配独立工作树，也可指定在原目录排队。
- 备份时执行 `mkdir -p .data/backups`、`node scripts/backup.mjs .data/backups/$(date +%Y%m%d-%H%M%S)`。脚本用 SQLite 在线备份接口保存数据库，按快照中的引用复制附件并验证摘要。恢复时停止 Hub，移走旧的 `.data/hub` 目录，将备份目录完整放回该位置，保留原 `.data/tls`。各机的工作区、Node 数据目录和证书单独保管。

## 验证命令

| 命令 | 环境与内容 |
| --- | --- |
| `pnpm typecheck`、`pnpm test` | 类型、协议样本、设备授权、房间调度、基线和摘要 |
| `pnpm test:e2e` | 临时 HTTPS/WSS、设备配对、本机关联、多账号授权、工作树、断点传输、Hub 重启和回执，无模型调用 |
| `pnpm build` | 编译 React 网页到 apps/web/dist |
| `pnpm smoke:codex`、`pnpm smoke:dsh`、`pnpm smoke:antigravity` | 分别在已登录设备运行两轮随机码和一次 MCP 工具实测 |
| `node apps/node/src/lifecycle.ts codex` 或 `dsh` | 插话、中断、异常退出 |
| `node tests/live-rooms.ts <客户端>`（codex、dsh、antigravity） | 启动临时 Hub，同时验证两个真实会话、消息隔离、取消和释放 |
| `node tests/restore.ts <客户端>` | 两次跨进程恢复，核对上下文和 MCP 工具 |
| `node tests/live-supervisor.ts` | 大主管真实记忆、服务重启、跨项目无模型动作 |
| `node tests/live-join.ts` | 已有 Claude Code 会话加入和退出、私有历史隔离 |
