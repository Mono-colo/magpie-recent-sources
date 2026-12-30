function flowLocale(language) {
  for (const candidate of [language, ...(navigator.languages || []), navigator.language]) {
    if (typeof candidate !== 'string' || !/^(zh|en)(-|$)/i.test(candidate)) continue
    try {
      return new Intl.Locale(candidate).language === 'zh' ? 'zh-CN' : 'en'
    } catch {}
  }
  return 'zh-CN'
}

function flowMessages(language) {
  const locale = flowLocale(language)
  const chinese = locale === 'zh-CN'
  const choose = (zh, en) => chinese ? zh : en ?? zh
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format
  const plural = new Intl.PluralRules(locale)
  const relative = new Intl.RelativeTimeFormat(locale)
  const date = new Intl.DateTimeFormat(locale, {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).format

  function quantity(count, zh, en) {
    const unit = chinese ? zh : plural.select(count) === 'one' ? en : en + 's'
    return number(count) + ' ' + unit
  }

  function duration(minutes) {
    if (!chinese && minutes === 60) return 'hour'
    if (minutes < 60) return quantity(minutes, '分钟', 'minute')
    if (minutes <= 1440) return quantity(minutes / 60, '小时', 'hour')
    return quantity(minutes / 1440, '天', 'day')
  }

  function phrase(zh, en, values) {
    return choose(zh, en).replace(/\{(\w+)\}/g, (_, key) => values[key])
  }

  const period = minutes => phrase('近 {duration}', 'Last {duration}', { duration: duration(minutes) })

  function elapsed(timestamp) {
    const seconds = Math.floor((Date.now() - timestamp) / 1000)
    if (seconds < 5) return choose('刚刚', 'Just now')
    if (seconds < 60) return relative.format(-seconds, 'second')
    if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), 'minute')
    if (seconds < 86400) return relative.format(-Math.floor(seconds / 3600), 'hour')
    return relative.format(-Math.floor(seconds / 86400), 'day')
  }

  const title = choose('请求流向', 'Request Flow')
  const requests = count => quantity(count, '次请求', 'request')
  const sessions = count => quantity(count, '个会话', 'session')
  const drag = (zh, en) => choose('拖动调整' + zh + '顺序，或按 ↑ ↓ 移动', 'Drag to reorder ' + en + ' or press ↑ or ↓')
  return {
    locale, title, number, date, period, elapsed, sessions,
    opening: choose('正在连接请求流向…', 'Connecting to Request Flow…'),
    openFailed: choose('连接失败，请重新打开「请求流向」。', 'Connection failed. Reopen Request Flow.'),
    connecting: choose('正在连接', 'Connecting'),
    range: choose('会话显示时长', 'Session time range'),
    perchMode: choose('动画 · 停驻', 'Animation · Perch'),
    classicMode: choose('动画 · 经典', 'Animation · Classic'),
    animationHelp: choose('切换停驻与经典飞行动画', 'Switch between perch and classic flight animations'),
    animationError: choose('动画设置保存失败，请重试', 'Could not save animation settings. Try again.'),
    rangeHelp: choose('从最后一次请求结束时开始计时', 'Time since the last request finished'),
    rangeError: choose('保存失败，请重试', 'Could not save the time range. Try again.'),
    orderError: choose('无法保存卡片顺序，请重试。', 'Could not save the card order. Try again.'),
    visibilityError: choose('无法保存显示设置，请重试。', 'Could not save visibility settings. Try again.'),
    routingMap: choose('实时路由', 'Live routing'),
    groupedSessions: choose('按请求来源分组的会话', 'Sessions grouped by request source'),
    models: choose('模型和供应商', 'Models and providers'),
    loading: choose('正在读取请求记录…', 'Loading request history…'),
    lastActivity: choose('最后活动', 'Last activity'),
    dragSource: drag('请求源', 'sources'),
    dragSession: drag('会话', 'sessions'),
    dragModel: drag('模型', 'models'),
    hideSourceHelp: choose('隐藏整个请求源，直到下一次请求', 'Hide this source until its next request'),
    hideSessionHelp: choose('隐藏到下一次请求', 'Hide until the next request'),
    restore: choose('恢复', 'Restore'),
    hide: choose('隐藏', 'Hide'),
    hideSource: choose('隐藏整个请求源', 'Hide source'),
    moveSource: choose('移动请求源', 'Move source'),
    moveSession: choose('移动会话', 'Move session'),
    moveModel: choose('移动模型', 'Move model'),
    wholeSource: choose('整个请求源', 'Entire source'),
    sessionsFor: name => chinese ? name + ' 的会话' : 'Sessions for ' + name,
    session: id => id ? choose('会话 ', 'Session ') + id : choose('未标识会话', 'Unidentified session'),
    hidden(sources, count) {
      const items = [sources && quantity(sources, '个请求源', 'source'), count && sessions(count)]
      return choose('已隐藏 ', 'Hidden · ') + items.filter(Boolean).join(choose('、', ', '))
    },
    total: (minutes, count) => phrase('近 {duration}累计 {requests}', '{requests} in the last {duration}', {
      duration: duration(minutes), requests: requests(count)
    }),
    allHidden: minutes => phrase('近 {duration}的会话均已隐藏。', 'All sessions from the last {duration} are hidden.', { duration: duration(minutes) }),
    noActivity: minutes => phrase('近 {duration}暂无活跃会话。', 'No active sessions in the last {duration}.', { duration: duration(minutes) }),
    agent: choose('你的 Agent', 'Your agent'),
    local: choose('本机', 'Local'),
    forwarded: choose('代理转发', 'Forwarded'),
    free: choose('免费 · 不花额度', 'Free · No quota used'),
    remaining: value => chinese ? '剩余 ' + value : value + ' remaining',
    used: value => chinese ? '已用 ' + value + '%' : value + '% used',
    quotaUnknown: choose('剩余额度未知', 'Quota unknown'),
    apiKey: choose('API 密钥', 'API key'),
    routing: choose('正在路由', 'Routing'),
    fast: choose('快速', 'Fast'),
    ultra: choose('极速', 'Ultra'),
    fallback: choose('备用', 'Fallback'),
    processing: choose('处理中', 'Processing'),
    processingMany: count => chinese ? '处理中 · ' + number(count) + ' 个请求' : 'Processing · ' + requests(count),
    retry: count => chinese ? '正在重试 · 第 ' + number(count) + ' 次' : 'Retry ' + number(count),
    failed: choose('请求失败', 'Request failed'),
    completed: choose('已完成', 'Completed'),
    streaming: choose('生成中', 'Generating'),
    waiting: choose('等待响应', 'Waiting for response'),
    active: choose('请求中', 'In progress'),
    latest: choose('以下为最新请求', 'Latest request'),
    firstToken: choose('首个 Token', 'Time to first token'),
    firstText: choose('首字延迟', 'Time to first text'),
    duration: choose('总耗时', 'Total duration'),
    input: choose('输入', 'Input'),
    output: choose('输出', 'Output'),
    tokens: count => quantity(count, 'Token', 'token'),
    idle: choose('空闲', 'Idle'),
    reconnecting: choose('重连中', 'Reconnecting'),
    offline: choose('网关离线，正在重连', 'Gateway offline. Reconnecting…'),
    historyUnavailable: choose('历史记录暂时不可用', 'History temporarily unavailable'),
    live: choose('实时更新', 'Live'),
    waitingGateway: choose('等待网关连接…', 'Waiting for the gateway…')
  }
}
