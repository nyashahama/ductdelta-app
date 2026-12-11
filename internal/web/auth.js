document.addEventListener('htmx:beforeSwap', (event) => {
  const { target, xhr } = event.detail
  if (target?.id === 'sign-in-form' && [401, 422, 429].includes(xhr.status)) {
    event.detail.shouldSwap = true
    event.detail.isError = false
  }
})
