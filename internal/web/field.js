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
  if (!copyButton || copyButton.disabled) return
  const status = copyButton.nextElementSibling
  const summary = document.querySelector(copyButton.dataset.copy)
  const plan = copyButton.closest('[data-plan-job]')
  const report = copyButton.closest('[data-report]')
  // Clipboard permission may still be pending after the server check.
  // Keep the two audiences separate until the write finishes.
  const buttons = report ? report.querySelectorAll('[data-copy]') : [copyButton]
  for (const button of buttons) button.disabled = true
  try {
    if (plan && !await checkPlan(plan, copyButton, status, summary)) return
    if (report && !await checkReport(report, status)) return
    await copySummary(summary, status)
  } finally {
    for (const button of buttons) button.disabled = false
  }
})

async function copySummary(summary, status) {
  try {
    await navigator.clipboard.writeText(summary.textContent)
    status.textContent = summary.id === 'customer-summary' ? 'Customer update copied.' : 'Office notes copied.'
  } catch {
    status.textContent = 'Select the text to copy it.'
  }
}

// A server refusal also withdraws access to the editor and owner list.
// Keep unsent changes intact for temporary outages and version conflicts.
function accessWithdrawn(panel, response, title) {
  if (![401, 403, 404, 410].includes(response.status)) return false
  const heading = document.createElement('h1')
  heading.textContent = title
  heading.tabIndex = -1
  panel.closest('main').replaceChildren(heading, 'Nothing copied. Return to jobs or sign in again.')
  heading.focus()
  return true
}

// Check both handoffs against the same revision. Keep any unsaved review
// in the current tab when a colleague has already corrected this report.
async function checkReport(panel, status) {
  const { report, version, job, unit } = panel.dataset
  const review = panel.querySelector('[data-report-review]')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 15000)
  document.addEventListener('visibilitychange', cancel)
  for (const label of panel.querySelectorAll('[data-copy-status]')) label.textContent = ''
  status.textContent = 'Checking the saved report…'
  try {
    const response = await fetch('/v1/fix-records/' + report, {
      cache: 'no-store', redirect: 'error', signal: controller.signal
    })
    if (controller.signal.aborted || !panel.isConnected) return false
    if (accessWithdrawn(panel, response, 'Report no longer available')) return false
    if (!response.ok) throw new Error('Report unavailable')
    const fix = await response.json()
    if (controller.signal.aborted || !panel.isConnected) throw new Error('Check cancelled')
    const showingUpdate = !!panel.querySelector('#customer-summary')
    if (fix.id === report && fix.job_id === job && fix.asset_id === unit && fix.current_for_job === showingUpdate &&
        fix.version === Number(version) && fix.fsm_summary === panel.querySelector('#fsm-summary').textContent) return true
    for (const item of panel.querySelectorAll('h2, pre, [data-copy], p:not([data-copy-status])')) item.hidden = true
    if (showingUpdate && fix.current_for_job === false) {
      status.textContent = 'Nothing copied. This report is from an earlier visit. Open the job to check the current work.'
      review.textContent = 'Read earlier report'
    } else {
      status.textContent = 'Nothing copied. The report changed. Review it in a new tab before sharing.'
    }
    review.hidden = false
  } catch {
    status.textContent = 'Nothing copied. Couldn’t check the report. Try again before sharing.'
    review.hidden = false
  } finally {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', cancel)
  }
  return false
}

// The form can hold a private edit. Check the saved promise separately
// and leave the form intact if dispatch has revised the visit.
async function checkPlan(plan, button, status, summary) {
  const { planJob, planVersion } = plan.dataset
  const heading = document.getElementById('plan-heading')
  const review = plan.querySelector('[data-plan-review]')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 15000)
  document.addEventListener('visibilitychange', cancel)
  status.textContent = 'Checking the saved plan…'
  try {
    const response = await fetch('/v1/jobs/' + planJob + '/follow-up', {
      cache: 'no-store', redirect: 'error', signal: controller.signal
    })
    if (!plan.isConnected) return false
    if (accessWithdrawn(plan, response, 'Follow-up no longer available')) return false
    if (!response.ok) throw new Error('Plan unavailable')
    const { job, pending } = await response.json()
    if (controller.signal.aborted || !plan.isConnected) throw new Error('Check cancelled')
    if (job.id === planJob && job.version === Number(planVersion) && pending?.job_id === planJob &&
        pending.owner_active === true && pending.overdue === false) {
      if (!summary.hidden) return true
      heading.textContent = 'Current plan'
      review.hidden = true
      summary.hidden = false
      button.textContent = 'Copy customer update'
      status.textContent = 'Plan confirmed. Review the update before copying.'
      return false
    }
    summary.hidden = button.hidden = true
    status.textContent = 'Nothing copied. The plan changed. Your entries are still below.'
  } catch {
    summary.hidden = true
    button.textContent = 'Check saved plan'
    status.textContent = 'Nothing copied. Couldn’t check the plan. Try again before sharing.'
  } finally {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', cancel)
  }
  heading.textContent = 'Plan when opened'
  review.href = location.pathname
  review.hidden = false
  return false
}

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
