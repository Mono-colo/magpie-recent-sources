magpie.ready.then(async theme => {
  const options = await magpie.options?.get?.()
  const configured = Number(options?.port)
  const port = Number.isInteger(configured) && configured > 0 && configured <= 65535 ? configured : 34779
  const target = new URL(magpie.service || `http://127.0.0.1:${port}/`)
  target.searchParams.set('theme', theme.dark ? 'dark' : 'light')
  if (theme.tokens) target.hash = new URLSearchParams(theme.tokens).toString()
  location.replace(target.href)
}).catch(() => {
  document.querySelector('p').textContent = '连接失败，请重新打开「最近来源」。'
})
