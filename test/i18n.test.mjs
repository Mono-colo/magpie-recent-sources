import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const browser = { languages: ['fr', 'en-GB'], language: 'zh-CN' }
const now = Date.now()
const { flowLocale, flowMessages } = runInNewContext(read('page/i18n.js') + '\n;({ flowLocale, flowMessages })', {
  navigator: browser, Date: { now: () => now }
})

test('Magpie locale takes priority, then supported browser preferences', () => {
  assert.equal(flowLocale('zh-Hant-TW'), 'zh-CN')
  assert.equal(flowLocale('en-US'), 'en')
  assert.equal(flowLocale('zh-!'), 'en')
  assert.equal(flowLocale(), 'en')
  browser.languages = ['de']
  assert.equal(flowLocale('auto'), 'zh-CN')
})

test('menu and page titles agree and template labels exist in both languages', () => {
  const { magpie } = JSON.parse(read('package.json'))
  const keys = [...read('view.html').matchAll(/data-(?:i18n|label|title)="([^"]+)"/g)]
  for (const [lang, title] of [['zh', '请求流向'], ['en', 'Request Flow']]) {
    const messages = flowMessages(lang)
    assert.equal(magpie.page.titles[lang], title)
    assert.equal(messages.title, title)
    for (const [, key] of keys) assert.ok(messages[key], key)
  }
})

test('session labels, request totals and elapsed time follow the page locale', () => {
  const en = flowMessages('en')
  const zh = flowMessages('zh')
  assert.equal(zh.session('abc'), '会话 abc')
  assert.equal(en.session('abc'), 'Session abc')
  assert.equal(zh.total(1440, 2), '近 24 小时累计 2 次请求')
  assert.equal(en.total(5, 0), '0 requests in the last 5 minutes')
  assert.equal(en.total(5, 1), '1 request in the last 5 minutes')
  assert.equal(en.period(60), 'Last hour')
  assert.equal(en.total(60, 2), '2 requests in the last hour')
  assert.equal(en.period(10080), 'Last 7 days')
  assert.equal(en.elapsed(now - 4999), 'Just now')
  assert.equal(en.elapsed(now - 5000), '5 seconds ago')
  assert.equal(en.elapsed(now - 59999), '59 seconds ago')
  assert.equal(en.elapsed(now - 60000), '1 minute ago')
})

test('UI messages, named placeholders and Chinese fallback', () => {
  const dictionary = read('page/i18n.js')
  const placeholders = value => value.match(/\{\w+\}/g)?.sort() || []
  for (const [, zh, en] of dictionary.matchAll(/phrase\('([^']+)', '([^']+)'/g)) {
    assert.deepEqual(placeholders(zh), placeholders(en), zh)
  }
  const keys = [...(read('view.js') + read('order.js')).matchAll(/labels\.(\w+)/g)]
  for (const language of ['zh', 'en']) {
    const messages = flowMessages(language)
    for (const [, key] of keys) assert.ok(messages[key], key)
  }
  const partial = dictionary.replace(", 'Just now'", '')
  assert.equal(runInNewContext(partial + "\nflowMessages('en').elapsed(Date.now())", { navigator: browser }), '刚刚')
})

test('manifest contains installable pages, icons and short market summaries', () => {
  const { main, magpie } = JSON.parse(read('package.json'))
  for (const file of [main, magpie.page.file, magpie.page.icon]) assert.ok(read(file))
  for (const language of ['zh', 'en']) {
    const summary = magpie.summary[language]
    assert.ok(summary && Buffer.byteLength(summary) <= 300)
    assert.doesNotMatch(summary, /[\r\n]/)
  }
  assert.match(magpie.icon, /^data:image\/svg\+xml,/)
})
