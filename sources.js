import { createHash } from 'node:crypto'
import { open, readFile, readdir } from 'node:fs/promises'
import { isIPv4, isIPv6 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 16)
const day = 24 * 60 * 60 * 1000

function sessionIdentity(session) {
  const conversation = typeof session === 'string' ? session.trim() : ''
  const sessionId = conversation ? digest(conversation) : ''
  const sessionLabel = conversation ? `会话 ${conversation.length > 16 ? conversation.slice(-8) : conversation}` : '未标识会话'
  return { sessionId, sessionLabel }
}

async function sideParents(directory) {
  const files = await readdir(directory)
  const versions = files.filter(name => /^state_\d+\.sqlite$/.test(name))
  const filename = versions.sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))[0]
  if (!filename) return new Map()
  const path = join(directory, filename)
  const database = globalThis.Bun
    ? new (await import('bun:sqlite')).Database(path, { readonly: true })
    : new (await import('node:sqlite')).DatabaseSync(path, { readOnly: true })
  try {
    const rows = database.prepare(`
      SELECT id, attached_thread_parent_id AS parent FROM threads
      WHERE thread_source = 'tui_side_chat' AND attached_thread_parent_id <> ''
    `).all()
    const links = new Map(rows.map(row => [row.id, row.parent]))
    const parents = new Map()
    for (const [id, parent] of links) {
      let root = parent
      const seen = new Set([id])
      while (links.has(root) && !seen.has(root)) {
        seen.add(root)
        root = links.get(root)
      }
      if (!seen.has(root)) parents.set(digest(id), sessionIdentity(root))
    }
    return parents
  } finally {
    database.close()
  }
}

export async function codexSessions(folder, previous) {
  const titles = new Map()
  const settings = JSON.parse(await readFile(join(folder, 'settings.json'), 'utf8'))
  if (!settings.sessionReads?.agents?.codex) return { titles, parents: new Map() }
  const directory = process.env.CODEX_HOME || join(homedir(), '.codex')
  const [index, parents] = await Promise.all([
    readFile(join(directory, 'session_index.jsonl'), 'utf8').catch(() => ''),
    sideParents(process.env.CODEX_SQLITE_HOME || directory).catch(() => previous?.parents || new Map())
  ])
  for (const line of index.split('\n')) {
    if (!line) continue
    try {
      const entry = JSON.parse(line)
      if (typeof entry?.id === 'string' && typeof entry.thread_name === 'string') {
        titles.set(digest(entry.id), entry.thread_name.trim())
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  return { titles, parents }
}

export function normalizeAddress(address) {
  let host = address.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')
  if (!isIPv6(host) || host.includes('%')) return host
  host = new URL(`http://[${host}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(host)
  if (!mapped) return host
  const high = parseInt(mapped[1], 16)
  const low = parseInt(mapped[2], 16)
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

function identity({ agent, client, clientFwd, callerKey, agentHost, clientName, callerKeyName, session, sessionTitle, folder }) {
  const forwarded = Boolean(clientFwd?.trim())
  const address = normalizeAddress(forwarded ? clientFwd : client || '')
  const local = address === 'localhost' || address === '::1' || (isIPv4(address) && address.startsWith('127.'))
  const ip = !forwarded && local ? '' : address
  const host = agentHost || ''
  const components = [agent, ip, forwarded, callerKey || '', host]
  const id = digest(JSON.stringify(components))
  return { id, agent, ip, forwarded, host, computer: clientName || '', label: callerKeyName || '',
    ...sessionIdentity(session), sessionTitle: typeof sessionTitle === 'string' ? sessionTitle.trim() : '',
    folder: typeof folder === 'string' ? folder.split(/[\\/]/).filter(Boolean).at(-1) : undefined }
}

function destination(request, member) {
  const provider = request.provider || ''
  let model = request.model || request.req || ''
  if (provider && model.startsWith(provider + '/')) model = model.slice(provider.length + 1)
  if (!member) return { provider, model }
  const { name, icon, preset, kind, plan, fixed, fast, ultra, fallback, free, known, used, balance, unit } = member
  return { provider, model, name, icon: icon || preset, kind, plan, fixed, fast, ultra, fallback, free,
    used: known ? used : undefined, balance, unit }
}

function replySpeed(request) {
  const { ms, out, reasoning = 0 } = request
  const ttft = request.ttft ?? request.ttft_ms
  const text = request.firstText ?? request.first_text_ms
  const thinking = request.firstReasoning ?? request.first_reasoning_ms
  const flow = request.flow ?? request.flow_ms
  if (!(ttft > 0) || ((request.reasoningHidden || request.reasoning_hidden) && !text && !thinking)) return
  const hidden = reasoning > 0 && !thinking
  if ((hidden && !text) || reasoning > out) return
  const tokens = hidden ? out - reasoning : out
  const start = hidden ? text : Math.min(thinking || ttft, ttft)
  const elapsed = ms - start
  const tail = ms - (reasoning && text ? text : ttft)
  if (!(tokens > 0 && elapsed >= 100) || tokens > 10 * elapsed) return
  if ((flow > 0 && flow * 4 < tail) || (elapsed < 1000 && start > 4 * elapsed)) return
  if (reasoning && text && (out - reasoning) * (text - ttft) > 20 * reasoning * tail) return
  return Math.round(tokens * 1000 / elapsed)
}

export function routeForDisplay(route) {
  const source = identity({ agent: route.agent || 'other', client: route.client, clientFwd: route.clientFwd,
    callerKey: route.callerKey, agentHost: route.agentHost, clientName: route.clientName, callerKeyName: route.callerKeyName,
    session: route.parentSession || route.session || route.native_session, sessionTitle: route.sessionTitle, folder: route.folder })
  const attempts = (route.tries || []).map(attempt => {
    const member = route.order?.find(item => item.id === attempt.id && item.model === attempt.model)
      || route.order?.find(item => item.id === attempt.id)
    const target = destination({
      provider: member?.provider || attempt.provider || route.provider,
      model: attempt.model || member?.model || route.model
    }, member)
    const failed = Boolean(attempt.fail || attempt.error || attempt.status >= 400)
    const retry = Boolean(attempt.rest || attempt.credits || (attempt.again && !attempt.gone))
    return { target, done: Boolean(attempt.done), failed, retry }
  })
  const started = Date.parse(route.time)
  const last = attempts.at(-1)
  return {
    id: String(route.id), source, started, attempts,
    requested: route.model,
    effort: route.tries?.at(-1)?.effort || route.effort,
    speed: route.done ? replySpeed(route) : undefined,
    target: last?.target || destination(route, route.order?.find(item => item.provider === route.provider)),
    done: route.done,
    ended: route.done ? started + (route.ms || 0) : undefined,
    failed: Boolean(route.error || route.fail || route.status >= 400 || last?.failed)
  }
}

export class SourceHistory {
  sessions = new Map()
  pending = new Map()
  traced = new Map()
  oldestRetained = 0
  offset = 0
  fileId = null

  save(record, sessions = this.sessions) {
    const key = `${record.id}:${record.sessionId}`
    const previous = sessions.get(key)
    const latest = !previous || previous.ended <= record.ended ? record : previous
    const firstStarted = Math.min(previous?.firstStarted ?? Infinity, record.firstStarted)
    const lastStarted = Math.max(previous?.lastStarted ?? 0, record.lastStarted)
    sessions.set(key, { ...latest, firstStarted, lastStarted })
  }

  associate(routes, ids) {
    let changed = false
    for (const { id, source, started } of routes) {
      const record = this.pending.get(id)
      if (!source.sessionId && record?.sessionId) {
        source.sessionId = record.sessionId
        source.sessionLabel = record.sessionLabel
      }
      this.traced.set(id, { ...source, lastStarted: started ?? record?.lastStarted })
      if (!record) continue
      changed ||= record.id !== source.id || record.sessionId !== source.sessionId
    }
    if (ids.length) {
      const oldest = Math.min(...ids.map(Number))
      if (oldest > this.oldestRetained) {
        this.oldestRetained = oldest
        for (const [id, record] of this.pending) {
          if (Number(id) >= oldest) continue
          this.save(this.matched(id, record))
          this.pending.delete(id)
        }
        for (const id of this.traced.keys()) if (Number(id) < oldest) this.traced.delete(id)
      }
    }
    return changed
  }

  matched(id, record) {
    const source = this.traced.get(id)
    if (!source) return record
    return { ...record, ...source, sessionId: source.sessionId || record.sessionId,
      sessionLabel: source.sessionId ? source.sessionLabel : record.sessionLabel,
      sessionTitle: source.sessionTitle || record.sessionTitle, folder: source.folder || record.folder }
  }

  remember(row) {
    if (!row || typeof row.agent !== 'string' || !row.agent || typeof row.t !== 'string') return
    if ((!row.ep && !row.route_id) || row.source === 'session') return
    const fields = [row.client_ip, row.client_fwd, row.callerKeyId, row.callerKeyName, row.agent_host, row.via, row.provider, row.model, row.req, row.effort]
    if (fields.some(field => field != null && typeof field !== 'string')) return
    if (row.ms != null && !Number.isFinite(row.ms)) return
    const lastStarted = Date.parse(row.t)
    const ended = lastStarted + Math.max(0, Number(row.ms) || 0)
    if (!Number.isFinite(new Date(ended).getTime()) || ended <= Date.now() - day) return
    const routeId = row.route_id ? String(row.route_id) : ''
    const source = identity({
      agent: row.agent, client: row.client_ip, clientFwd: row.client_fwd,
      callerKey: row.callerKeyId, agentHost: row.agent_host, clientName: row.via, callerKeyName: row.callerKeyName,
      session: row.parentSession || row.parent_session || row.session || row.native_session,
      sessionTitle: row.sessionTitle || row.session_title, folder: row.folder
    })
    const record = { ...source, ended, firstStarted: lastStarted, lastStarted, targets: [destination(row)], active: 0,
      requested: row.req || row.model, effort: row.effort, failed: Boolean(row.fail || row.error || row.status >= 400),
      speed: replySpeed(row) }
    if (!routeId || Number(routeId) < this.oldestRetained) return this.save(record)
    const old = this.pending.get(routeId)
    if (!old || ended >= old.ended) this.pending.set(routeId, record)
  }

  async refresh(path) {
    const file = await open(path, 'r').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!file) {
      this.reset()
      return
    }
    try {
      const info = await file.stat()
      if (!info.isFile()) throw new Error('Expected a regular usage log')
      const id = `${info.dev}:${info.ino}:${info.birthtimeMs}`
      if (this.fileId !== id || info.size < this.offset) this.reset()
      this.fileId = id
      if (this.offset === info.size) return
      const stream = file.createReadStream({ start: this.offset, end: info.size - 1, autoClose: false })
      let tail = Buffer.alloc(0)
      for await (const chunk of stream) {
        const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk
        const boundary = bytes.lastIndexOf(10) + 1
        tail = bytes.subarray(boundary)
        if (!boundary) continue
        for (const line of bytes.toString('utf8', 0, boundary - 1).split('\n')) {
          try {
            this.remember(JSON.parse(line))
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
          }
        }
      }
      this.offset = info.size - tail.length
    } finally {
      await file.close()
    }
  }

  reset() {
    this.sessions.clear()
    this.pending.clear()
    this.traced.clear()
    this.oldestRetained = 0
    this.offset = 0
    this.fileId = null
  }

  recent() {
    const cutoff = Date.now() - day
    for (const [key, record] of this.sessions) if (record.ended <= cutoff) this.sessions.delete(key)
    for (const [id, record] of this.pending) if (record.ended <= cutoff) this.pending.delete(id)
    const sessions = new Map(this.sessions)
    for (const [id, record] of this.pending) this.save(this.matched(id, record), sessions)
    return [...sessions.values()].sort((left, right) => right.ended - left.ended)
  }
}
