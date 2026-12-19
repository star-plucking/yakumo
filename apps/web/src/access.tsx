import { useState } from 'react'
import { ArrowRight, Download, Check, ClipboardCheck, Network } from 'lucide-react'
import brand from '../../../packages/protocol/brand.json' with { type: 'json' }
import { api } from './ui.tsx'
import { Brand, BrandMeaning, LoginFrame } from './brand.tsx'
export function InstallGuide() {
  const [copied, copy] = useState(false)
  const commands = [
    'tar -xzf collab-linux-x64.tar.gz',
    'cd collab-linux-x64',
    './install.sh ' + location.origin,
  ].join('\n')
  return (
    <main className="install-guide">
      <header>
        <Brand />
        <a href="#general">
          打开工作台 <ArrowRight />
        </a>
      </header>
      <h1>把这台电脑接入团队</h1>
      <p>只看进度或参加讨论，打开网页即可。要带入本机的 AI，请在这台电脑上安装助手。</p>
      <BrandMeaning />
      <details>
        <summary>从 Codex、Claude Code 或 Antigravity 发起联审</summary>
        <p>在装有 Git 和已登录客户端的 Linux x64 电脑上解压，安装 Yakumo Skill 和本机 MCP 服务。</p>
        <a className="primary" href="/downloads/yakumo-review-linux-x64.tar.gz" download>
          <Download />
          下载单机联审
        </a>
        <pre>{'tar -xzf yakumo-review-linux-x64.tar.gz\n./yakumo-review/install-review.sh'}</pre>
        <p>
          在新会话输入「让 Yakumo
          联审当前改动」。已配对时正式联审自动出现在个人项目工作台，未配对时只保存到本机。
        </p>
      </details>
      <ol>
        <li>
          <h2>用自己的账号加入</h2>
          <p>
            打开同事发来的团队邀请链接，填昵称加入。已有账号请先登录，再打开邀请链接。浏览器记住登录 90
            天。
          </p>
          <p>
            如果收到的是单个房间的协作码，在
            <a href="#general" target="_blank" rel="noopener">
              工作台
            </a>
            选择「使用协作码加入」。
          </p>
        </li>
        <li>
          <h2>安装桌面助手</h2>
          <p>
            适用于 Linux x64 桌面，已在 Ubuntu 22.04 和 24.04 验证。请先安装并登录这台电脑要用的 AI
            客户端。
          </p>
          <a className="primary" href="/downloads/collab-linux-x64.tar.gz" download>
            <Download /> 下载 {brand.name} 助手 · Linux x64
          </a>
          <p>
            在下载目录打开终端，执行这三行命令。升级旧版助手前请先结束本机任务，升级会重启助手并保留配对。
          </p>
          <div className="install-commands">
            <pre>{commands}</pre>
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(commands)
                copy(true)
              }}
            >
              {copied ? <Check /> : <ClipboardCheck />} {copied ? '已复制' : '复制命令'}
            </button>
          </div>
          <details>
            <summary>查看 Ubuntu 所需组件</summary>
            <p>安装包自带 Node.js。请使用 systemd 用户会话。缺少组件时可运行下方命令。</p>
            <pre>
              sudo apt install git xdg-utils desktop-file-utils zenity python3-gi gir1.2-gtk-3.0
              libayatana-appindicator3-1
            </pre>
          </details>
        </li>
        <li>
          <h2>绑定电脑，选择自己的项目</h2>
          <p>
            安装程序会打开绑定页。核对终端和网页上的设备码及电脑名，点击「绑定到我的账号」。设备码 5
            分钟内有效，之后助手会随登录启动。
          </p>
          <p>
            打开<a href="#teams">扁平团队</a>，点「共享我的智能体 →
            登记本机目录」。选好主机、团队项目和智能体，决定仅交流还是允许派工。确认一次，团队成员以后可以直接选用。
          </p>
          <p>
            昵称账号退出后，从助手托盘点「免密登录工作台」，或在已绑定电脑上运行{' '}
            <code>collab login</code>。
          </p>
        </li>
      </ol>
    </main>
  )
}
export function Login({ onLogin, notice }: { onLogin: (id?: string) => void; notice?: string }) {
  const [invited, invite] = useState(false)
  const [error, setError] = useState(notice ?? '')
  return (
    <LoginFrame>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            const account = await api<{ id?: string }>(
              '/login',
              Object.fromEntries(new FormData(e.currentTarget)),
            )
            onLogin(account.id)
          } catch (err) {
            setError((err as Error).message)
          }
        }}
      >
        <Brand />
        <h1>登录工作台</h1>
        <p>和团队的 AI 一起讨论、开发和评审。</p>
        <label>
          账号
          <input required name="name" autoComplete="username" autoFocus />
        </label>
        <label>
          密码
          <input required type="password" name="password" autoComplete="current-password" />
        </label>
        {invited && (
          <label>
            协作码
            <input required name="code" placeholder="首次加入时填写受邀账号并设置密码" />
          </label>
        )}
        <button type="button" className="link" onClick={() => invite(!invited)}>
          {invited ? '返回普通登录' : '使用协作码加入'}
        </button>
        {error && <p className="danger">{error}</p>}
        <button className="primary">
          登录 <ArrowRight />
        </button>
        <small>昵称账号请从已绑定的助手选择「免密登录工作台」</small>
        <small>
          <Network /> {location.host}
          <a href="#install" target="_blank" rel="noopener">
            安装桌面助手
          </a>
        </small>
      </form>
    </LoginFrame>
  )
}
