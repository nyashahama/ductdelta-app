// HTMX otherwise keeps entire pages, including CSRF fields, in session
// storage. Keep status filters in browser history and reload them on Back.
if (window.htmx) {
  htmx.config.historyCacheSize = 0
  htmx.config.refreshOnHistoryMiss = true
}

function clearHistorySnapshot() {
  try {
    sessionStorage.removeItem('htmx-history-cache')
    sessionStorage.removeItem('htmx-current-path-for-history')
  } catch {
    // Browsers can disable storage. Navigation still works without a cache.
  }
}

clearHistorySnapshot()
document.addEventListener('htmx:pushedIntoHistory', clearHistorySnapshot)
document.addEventListener('htmx:replacedInHistory', clearHistorySnapshot)

document.addEventListener('htmx:beforeSwap', (event) => {
  const { target, xhr } = event.detail
  if (target?.id === 'sign-in-form' && [401, 422, 429].includes(xhr.status)) {
    event.detail.shouldSwap = true
    event.detail.isError = false
  }
})
