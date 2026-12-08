document.addEventListener('click', async (event) => {
  const addButton = event.target.closest('button[data-add-row]')
  if (addButton) {
    const list = addButton.closest('[data-field-rows]')
    const remaining = Number(list.dataset.limit) - list.querySelectorAll('fieldset').length
    if (remaining > 0) {
      const row = list.querySelector('template').content.cloneNode(true)
      const firstInput = row.querySelector('input')
      list.insertBefore(row, addButton)
      firstInput.focus()
      addButton.disabled = remaining === 1
    }
  }

  const copyButton = event.target.closest('button[data-copy]')
  if (copyButton) {
    const copyStatus = document.querySelector('[data-copy-status]')
    try {
      await navigator.clipboard.writeText(document.querySelector(copyButton.dataset.copy).textContent)
      copyStatus.textContent = 'Notes copied.'
    } catch {
      copyStatus.textContent = 'Select the notes to copy them.'
    }
  }
})

document.addEventListener('htmx:beforeSwap', (event) => {
  const { target, xhr } = event.detail
  if (target?.id === 'diagnosis' && xhr.status === 422) {
    event.detail.shouldSwap = true
    event.detail.isError = false
  }
})
