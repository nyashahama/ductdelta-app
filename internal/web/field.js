function showLocalTimes(root) {
  for (const label of root.querySelectorAll('time[data-local-time]')) {
    label.textContent = new Date(label.dateTime).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  }
}
showLocalTimes(document)
document.addEventListener('htmx:afterSwap', event => showLocalTimes(event.detail.target))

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
    const copyStatus = copyButton.nextElementSibling
    try {
      await navigator.clipboard.writeText(document.querySelector(copyButton.dataset.copy).textContent)
      copyStatus.textContent = copyButton.dataset.copy === '#customer-summary' ? 'Customer update copied.' : 'Notes copied.'
    } catch {
      copyStatus.textContent = 'Select the text to copy it.'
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

document.addEventListener('submit', async (event) => {
  const form = event.target
  if (!form.matches('[data-nameplate-reader]')) return
  event.preventDefault()
  const input = form.querySelector('input[type="file"]')
  const file = input.files[0]
  const button = form.querySelector('button')
  const status = form.querySelector('[data-nameplate-status]')
  const manual = document.querySelector('[data-asset-manual]')
  const match = document.querySelector('[data-nameplate-match]')
  if (!file || !manual) return
  match.hidden = true
  manual.elements.nameplate_photo_key.value = ''
  manual.elements.equipment_model_id.value = ''
  button.disabled = true
  status.textContent = 'Reading the photo…'
  try {
    const contentType = file.type || (/\.heic$/i.test(file.name) ? 'image/heic' : 'image/jpeg')
    const csrf = document.querySelector('meta[name="csrf-token"]').content
    const headers = {'Content-Type': 'application/json', 'X-CSRF-Token': csrf}
    const slotResponse = await fetch('/v1/uploads', {
      method: 'POST', headers, body: JSON.stringify({kind: 'photo', content_type: contentType, bytes: file.size})
    })
    if (!slotResponse.ok) throw new Error('upload preparation failed')
    const slot = await slotResponse.json()
    const uploadHeaders = new Headers(slot.required_headers)
    uploadHeaders.delete('host')
    uploadHeaders.delete('content-length')
    const uploaded = await fetch(slot.put_url, {method: 'PUT', body: file, headers: uploadHeaders})
    if (!uploaded.ok) throw new Error('upload failed')
    const payload = {photo_key: slot.key}
    if (manual.elements.site_id.value) payload.site_id = manual.elements.site_id.value
    const identified = await fetch('/v1/assets/identify', {method: 'POST', headers, body: JSON.stringify(payload)})
    if (!identified.ok) throw new Error('identification failed')
    const result = await identified.json()
    const fields = {manufacturer: 'manufacturer_text', model: 'model_text', serial: 'serial', refrigerant: 'refrigerant', voltage: 'voltage'}
    for (const [source, target] of Object.entries(fields)) {
      const field = result.fields[source]
      if (field.value && field.confidence >= 0.8) manual.elements[target].value = field.value
    }
    manual.elements.nameplate_photo_key.value = slot.key
    if (result.equipment_model) manual.elements.equipment_model_id.value = result.equipment_model.id
    status.textContent = result.needs_confirmation ? 'Some details could not be read. Check the plate and complete the fields.' : 'Check the suggested details before saving.'
    if (result.existing_asset) {
      match.elements.asset_id.value = result.existing_asset.id
      match.hidden = false
      status.textContent = 'This serial number is already registered. Link the matching asset if it is the same unit.'
    }
  } catch {
    status.textContent = 'The photo could not be read. Enter the nameplate details below.'
  } finally {
    button.disabled = false
  }
})

document.addEventListener('input', (event) => {
  if (['manufacturer_text', 'model_text'].includes(event.target.name)) {
    const form = event.target.closest('[data-asset-manual]')
    if (form) form.elements.equipment_model_id.value = ''
  }
})

const workspaceMenu = document.querySelector('.workspace-menu')
if (workspaceMenu) {
  const dismissOutside = event => {
    if (!workspaceMenu.contains(event.target)) workspaceMenu.open = false
  }
  document.addEventListener('click', dismissOutside)
  document.addEventListener('focusin', dismissOutside)
  workspaceMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && workspaceMenu.open) {
      workspaceMenu.open = false
      workspaceMenu.querySelector('summary').focus()
    }
  })
}
