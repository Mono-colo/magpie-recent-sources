import assert from 'node:assert/strict'
import { mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SourceHistory, routeForDisplay } from '../sources.js'
import { sessionCatalog, sessionKey } from '../sessions.js'

const now = Date.now()
const minutesAgo = minutes => now - minutes * 60_000
const timestamp = minutes => new Date(minutesAgo(minutes)).toISOString()

function fixture() {
  return { history: new SourceHistory(), codex: { titles: new Map(), parents: new Map() }, minutes: 30 }
}

function usage(session, minutes, fields = {}) {
  return { agent: 'codex', ep: 'api', session, t: timestamp(minutes), ...fields }
}

function trace(session, minutes, fields = {}) {
  return routeForDisplay({ agent: 'codex', id: '101', session, time: timestamp(minutes), done: true, ...fields })
}

function receive(state, ...routes) {
  state.history.associate(routes, routes.map(route => route.id))
}

function parentLog(parent, title, minutes) {
  return usage('side', minutes, { route_id: 101, kind: 'tui_side_chat', parent_session: parent, parent_session_title: title })
}

const main = trace('main', 1).source
const side = trace('side', 1).source

for (const order of ['trace first', 'log first', 'interleaved']) {
  test(order + ' / multiple updates, replacement and removed log', () => {
    const state = fixture()
    const route = trace('side', 3, { kind: 'tui_side_chat', agentHost: 'T3 Code', sessionTitle: 'Side' })
    const raw = structuredClone(route)
    if (order === 'trace first') receive(state, route)
    state.history.remember(parentLog('main', 'Older', 4))
    if (order === 'interleaved') receive(state, route)
    sessionCatalog(state, now)
    state.history.remember(parentLog('main', 'Current', 2))
    if (order === 'log first') receive(state, route)
    const first = sessionCatalog(state, now)
    assert.deepEqual(first.recent.map(row => row.sessionTitle), ['Current'])
    assert.equal(first.routeSources[101].sessionTitle, 'Current')
    assert.equal(first.aliases[sessionKey(route.source)].sessionId, main.sessionId)
    assert.equal(first.aliases[sessionKey(side)], undefined)
    state.history.reset()
    const cleared = sessionCatalog(state, now)
    assert.equal(cleared.routeSources[101].sessionId, side.sessionId)
    assert.equal(cleared.routeSources[101].sessionTitle, 'Side')
    state.history.remember(parentLog('new-root', 'Replacement', 1))
    const replaced = sessionCatalog(state, now)
    assert.equal(replaced.routeSources[101].sessionId, trace('new-root', 1).source.sessionId)
    assert.deepEqual(replaced.recent.map(row => row.sessionTitle), ['Replacement'])
    assert.deepEqual(route, raw)
  })
}

test('only an independently supplied live link survives a log reset', () => {
  const state = fixture()
  const remote = { client: '10.0.0.10', kind: 'agent_job' }
  receive(state, trace('side', 4, { ...remote, parentSession: 'main', parentSessionTitle: 'Live parent' }))
  state.history.reset()
  receive(state, trace('side', 1, { ...remote, id: '102', done: false }))
  const result = sessionCatalog(state, now)
  assert.equal(result.routeSources[102].sessionId, main.sessionId)
  assert.equal(result.routeSources[102].sessionTitle, 'Live parent')
})

for (const minutes of [5, 1440]) {
  test('newer explicit name wins over an older fallback / ' + minutes + ' min', () => {
    const state = fixture()
    state.minutes = minutes
    state.history.remember(usage('main', 10, { session_title: 'Old' }))
    state.history.remember(usage('main', 1))
    receive(state, trace('main', 2, { sessionTitle: 'Renamed' }))
    const [row] = sessionCatalog(state, now).recent
    assert.equal(row.sessionTitle, 'Renamed')
    assert.equal(row.ended, minutesAgo(1))
    assert.equal(row.fallbackTitleAt, minutesAgo(2))
  })
}

test('parent title and order survive 24h to 5min and back', () => {
  const state = fixture()
  state.codex.parents.set(side.sessionId, { sessionId: main.sessionId, sessionLabel: main.sessionLabel })
  state.history.remember(usage('main', 10, { session_title: 'Original parent' }))
  state.history.remember(usage('side', 2, { session_title: 'Child', kind: 'subagent' }))
  for (const minutes of [1440, 5, 1440]) {
    state.minutes = minutes
    const { recent, aliases } = sessionCatalog(state, now)
    assert.equal(recent.length, 1)
    assert.equal(recent[0].sessionTitle, 'Original parent')
    assert.equal(recent[0].firstStarted, minutesAgo(10))
    assert.equal(recent[0].ended, minutesAgo(2))
    assert.equal(aliases[sessionKey(side)].sessionTitle, 'Original parent')
  }
  state.codex.titles.set(main.sessionId, 'Indexed name')
  assert.equal(sessionCatalog(state, now).recent[0].sessionTitle, 'Indexed name')
})

test('concurrent requests converge on the same current title in either order', () => {
  const routes = [
    trace('main', 2, { done: false, sessionTitle: 'Previous' }),
    trace('main', 1, { done: false, sessionTitle: 'Current', id: '102' })
  ]
  for (const batch of [routes, [...routes].reverse()]) {
    const state = fixture()
    state.codex.titles.set(main.sessionId, 'Older indexed name')
    receive(state, ...batch)
    const { routeSources } = sessionCatalog(state, now)
    assert.deepEqual(Object.values(routeSources).map(row => row.sessionTitle), ['Current', 'Current'])
  }
})

test('trace-only history survives gateway eviction until the retention limit', () => {
  const state = fixture()
  receive(state, trace('main', 12, { sessionTitle: 'Trace only' }))
  receive(state)
  state.minutes = 5
  assert.equal(sessionCatalog(state, now).recent.length, 0)
  state.minutes = 1440
  assert.equal(sessionCatalog(state, now).recent[0].sessionTitle, 'Trace only')
  state.minutes = 10080
  assert.equal(sessionCatalog(state, now + 7 * 86400_000).recent.length, 0)
})

for (const loggedSession of ['side', '']) {
  test('a later log for ' + (loggedSession || 'an unknown session') + ' cannot redate a trace title', () => {
    const state = fixture()
    state.history.remember(usage(loggedSession, 1, { route_id: 101, session_title: 'Unrelated' }))
    receive(state,
      trace('side', 4, { kind: 'agent_job', parentSession: 'main', parentSessionTitle: 'Previous' }),
      trace('main', 2, { id: '102', sessionTitle: 'Renamed' }))
    const { recent } = sessionCatalog(state, now)
    assert.deepEqual(recent.map(row => row.sessionTitle), ['Renamed'])
    assert.equal(recent[0].ended, minutesAgo(1))
    assert.equal(recent[0].fallbackTitleAt, minutesAgo(2))
  })
}

test('later hosted requests reuse the child identity observed by the gateway', () => {
  const state = fixture()
  const host = { agentHost: 'T3 Code', kind: 'tui_side_chat' }
  state.history.remember({ ...parentLog('main', 'Parent', 2), session: 'log-alias' })
  receive(state, trace('side', 2, host), trace('side', 1, { ...host, id: '102', done: false }))
  const { routeSources } = sessionCatalog(state, now)
  assert.equal(routeSources[102].sessionId, main.sessionId)
  assert.equal(routeSources[102].sessionTitle, 'Parent')
})

test('untitled live requests keep their session folder', () => {
  const state = fixture()
  state.history.remember(usage('main', 2, { folder: 'D:/Code/Test' }))
  receive(state, trace('main', 1, { done: false }))
  assert.equal(sessionCatalog(state, now).routeSources[101].folder, 'Test')
})

test('a reset clears the log-only folder on existing live cards', () => {
  const state = fixture()
  receive(state, trace('side', 2, { done: false, kind: 'agent_job' }))
  state.history.remember({ ...parentLog('main', '', 2), folder: 'D:/Code/Test' })
  const card = sessionCatalog(state, now).routeSources[101]
  assert.equal(card.folder, 'Test')
  state.history.reset()
  Object.assign(card, JSON.parse(JSON.stringify(sessionCatalog(state, now).routeSources[101])))
  assert.equal(card.sessionId, side.sessionId)
  assert.ok(!card.folder)
})

test('rewriting and rotating the log updates a hosted trace and its later requests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'magpie-session-check-'))
  const log = join(directory, 'usage.jsonl')
  const rotated = join(directory, 'previous.jsonl')
  try {
    const state = fixture()
    const hosted = { agentHost: 'T3 Code', kind: 'tui_side_chat' }
    receive(state, trace('side', 3, hosted))
    const followUp = trace('side', 1, { ...hosted, id: '102', done: false })
    receive(state, followUp)
    for (const title of ['Initial', 'Renamed', 'Renamed again', 'Final']) {
      await writeFile(log, JSON.stringify(parentLog('main', title, 2)) + '\n')
      await state.history.refresh(log)
      const { recent, routeSources } = sessionCatalog(state, now)
      assert.equal(recent[0].sessionTitle, title)
      assert.equal(routeSources[102].sessionTitle, title)
    }
    await rename(log, rotated)
    await writeFile(log, '')
    await state.history.refresh(log)
    const { recent, routeSources } = sessionCatalog(state, now)
    assert.equal(recent[0].sessionId, side.sessionId)
    assert.equal(routeSources[102].sessionId, side.sessionId)
    assert.equal(routeSources[102].sessionTitle, '')
  } finally {
    await rm(log, { force: true })
    await rm(rotated, { force: true })
    await rmdir(directory)
  }
})
