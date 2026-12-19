import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import brand from '../packages/protocol/brand.json' with { type: 'json' }

test('yakumo · 名称、口号、原版标志与助手入口一致', () => {
  assert.equal(
    brand.parts
      .map((p) => p.syllable)
      .join('')
      .toLowerCase(),
    brand.name,
  )
  assert.deepEqual(
    brand.parts.map((p) => p.zh),
    ['你的智能体', '知识融合', '多智能体编排'],
  )
  const html = readFileSync('apps/web/index.html', 'utf8')
  assert.ok(html.includes('<title>' + brand.name + ' · AI 协作工作台</title>'))
  assert.ok(html.includes(brand.slogan))
  for (const file of ['favicon.svg', 'favicon.ico', 'yakumo-app.png']) {
    assert.ok(html.includes('href="/' + file + '"'))
    assert.ok(readFileSync('apps/web/public/' + file).length)
  }
  for (const file of ['yakumo-horizontal.svg', 'yakumo-cover.svg', 'yakumo-mark.svg', 'icon.svg']) {
    const src = readFileSync('apps/web/public/' + file, 'utf8')
    assert.ok(src.includes('<title>' + brand.name + '</title>'))
    assert.ok(src.includes(brand.slogan))
    for (const p of brand.parts) assert.ok(src.includes(p.meaning))
  }
  const help = execFileSync(process.execPath, ['apps/desktop/cli.ts', 'help'], { encoding: 'utf8' })
  assert.ok(help.startsWith(brand.name + ' · 桌面助手'))
  assert.ok(help.includes(brand.slogan))
  assert.ok(help.includes('collab .'))
})
