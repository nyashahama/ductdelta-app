(() => {
  const progress = document.querySelector("[data-import-progress]");
  if (progress) {
    let delay = 1000;
    const check = async () => {
      try {
        const response = await fetch("/v1/imports/" + progress.dataset.importProgress, { cache: "no-store" });
        if (!response.ok) return;
        const result = await response.json();
        if (result.status === "done" || result.status === "failed") {
          window.location.replace(progress.href);
          return;
        }
      } catch {
        // Leave the refresh link usable during a connection failure.
      }
      delay = Math.min(delay * 2, 15000);
      window.setTimeout(check, delay);
    };
    window.setTimeout(check, delay);
  }
  const form = document.getElementById("import-upload");
  if (!form) return;
  const button = form.querySelector("button");
  const status = document.getElementById("import-upload-status");
  let pending;

  async function post(path, data) {
    const response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": form.elements._csrf.value },
      body: JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || result.title || "The request could not be completed.");
    return result;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      const file = form.elements.file.files[0];
      const kind = form.elements.kind.value;
      if (!file || file.size === 0 || file.size > 50 * 1024 * 1024) {
        throw new Error("Choose a CSV file up to 50 MB.");
      }
      if (!pending || pending.file !== file || pending.kind !== kind) {
        pending = { file, kind };
      }
      if (!pending.slot) {
        status.textContent = "Checking the file…";
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
        pending.slot = await post("/v1/uploads", { kind: "import", bytes: file.size, content_type: "text/csv", sha256: hash });
      }
      if (!pending.uploaded) {
        status.textContent = "Uploading the CSV…";
        const response = await fetch(pending.slot.put_url, {
          method: "PUT", headers: pending.slot.required_headers, body: file, credentials: "omit"
        });
        if (response.status === 403 || response.status === 401) pending.slot = null;
        if (!response.ok && response.status !== 412) throw new Error("The upload could not be completed. Try again.");
        pending.uploaded = true;
      }
      status.textContent = "Starting the dry run…";
      const result = await post("/v1/imports", { id: form.elements.import_id.value,
        file_key: pending.slot.key, kind, mode: "dry_run" });
      window.location.assign("/admin/imports/" + encodeURIComponent(result.id));
    } catch (err) {
      status.textContent = err.message || "The import could not be started.";
      button.disabled = false;
    }
  });
  if (window.crypto?.subtle) {
    status.textContent = "";
    button.disabled = false;
  } else {
    status.textContent = "File checks need a secure connection. Open this page over HTTPS.";
  }
})();
