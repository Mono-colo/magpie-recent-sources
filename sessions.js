export function sessionKey(source, sessionId = source.sessionId) {
  return source.id + ':' + (sessionId || '')
}

function activityTime(row) {
  return row.ended ?? row.lastStarted ?? row.time
}

function titleTime(row) {
  return row.sessionTitle ? row.fallbackTitleAt ?? activityTime(row) : -Infinity
}

export function sessionTitleFields(latest, other) {
  if (titleTime(other) > titleTime(latest)) {
    return { sessionTitle: other.sessionTitle, fallbackTitleAt: titleTime(other) }
  }
  return { sessionTitle: latest.sessionTitle, fallbackTitleAt: latest.fallbackTitleAt }
}

export function mergeSession(sessions, row, key = sessionKey(row)) {
  const previous = sessions.get(key)
  if (!previous) {
    sessions.set(key, row)
    return
  }
  const latest = activityTime(row) >= activityTime(previous) ? row : previous
  const older = latest === row ? previous : row
  sessions.set(key, {
    ...latest,
    ...sessionTitleFields(latest, older),
    folder: latest.folder || older.folder,
    firstStarted: Math.min(previous.firstStarted, row.firstStarted),
    lastStarted: Math.max(previous.lastStarted, row.lastStarted)
  })
}

export function localCodex(source) {
  return source.agent === 'codex' && !source.ip && !source.forwarded && source.sessionId
}

export function parentOf(instance, source, links = instance.history.parentLinks) {
  if (source.agent !== 'codex' || !source.sessionId) return
  const parents = localCodex(source) ? instance.codex.parents : null
  const lookup = sessionId => links.get(sessionKey(source, sessionId)) || parents?.get(sessionId)
  let parent = lookup(source.sessionId)
  if (!parent) return
  const visited = new Set([source.sessionId])
  while (!visited.has(parent.sessionId)) {
    visited.add(parent.sessionId)
    const next = lookup(parent.sessionId)
    if (!next) return parent
    parent = next
  }
}

function resolveParent(instance, source, links) {
  const parent = parentOf(instance, source, links)
  if (!parent) return source
  return {
    ...source,
    originalSessionId: source.originalSessionId || source.sessionId,
    sessionId: parent.sessionId,
    sessionLabel: parent.sessionLabel,
    sessionTitle: parent.sessionTitle || '',
    fallbackTitleAt: parent.fallbackTitleAt ?? parent.time
  }
}

function useIndexedTitle(instance, row) {
  if (!localCodex(row) || (row.sessionTitle && row.fallbackTitleAt === undefined)) return row
  const title = instance.codex.titles.get(row.sessionId)
  return title ? { ...row, sessionTitle: title, fallbackTitleAt: undefined } : row
}

function sessionIdentity(source) {
  const { sessionId, sessionLabel, sessionTitle } = source
  return { sessionId, sessionLabel, sessionTitle }
}

function countSince(batches, cutoff) {
  let count = 0
  for (const times of batches) {
    if (times.at(-1) <= cutoff) continue
    count += times[0] > cutoff ? times.length : countRange(times, cutoff)
  }
  return count
}

function countRange(times, cutoff) {
  let left = 0
  let right = times.length
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (times[middle] <= cutoff) left = middle + 1
    else right = middle
  }
  return times.length - left
}

export function sessionCatalog(instance, now = Date.now()) {
  const { sessions, parents, sources, times, modelTimes } = instance.history.records(now)
  const cutoff = now - instance.minutes * 60000
  const counts = new Map()
  const completed = new Map()
  const latestStarts = new Map()
  const associated = new Map()
  const routeSources = {}
  function resolve(source) {
    const row = resolveParent(instance, source, parents)
    if (row.originalSessionId && row.originalSessionId !== row.sessionId) {
      associated.set(sessionKey(row, row.originalSessionId), row)
    }
    return row
  }

  for (const [key, record] of sessions) {
    const row = resolve(record)
    const groupKey = sessionKey(row)
    counts.set(groupKey, (counts.get(groupKey) || 0) + countSince(times.get(key), cutoff))
    mergeSession(completed, row, groupKey)
  }
  const all = new Map(completed)
  for (const [id, source] of sources) {
    const row = resolve(source)
    routeSources[id] = row
    if (!row.ended) mergeSession(all, row)
  }
  for (const [key, row] of all) {
    latestStarts.set(key, row.lastStarted)
    latestStarts.set(row.id, Math.max(latestStarts.get(row.id) ?? 0, row.lastStarted))
    all.set(key, useIndexedTitle(instance, row))
  }
  for (const [id, row] of Object.entries(routeSources)) {
    const group = all.get(sessionKey(row))
    routeSources[id] = { ...sessionIdentity(group), firstStarted: group.firstStarted, folder: group.folder || '',
      counted: row.loggedAt > cutoff }
  }
  for (const [key, link] of parents) {
    if (!associated.has(key)) resolve(link)
  }
  const aliases = {}
  for (const [key, row] of associated) {
    const group = all.get(sessionKey(row)) || useIndexedTitle(instance, row)
    aliases[key] = sessionIdentity(group)
  }
  const recent = [...completed.values()]
    .filter(row => row.ended > cutoff)
    .map(row => ({ ...useIndexedTitle(instance, row), requestCount: counts.get(sessionKey(row)) }))
    .sort((left, right) => right.ended - left.ended)
  const modelCounts = {}
  for (const [key, values] of modelTimes) {
    const count = countSince(values, cutoff)
    if (count) modelCounts[key] = count
  }
  return { recent, routeSources, latestStarts, aliases, modelCounts }
}
