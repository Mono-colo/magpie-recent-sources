function showStatus(language, failed = false) {
  const text = flowMessages(language)
  document.documentElement.lang = text.locale
  document.title = text.title
  document.querySelector('p').textContent = failed ? text.openFailed : text.opening
}

let theme = window.magpie?.theme
showStatus(theme?.lang)
async function openPage() {
  const initial = await magpie.ready
  theme = magpie.theme || initial || {}
  showStatus(theme.lang)
  magpie.onTheme?.(updated => {
    theme = updated
    showStatus(theme.lang, failed)
  })
  const options = await magpie.options?.get?.()
  const configured = Number(options?.port)
  const port = Number.isInteger(configured) && configured > 0 && configured <= 65535 ? configured : 34779
  const target = new URL(magpie.service || `http://127.0.0.1:${port}/`)
  target.searchParams.set('theme', theme.dark ? 'dark' : 'light')
  target.searchParams.set('lang', flowLocale(theme.lang))
  if (theme.tokens) target.hash = new URLSearchParams(theme.tokens).toString()
  location.replace(target.href)
}

let failed = false
openPage().catch(() => {
  failed = true
  showStatus(theme?.lang, true)
})
