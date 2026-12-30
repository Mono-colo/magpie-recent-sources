import { randomBytes } from 'node:crypto'
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIPv4, isIPv6 } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { SourceHistory, normalizeAddress, routeForDisplay, codexSessions, isTitleRequest } from './sources.js'
import { localCodex, parentOf, sessionCatalog } from './sessions.js'
import { nativeIcon } from './icons.js'

const load = filename => readFileSync(new URL(filename, import.meta.url), 'utf8')
const ranges = [5, 15, 30, 60, 120, 360, 720, 1440, 2880, 4320, 10080]
const page = load('view.html')
  .replace('RANGE_OPTIONS', ranges.map(minutes => `<option value="${minutes}"${minutes === 1440 ? ' selected' : ''}></option>`).join(''))
  .replace('LANGUAGE_SCRIPT', () => load('page/i18n.js'))
  .replace('VIEW_STYLE', () => load('view.css'))
  .replace('FLIGHT_SCRIPT', () => load('flight.js'))
  .replace('ORDER_SCRIPT', () => load('order.js'))
  .replace('VIEW_SCRIPT', () => load('view.js'))

function configDirectory(input) {
  if (input?.directory) return input.directory
  if (input || process.env.MAGPIE_EXE) return process.cwd()
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie')
}

function ownerURL(address) {
  const match = /^(?:\[([^\]]+)\]|([^:\[\]]*)):(\d+)$/.exec(address)
  const port = Number(match?.[3])
  if (!match || port < 1 || port > 65535) throw new Error('Invalid gateway address')
  if (match[1] && !isIPv6(match[1])) throw new Error('Invalid IPv6 address')
  if (match[2] && match[2].trim() !== match[2]) throw new Error('Invalid gateway host')
  let host = normalizeAddress(match[1] ?? match[2])
  if (!host || host === 'localhost' || host === '0.0.0.0' || host === '::') {
    host = '127.0.0.1'
  }
  if (host === '::1') host = '[::1]'
  if (host !== '[::1]' && !(isIPv4(host) && host.startsWith('127.'))) {
    throw new Error('Expected a loopback gateway')
  }
  return new URL(`http://${host}:${port}/v1/magpie/trace`)
}

async function gatewayTrace(folder, after, signal) {
  const address = process.env.MAGPIE_ADDR || JSON.parse(await readFile(join(folder, 'gateway.json'), 'utf8')).addr
  const url = ownerURL(address)
  url.searchParams.set('after', after ?? 0)
  if (after !== null) url.searchParams.set('wait', '1')
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
  })
  if (!response.ok) throw new Error('Gateway unavailable')
  const { pid, seq, ids, routes } = await response.json()
  if (!Number.isSafeInteger(seq) || !Array.isArray(routes) || !Array.isArray(ids)) {
    throw new Error('Invalid gateway trace')
  }
  const titles = new Set(routes.filter(isTitleRequest).map(route => String(route.id)))
  return {
    pid, seq,
    gatewayUpdates: routes.map(route => ({ id: String(route.id), done: Boolean(route.done) })),
    gatewayIds: ids.map(String),
    ids: ids.map(String).filter(id => !titles.has(id)),
    routes: routes.filter(route => !titles.has(String(route.id))).map(routeForDisplay)
  }
}

function refreshSessions(instance) {
  instance.readingSessions ??= codexSessions(instance.folder, instance.codex)
    .then(sessions => { instance.codex = sessions }, () => { instance.codex = { titles: new Map(), parents: new Map() } })
    .finally(() => { instance.readingSessions = undefined })
  return instance.readingSessions
}

function refreshHistory(instance) {
  instance.refreshing ??= Promise.all([
    instance.history.refresh(join(instance.folder, 'usage.jsonl'))
      .then(() => { instance.historyAvailable = true }, () => { instance.historyAvailable = false }),
    refreshSessions(instance)
  ]).finally(() => { instance.refreshing = undefined })
  return instance.refreshing
}

function historySnapshot(instance) {
  const { recent, routeSources, latestStarts, aliases, modelCounts } = sessionCatalog(instance)
  const hidden = new Map(instance.hidden)
  for (const [key, hiddenAt] of hidden) {
    if (latestStarts.get(key) > hiddenAt) hidden.delete(key)
  }
  if (hidden.size !== instance.hidden.size) {
    try { saveHidden(instance, hidden) } catch { console.warn('Magpie Flow: Could not save restored sessions') }
  }
  instance.routeSources = routeSources
  return {
    history: instance.historyAvailable,
    minutes: instance.minutes,
    animation: instance.animation,
    revision: ++instance.revision,
    hidden: [...hidden.keys()],
    order: instance.order,
    aliases,
    routeSources,
    modelCounts,
    recent
  }
}

const sessionKeyPattern = /^[a-f0-9]{16}:(?:[a-f0-9]{16})?$/

function readMinutes(path) {
  try {
    const minutes = JSON.parse(readFileSync(path, 'utf8'))
    if (ranges.includes(minutes)) return minutes
  } catch {}
  return 1440
}

function readHidden(path) {
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    if (Array.isArray(saved)) {
      const hiddenAt = statSync(path).mtimeMs
      return new Map(saved.filter(key => typeof key === 'string' && sessionKeyPattern.test(key)).map(key => [key, hiddenAt]))
    }
    return new Map(Object.entries(saved).filter(([key, time]) =>
      (sessionKeyPattern.test(key) || sourceKeyPattern.test(key)) && Number.isFinite(time)))
  } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
}

function setHidden(instance, key, hide) {
  const hidden = readHidden(instance.hiddenPath)
  if (hide) hidden.set(key, Date.now())
  else hidden.delete(key)
  saveHidden(instance, hidden)
}

function saveHidden(instance, hidden) {
  savePreferences(instance.hiddenPath, Object.fromEntries(hidden))
  instance.hidden = hidden
}

function savePreferences(path, data) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}

const sourceKeyPattern = /^[a-f0-9]{16}$/

function validOrder(scope, keys) {
  if (!Array.isArray(keys) || keys.length !== new Set(keys).size) return false
  if (scope === 'models') {
    return keys.every(key => {
      if (typeof key !== 'string') return false
      try {
        const pair = JSON.parse(key)
        return Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string')
      } catch { return false }
    })
  }
  if (scope !== 'sources' && !sourceKeyPattern.test(scope)) return false
  return keys.every(key => typeof key === 'string' && (scope === 'sources'
    ? sourceKeyPattern.test(key)
    : sessionKeyPattern.test(key) && key.startsWith(`${scope}:`)))
}

function readOrder(path) {
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    return Object.fromEntries(Object.entries(data).filter(([scope, keys]) => validOrder(scope, keys)))
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Magpie Flow: Could not read card order')
    return {}
  }
}

async function updateOrder(request, instance, scope) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  let keys
  try { keys = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return false }
  if (!validOrder(scope, keys)) return false
  const order = { ...instance.order, [scope]: keys }
  savePreferences(instance.orderPath, order)
  instance.order = order
  return true
}

async function snapshot(instance, after, signal) {
  let trace
  const previousParents = instance.codex.parents
  if (after === null) {
    const [result] = await Promise.allSettled([gatewayTrace(instance.folder, null, signal), refreshHistory(instance)])
    if (result.status === 'rejected') return { online: false, ...historySnapshot(instance) }
    trace = result.value
    trace.online = true
  } else {
    trace = await gatewayTrace(instance.folder, after, signal)
  }
  const fresh = trace.routes.filter(({ id, source }) => !instance.history.traced.has(id) && localCodex(source)
    && !parentOf(instance, source))
  const corrected = instance.history.associate(trace.routes, trace.ids)
  if (after !== null && fresh.length) await refreshSessions(instance)
  const unresolved = fresh.filter(({ source }) => source.childSession && !parentOf(instance, source))
  if (instance.codex.enabled && unresolved.length) {
    for (const wait of [80, 160]) {
      await delay(wait, undefined, { signal })
      await refreshSessions(instance)
      if (unresolved.every(({ source }) => parentOf(instance, source))) break
    }
  }
  const linked = trace.routes.some(({ source }) => localCodex(source) && instance.codex.parents.has(source.sessionId)
    && previousParents.get(source.sessionId)?.sessionId !== instance.codex.parents.get(source.sessionId).sessionId)
  if (after === null || corrected || linked || trace.routes.some(route => route.done)) {
    Object.assign(trace, historySnapshot(instance))
  }
  for (const route of trace.routes) {
    route.source = { ...route.source, ...instance.routeSources?.[route.id] }
  }
  return trace
}

async function serve(request, response, instance) {
  const { address, secret } = instance
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  if (request.headers.host !== address || !['GET', 'POST'].includes(request.method)) {
    response.writeHead(403).end()
    return
  }
  const url = new URL(request.url, `http://${address}`)
  if (url.pathname === '/' && request.method === 'GET') {
    const nonce = randomBytes(16).toString('hex')
    const theme = url.searchParams.get('theme') === 'dark' ? 'dark' : 'light'
    response.setHeader('Content-Security-Policy', [
      "default-src 'none'", `script-src 'nonce-${nonce}'`, "style-src 'unsafe-inline'", 'img-src data:',
      `connect-src 'self' http://${address}`, "base-uri 'none'", "form-action 'none'"
    ].join('; '))
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(page.replace('THEME', theme).replace('NONCE', nonce).replace('ACCESS', secret))
    return
  }
  if (!url.pathname.startsWith('/state/')) {
    response.writeHead(404).end()
    return
  }
  response.setHeader('Access-Control-Allow-Origin', 'null')
  if (url.pathname !== `/state/${secret}`) {
    response.writeHead(410).end()
    return
  }
  const after = url.searchParams.get('after')
  if (after !== null && !/^\d{1,16}$/.test(after)) {
    response.writeHead(400).end()
    return
  }
  const controller = new AbortController()
  response.once('close', () => controller.abort())
  let data
  if (request.method === 'POST' && url.searchParams.has('order')) {
    if (!await updateOrder(request, instance, url.searchParams.get('order'))) {
      response.writeHead(400).end()
      return
    }
    data = historySnapshot(instance)
  } else if (request.method === 'POST' && url.searchParams.has('animation')) {
    const animation = url.searchParams.get('animation')
    if (!['perch', 'classic'].includes(animation)) {
      response.writeHead(400).end()
      return
    }
    savePreferences(instance.animationPath, animation)
    instance.animation = animation
    data = historySnapshot(instance)
  } else if (request.method === 'POST' && url.searchParams.has('minutes')) {
    const minutes = Number(url.searchParams.get('minutes'))
    if (!ranges.includes(minutes)) {
      response.writeHead(400).end()
      return
    }
    savePreferences(instance.rangePath, minutes)
    instance.minutes = minutes
    data = historySnapshot(instance)
  } else if (request.method === 'POST') {
    const isSource = url.searchParams.has('source')
    const key = url.searchParams.get(isSource ? 'source' : 'session')
    const pattern = isSource ? sourceKeyPattern : sessionKeyPattern
    const hide = url.searchParams.get('hide')
    if (!pattern.test(key) || !['0', '1'].includes(hide)) {
      response.writeHead(400).end()
      return
    }
    setHidden(instance, key, hide === '1')
    data = historySnapshot(instance)
  } else if (url.searchParams.has('icon')) {
    data = await nativeIcon(url.searchParams.get('icon'), instance.folder).catch(() => null)
  } else if (url.searchParams.get('history') === '1') {
    await refreshHistory(instance)
    data = historySnapshot(instance)
  } else {
    data = await snapshot(instance, after, controller.signal)
  }
  if (response.destroyed) return
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(data))
}

export default async function recentSources(input, options) {
  const configured = Number(options?.port)
  const port = Number.isInteger(configured) && configured > 0 && configured <= 65535 ? configured : 34779
  const folder = configDirectory(input)
  const hiddenPath = join(folder, 'recent-sources-hidden.json')
  const orderPath = join(folder, 'recent-sources-order.json')
  const rangePath = join(folder, 'recent-sources-minutes.json')
  const instance = {
    address: `127.0.0.1:${port}`,
    folder,
    hiddenPath,
    orderPath,
    rangePath,
    animationPath: join(folder, 'recent-sources-animation.json'),
    animation: 'perch',
    minutes: readMinutes(rangePath),
    order: readOrder(orderPath),
    hidden: new Map(),
    secret: randomBytes(24).toString('hex'),
    history: new SourceHistory(),
    codex: { titles: new Map(), parents: new Map() },
    historyAvailable: false,
    revision: 0
  }
  try {
    if (JSON.parse(readFileSync(instance.animationPath, 'utf8')) === 'classic') instance.animation = 'classic'
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Magpie Flow: Could not read animation setting')
  }
  try { instance.hidden = readHidden(hiddenPath) } catch { console.warn('Magpie Flow: Could not read hidden sessions') }
  const server = createServer((request, response) => {
    serve(request, response, instance).catch(() => {
      if (!response.destroyed) response.writeHead(503).end()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  server.unref()
  return {}
}
