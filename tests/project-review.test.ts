import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync, mkdtempSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { freezeProject, inspectProject } from '../apps/node/src/project-review.ts'

for (const git of [false, true])
  test(
    '整项目快照 · ' + (git ? 'Git 子目录与未提交修改' : '普通目录') + '、隔离、全文检索与按行查阅',
    (t) => {
      const root = mkdtempSync(join(tmpdir(), 'sc-project-test-'))
      t.after(() => rmSync(root, { recursive: true }))
      const source = join(root, 'work'),
        path = join(source, 'nested'),
        state = join(root, 'node')
      const w = { id: 'id', path, project: 'demo', base: '', alias: 'demo' }
      mkdirSync(join(path, 'USB_DEVICE', 'Target'), { recursive: true })
      const file = join(path, 'USB_DEVICE', 'Target', 'module.c')
      writeFileSync(join(source, 'other.ts'), 'UNRELATED')
      writeFileSync(file, 'int x=0;\n')
      if (git) {
        const run = (...args: string[]) => execFileSync('git', args, { cwd: source })
        run('init', '-q')
        writeFileSync(join(source, '.gitignore'), '*.ignored\n')
        run('add', '.')
        run('-c', 'user.name=Demo', '-c', 'user.email=d@example.invalid', 'commit', '-qm', 'test')
        writeFileSync(join(path, 'skip.ignored'), 'IGNORE')
      }
      writeFileSync(file, 'int x=1;\r\nint y=2;\r\n')
      writeFileSync(join(path, 'new.ts'), '// line\n'.repeat(15000) + 'uniqueNeedle()\n')
      writeFileSync(join(path, '.env.local'), 'SECRET')
      writeFileSync(join(path, 'credential.pem'), 'SECRET')
      writeFileSync(join(path, 'empty'), '')
      writeFileSync(join(path, 'binary.bin'), Buffer.from([0, 1, 2]))
      mkdirSync(join(path, 'dist'))
      writeFileSync(join(path, 'dist', 'bundle.js'), 'ignored')
      symlinkSync(join(source, 'other.ts'), join(path, 'outside'))
      const snapshot = freezeProject(state, w)
      assert.equal(snapshot.count, 2)
      assert.equal(snapshot.dirty, git)
      assert.ok(snapshot.bytes > 96 * 1024)
      assert.equal(snapshot.digest, freezeProject(state, w).digest)
      writeFileSync(file, 'int x=99;\n')
      assert.notEqual(snapshot.digest, freezeProject(state, w).digest)
      const inspect = (q: object) => inspectProject(state, w.id, snapshot.digest, q)
      const page = inspect({
        list: '',
        search: ['uniqueneedle'],
        files: [
          { path: 'USB_DEVICE/Target/module.c', count: 2 },
          { path: 'new.ts', start: 15001, count: 1 },
          { path: '../other.ts' },
          { path: 'outside' },
        ],
      })
      assert.ok(page.windows)
      assert.equal(page.index?.total, 2)
      assert.equal(page.matches[0].line, 15001)
      assert.deepEqual(
        page.windows.map((p) => p.code),
        ['int x=1;\nint y=2;', 'uniqueNeedle()'],
      )
      assert.equal(page.messages.length, 2)
      assert.throws(() => inspectProject(state, 'other', snapshot.digest, {}), /工作区/)
      assert.throws(
        () => inspectProject(state, w.id, snapshot.digest, {}, { path: '../other.ts', offset: 0 }),
        /无效/,
      )
    },
  )
