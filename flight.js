const palette = ['#d97757', '#bd8638', '#a59234', '#849e4a', '#5aa66c', '#25a98f', '#00a6b0', '#2e9fc9', '#5e95d7', '#858ad7', '#a47fca', '#bb77b1']
const preferredColors = { claude: 0, codex: 9, gemini: 7, copilot: 10, cursor: 5, opencode: 2, crush: 11, goose: 3, pi: 4, omp: 11, omo: 10, dsh: 6, commandcode: 1, mimocode: 8, deveco: 7 }
const hues = new Map()
const trips = new Map()
const airborne = new Set()
const paths = new Map()
const targetKey = target => JSON.stringify([target.provider, target.model])
const shown = () => visible && !document.hidden && !board.hidden
let frame = 0
let slowTimer = 0
let hubArc
let perchEnabled = false

function setPerching(enabled) {
  if (enabled === perchEnabled) return
  perchEnabled = enabled
  const start = performance.now()
  const seen = new Set()
  for (const trip of trips.values()) {
    const key = targetKey(trip.target)
    const from = trip.ballOffset ?? 0
    const to = enabled && seen.has(key) ? Math.random() * 32 - 16 : 0
    seen.add(key)
    trip.offsetTween = !reducedMotion.matches && from !== to ? { start, from, to } : null
    if (!trip.offsetTween) trip.ballOffset = to
    if (!['held', 'landing'].includes(trip.phase)) continue
    if (enabled) {
      trip.bird = carrier()
      trip.bird.style.setProperty('--agent', trip.dot.style.getPropertyValue('--agent'))
      trip.bird.classList.add('perched')
      if (!reducedMotion.matches) {
        trip.bird.animate([{ opacity: 0 }, {}], { duration: 160, easing: 'ease-out' })
      }
    } else {
      airborne.delete(trip.bird)
      trip.bird?.remove()
      trip.bird = null
      trip.phase = 'held'
      trip.landingRatio = undefined
    }
  }
  if (shown() && trips.size) {
    layout()
    schedule()
  }
}

function sourceColor(source) {
  if (hues.has(source.id)) return hues.get(source.id)
  const name = source.ip ? source.id : source.agent
  let index = preferredColors[name]
  if (typeof index !== 'number') {
    index = 0
    for (const char of name) index = (index * 31 + char.charCodeAt(0)) >>> 0
  }
  const taken = new Set(hues.values())
  while (taken.size < palette.length && taken.has(palette[index % palette.length])) index++
  const color = palette[index % palette.length]
  hues.set(source.id, color)
  return color
}

function svgElement(tag, parent, className) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag)
  element.setAttribute('class', className)
  parent.append(element)
  return element
}

function liftOff(bird, immediate = false) {
  if (!bird || !airborne.delete(bird)) return
  const delay = bird.classList.contains('calm') && !immediate ? 700 : 0
  if (delay) setTimeout(() => bird.classList.add('away'), delay)
  else bird.classList.add('away')
  setTimeout(() => bird.remove(), delay + 450)
}

function carrier() {
  const bird = svgElement('g', byId('flights'), 'rt-flier')
  const shape = byId('flier').cloneNode(true)
  shape.removeAttribute('id')
  bird.append(shape)
  bird.classList.toggle('calm', reducedMotion.matches)
  bird.setAttribute('visibility', 'hidden')
  airborne.add(bird)
  return bird
}

function pulse(node, name) {
  if (!node || reducedMotion.matches) return
  if (node.classList.contains(name)) {
    node.classList.remove(name)
    void node.offsetWidth
  }
  node.classList.add(name)
  node.onanimationend = event => {
    if (event.target === node) node.classList.remove(name)
  }
}

function pathFor(key, geometry) {
  let path = paths.get(key)
  if (!path) {
    path = svgElement('path', wires, 'wire')
    paths.set(key, path)
  }
  if (path.getAttribute('d') !== geometry) {
    path.setAttribute('d', geometry)
    path.distance = path.getTotalLength()
  }
  return path
}

function connect(left, top, right, bottom) {
  const middle = (left + right) / 2
  return `M${left} ${top} C${middle} ${top} ${middle} ${bottom} ${right} ${bottom}`
}

function layout() {
  if (!shown()) return
  const bounds = wires.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  function box(node) {
    const rect = node.getBoundingClientRect()
    const left = rect.left - bounds.left + (rect.width - node.offsetWidth) / 2
    const top = rect.top - bounds.top + (rect.height - node.offsetHeight) / 2
    return { left, top, right: left + node.offsetWidth, bottom: top + node.offsetHeight,
      centerX: left + node.offsetWidth / 2, centerY: top + node.offsetHeight / 2 }
  }
  const center = box(hub)
  const low = box(byId('agents')).bottom
  const vertical = getComputedStyle(byId('models')).gridColumnStart === '1'
  const across = (8 * (center.top - 8) - 2 * center.centerY) / 6
  const corner = `${center.left} ${center.bottom}`
  const arc = vertical
    ? `C${corner} ${corner} ${center.centerX} ${center.bottom}`
    : `C${center.left} ${across} ${center.right} ${across} ${center.right} ${center.centerY}`
  hubArc = pathFor('arc', `M${center.left} ${center.centerY} ${arc}`)
  hubArc.classList.add('via')
  const present = new Set(['arc'])
  function drawWire(key, geometry, color, live) {
    present.add(key)
    const path = pathFor(key, geometry)
    path.style.setProperty('--agent', color)
    path.classList.toggle('live', live)
  }
  for (const [key, agent] of agentCards) {
    const gate = box(agent.querySelector('.gate'))
    const viewport = box(agent.querySelector('.sessions'))
    const color = hues.get(key)
    const link = connect(gate.centerX, gate.centerY, center.left, center.centerY)
    drawWire(key, link, color, agent.classList.contains('busy'))
    for (const session of agent.querySelectorAll('.session')) {
      const rect = box(session)
      const live = session.classList.contains('busy')
      if (!live && (rect.centerY < viewport.top || rect.centerY > viewport.bottom)) continue
      const anchor = Math.max(viewport.top + 3, Math.min(viewport.bottom - 3, rect.centerY))
      const branch = connect(rect.right, anchor, gate.centerX, gate.centerY)
      drawWire(session.dataset.key, branch, color, live)
    }
  }
  for (const [key, node] of modelCards) {
    const rect = box(node)
    let geometry
    if (vertical) {
      const lane = rect.left - 12
      const turn = Math.max(center.bottom, low - 8)
      geometry = `M${center.centerX} ${center.bottom} L${center.centerX} ${turn}` +
        ` C${center.centerX} ${turn + 22} ${lane} ${turn + 2} ${lane} ${turn + 24}` +
        ` L${lane} ${rect.centerY - 10} Q${lane} ${rect.centerY} ${rect.left} ${rect.centerY}`
    } else {
      geometry = connect(center.right, center.centerY, rect.left, rect.centerY)
    }
    drawWire(key, geometry, node.style.getPropertyValue('--agent'), node.classList.contains('busy'))
    const inset = Math.min(34, (rect.right - rect.left) / 2)
    paths.get(key).perch = { x: rect.left + inset, y: rect.top - 6.4, span: rect.right - rect.left - 2 * inset }
  }
  for (const [key, path] of paths) {
    if (present.has(key)) continue
    path.remove()
    paths.delete(key)
  }
  for (const trip of trips.values()) {
    if (trip.phase === 'held' || trip.phase === 'waiting') position(trip, 1)
  }
  if (lockedCard && !lockedCard.isConnected) lockHighlight(null)
  else if (hoveredCard) highlightRoutes(hoveredCard.isConnected ? hoveredCard : null)
  schedule()
}

function choosePerch(path) {
  const { span } = path.perch
  let rightmost = -1
  for (const other of trips.values()) {
    if (other.landingRatio == null || paths.get(targetKey(other.target)) !== path) continue
    rightmost = Math.max(rightmost, other.landingRatio * path.perch.span)
  }
  if (rightmost < 0) return 0
  const width = 31
  const minimum = width * .3
  const available = Math.min(width * 2, span - rightmost)
  if (available < minimum) return Math.random() * span
  return rightmost + minimum + Math.random() * (available - minimum)
}

function position(trip, fraction) {
  const incoming = paths.get(trip.source)
  const outgoing = paths.get(targetKey(trip.target))
  let legs
  switch (trip.phase) {
    case 'exit': case 'enter': legs = [paths.get(sessionKey(trip.route.source))]; break
    case 'routing': case 'fromHub': legs = [incoming]; break
    case 'waiting': legs = trip.index < 0 ? [incoming] : [outgoing]; break
    case 'forward': legs = [hubArc, outgoing]; break
    case 'retry': case 'held': case 'landing': case 'pickup': legs = [outgoing]; break
    default: legs = [incoming, hubArc, outgoing]
  }
  if (legs.some(path => !path?.distance)) return
  const length = legs.reduce((sum, leg) => sum + leg.distance, 0)
  const returning = isReturning(trip.phase) || (trip.phase === 'waiting' && trip.index >= 0)
  function pointAt(distance) {
    let remaining = returning ? length - distance : distance
    for (const path of legs) {
      if (remaining <= path.distance) return path.getPointAtLength(Math.max(0, remaining))
      remaining -= path.distance
    }
    return legs.at(-1).getPointAtLength(legs.at(-1).distance)
  }
  const edge = Math.min(6, length / 4)
  const fromGate = ['out', 'routing', 'enter'].includes(trip.phase)
  const toGate = ['exit', 'back', 'fromHub'].includes(trip.phase)
  const start = fromGate ? 0 : edge
  const resting = ['landing', 'held', 'pickup'].includes(trip.phase)
  const distance = resting ? length - edge : start + fraction * (length - start - (toGate ? 0 : edge))
  const point = pointAt(distance)
  if (trip.ballOffset && (resting || ['out', 'forward', 'back', 'retry'].includes(trip.phase))) {
    const remaining = returning ? distance : length - distance
    point.y += trip.ballOffset * Math.max(0, 1 - remaining / 80)
  }
  trip.dot.setAttribute('cx', point.x)
  trip.dot.setAttribute('cy', point.y)
  trip.dot.removeAttribute('visibility')
  if (!airborne.has(trip.bird)) return
  if (resting) {
    const progress = trip.phase === 'pickup' ? 1 - fraction : fraction
    const rise = Math.sin(Math.PI * progress)
    const perch = outgoing.perch
    const startX = point.x + (trip.phase === 'pickup' ? 22 : -22)
    if (trip.landingRatio == null && perch.span > 0) {
      trip.landingRatio = choosePerch(outgoing) / perch.span
    }
    const landingX = perch.x + (trip.landingRatio ?? 0) * perch.span
    const centerX = startX + (landingX - startX) * progress
    const centerY = point.y + (perch.y - point.y) * progress - 18 * rise
    const facing = trip.phase !== 'pickup' && progress < .8 ? 1 : -1
    trip.bird.removeAttribute('visibility')
    trip.bird.setAttribute('transform', `translate(${centerX} ${centerY}) scale(${facing} 1) translate(22 0)`)
    return
  }
  const before = pointAt(distance - 3)
  const after = pointAt(distance + 3)
  const deltaX = after.x - before.x
  const deltaY = after.y - before.y
  const flip = deltaX < 0
  const angle = Math.max(-24, Math.min(24, Math.atan2(deltaY, Math.abs(deltaX)) * 180 / Math.PI))
  trip.angle = trip.flip !== flip ? angle : trip.angle + (angle - trip.angle) * 0.12
  trip.flip = flip
  trip.bird.removeAttribute('visibility')
  trip.bird.setAttribute('transform', `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)}) scale(${flip ? -1 : 1} 1) rotate(${trip.angle.toFixed(1)})`)
}

function isReturning(phase) {
  return phase === 'back' || phase === 'retry' || phase === 'fromHub' || phase === 'enter'
}

function pickFlightSpeed() {
  const speeds = [0.8, 0.9, 1, 1.1, 1.2]
  const used = new Set(Array.from(trips.values(), trip => trip.speed))
  const available = speeds.filter(speed => !used.has(speed))
  if (!available.length) return 0.8 + Math.random() * 0.4
  return available[Math.floor(Math.random() * available.length)]
}

function depart(trip, phase, duration) {
  const returning = isReturning(phase)
  if (phase === 'out' || phase === 'forward') {
    const key = targetKey(trip.target)
    const concurrent = [...trips.values()].some(other => other !== trip && targetKey(other.target) === key)
    trip.offsetTween = null
    trip.ballOffset = perchEnabled && concurrent ? Math.random() * 32 - 16 : 0
  }
  trip.phase = phase
  trip.start = performance.now()
  trip.duration = reducedMotion.matches ? 0 : duration / trip.speed
  trip.flip = undefined
  trip.dot.setAttribute('r', returning && !trip.failed && phase !== 'retry' ? 4 : 4.5)
  trip.dot.setAttribute('class', 'pkt')
  if (returning) {
    trip.dot.classList.add('back')
    if (trip.failed || phase === 'retry') {
      trip.dot.classList.add('err')
      if (phase === 'back' || phase === 'retry') pulse(modelCards.get(targetKey(trip.target)), 'hit')
    }
  }
  byId('flights').append(trip.dot)
  trip.bird ??= carrier()
  trip.bird.classList.remove('perched')
  trip.bird.style.setProperty('--agent', trip.dot.style.getPropertyValue('--agent'))
}

function hop(trip, phase) {
  trip.phase = phase
  trip.start = performance.now()
  trip.duration = reducedMotion.matches ? 0 : 420
  trip.bird.classList.remove('perched')
}

function advance(trip) {
  const route = trip.route
  const next = route.attempts[trip.index + 1]
  if (trip.phase === 'waiting' && next) {
    trip.index++
    trip.target = next.target
    pulse(hub, 'tick')
    depart(trip, 'forward', 900)
  } else if (trip.phase === 'waiting' && route.done) {
    trip.failed = route.failed
    depart(trip, 'fromHub', 620)
  } else if (trip.phase === 'held') {
    const attempt = route.attempts[trip.index]
    if (next || route.done || (attempt?.done && attempt.failed)) {
      if (trip.bird) hop(trip, 'pickup')
      else returnFromModel(trip)
    }
  }
}

function removeTrip(trip) {
  liftOff(trip.bird, true)
  trip.dot.remove()
  trips.delete(trip.id)
}

function returnFromModel(trip) {
  trip.landingRatio = undefined
  const attempt = trip.route.attempts[trip.index]
  if (trip.route.attempts[trip.index + 1] || (attempt?.retry && !trip.route.done)) {
    depart(trip, 'retry', 620)
  } else {
    trip.failed = trip.route.failed || attempt?.failed
    depart(trip, 'back', trip.failed ? 1350 : 1400)
  }
}

function arrive(trip) {
  if (trip.phase === 'pickup') return returnFromModel(trip)
  if (trip.phase === 'exit') {
    pulse(agentCards.get(trip.source)?.querySelector('.gate'), 'tick')
    if (trip.index >= 0) depart(trip, 'out', 1400)
    else depart(trip, 'routing', 620)
    return
  }
  if (trip.phase === 'back' || trip.phase === 'fromHub') {
    pulse(agentCards.get(trip.source)?.querySelector('.gate'), 'tick')
    depart(trip, 'enter', 400)
    return
  }
  if (trip.phase === 'enter' || trip.phase === 'retry') {
    liftOff(trip.bird)
    trip.bird = null
  }
  if (trip.phase === 'enter') {
    pulse(sessionCards.get(sessionKey(trip.route.source)), 'tick')
    removeTrip(trip)
    return
  }
  if (trip.phase === 'routing' || trip.phase === 'retry') {
    trip.phase = 'waiting'
    pulse(hub, 'tick')
  } else if (trip.phase === 'landing') {
    trip.phase = 'held'
    trip.flip = undefined
    trip.bird.classList.add('perched')
  } else {
    trip.dot.classList.add('held')
    byId('held').append(trip.dot)
    if (perchEnabled) hop(trip, 'landing')
    else {
      liftOff(trip.bird)
      trip.bird = null
      trip.phase = 'held'
    }
  }
  advance(trip)
}

function moving(trip) {
  return trip.phase !== 'held' && trip.phase !== 'waiting'
}

function animate(now) {
  frame = 0
  if (!shown()) return
  let changed = false
  for (const trip of trips.values()) {
    if (trip.offsetTween) {
      const { start, from, to } = trip.offsetTween
      const remaining = Math.max(0, Math.min(1, 1 - (now - start) / 200))
      trip.ballOffset = to + (from - to) * remaining ** 3
      if (!remaining) trip.offsetTween = null
      if (!moving(trip)) position(trip, 1)
    }
    if (!moving(trip)) continue
    const progress = trip.duration ? Math.min(1, Math.max(0, (now - trip.start) / trip.duration)) : 1
    position(trip, (1 - Math.cos(Math.PI * progress)) / 2)
    if (progress === 1) {
      arrive(trip)
      changed = true
    }
  }
  if (changed) drawCards()
  else schedule()
}

function slowTick() {
  const now = performance.now()
  wires.style.setProperty('--dash', `${-(now % 700) / 700 * 8}px`)
  byId('held').style.opacity = 1 - 0.55 * (1 - Math.cos(2 * Math.PI * (now % 1200) / 1200)) / 2
}

function schedule() {
  if (!frame && [...trips.values()].some(trip => moving(trip) || trip.offsetTween)) frame = requestAnimationFrame(animate)
  if (!trips.size || reducedMotion.matches) {
    clearInterval(slowTimer)
    slowTimer = 0
    wires.style.removeProperty('--dash')
    byId('held').style.removeProperty('opacity')
  } else if (!slowTimer) {
    slowTick()
    slowTimer = setInterval(slowTick, 1000 / 15)
  }
}

function stopFlights() {
  cancelAnimationFrame(frame)
  frame = 0
  trips.clear()
  airborne.clear()
  byId('flights').replaceChildren()
  byId('foreground').replaceChildren()
  byId('held').replaceChildren()
  for (const path of paths.values()) path.classList.remove('live')
  for (const node of board.querySelectorAll('.tick, .hit')) node.classList.remove('tick', 'hit')
  schedule()
}

function startTrip(route) {
  const { id, source, attempts } = route
  const dot = svgElement('circle', byId('flights'), 'pkt')
  dot.setAttribute('visibility', 'hidden')
  dot.style.setProperty('--agent', sourceColor(source))
  const trip = { id, source: source.id, target: attempts[0]?.target || route.target,
    index: attempts.length ? 0 : -1, route, dot, speed: pickFlightSpeed() }
  trips.set(id, trip)
  depart(trip, 'exit', 400)
  return trip
}

function updateTrips(changes) {
  const started = new Set()
  for (const route of changes) {
    const key = sessionKey(route.source)
    if (!sessionCards.has(key)) {
      const previous = trips.get(route.id)
      if (previous) removeTrip(previous)
      continue
    }
    const trip = trips.get(route.id)
    if (!trip) {
      if (!route.fresh && route.done) continue
      startTrip(route)
      started.add(key)
    } else {
      trip.route = route
      trip.source = route.source.id
      trip.dot.style.setProperty('--agent', sourceColor(route.source))
      const attempt = route.attempts[trip.index]
      if (attempt) trip.target = attempt.target
    }
  }
  for (const trip of trips.values()) {
    if (!sessionCards.has(sessionKey(trip.route.source)) || (!trip.route.done && !routes.has(trip.id))) removeTrip(trip)
    else advance(trip)
  }
  for (const route of routes.values()) {
    const key = sessionKey(route.source)
    if (route.done || trips.has(route.id) || !sessionCards.has(key)) continue
    startTrip(route)
    started.add(key)
  }
  for (const key of started) {
    const card = sessionCards.get(key)
    const list = card.parentElement
    const viewport = list.getBoundingClientRect()
    const rect = card.getBoundingClientRect()
    if (!drag && rect.top < viewport.top) list.scrollTop += rect.top - viewport.top
    else if (!drag && rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom
    pulse(card, 'tick')
  }
  drawCards()
}
