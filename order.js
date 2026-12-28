let cardOrder = {}
const pendingOrders = new Map()
let orderWrites = Promise.resolve()
let drag = null

function savedKeys(scope) {
  return pendingOrders.get(scope) || cardOrder[scope] || []
}

function applyOrder(items, scope, keyOf) {
  const keys = savedKeys(scope)
  if (!keys.length) return items
  const present = new Map(items.map(item => [keyOf(item), item]))
  const ranked = keys.filter(key => present.has(key))
  const known = new Set(ranked)
  let position = 0
  return items.map(item => known.has(keyOf(item)) ? present.get(ranked[position++]) : item)
}

function saveOrder(list) {
  const scope = list.id === 'agents' ? 'sources' : list.id || list.closest('.agent').dataset.key
  const visible = Array.from(list.children, card => card.dataset.key)
  const previous = savedKeys(scope)
  const known = new Set(previous)
  const slots = [...visible.filter(key => !known.has(key)), ...previous]
  const displayed = new Set(visible)
  let index = 0
  const keys = slots.map(key => displayed.has(key) ? visible[index++] : key)
  pendingOrders.set(scope, keys)
  render(connected)
  orderWrites = orderWrites.then(async () => {
    if (pendingOrders.get(scope) !== keys) return
    const url = new URL(stateUrl)
    url.searchParams.set('order', scope)
    try {
      const response = await fetch(url, {
        method: 'POST', body: JSON.stringify(keys), credentials: 'omit', signal: AbortSignal.timeout(5000)
      })
      if (response.status === 410) return location.reload()
      if (!response.ok) throw new Error('Order update failed')
      mergeHistory(await response.json())
      byId('visibilityError').hidden = true
    } catch {
      const error = byId('visibilityError')
      error.textContent = '无法保存卡片顺序，请重试。'
      error.hidden = false
    } finally {
      if (pendingOrders.get(scope) === keys) pendingOrders.delete(scope)
      render(connected)
    }
  })
}

function scrollOnDrag(list, pointerY) {
  const page = !list.classList.contains('sessions')
  const viewport = list.getBoundingClientRect()
  const top = page ? 0 : Math.max(viewport.top, 0)
  const bottom = page ? innerHeight : Math.min(viewport.bottom, innerHeight)
  const scroll = page ? document.scrollingElement : list
  const before = scroll.scrollTop
  const edge = 28
  if (pointerY < top + edge) scroll.scrollTop -= Math.min(14, top + edge - pointerY)
  else if (pointerY > bottom - edge) scroll.scrollTop += Math.min(14, pointerY - bottom + edge)
  return before !== scroll.scrollTop
}

const slides = new Map()
let slideFrame = 0

function stopSlide(card) {
  if (slides.delete(card)) card.style.removeProperty('transform')
}

function updateSlides(now) {
  for (const [card, slide] of slides) {
    const progress = Math.max(0, now - slide.start) / 180
    if (progress >= 1 || reducedMotion.matches || !card.isConnected) {
      stopSlide(card)
      continue
    }
    slide.offset = slide.distance * (1 - progress) ** 3
    card.style.transform = `translateY(${slide.offset}px)`
  }
  layout()
  slideFrame = slides.size ? requestAnimationFrame(updateSlides) : 0
}

function slideFrom(card, top) {
  stopSlide(card)
  if (reducedMotion.matches || !card.isConnected) return
  const distance = top - card.getBoundingClientRect().top
  if (Math.abs(distance) < 0.5) return
  slides.set(card, { distance, offset: distance, start: performance.now() })
  card.style.transform = `translateY(${distance}px)`
  if (!slideFrame) slideFrame = requestAnimationFrame(updateSlides)
}

function moveCard() {
  const { card, list, pointerY, offset } = drag
  drag.frame = 0
  if (!card.isConnected) return endDrag(false)
  const scrolling = scrollOnDrag(list, pointerY)
  card.style.removeProperty('translate')
  const bounds = list.getBoundingClientRect()
  const top = Math.max(bounds.top, Math.min(pointerY - offset, bounds.bottom - card.offsetHeight))
  const down = top > card.getBoundingClientRect().top
  let neighbor = down ? card.nextElementSibling : card.previousElementSibling
  while (neighbor) {
    const rect = neighbor.getBoundingClientRect()
    const middle = rect.top - (slides.get(neighbor)?.offset ?? 0) + rect.height / 2
    if (down ? top + card.offsetHeight <= middle : top >= middle) break
    list.insertBefore(card, down ? neighbor.nextElementSibling : neighbor)
    slideFrom(neighbor, rect.top)
    neighbor = down ? card.nextElementSibling : card.previousElementSibling
  }
  card.style.translate = `0 ${top - card.getBoundingClientRect().top}px`
  layout()
  if (scrolling) drag.frame = requestAnimationFrame(moveCard)
}

function endDrag(commit) {
  if (!drag) return
  const { card, list, next, pointerId, frame } = drag
  drag = null
  cancelAnimationFrame(frame)
  if (board.hasPointerCapture(pointerId)) board.releasePointerCapture(pointerId)
  document.body.classList.remove('sorting')
  const top = card.getBoundingClientRect().top
  const returning = new Map()
  if (!commit) {
    for (const sibling of list.children) returning.set(sibling.dataset.key, sibling.getBoundingClientRect().top)
  }
  card.classList.remove('dragging')
  card.style.removeProperty('translate')
  if (commit && card.isConnected && card.nextElementSibling !== next) saveOrder(list)
  else {
    previous = ''
    render(connected)
  }
  if (commit) slideFrom(card, top)
  else {
    for (const sibling of list.children) {
      if (returning.has(sibling.dataset.key)) slideFrom(sibling, returning.get(sibling.dataset.key))
    }
  }
  layout()
}

function enableOrdering() {
  const container = board
  container.addEventListener('pointerdown', event => {
    const grip = event.target.closest('.grip')
    if (!grip || drag || !event.isPrimary || event.button !== 0) return
    const card = grip.closest('.session, .agent, .model')
    if (card.matches(':only-child')) return
    event.preventDefault()
    clearHover()
    grip.focus({ preventScroll: true })
    card.classList.remove('tick', 'hit')
    const offset = event.clientY - card.getBoundingClientRect().top
    stopSlide(card)
    card.style.translate = `0 ${event.clientY - offset - card.getBoundingClientRect().top}px`
    drag = { card, list: card.parentElement, next: card.nextElementSibling, pointerId: event.pointerId,
      pointerY: event.clientY, offset, frame: 0 }
    container.setPointerCapture(event.pointerId)
    card.classList.add('dragging')
    document.body.classList.add('sorting')
  })
  container.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.pointerId) return
    drag.pointerY = event.clientY
    if (!drag.frame) drag.frame = requestAnimationFrame(moveCard)
  })
  container.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.pointerId) return
    if (drag.frame) {
      cancelAnimationFrame(drag.frame)
      drag.pointerY = event.clientY
      moveCard()
    }
    endDrag(true)
  })
  container.addEventListener('lostpointercapture', event => {
    if (event.pointerId === drag?.pointerId) endDrag(false)
  })
  window.addEventListener('blur', () => endDrag(false))
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') return endDrag(false)
    if (drag || !event.target.matches('.grip') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const card = event.target.closest('.session, .agent, .model')
    if (card.matches(':only-child')) return
    event.preventDefault()
    const down = event.key === 'ArrowDown'
    const neighbor = down ? card.nextElementSibling : card.previousElementSibling
    if (!neighbor) return
    const list = card.parentElement
    list.insertBefore(card, down ? neighbor.nextElementSibling : neighbor)
    saveOrder(list)
    event.target.focus({ preventScroll: true })
    card.scrollIntoView({ block: 'nearest' })
  })
}
