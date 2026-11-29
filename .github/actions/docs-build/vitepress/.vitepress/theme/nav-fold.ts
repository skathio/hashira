// Folds the header's nav links into the site-name dropdown only when they do not fit the bar.
// lib/site-config.js gives a header with more than 2 nav entries both the links one by one and
// a dropdown holding them; custom.css shows one or the other from data-nav-fold on <html>.
// Here the links are laid out on their own, and when the bar's container then overflows its
// width the dropdown takes their place. It runs again on every resize, so a window that
// narrows folds them and one that widens unfolds them. Both writes happen before the browser
// paints, so the bar never shows the overflowing state.
const ROOT_ATTR = 'navFold'

function measure(): void {
  const root = document.documentElement
  const container = document.querySelector<HTMLElement>('.VPNavBar .container')
  if (!container || !document.querySelector('.VPNavBar .VPNavBarMenuGroup')) return
  root.dataset[ROOT_ATTR] = 'off'
  root.dataset[ROOT_ATTR] = container.scrollWidth > container.clientWidth ? 'on' : 'off'
}

export function watchNavFold(): void {
  let frame = 0
  const schedule = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(measure)
  }
  measure()
  window.addEventListener('resize', schedule)
  // The bar's width also changes when the scrollbar comes or goes, or the page's fonts load.
  new ResizeObserver(schedule).observe(document.documentElement)
  document.fonts?.ready.then(schedule)
}
