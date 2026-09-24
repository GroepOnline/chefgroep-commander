function text(value) {
  const raw = value == null || value === '' ? '—' : String(value);
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function table(headers, rows) {
  if (!rows.length) return '<p class="empty">Nog niets om te tonen.</p>';
  const head = headers.map((item) => `<th>${item}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td class="mono">${cell}</td>`).join('')}</tr>`)
    .join('');
  return `<table class="tbl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function badge(ok, label) {
  const kind = ok === true ? 'ok' : ok === false ? 'bad' : 'warn';
  return `<span class="badge ${kind}">${label}</span>`;
}

async function loadSnapshot() {
  const status = document.getElementById('status');
  const panels = document.querySelectorAll('[data-panel]');
  if (!status || !panels.length) return;
  try {
    const response = await fetch('/app/api/snapshot', { credentials: 'same-origin' });
    if (response.status === 401) {
      window.location.assign('/app/login');
      return;
    }
    if (!response.ok) throw new Error('snapshot failed');
    const data = await response.json();
    status.textContent = data.health?.ok ? 'Live' : 'Niet gezond';
    for (const panel of panels) {
      const name = panel.getAttribute('data-panel');
      if (name === 'health') {
        panel.innerHTML = `${badge(Boolean(data.health?.ok), text(data.health?.status))} <span class="mono">${text(data.health?.device_id)}</span>`;
      } else if (name === 'devices') {
        panel.innerHTML = table(
          ['Apparaat', 'Toestand', 'Route'],
          (data.devices || []).map((item) => [text(item.device_id), text(item.health), text(item.route)]),
        );
      } else if (name === 'sessions') {
        panel.innerHTML = table(
          ['Sessie', 'Soort', 'Subject'],
          (data.sessions || []).map((item) => [text(item.session_id), text(item.kind), text(item.sub)]),
        );
      } else if (name === 'jobs') {
        panel.innerHTML = table(
          ['Taak', 'Sessie', 'Staat'],
          (data.jobs || []).map((item) => [text(item.job_id), text(item.session_id), text(item.state)]),
        );
      } else if (name === 'audit') {
        panel.innerHTML = table(
          ['Tijd', 'Type', 'Samenvatting'],
          (data.audit || []).map((item) => [text(item.ts), text(item.type), text(item.redacted_summary)]),
        );
      }
    }
  } catch {
    status.textContent = 'Overzicht kon niet worden geladen.';
  }
}

function bindCopy() {
  document.querySelectorAll('[data-copy-from]').forEach((button) => {
    button.addEventListener('click', async () => {
      const host = button.previousElementSibling;
      const node = host?.matches?.('[data-copy], code, pre') ? host : button.parentElement?.querySelector('[data-copy]');
      const value = node?.textContent?.trim();
      if (!value || !navigator.clipboard) return;
      await navigator.clipboard.writeText(value);
      button.textContent = 'Gekopieerd';
    });
  });
}

bindCopy();
if (document.querySelector('[data-panel]')) {
  loadSnapshot();
}
