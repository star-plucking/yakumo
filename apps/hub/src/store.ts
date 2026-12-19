import { rememberAgent } from './contacts.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Task, Device, Command, Run, RoomEvent, Agent } from '../../../packages/protocol/index.ts'

export const token = () => randomBytes(32).toString('hex')
export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export function check(value: unknown, message: string, statusCode = 400): asserts value {
  if (!value) throw Object.assign(new Error(message), { statusCode })
}
export function str(value: unknown, max = 16000) {
  check(typeof value === 'string' && value.trim() && value.length <= max, '请检查输入内容或长度')
  return value.trim()
}
export function strings(value: unknown): string[] {
  check(Array.isArray(value) && value.every((id) => typeof id === 'string'), '无效的文件列表')
  return [...new Set<string>(value)]
}

const shareSchema = `CREATE TABLE IF NOT EXISTS team_shares(id TEXT PRIMARY KEY,team TEXT,person TEXT,node TEXT,workspace TEXT,agent TEXT,project TEXT,data TEXT,bot TEXT NOT NULL DEFAULT '', UNIQUE(team,node,workspace,agent,bot))`
export function store(root: string) {
  mkdirSync(join(root, 'files'), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(root, 'hub.sqlite'))
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS evolution_settings(owner TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cores(owner TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS experiments(owner TEXT,id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS samples(owner TEXT,id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS research(owner TEXT,id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,salt TEXT,password BLOB);
    CREATE TABLE IF NOT EXISTS chat_defaults(owner TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS sessions(key TEXT PRIMARY KEY,owner TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS device_logins(key TEXT PRIMARY KEY,node TEXT,version INTEGER,expires INTEGER);
    CREATE TABLE IF NOT EXISTS pairs(key TEXT PRIMARY KEY,owner TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,owner TEXT,key TEXT UNIQUE,data TEXT);
    CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,owner TEXT,data TEXT,updated INTEGER);
    CREATE TABLE IF NOT EXISTS thread_preferences(person TEXT,task TEXT,title TEXT,pinned INTEGER,PRIMARY KEY(person,task));
    CREATE TABLE IF NOT EXISTS archives(person TEXT,task TEXT,archived INTEGER,PRIMARY KEY(person,task));
    CREATE TABLE IF NOT EXISTS events(task TEXT,seq INTEGER,data TEXT,PRIMARY KEY(task,seq));
    CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,node TEXT,task TEXT,command TEXT,run TEXT);
    CREATE INDEX IF NOT EXISTS by_node ON commands(node);
    CREATE INDEX IF NOT EXISTS by_task ON commands(task);
    CREATE UNIQUE INDEX IF NOT EXISTS general_by_owner ON tasks(owner) WHERE json_extract(data,'$.general')=1;
    CREATE TABLE IF NOT EXISTS knowledge(owner TEXT,project TEXT,node TEXT,workspace TEXT,label TEXT,data TEXT,
      PRIMARY KEY(owner,project,node,workspace,label));
    CREATE TABLE IF NOT EXISTS tickets(key TEXT PRIMARY KEY,owner TEXT,project TEXT,task TEXT,scope TEXT,person TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS shares(owner TEXT,project TEXT,scope TEXT,person TEXT,PRIMARY KEY(owner,project,scope,person));
    CREATE INDEX IF NOT EXISTS shares_person ON shares(person);
    CREATE TABLE IF NOT EXISTS teams(id TEXT PRIMARY KEY,name TEXT,creator TEXT);
    CREATE TABLE IF NOT EXISTS team_members(team TEXT,person TEXT,PRIMARY KEY(team,person));
    CREATE TABLE IF NOT EXISTS team_tickets(key TEXT PRIMARY KEY,team TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS skills(id TEXT PRIMARY KEY,author TEXT,team TEXT,data TEXT);
    CREATE TABLE IF NOT EXISTS learning(id TEXT PRIMARY KEY,task TEXT,owner TEXT,team TEXT,data TEXT);
    CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY,owner TEXT,node TEXT,workspace TEXT,name TEXT,duty TEXT,UNIQUE(owner,node,workspace,name));
    ${shareSchema};
    CREATE INDEX IF NOT EXISTS team_by_person ON team_members(person);
    CREATE TABLE IF NOT EXISTS memories(owner TEXT,label TEXT,value TEXT,updated INTEGER,PRIMARY KEY(owner,label));
    CREATE TABLE IF NOT EXISTS invites(key TEXT PRIMARY KEY,owner TEXT,task TEXT,node TEXT,agent TEXT,workspace TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS attached(key TEXT PRIMARY KEY,task TEXT,member TEXT,node TEXT,version INTEGER,UNIQUE(task,member));
    CREATE TABLE IF NOT EXISTS directories(id TEXT PRIMARY KEY,task TEXT,owner TEXT,data TEXT);
    CREATE TABLE IF NOT EXISTS mentions(person TEXT, task TEXT,seq INTEGER,PRIMARY KEY(person,task,seq));
    CREATE TABLE IF NOT EXISTS seen(id TEXT PRIMARY KEY);
  `)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name='agent'").get())
    db.exec("ALTER TABLE bots ADD COLUMN agent TEXT NOT NULL DEFAULT 'codex'")
  // Preserve existing share IDs and their device-side approvals when expanding the unique key.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('team_shares') WHERE name='bot'").get())
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE team_shares RENAME TO legacy_team_shares;
      ${shareSchema};
      INSERT INTO team_shares(id,team,person,node,workspace,agent,project,data)
      SELECT id,team,person,node,workspace,agent,project,data FROM legacy_team_shares;
      DROP TABLE legacy_team_shares;
      COMMIT;`)
  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args)
  const one = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args)
  const all = <T>(sql: string, ...args: SQLInputValue[]): T[] =>
    db
      .prepare(sql)
      .all(...args)
      .map((row) => JSON.parse(String(row.data)))
  function transaction<T>(fn: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function createUser(name: string, password?: string) {
    check(!name.trim().startsWith('@team:') && name.trim() !== 'system', '此账号名已保留')
    if (password === undefined) {
      run('INSERT INTO users VALUES(?,NULL,NULL)', str(name, 64))
      return
    }
    const salt = token()
    run('INSERT INTO users VALUES(?,?,?)', str(name, 64), salt, scryptSync(str(password, 256), salt, 64))
  }
  function createSession(name: string, days: number) {
    const key = token()
    run('INSERT INTO sessions VALUES(?,?,?)', hash(key), name, Date.now() + days * 86400000)
    return key
  }
  function login(name: string, password: string) {
    const row = one('SELECT * FROM users WHERE name=?', name)
    check(
      row?.password &&
        timingSafeEqual(scryptSync(password, String(row.salt), 64), row.password as Uint8Array),
      '账号或密码错误',
      401,
    )
    return createSession(name, 7)
  }
  function load(id: string) {
    const [task] = all<Task>('SELECT data FROM tasks WHERE id=?', id)
    check(task, '找不到任务', 404)
    if (task.teamId) task.project = projectName(task.teamId, task.project)
    return task
  }
  function inTeam(person: string, team: string) {
    return !!one('SELECT 1 FROM team_members WHERE team=? AND person=?', team, person)
  }
  function teamProjects(team: string) {
    const labels = db
      .prepare(
        `SELECT project FROM knowledge WHERE owner=?
      UNION ALL SELECT json_extract(data,'$.project') FROM tasks WHERE json_extract(data,'$.teamId')=?
      UNION ALL SELECT project FROM team_shares WHERE team=?`,
      )
      .all(team, team, team)
    const names = new Map<string, string>()
    for (const { project } of labels) {
      const name = String(project)
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
    }
    return [...names.values()]
  }
  function projectName(owner: string, project: string) {
    if (!owner.startsWith('@team:')) return project
    return teamProjects(owner).find((x) => x.toLowerCase() === project.toLowerCase()) ?? project
  }
  function canProject(person: string, owner: string, project: string) {
    if (owner.startsWith('@team:')) return inTeam(person, owner) && teamProjects(owner).includes(project)
    return (
      person === owner ||
      !!one(
        "SELECT 1 FROM shares WHERE owner=? AND project=? AND scope='' AND person=?",
        owner,
        project,
        person,
      )
    )
  }
  function canRead(person: string, t: Task) {
    if (t.skillReview) return person === t.owner
    if (t.teamId) return inTeam(person, t.teamId)
    return (
      person === t.owner ||
      (!t.general &&
        !!one(
          "SELECT 1 FROM shares WHERE owner=? AND project=? AND scope IN ('',?) AND person=?",
          t.owner,
          t.project,
          t.id,
          person,
        ))
    )
  }
  function room(person: string, id: string) {
    const task = load(id)
    check(canRead(person, task), '找不到任务', 404)
    return task
  }
  function archives(person: string) {
    const rows = db.prepare('SELECT task,archived FROM archives WHERE person=?').all(person)
    return new Map(rows.map((r) => [String(r.task), Number(r.archived)]))
  }
  function visible(person: string) {
    return all<Task>(
      `SELECT t.data FROM tasks t WHERE json_extract(t.data,'$.general') IS NOT 1 AND
      (json_extract(t.data,'$.skillReview') IS NULL OR t.owner=?) AND
      (EXISTS(SELECT 1 FROM team_members m WHERE m.team=json_extract(t.data,'$.teamId') AND m.person=?)
        OR (json_extract(t.data,'$.teamId') IS NULL AND
          (t.owner=? OR EXISTS(SELECT 1 FROM shares g WHERE g.person=? AND g.owner=t.owner AND
            g.project=json_extract(t.data,'$.project') AND g.scope IN ('',t.id))))) ORDER BY updated DESC`,
      person,
      person,
      person,
      person,
    )
  }
  function save(t: Task) {
    if (['done', 'cancelled', 'stopping'].includes(t.state)) {
      run('DELETE FROM directories WHERE task=?', t.id)
      if (t.moderator) t.moderator.pending = []
    }
    run(
      'INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated=excluded.updated',
      t.id,
      t.owner,
      JSON.stringify(t),
      Date.now(),
    )
  }
  function event(
    t: Task,
    kind: string,
    actor: string,
    text: string,
    extra: Partial<RoomEvent> = {},
  ): RoomEvent {
    const e: RoomEvent = {
      seq: ++t.seq,
      time: Date.now(),
      kind,
      actor,
      text,
      revision: t.revision,
      ...extra,
    }
    run('INSERT INTO events VALUES(?,?,?)', t.id, t.seq, JSON.stringify(e))
    save(t)
    if (
      t.parent &&
      (!t.teamId || inTeam(t.owner, t.teamId)) &&
      ['review', 'done', 'cancelled', 'failed', 'waiting', 'unknown'].includes(kind)
    ) {
      const parent = room(t.owner, t.parent)
      const status: Record<string, string> = {
        review: '待验收',
        done: '已完成',
        cancelled: '已取消',
        failed: '执行失败',
        waiting: '等待决定',
        unknown: '待核对',
      }
      event(
        parent,
        'linked',
        'system',
        status[kind] + ' · ' + t.goal.slice(0, 96) + '\n' + text.slice(0, 500),
        { link: t.id },
      )
    }
    return e
  }
  function command(id: string, nodeId: string) {
    const row = one('SELECT command,run FROM commands WHERE id=? AND node=?', id, nodeId)
    check(row, '无效命令', 403)
    return { cmd: JSON.parse(String(row.command)) as Command, job: JSON.parse(String(row.run)) as Run }
  }
  const devices = (owner: string) => all<Device>('SELECT data FROM devices WHERE owner=?', owner)
  const runs = (id: string) =>
    all<Run>(
      "SELECT json_set(run,'$.sourceSeq',json_extract(command,'$.sourceSeq')) AS data FROM commands WHERE task=? ORDER BY rowid",
      id,
    )
  const events = (id: string, after = 0) =>
    all<RoomEvent>('SELECT data FROM events WHERE task=? AND seq>? ORDER BY seq', id, after)
  const service = {
    root,
    db,
    run,
    one,
    all,
    transaction,
    createUser,
    createSession,
    login,
    room,
    load,
    canRead,
    inTeam,
    teamProjects,
    projectName,
    canProject,
    visible,
    archives,
    save,
    event,
    command,
    devices,
    runs,
    events,
  }
  // Rebuild existing contacts once, without retaining codes, permissions or session handles.
  if (!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recent_people'"))
    transaction(() => {
      db.exec(`
      CREATE TABLE recent_people(owner TEXT,person TEXT,PRIMARY KEY(owner,person));
      CREATE TABLE recent_agents(owner TEXT,data TEXT,PRIMARY KEY(owner,data));
      CREATE TABLE invite_inbox(key TEXT PRIMARY KEY,person TEXT NOT NULL);
      CREATE TRIGGER clear_room_invite AFTER DELETE ON tickets BEGIN
        DELETE FROM invite_inbox WHERE key=old.key;
      END;
      CREATE TRIGGER clear_team_invite AFTER DELETE ON team_tickets BEGIN
        DELETE FROM invite_inbox WHERE key=old.key;
      END;
      INSERT OR IGNORE INTO recent_people
        SELECT t.owner,substr(json_extract(e.data,'$.text'),1,length(json_extract(e.data,'$.text'))-6)
        FROM events e JOIN tasks t ON t.id=e.task
        WHERE json_extract(e.data,'$.kind')='people' AND json_extract(e.data,'$.actor')='system'
        AND substr(json_extract(e.data,'$.text'),-6) IN (' 已加入房间',' 已加入项目') ORDER BY e.rowid;
      INSERT OR IGNORE INTO recent_people SELECT owner,person FROM shares ORDER BY rowid;
      INSERT OR IGNORE INTO recent_people SELECT g.creator,m.person FROM teams g JOIN team_members m ON m.team=g.id WHERE g.creator<>m.person ORDER BY m.rowid;
      INSERT OR IGNORE INTO recent_people SELECT owner,person FROM tickets ORDER BY rowid;
    `)
      for (const task of all<Task>(
        "SELECT data FROM tasks WHERE json_extract(data,'$.general') IS NOT 1 ORDER BY updated",
      )) {
        for (const member of task.members) {
          const session = member.delivery === 'pull'
          if (member.grant || (member.sponsor && !member.shareId && !session)) continue
          rememberAgent(
            service,
            session ? (member.sponsor ?? task.owner) : task.owner,
            task,
            member,
            session,
          )
        }
      }
      for (const row of db
        .prepare(
          'SELECT i.owner,i.node,i.workspace,i.agent,t.data FROM invites i JOIN tasks t ON t.id=i.task ORDER BY i.rowid',
        )
        .all()) {
        rememberAgent(
          service,
          String(row.owner),
          JSON.parse(String(row.data)),
          {
            nodeId: String(row.node),
            workspaceId: String(row.workspace),
            agent: row.agent as Agent,
          },
          true,
        )
      }
    })
  return service
}
export type Store = ReturnType<typeof store>
