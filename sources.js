import { createHash } from 'node:crypto'
import { open, readFile, readdir } from 'node:fs/promises'
import { isIPv4, isIPv6 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mergeSession, sessionKey, sessionTitleFields } from './sessions.js'

const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 16)
const historyLimit = 7 * 24 * 60 * 60 * 1000

function sessionIdentity(session) {
  const conversation = typeof session === 'string' ? session.trim() : ''
  const sessionId = conversation ? digest(conversation) : ''
  const sessionLabel = conversation ? `会话 ${conversation.length > 16 ? conversation.slice(-8) : conversation}` : '未标识会话'
  return { sessionId, sessionLabel }
}

function threadLinks(database) {
  const links = new Map()
  const columns = new Set(database.prepare('PRAGMA table_info(threads)').all().map(column => column.name))
  if (columns.has('thread_source') && columns.has('attached_thread_parent_id')) {
    const sides = database.prepare(`
      SELECT id, attached_thread_parent_id AS parent FROM threads
      WHERE thread_source = 'tui_side_chat' AND attached_thread_parent_id <> ''
    `).all()
    for (const { id, parent } of sides) links.set(id, parent)
  }
  const edges = database.prepare('PRAGMA table_info(thread_spawn_edges)').all().map(column => column.name)
  if (edges.includes('child_thread_id') && edges.includes('parent_thread_id')) {
    const spawns = database.prepare(`
      SELECT child_thread_id AS id, parent_thread_id AS parent FROM thread_spawn_edges
      WHERE child_thread_id <> '' AND parent_thread_id <> ''
    `).all()
    for (const { id, parent } of spawns) links.set(id, parent)
  }
  if (columns.has('source')) {
    const filter = columns.has('thread_source')
      ? "WHERE thread_source IS NULL OR thread_source IN ('subagent', '')"
      : ''
    const agents = database.prepare(`SELECT id, source FROM threads ${filter}`).all()
    for (const { id, source } of agents) {
      if (links.has(id)) continue
      let parent
      try { parent = JSON.parse(source)?.subagent?.thread_spawn?.parent_thread_id } catch { continue }
      if (typeof parent === 'string' && parent.trim()) links.set(id, parent.trim())
    }
  }
  return links
}

async function threadParents(directory) {
  const files = await readdir(directory)
  const versions = files.filter(name => /^state_\d+\.sqlite$/.test(name))
  const filename = versions.sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))[0]
  if (!filename) return new Map()
  const path = join(directory, filename)
  const database = globalThis.Bun
    ? new (await import('bun:sqlite')).Database(path, { readonly: true })
    : new (await import('node:sqlite')).DatabaseSync(path, { readOnly: true })
  try {
    const links = threadLinks(database)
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
    threadParents(process.env.CODEX_SQLITE_HOME || directory).catch(() => previous?.parents || new Map())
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
  return { titles, parents, enabled: true }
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

function identity({ agent, client, clientFwd, callerKey, agentHost, clientName, callerKeyName, session, sessionTitle, originalSessionId, folder }) {
  const forwarded = Boolean(clientFwd?.trim())
  const address = normalizeAddress(forwarded ? clientFwd : client || '')
  const local = address === 'localhost' || address === '::1' || (isIPv4(address) && address.startsWith('127.'))
  const ip = !forwarded && local ? '' : address
  const host = agentHost || ''
  const components = [agent, ip, forwarded, callerKey || '', host]
  const id = digest(JSON.stringify(components))
  return { id, agent, ip, forwarded, host, computer: clientName || '', label: callerKeyName || '',
    ...sessionIdentity(session), originalSessionId, sessionTitle: typeof sessionTitle === 'string' ? sessionTitle.trim() : '',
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

function metrics(request) {
  const input = request.in ?? (request.tokens > 0 ? request.tokens - (request.out || 0) : undefined)
  const values = {
    input, output: request.out, duration: request.ms, status: request.status,
    ttft: request.ttft ?? request.ttft_ms, firstText: request.firstText ?? request.first_text_ms
  }
  return Object.fromEntries(Object.entries(values).filter(([, value]) => Number.isFinite(value) && value >= 0))
}

function modelKey(target) {
  return JSON.stringify([target.provider, target.model])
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

const titleKinds = new Set(['thread_title', 'thread_title_reconsideration', 'title_generation', 'title'])
const childKinds = new Set(['tui_side_chat', 'subagent', 'thread_spawn', 'collab_spawn', 'agent_job'])

export function isTitleRequest(request) {
  return request.agent === 'codex' && titleKinds.has(request.kind)
}

function isCodexChild(request) {
  return request.agent === 'codex' && childKinds.has(request.kind)
}

function sessionFields(request) {
  const parent = request.parentSession || request.parent_session
  const session = request.session || request.native_session
  const title = request.sessionTitle || request.session_title
  if (request.agent === 'codex' && parent) {
    const parentTitle = request.parentSessionTitle || request.parent_session_title
    return { session: parent, originalSessionId: sessionIdentity(session).sessionId,
      sessionTitle: parentTitle || (session && session !== parent ? '' : title) }
  }
  return { session: parent || session, sessionTitle: title }
}

function matchedSource(trace, record) {
  const raw = trace.source
  if (!record) return raw
  const source = { ...raw, folder: raw.folder || record.folder }
  const hasParent = raw.agent === 'codex' && record.originalSessionId !== undefined
  const child = hasParent && raw.sessionId !== record.sessionId &&
    (raw.childSession || raw.sessionId === record.originalSessionId || !raw.sessionId)
  if (child || !raw.sessionId) {
    source.sessionId = record.sessionId
    source.sessionLabel = record.sessionLabel
  }
  const sameSession = record.sessionId && source.sessionId === record.sessionId
  if (hasParent && sameSession) {
    source.originalSessionId = raw.originalSessionId || (child && raw.sessionId) || record.originalSessionId
    delete source.childSession
  }
  const namedTrace = { sessionTitle: child ? '' : raw.sessionTitle, ended: trace.completion?.ended ?? trace.started }
  const namedLog = sameSession ? record : { sessionTitle: '', ended: record.ended }
  if (namedTrace.ended === namedLog.ended) {
    source.sessionTitle = namedTrace.sessionTitle || namedLog.sessionTitle
  } else {
    const fields = namedTrace.ended > namedLog.ended
      ? sessionTitleFields(namedTrace, namedLog)
      : sessionTitleFields(namedLog, namedTrace)
    Object.assign(source, fields)
  }
  return source
}

export function routeForDisplay(route) {
  const source = identity({ agent: route.agent || 'other', client: route.client, clientFwd: route.clientFwd,
    callerKey: route.callerKey, agentHost: route.agentHost, clientName: route.clientName, callerKeyName: route.callerKeyName,
    ...sessionFields(route), folder: route.folder })
  if (isCodexChild(route) && !route.parentSession && !route.parent_session) source.childSession = true
  const attempts = (route.tries || []).map(attempt => {
    const member = route.order?.find(item => item.id === attempt.id && item.model === attempt.model)
      || route.order?.find(item => item.id === attempt.id)
    const target = destination({
      provider: member?.provider || attempt.provider || route.provider,
      model: attempt.model || member?.model || route.model
    }, member)
    const failed = Boolean(attempt.fail || attempt.error || attempt.status >= 400)
    const retry = Boolean(attempt.rest || attempt.credits || (attempt.again && !attempt.gone))
    return { target, done: Boolean(attempt.done), failed, retry, status: attempt.status }
  })
  const started = Date.parse(route.time)
  const last = attempts.at(-1)
  return {
    id: String(route.id), source, started, attempts,
    requested: route.model,
    effort: route.tries?.at(-1)?.effort || route.effort,
    speed: replySpeed(route),
    metrics: metrics({ ...route, status: route.status || last?.status }),
    target: last?.target || destination(route, route.order?.find(item => item.provider === route.provider)),
    done: route.done,
    ended: route.done ? started + (route.ms || 0) : undefined,
    failed: Boolean(route.error || route.fail || route.status >= 400 || last?.failed)
  }
}

function rememberParent(links, source, time) {
  const { id, originalSessionId, sessionId, sessionLabel, sessionTitle, ip, forwarded, agent } = source
  if (!originalSessionId || !sessionId || originalSessionId === sessionId) return
  const key = sessionKey(source, originalSessionId)
  const previous = links.get(key)
  const link = { id, originalSessionId, sessionId, sessionLabel, sessionTitle, ip, forwarded, agent, time,
    fallbackTitleAt: source.fallbackTitleAt }
  if (!previous || previous.sessionId !== sessionId) {
    if (!previous || time >= previous.time) links.set(key, link)
    return
  }
  const newer = time >= previous.time ? link : previous
  const older = newer === link ? previous : link
  links.set(key, { ...newer, ...sessionTitleFields(newer, older) })
}

function traceRecord(route) {
  const { source, started, ended, target, requested, effort, speed, failed } = route
  const completion = route.done ? { firstStarted: started ?? ended, lastStarted: started ?? ended,
    ended, targets: [target], requested, effort, speed, failed, metrics: route.metrics, active: 0 } : null
  return { source: { ...source }, started, completion }
}

export class SourceHistory {
  sessions = new Map()
  logTimes = new Map()
  usage = new Map()
  traced = new Map()
  routeIds = new Set()
  offset = 0
  fileId = null
  checkpoint = null
  catalog = null
  archived = null
  batches = new Set()
  batchById = new Map()
  tail = null
  logOnly = { ids: new Set() }

  invalidate(id) {
    let batch = this.batchById.get(id)
    if (!batch) {
      if (!this.tail || this.tail.ids.size >= 512) {
        this.archived = null
        this.tail = { ids: new Set() }
        this.batches.add(this.tail)
      }
      batch = this.tail
      batch.ids.add(id)
      this.batchById.set(id, batch)
    }
    batch.summary = null
    if (batch !== this.tail) this.archived = null
    this.catalog = null
  }

  get parentLinks() {
    return this.records().parents
  }

  associate(routes, ids) {
    const retained = new Set(ids)
    let changed = this.routeIds.size !== retained.size || ids.some(id => !this.routeIds.has(id))
    if (changed) {
      for (const id of this.routeIds) {
        if (!retained.has(id) && this.traced.has(id)) this.invalidate(id)
      }
      for (const id of retained) {
        if (!this.routeIds.has(id) && this.traced.has(id)) this.invalidate(id)
      }
    }
    this.routeIds = retained
    for (const route of routes) {
      const previous = this.traced.get(route.id)
      const trace = traceRecord(route)
      if (previous && JSON.stringify(previous) === JSON.stringify(trace)) continue
      this.traced.set(route.id, trace)
      this.invalidate(route.id)
      changed = true
    }
    return changed
  }

  records(now = Date.now()) {
    if (this.catalog && now < this.catalog.expires) return this.catalog
    if (!this.archived || now >= this.archived.expires) {
      const older = [this.logOnly, ...this.batches].filter(batch => batch !== this.tail)
      this.archived = this.combine(older, now)
    }
    this.catalog = this.tail ? this.combine([this.tail], now, this.archived) : this.archived
    return this.catalog
  }

  combine(batches, now, base) {
    const parents = new Map(base?.parents)
    const sessions = new Map(base?.sessions)
    const sources = new Map(base?.sources)
    const times = new Map(base?.times)
    const modelTimes = new Map(base?.modelTimes)
    let expires = base?.expires ?? Infinity
    function appendTimes(index, groups) {
      for (const [key, values] of groups) {
        const previous = index.get(key)
        if (!previous) index.set(key, [values])
        else if (base) index.set(key, [...previous, values])
        else previous.push(values)
      }
    }
    for (const batch of batches) {
      if (!batch.summary || now >= batch.summary.expires) batch.summary = this.summarize(batch, now)
      const summary = batch.summary
      expires = Math.min(expires, summary.expires)
      for (const [key, row] of summary.sessions) mergeSession(sessions, row, key)
      for (const link of summary.parents.values()) rememberParent(parents, link, link.time)
      for (const [id, source] of summary.sources) sources.set(id, source)
      appendTimes(times, summary.times)
      appendTimes(modelTimes, summary.modelTimes)
      if (batch !== this.logOnly && !batch.ids.size) {
        this.batches.delete(batch)
        if (this.tail === batch) this.tail = null
      }
    }
    return { parents, sessions, sources, times, modelTimes, expires }
  }

  summarize(batch, now) {
    const cutoff = now - historyLimit
    const parents = new Map()
    const sessions = new Map()
    const sources = new Map()
    const times = new Map()
    const modelTimes = new Map()
    function addTime(source, ended, model) {
      if (!modelTimes.has(model)) modelTimes.set(model, [])
      modelTimes.get(model).push(ended)
      const key = sessionKey(source)
      if (!times.has(key)) times.set(key, [])
      times.get(key).push(ended)
    }
    let expires = Infinity
    const retain = (records, key, time) => {
      if (time <= cutoff) {
        records.delete(key)
        return false
      }
      expires = Math.min(expires, time + historyLimit)
      return true
    }
    for (const [key, row] of batch === this.logOnly ? this.sessions : []) {
      if (!retain(this.sessions, key, row.ended)) {
        this.logTimes.delete(key)
        continue
      }
      const retained = this.logTimes.get(key).filter(item => item.ended > cutoff)
      this.logTimes.set(key, retained)
      for (const item of retained) addTime(row, item.ended, item.model)
      rememberParent(parents, row, row.ended)
      mergeSession(sessions, row)
    }
    for (const id of batch.ids) {
      const usage = this.usage.get(id)
      if (usage) retain(this.usage, id, usage.ended)
      const trace = this.traced.get(id)
      if (!trace) continue
      const { completion, started } = trace
      const time = completion?.ended ?? started
      if ((completion || !this.routeIds.has(id)) && !retain(this.traced, id, time)) continue
      const record = this.usage.get(id)
      const source = matchedSource(trace, record)
      if (completion || record) {
        const target = completion?.targets[0]
        const model = target ? { ...target, provider: target.provider || record?.targets[0].provider || '',
          model: target.model || record?.targets[0].model || '' } : record.targets[0]
        addTime(source, Math.max(completion?.ended ?? 0, record?.ended ?? 0), modelKey(model))
        const latest = record?.ended > (completion?.ended ?? 0) ? record : completion
        mergeSession(sessions, { ...latest, ...source, targets: [model],
          firstStarted: Math.min(record?.firstStarted ?? Infinity, started ?? latest.firstStarted),
          lastStarted: Math.max(record?.lastStarted ?? 0, started ?? latest.lastStarted),
          requested: latest.requested || record?.requested || completion?.requested,
          effort: latest.effort || record?.effort || completion?.effort,
          speed: latest.speed || record?.speed || completion?.speed,
          metrics: { ...record?.metrics, ...completion?.metrics } })
      }
      rememberParent(parents, source, Math.max(time, record?.ended ?? 0))
      if (this.routeIds.has(id)) {
        sources.set(id, { ...source, firstStarted: started, lastStarted: started, ended: completion?.ended,
          loggedAt: record?.ended })
      }
    }
    for (const id of batch.ids) {
      if (this.traced.has(id)) continue
      const record = this.usage.get(id)
      if (!record) {
        batch.ids.delete(id)
        this.batchById.delete(id)
        continue
      }
      addTime(record, record.ended, modelKey(record.targets[0]))
      rememberParent(parents, record, record.ended)
      mergeSession(sessions, record)
    }
    for (const values of times.values()) values.sort((left, right) => left - right)
    for (const values of modelTimes.values()) values.sort((left, right) => left - right)
    return { parents, sessions, sources, times, modelTimes, expires }
  }

  recent() {
    return [...this.records().sessions.values()].sort((left, right) => right.ended - left.ended)
  }

  remember(row) {
    if (!row || typeof row.agent !== 'string' || !row.agent || typeof row.t !== 'string') return
    if ((!row.ep && !row.route_id) || row.source === 'session' || isTitleRequest(row)) return
    const fields = [row.client_ip, row.client_fwd, row.callerKeyId, row.callerKeyName, row.agent_host, row.via, row.provider, row.model, row.req, row.effort]
    if (fields.some(field => field != null && typeof field !== 'string')) return
    if (row.ms != null && !Number.isFinite(row.ms)) return
    const lastStarted = Date.parse(row.t)
    const ended = lastStarted + Math.max(0, Number(row.ms) || 0)
    if (!Number.isFinite(new Date(ended).getTime()) || ended <= Date.now() - historyLimit) return
    const routeId = row.route_id ? String(row.route_id) : ''
    const source = identity({
      agent: row.agent, client: row.client_ip, clientFwd: row.client_fwd,
      callerKey: row.callerKeyId, agentHost: row.agent_host, clientName: row.via, callerKeyName: row.callerKeyName,
      ...sessionFields(row), folder: row.folder
    })
    const record = { ...source, ended, firstStarted: lastStarted, lastStarted, targets: [destination(row)], active: 0,
      requested: row.req || row.model, effort: row.effort, failed: Boolean(row.fail || row.error || row.status >= 400),
      speed: replySpeed(row), metrics: metrics(row) }
    if (routeId) {
      const previous = this.usage.get(routeId)
      if (previous && previous.ended > ended) return
      this.usage.set(routeId, record)
      this.invalidate(routeId)
    } else {
      const key = sessionKey(source) + ':' + (source.originalSessionId || '')
      mergeSession(this.sessions, record, key)
      if (!this.logTimes.has(key)) this.logTimes.set(key, [])
      this.logTimes.get(key).push({ ended, model: modelKey(record.targets[0]) })
      this.logOnly.summary = null
      this.archived = null
      this.catalog = null
    }
  }

  async continuesLog(file, info) {
    if (info.size < this.offset) return false
    if (!this.checkpoint) return true
    const { length, hash, modified } = this.checkpoint
    if (info.size === this.offset) return info.mtimeMs === modified
    const previous = Buffer.alloc(length)
    const { bytesRead } = await file.read(previous, 0, length, this.offset - length)
    return bytesRead === length && digest(previous) === hash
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
      if (this.fileId !== id || !await this.continuesLog(file, info)) this.reset()
      this.fileId = id
      if (this.offset === info.size) return
      const stream = file.createReadStream({ start: this.offset, end: info.size - 1, autoClose: false })
      let tail = Buffer.alloc(0)
      let suffix
      for await (const chunk of stream) {
        const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk
        const boundary = bytes.lastIndexOf(10) + 1
        tail = bytes.subarray(boundary)
        if (!boundary) continue
        suffix = bytes.subarray(Math.max(0, boundary - 4096), boundary)
        for (const line of bytes.toString('utf8', 0, boundary - 1).split('\n')) {
          try {
            this.remember(JSON.parse(line))
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
          }
        }
      }
      if (suffix) this.checkpoint = { length: suffix.length, hash: digest(suffix), modified: info.mtimeMs }
      this.offset = info.size - tail.length
    } finally {
      await file.close()
    }
  }

  reset() {
    if (this.usage.size) {
      for (const batch of this.batches) batch.summary = null
    }
    this.logOnly.summary = null
    this.archived = null
    this.sessions.clear()
    this.logTimes.clear()
    this.usage.clear()
    this.catalog = null
    this.offset = 0
    this.fileId = null
    this.checkpoint = null
  }
}
