// HTMX otherwise keeps entire pages, including CSRF fields, in session
// storage. On the jobs page only reload the list, so the unsent fault
// outside it survives Back and Forward without being saved to disk.
if (window.htmx) {
  htmx.config.historyCacheSize = 0
  htmx.config.refreshOnHistoryMiss = !document.querySelector('[hx-history-elt]')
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
document.addEventListener('htmx:historyRestore', clearHistorySnapshot)

document.addEventListener('htmx:beforeSwap', (event) => {
  const { target, xhr } = event.detail
  if (target?.id === 'sign-in-form' && [401, 422, 429].includes(xhr.status)) {
    event.detail.shouldSwap = true
    event.detail.isError = false
  }
})

// A peer tab can change the cookie while a repair or a manual stays open.
// A notification is only a hint. Compare the server's session-bound token
// with this page, without sending either token to another tab or storage.
function watchBrowserSession() {
  const token = document.querySelector('meta[name="csrf-token"]')?.content
  const tabs = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ductdelta-session') : null
  if (!token) {
    if (!document.getElementById('sign-in-form')) return
    tabs?.postMessage('check')
    document.addEventListener('htmx:beforeOnLoad', ({ detail: { xhr } }) => {
      if (xhr.status === 200 && xhr.getResponseHeader('HX-Redirect')) tabs?.postMessage('check')
    })
    return
  }

  let ended = false
  async function checkSession() {
    if (ended) return
    try {
      const response = await fetch('/v1/me', { method: 'HEAD', cache: 'no-store', redirect: 'error' })
      const signedOut = response.status === 401 || response.status === 403
      const current = response.headers.get('X-CSRF-Token')
      const switched = response.ok && current && current !== token
      if (ended || (!signedOut && !switched)) return
      ended = true
      document.body.replaceChildren()
      location.replace(signedOut ? '/app/sign-in' : '/app/jobs')
    } catch {
      // A lost connection alone is not a sign-out. Keep the open form.
    }
  }

  if (tabs) tabs.onmessage = checkSession
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void checkSession()
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) void checkSession()
  })
  window.addEventListener('online', checkSession)
}

watchBrowserSession()
