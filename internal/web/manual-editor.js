async function manualJSON(url, init) {
  const response = await fetch(url, init)
  const body = await response.json()
  if (!response.ok) {
    throw new Error(body.errors?.[0]?.message || body.detail || body.title || 'The request failed.')
  }
  return body
}

function renderModelOptions(container, models, selected) {
  container.replaceChildren()
  for (const [id, labelText] of models) {
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.name = 'equipment_model_ids'
    box.value = id
    box.type = 'checkbox'
    box.checked = selected.has(id)
    box.dataset.modelLabel = labelText
    label.append(box, ' ' + labelText)
    container.append(label)
  }
}

for (const picker of document.querySelectorAll('[data-catalogue-picker]')) {
  const button = picker.querySelector('[data-find-models]')
  const input = picker.querySelector('[data-model-search]')
  const results = picker.querySelector('[data-model-results]')
  const status = picker.querySelector('[data-model-status]')
  button.addEventListener('click', async () => {
    const selected = new Map(Array.from(results.querySelectorAll('input:checked'), (box) => [box.value, box.dataset.modelLabel]))
    button.disabled = true
    try {
      const page = await manualJSON('/v1/equipment-models?q=' + encodeURIComponent(input.value))
      const options = new Map(selected)
      for (const model of page.items) options.set(model.id, model.manufacturer + ' ' + model.family)
      renderModelOptions(results, options, selected)
      status.textContent = page.items.length ? 'Choose the models this manual covers.' : 'No matching models.'
    } catch (error) {
      status.textContent = error.message
    } finally {
      button.disabled = false
    }
  })
}

const uploadForm = document.querySelector('[data-new-manual]')
if (uploadForm) {
  let uploaded
  uploadForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    const status = uploadForm.querySelector('[data-upload-status]')
    const button = uploadForm.querySelector('button[type="submit"]')
    const form = new FormData(uploadForm)
    const file = uploadForm.elements.pdf.files[0]
    const models = form.getAll('equipment_model_ids')
    if (!file?.size || file.size > 200 * 1024 * 1024) {
      status.textContent = 'Choose a PDF under 200 MB.'
      return
    }
    if (models.length < 1 || models.length > 20) {
      status.textContent = 'Choose between one and twenty equipment models.'
      return
    }
    button.disabled = true
    const csrf = document.querySelector('meta[name="csrf-token"]').content
    const headers = {'Content-Type': 'application/json', 'X-CSRF-Token': csrf}
    try {
      if (!uploaded || uploaded.file !== file) {
        status.textContent = 'Checking the PDF…'
        const binary = await file.arrayBuffer()
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', binary))
        const sha256 = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')
        const slot = await manualJSON('/v1/uploads', {
          method: 'POST', headers, body: JSON.stringify({
            kind: 'manual', content_type: 'application/pdf', bytes: file.size, sha256
          })
        })
        const putHeaders = new Headers(slot.required_headers)
        putHeaders.delete('host')
        putHeaders.delete('content-length')
        status.textContent = 'Uploading PDF…'
        const put = await fetch(slot.put_url, {method: 'PUT', headers: putHeaders, body: file})
        if (!put.ok) throw new Error('The PDF upload did not complete.')
        uploaded = {file, key: slot.key}
      }
      status.textContent = 'Starting manual processing…'
      const doc = await manualJSON('/v1/documents', {
        method: 'POST', headers, body: JSON.stringify({
          id: form.get('id'), key: uploaded.key, title: form.get('title'), kind: form.get('kind'), equipment_model_ids: models
        })
      })
      window.location.assign('/admin/documents/' + encodeURIComponent(doc.id))
    } catch (error) {
      status.textContent = error.message
    } finally {
      button.disabled = false
    }
  })
}

for (const form of document.querySelectorAll('[data-manual-delete]')) {
  form.addEventListener('submit', (event) => {
    if (!window.confirm('Delete this manual and its processed pages?')) event.preventDefault()
  })
}
