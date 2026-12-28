const stateUrl = new URL('state/' + document.currentScript.dataset.access, location.href)
const byId = id => document.getElementById(id)
const board = byId('map')
const hub = byId('hub')
const wires = byId('wires')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const agents = new Map([
  ['codex', ['Codex', 'codex-color']], ['claude', ['Claude Code', 'claudecode-color']],
  ['opencode', ['OpenCode', 'opencode']], ['gemini', ['Gemini CLI', 'geminicli-color']],
  ['cursor', ['Cursor CLI', 'cursor']], ['copilot', ['Copilot CLI', 'githubcopilot']],
  ['t3code', ['T3 Code', 't3code']], ['pi', ['Pi', 'pi']], ['goose', ['Goose', 'goose']],
  ['zed', ['Zed', 'zed']], ['aside', ['Aside', 'aside']], ['crush', ['Crush', 'crush']],
  ['mimocode', ['MiMo Code', 'mimocode']], ['deveco', ['DevEco', 'deveco-color']],
  ['dsh', ['DeepSeek Harness', 'deepseek-color']], ['magpie', ['magpie', 'magpie']],
  ['other', ['你的 Agent', 'generic']]
])
const providers = new Map([
  ['openai', ['OpenAI', 'openai']], ['anthropic', ['Anthropic', 'anthropic']],
  ['deepseek', ['DeepSeek', 'deepseek-color']], ['gemini', ['Gemini', 'gemini-color']],
  ['grok', ['Grok', 'grok']], ['openrouter', ['OpenRouter', 'openrouter']],
  ['codex', ['Codex', 'codex-color']], ['claude', ['Claude', 'claude-color']]
])
const icons = new Map()
const agentName = id => agents.get(id)?.[0] || id
const sessionKey = source => `${source.id}:${source.sessionId || ''}`
const sessionName = row => row.sessionTitle || [row.folder, row.sessionLabel || '未标识会话'].filter(Boolean).join(' · ')
let rangeMinutes = 1440
let savingRange = false
const agentCards = new Map()
const sessionCards = new Map()
const modelCards = new Map()
let hoveredCard = null
let hoverTimer = 0
let lockedCard = null
let hoverScrollTimer = 0
const hoverSelector = '.session, .model, .source-head'

function clearHover() {
  clearTimeout(hoverTimer)
  clearTimeout(hoverScrollTimer)
  hoverScrollTimer = 0
  if (!lockedCard && hoveredCard) highlightRoutes(null)
}

function lockHighlight(card) {
  lockedCard?.classList.remove('locked')
  lockedCard = card
  card?.classList.add('locked')
  clearTimeout(hoverTimer)
  highlightRoutes(card)
}

function pauseHover() {
  clearTimeout(hoverTimer)
  clearTimeout(hoverScrollTimer)
  hoverScrollTimer = setTimeout(() => {
    hoverScrollTimer = 0
    if (!lockedCard && !drag) highlightRoutes(board.querySelector(':is(' + hoverSelector + '):hover'))
  }, 100)
}

function highlightRoutes(card) {
  hoveredCard = card
  const session = card?.classList.contains('session') ? card.dataset.key : null
  const model = card?.classList.contains('model') ? card.dataset.key : null
  const group = card?.classList.contains('source-head') ? card.closest('.agent').dataset.key : null
  const historical = Boolean(model && !rows.some(row => row.active && row.targets.some(target => targetKey(target) === model))
    && ![...trips.values()].some(trip => targetKey(trip.target) === model))
  const links = new Set()
  function include(source, target) {
    links.add(source.id)
    links.add(sessionKey(source))
    links.add(targetKey(target))
  }
  if (session || group) {
    for (const row of rows) {
      if (row.id !== group && sessionKey(row) !== session) continue
      for (const target of row.targets) include(row, target)
    }
  } else if (model) {
    for (const row of rows) {
      if (!row.active && !historical) continue
      const target = row.targets.find(item => targetKey(item) === model)
      if (target) include(row, target)
    }
  }
  for (const trip of trips.values()) {
    const { source } = trip.route
    const match = group === source.id || session === sessionKey(source) || model === targetKey(trip.target)
    if (match) include(source, trip.target)
    trip.dot.classList.toggle('linked', match)
    if (trip.bird) {
      trip.bird.classList.toggle('linked', match)
      const layer = byId(match ? 'foreground' : 'flights')
      if (trip.bird.parentNode !== layer) layer.append(trip.bird)
    }
  }
  board.classList.toggle('highlighting', Boolean(card))
  board.classList.toggle('historical', historical)
  for (const [key, path] of paths) path.classList.toggle('linked', links.has(key))
  for (const cards of [sessionCards, modelCards]) {
    for (const [key, node] of cards) node.classList.toggle('linked', node === card || links.has(key))
  }
}

function updateHover(event) {
  if (drag || lockedCard || hoverScrollTimer || event.pointerType === 'touch') return
  const target = event.type === 'pointerout' ? event.relatedTarget : event.target
  const card = target?.closest?.(hoverSelector) || null
  const other = event.type === 'pointerout' ? event.target : event.relatedTarget
  if (other?.closest?.(hoverSelector) === card) return
  clearTimeout(hoverTimer)
  if (card === hoveredCard) return
  hoverTimer = setTimeout(() => {
    highlightRoutes(card?.isConnected ? card : null)
  }, card ? (hoveredCard ? 40 : 80) : 150)
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
})
let rows = []
let previous = ''
let visible = true
let controller
let clock = 0
let reconnectTimer = 0
let historyTimer = 0
let sequence = null
let gatewayPid
let historyAvailable = false
let historyRevision = 0
let recent = []
let routeSources = {}
let modelCounts = {}
let modelStates = new Map()
let hiddenSessions = new Set()
let nextExpiry = Infinity
let connected = false
const routes = new Map()
const activeRequests = new Set()
let scrollTimer = 0

function elapsed(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (seconds < 5) return '刚刚'
  if (seconds < 60) return `${seconds} 秒前`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  return `${Math.floor(seconds / 86400)} 天前`
}

function updateTimes() {
  for (const [key, entry] of modelStates) updateModelStatus(modelCards.get(key), entry)
  for (const clock of document.querySelectorAll('.ago[data-ended]')) {
    clock.textContent = elapsed(Number(clock.dataset.ended))
  }
}

function connection(text, mode) {
  const badge = byId('connection')
  if (badge.textContent !== text) badge.textContent = text
  badge.dataset.mode = mode
}

function cardFor(cards, key, type, parent = byId(type + 's')) {
  let card = cards.get(key)
  if (!card) {
    card = byId(type).content.firstElementChild.cloneNode(true)
    card.dataset.key = key
    parent.append(card)
    cards.set(key, card)
  }
  return card
}

function setIcon(card, name = 'generic') {
  const element = card.querySelector('.ic')
  if (element.dataset.icon === name) return
  element.dataset.icon = name
  element.className = 'ic generic'
  element.style.removeProperty('--icon')
  element.replaceChildren(byId('generic').content.cloneNode(true))
  if (name === 'generic') return
  if (!icons.has(name)) {
    const url = new URL(stateUrl)
    url.searchParams.set('icon', name)
    const pending = fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(5000) })
      .then(response => response.ok ? response.json() : null)
      .catch(() => null)
    icons.set(name, pending)
  }
  icons.get(name).then(icon => {
    if (!icon || element.dataset.icon !== name) return
    if (icon.mask) {
      element.className = 'ic mask'
      element.style.setProperty('--icon', `url("${icon.src}")`)
      element.replaceChildren()
    } else {
      const image = new Image()
      image.alt = ''
      image.draggable = false
      image.src = icon.src
      element.className = 'ic'
      element.replaceChildren(image)
    }
  })
}

function targetStatus(target) {
  if (target.free) return '免费 · 不花额度'
  if (Number.isFinite(target.balance)) return `剩余 ${target.balance}${target.unit || ''}`
  if (Number.isFinite(target.used)) return `已用 ${Math.round(target.used)}%`
  if (target.kind === 'account') return '剩余额度未知'
  if (target.kind === 'key') return 'API 密钥'
  return ''
}

function modelStatus({ active, request, failed, retry }) {
  const { metrics = {}, started, ended, speed } = request
  const rate = speed ? ' · ' + speed + ' t/s' : ''
  if (active > 1) return '处理中 · ' + active + ' 个请求'
  if (retry) return '正在重试 · 第 ' + retry + ' 次'
  if (failed) return metrics.status >= 400 ? '请求失败 · ' + metrics.status : '请求失败'
  if (!active) return (ended ? elapsed(ended) : '已完成') + rate
  const seconds = (Math.max(0, Date.now() - started) / 1000).toFixed(1) + 's'
  if (metrics.ttft || metrics.firstText || metrics.output) return '生成中 · ' + (speed ? speed + ' t/s' : seconds)
  return (request.attempts.length ? '处理中 · ' : '等待响应 · ') + seconds
}

function updateModelStatus(card, entry) {
  const pick = card.querySelector('.pick')
  const text = modelStatus(entry)
  if (pick.textContent !== text) pick.textContent = text
}

function drawTarget(card, entry) {
  const { target, source, failed, active, busy, request } = entry
  const [name, icon] = providers.get(target.provider) || []
  const provider = target.name || name || target.provider || '正在路由'
  const model = target.fixed ? `${target.model}:${target.fixed}` : target.model
  const answered = !active && !failed && Boolean(target.provider)
  card.querySelector('.grip').setAttribute('aria-label', ['移动模型', provider, model].filter(Boolean).join(' '))
  card.classList.toggle('busy', Boolean(busy))
  card.classList.toggle('on', Boolean(busy || answered))
  card.classList.toggle('failed', Boolean(failed && !entry.retry && active < 2))
  card.style.setProperty('--agent', hues.get(source.id))
  setIcon(card, target.icon || icon || target.provider || 'generic')
  card.querySelector('.who').textContent = provider
  card.querySelector('.plan').textContent = target.plan || ''
  card.querySelector('.mdl').textContent = model
  card.querySelector('.fast').textContent = target.fast ? (target.ultra ? '极速' : '快速') : ''
  card.querySelector('.fallback').textContent = target.fallback ? '备用' : ''
  const status = card.querySelector('em')
  status.textContent = targetStatus(target)
  status.hidden = !status.textContent
  const bar = card.querySelector('.bar')
  bar.hidden = !Number.isFinite(target.used) || target.free || target.balance != null
  if (!bar.hidden) bar.firstElementChild.style.width = `${Math.max(0, Math.min(100, target.used))}%`
  updateModelStatus(card, entry)
  const details = [[provider, model, status.textContent].filter(Boolean).join(' · ')]
  const period = byId('sessionRange').selectedOptions[0].textContent
  const count = (modelCounts[card.dataset.key] || 0) + (entry.pending || 0)
  details.push(period + '累计 ' + count + ' 次请求')
  if (active > 1) details.push('以下为最新请求')
  const { firstText, ttft, duration, input, output } = request.metrics || {}
  if (ttft) details.push('首个 Token · ' + ttft + ' ms')
  if (firstText) details.push('首字延迟 · ' + firstText + ' ms')
  if (!active && duration != null) details.push('总耗时 · ' + duration + ' ms')
  if (input != null) details.push('输入 · ' + input + ' Token')
  if (output != null) details.push('输出 · ' + output + ' Token')
  card.title = details.join('\n')
}

function drawCards() {
  const targets = new Map()
  const busy = new Set()
  const flying = new Set()
  for (const row of rows) {
    if (row.active) continue
    for (const target of row.targets) {
      const key = targetKey(target)
      if (!targets.has(key) && (target.provider || target.model)) {
        targets.set(key, { target, source: row, active: 0, failed: row.failed, request: row })
      }
    }
  }
  for (const route of routes.values()) {
    if (route.done || !sessionCards.has(sessionKey(route.source))) continue
    const key = targetKey(route.target)
    const prior = targets.get(key)
    const request = prior?.active && prior.request.started > route.started ? prior.request : route
    const attempts = request.attempts
    const last = attempts.at(-1)
    const retry = last?.failed && last.retry ? attempts.length : attempts.length - 1
    targets.set(key, { target: request.target, source: request.source, request, busy: true,
      active: (prior?.active || 0) + 1, pending: (prior?.pending || 0) + Number(!route.source.counted),
      retry: Math.max(0, retry), failed: request.failed })
  }
  for (const trip of trips.values()) {
    busy.add(trip.source)
    flying.add(sessionKey(trip.route.source))
    if (['routing', 'waiting', 'fromHub', 'enter'].includes(trip.phase) || trip.index < 0) continue
    const key = targetKey(trip.target)
    if (targets.has(key)) continue
    const attempt = trip.route.attempts[trip.index]
    const request = { metrics: { status: attempt?.status } }
    targets.set(key, { target: trip.target, source: trip.route.source, request, busy: true,
      active: 0, failed: attempt?.failed, retry: attempt?.retry ? trip.index + 1 : 0 })
  }
  for (const [key, card] of agentCards) card.classList.toggle('busy', busy.has(key))
  for (const [key, card] of sessionCards) card.classList.toggle('busy', flying.has(key))
  for (const [key, card] of modelCards) {
    if (targets.has(key)) continue
    card.remove()
    modelCards.delete(key)
  }
  const list = byId('models')
  modelStates = targets
  for (const [key, entry] of targets) drawTarget(cardFor(modelCards, key, 'model'), entry)
  if (drag?.list === list) {
    if (!drag.card.isConnected) endDrag(false)
  } else {
    const ordered = applyOrder([...modelCards.values()], 'models', card => card.dataset.key)
    ordered.forEach((card, index) => {
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null)
    })
  }
  layout()
}

function sessionRows() {
  const cutoff = Date.now() - rangeMinutes * 60000
  const sessions = new Map()
  for (const row of recent) {
    if (row.ended > cutoff) sessions.set(sessionKey(row), row)
  }
  for (const route of routes.values()) {
    if (route.done) continue
    const source = route.source
    const key = sessionKey(source)
    let row = sessions.get(key)
    if (!row?.active) {
      row = { ...source, active: 0, targets: [], started: 0, requestCount: row?.requestCount || 0 }
      sessions.set(key, row)
    }
    row.active++
    if (!source.counted) row.requestCount++
    if (route.started >= row.started) {
      row.started = route.started
      row.requested = route.requested
      row.effort = route.effort
    }
    if (!row.targets.some(target => targetKey(target) === targetKey(route.target))) row.targets.push(route.target)
  }
  return [...sessions.values()].sort((left, right) =>
    Number(right.active > 0) - Number(left.active > 0) ||
    (right.started ?? right.ended) - (left.started ?? left.ended) || sessionKey(left).localeCompare(sessionKey(right))
  )
}

function sourceInfo(row) {
  const name = [row.host && agentName(row.host), agentName(row.agent)].filter(Boolean).join(' · ')
  let heading = name
  if (row.label && row.label !== name) heading = agents.has(row.agent) || row.host ? `${name} · ${row.label}` : row.label
  const computer = (row.forwarded ? row.ip : row.computer || row.ip) || '本机'
  const detail = [row.ip || '本机', row.forwarded && '代理转发', row.computer, row.label].filter(Boolean).join(' · ')
  return { heading, computer, full: `${name} · ${detail}` }
}

async function changeVisibility(button, key, hide) {
  const url = new URL(stateUrl)
  url.searchParams.set(key.includes(':') ? 'session' : 'source', key)
  url.searchParams.set('hide', hide ? '1' : '0')
  button.disabled = true
  const error = byId('visibilityError')
  error.hidden = true
  try {
    const response = await fetch(url, { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(5000) })
    if (response.status === 410) return location.reload()
    if (!response.ok) throw new Error('Visibility update failed')
    mergeHistory(await response.json())
    render(connected)
  } catch {
    error.textContent = '无法保存显示设置，请重试。'
    error.hidden = false
  } finally {
    button.disabled = false
  }
}

function drawHidden(hidden, sources) {
  const panel = byId('hiddenSessions')
  panel.hidden = !hidden.length && !sources.size
  if (panel.hidden) panel.open = false
  const counts = [sources.size && `${sources.size} 个请求源`, hidden.length && `${hidden.length} 个会话`]
  panel.querySelector('summary').textContent = `已隐藏 ${counts.filter(Boolean).join('、')}`
  const list = byId('hiddenList')
  list.replaceChildren()
  for (const row of [...sources.values(), ...hidden]) {
    const wholeSource = sources.has(row.id)
    const item = byId('hiddenSession').content.firstElementChild.cloneNode(true)
    const info = sourceInfo(row)
    const text = [info.heading, info.computer, wholeSource ? '整个请求源' : sessionName(row)].join(' · ')
    item.querySelector('span').textContent = text
    const restore = item.querySelector('button')
    restore.setAttribute('aria-label', `恢复 ${text}`)
    restore.onclick = () => changeVisibility(restore, wholeSource ? row.id : sessionKey(row), false)
    list.append(item)
  }
}

function drawSession(list, row, index) {
  const key = sessionKey(row)
  const card = cardFor(sessionCards, key, 'session', list)
  if (drag?.list !== list && list.children[index] !== card) list.insertBefore(card, list.children[index] || null)
  const name = sessionName(row)
  const model = row.requested || row.targets[0]?.model || '正在路由'
  const status = row.active ? (row.active > 1 ? `请求中 · ${row.active}` : '请求中') : dateFormat.format(row.ended)
  const period = byId('sessionRange').selectedOptions[0].textContent
  const total = `${period}累计 ${row.requestCount} 次请求`
  card.querySelector('b').textContent = name
  card.querySelector('.m').textContent = model
  card.querySelector('.ef').textContent = row.effort || ''
  card.title = [name, row.sessionTitle && row.sessionLabel, model, row.effort, status, total].filter(Boolean).join('\n')
  const ago = card.querySelector('.ago')
  if (row.active) {
    delete ago.dataset.ended
    ago.textContent = status
  } else ago.dataset.ended = row.ended
  card.querySelector('.grip').setAttribute('aria-label', `移动会话 ${name}`)
  const hide = card.querySelector('.hide-session')
  hide.setAttribute('aria-label', `隐藏 ${name}`)
  hide.onclick = () => changeVisibility(hide, key, true)
}

function drawGroup(group, index) {
  const row = group[0]
  const { heading, computer, full } = sourceInfo(row)
  const agent = cardFor(agentCards, row.id, 'agent')
  const container = byId('agents')
  if (drag?.list !== container && container.children[index] !== agent) container.insertBefore(agent, container.children[index] || null)
  agent.style.setProperty('--agent', sourceColor(row))
  setIcon(agent, agents.get(row.agent)?.[1] || row.agent)
  const head = agent.querySelector('.source-head')
  head.querySelector('.grip').setAttribute('aria-label', `移动请求源 ${heading} · ${computer}`)
  head.querySelector('b').textContent = heading
  head.querySelector('.computer').textContent = computer
  head.querySelector('.session-count').textContent = `${group.length} 个会话`
  const hideSource = head.querySelector('.hide-source')
  hideSource.setAttribute('aria-label', `隐藏整个请求源 ${heading} · ${computer}`)
  hideSource.onclick = () => changeVisibility(hideSource, row.id, true)
  head.title = full
  agent.setAttribute('aria-label', `${heading} · ${computer}`)
  const list = agent.querySelector('.sessions')
  list.setAttribute('aria-label', `${heading} 的会话`)
  const ordered = [...group].sort((left, right) =>
    right.firstStarted - left.firstStarted || sessionKey(left).localeCompare(sessionKey(right))
  )
  applyOrder(ordered, row.id, sessionKey).forEach((session, position) => drawSession(list, session, position))
  const record = byId('record').content.firstElementChild.cloneNode(true)
  record.classList.toggle('busy', Boolean(row.active))
  const title = record.querySelector('strong')
  title.textContent = full
  title.title = full
  const ago = record.querySelector('.ago')
  const time = record.querySelector('time')
  if (row.active) {
    ago.textContent = '请求中'
    const models = group.filter(session => session.active).flatMap(session => session.targets.map(target => target.model))
    time.textContent = [...new Set(models)].filter(Boolean).join(' · ') || '正在路由'
  } else {
    ago.dataset.ended = row.ended
    time.dateTime = new Date(row.ended).toISOString()
    time.textContent = dateFormat.format(row.ended)
  }
  byId('records').append(record)
}

function render(online, changes = []) {
  connected = online
  const count = activeRequests.size
  hub.dataset.state = online ? (count ? 'busy' : 'idle') : 'offline'
  const status = online ? (count ? `处理中 · ${count}` : '空闲') : '重连中'
  if (byId('total').textContent !== status) byId('total').textContent = status
  if (!online) connection('网关离线，正在重连', 'error')
  else if (!historyAvailable) connection('历史记录暂时不可用', 'error')
  else connection('实时更新', 'ok')
  const sessions = sessionRows()
  const signature = JSON.stringify([online, rangeMinutes, sessions, changes, modelCounts, [...hiddenSessions], cardOrder, [...pendingOrders]])
  if (signature === previous) {
    updateTimes()
    return
  }
  previous = signature
  rows = []
  const hidden = []
  const hiddenSources = new Map()
  const groups = new Map()
  const firstBySource = new Map()
  nextExpiry = Infinity
  for (const row of sessions) {
    firstBySource.set(row.id, Math.min(firstBySource.get(row.id) ?? Infinity, row.firstStarted))
    if (!row.active) nextExpiry = Math.min(nextExpiry, row.ended + rangeMinutes * 60000)
    if (hiddenSessions.has(row.id)) {
      hiddenSources.set(row.id, row)
      continue
    }
    if (hiddenSessions.has(sessionKey(row))) {
      hidden.push(row)
      continue
    }
    rows.push(row)
    if (!groups.has(row.id)) groups.set(row.id, [])
    groups.get(row.id).push(row)
  }
  drawHidden(hidden, hiddenSources)
  board.classList.toggle('empty', !rows.length)
  if (!rows.length) {
    if (lockedCard) lockHighlight(null)
    clearHover()
  }
  byId('activity').hidden = !rows.length
  byId('empty').hidden = Boolean(rows.length)
  const period = byId('sessionRange').querySelector(`[value="${rangeMinutes}"]`).textContent
  byId('empty').textContent = hidden.length || hiddenSources.size ? `${period}的会话均已隐藏。` : online ? `${period}暂无活跃会话。` : '等待网关连接…'
  const visibleKeys = new Set(rows.map(sessionKey))
  for (const [key, card] of sessionCards) {
    if (visibleKeys.has(key)) continue
    card.remove()
    sessionCards.delete(key)
  }
  for (const [key, card] of agentCards) {
    if (groups.has(key)) continue
    card.remove()
    agentCards.delete(key)
    hues.delete(key)
  }
  byId('records').replaceChildren()
  const orderedGroups = [...groups.values()].sort(([left], [right]) =>
    firstBySource.get(right.id) - firstBySource.get(left.id) || left.id.localeCompare(right.id)
  )
  applyOrder(orderedGroups, 'sources', group => group[0].id).forEach(drawGroup)
  updateTimes()
  if (online) updateTrips(changes)
  else {
    stopFlights()
    drawCards()
  }
}

byId('sessionRange').addEventListener('change', async event => {
  const select = event.target
  savingRange = true
  select.disabled = true
  byId('rangeError').hidden = true
  try {
    const url = new URL(stateUrl)
    url.searchParams.set('minutes', select.value)
    const response = await fetch(url, { method: 'POST', credentials: 'omit', signal: AbortSignal.timeout(5000) })
    if (response.status === 410) return location.reload()
    if (!response.ok) throw new Error('Range update failed')
    mergeHistory(await response.json())
    render(connected)
  } catch {
    byId('rangeError').hidden = false
  } finally {
    savingRange = false
    select.value = String(rangeMinutes)
    select.disabled = false
  }
})

function mergeHistory(data) {
  if (!data.recent || data.revision <= historyRevision) return false
  historyRevision = data.revision
  historyAvailable = data.history
  rangeMinutes = data.minutes ?? 1440
  if (!savingRange) {
    byId('sessionRange').value = String(rangeMinutes)
    byId('sessionRange').disabled = false
  }
  recent = data.recent
  hiddenSessions = new Set(data.hidden)
  cardOrder = data.order || {}
  routeSources = data.routeSources || {}
  modelCounts = data.modelCounts || {}
  for (const [id, source] of Object.entries(routeSources)) {
    const route = routes.get(id)
    if (route) Object.assign(route.source, source)
    const trip = trips.get(id)
    if (trip) Object.assign(trip.route.source, source)
  }
  return true
}

function mergeTrace(data) {
  const initial = sequence === null
  if (initial) {
    gatewayPid = data.pid
    routeSources = {}
  }
  const historyChanged = mergeHistory(data)
  const previousCount = activeRequests.size
  const gatewayIds = new Set(data.gatewayIds || data.ids)
  for (const id of activeRequests) if (!gatewayIds.has(id)) activeRequests.delete(id)
  for (const route of data.gatewayUpdates || data.routes) {
    if (route.done) activeRequests.delete(route.id)
    else activeRequests.add(route.id)
  }
  const retained = new Set(data.ids)
  let removed = false
  for (const [id, route] of routes) {
    if (retained.has(id)) continue
    if (!route.done) removed = true
    routes.delete(id)
  }
  const changes = []
  for (const route of data.routes) {
    for (const target of [route.target, ...route.attempts.map(attempt => attempt.target)]) {
      if (target.name || target.icon) providers.set(target.provider, [target.name, target.icon])
    }
    if (routeSources[route.id]) Object.assign(route.source, routeSources[route.id])
    const old = routes.get(route.id)
    if (old && JSON.stringify(old) === JSON.stringify(route)) continue
    routes.set(route.id, route)
    if (initial && route.done) continue
    changes.push({ ...route, fresh: !old })
  }
  sequence = data.seq
  if (initial || removed || historyChanged || changes.length || previousCount !== activeRequests.size) {
    render(true, changes)
  }
}

async function readState(url, signal, timeout) {
  const response = await fetch(url, {
    credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  })
  if (!signal.aborted && response.status === 410) location.reload()
  if (!response.ok) throw new Error('Service unavailable')
  return response.json()
}

function scheduleHistory(signal) {
  historyTimer = setTimeout(async () => {
    const url = new URL(stateUrl)
    url.searchParams.set('history', '1')
    const revision = historyRevision
    try {
      const data = await readState(url, signal, 5000)
      if (signal.aborted) return
      mergeHistory(data)
    } catch {
      if (signal.aborted) return
      if (revision === historyRevision) historyAvailable = false
    }
    render(true)
    scheduleHistory(signal)
  }, 5000)
}

async function poll(signal) {
  while (!signal.aborted) {
    const url = new URL(stateUrl)
    const initial = sequence === null
    if (!initial) url.searchParams.set('after', sequence)
    try {
      const data = await readState(url, signal, 35000)
      if (signal.aborted) return
      if (data.online === false) {
        mergeHistory(data)
        break
      }
      if (!initial && (data.pid !== gatewayPid || data.seq < sequence)) break
      mergeTrace(data)
      if (initial) scheduleHistory(signal)
    } catch {
      if (signal.aborted) return
      break
    }
  }
  if (signal.aborted) return
  resetTrace()
  render(false)
  reconnectTimer = setTimeout(resume, 1000)
}

function resetTrace() {
  clearHover()
  controller?.abort()
  clearTimeout(reconnectTimer)
  clearTimeout(historyTimer)
  clearInterval(clock)
  sequence = null
  historyRevision = 0
  previous = ''
  routes.clear()
  activeRequests.clear()
  stopFlights()
}

function resume() {
  resetTrace()
  if (document.hidden || !visible) return
  clock = setInterval(() => {
    if (Date.now() >= nextExpiry) render(connected)
    else updateTimes()
  }, 1000)
  controller = new AbortController()
  poll(controller.signal)
}

function applyTheme(tokens) {
  const root = document.documentElement
  for (const key of ['bg', 'card', 'fg', 'fg-2', 'muted', 'line', 'accent', 'green', 'red', 'font', 'code']) {
    const value = tokens?.[key]
    if (value && CSS.supports(key === 'font' || key === 'code' ? 'font-family' : 'color', value)) {
      root.style.setProperty('--' + key, value)
    } else root.style.removeProperty('--' + key)
  }
}

applyTheme(Object.fromEntries(new URLSearchParams(location.hash.slice(1))))
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.magpie !== 1) return
  if (event.data.event === 'theme') {
    document.documentElement.dataset.theme = event.data.data.dark ? 'dark' : 'light'
    applyTheme(event.data.data.tokens)
    layout()
  }
  if (event.data.event === 'visibility' && visible !== event.data.data.visible) {
    visible = event.data.data.visible
    resume()
  }
})
window.addEventListener('scroll', () => {
  byId('sky').classList.add('tucked')
  clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => byId('sky').classList.remove('tucked'), 300)
}, { passive: true })
document.addEventListener('visibilitychange', resume)
byId('agents').addEventListener('scroll', layout, true)
enableOrdering()
board.addEventListener('pointerover', updateHover)
board.addEventListener('pointerout', updateHover)
document.addEventListener('scroll', pauseHover, true)
document.addEventListener('click', event => {
  if (drag || event.target.closest('button, select, summary')) return
  const card = event.target.closest('.session, .model')
  if (card || lockedCard) lockHighlight(card === lockedCard ? null : card)
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && lockedCard) lockHighlight(null)
})
window.addEventListener('blur', clearHover)
reducedMotion.addEventListener('change', resume)
new ResizeObserver(layout).observe(board)
resume()
