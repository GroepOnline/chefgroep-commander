function element(document, tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = String(value);
  return node;
}

export function StatusBadge(document, value) {
  const labels = {
    healthy: ['success', 'Bereikbaar'], ok: ['success', 'In orde'],
    exited: ['neutral', 'Afgerond'], running: ['neutral', 'Bezig'],
    error: ['error', 'Fout'], failed: ['error', 'Mislukt'],
    unhealthy: ['error', 'Niet bereikbaar'], lost: ['warning', 'Verbinding verloren'],
    stale: ['warning', 'Verouderd'], degraded: ['warning', 'Verminderd'], unknown: ['neutral', 'Onbekend'],
    unavailable: ['neutral', 'Niet beschikbaar'], stopped: ['neutral', 'Gestopt'],
  };
  const [tone, label] = labels[value] ?? ['neutral', value || 'Onbekend'];
  const badge = element(document, 'span', `status-badge ${tone}`);
  const marker = element(document, 'span', 'status-marker', tone === 'error' ? '!' : tone === 'warning' ? '~' : '·');
  marker.setAttribute('aria-hidden', 'true');
  badge.append(marker, document.createTextNode(label));
  return badge;
}

export function EmptyState(document, title, detail) {
  const root = element(document, 'div', 'empty-state');
  root.append(element(document, 'p', 'state-title', title), element(document, 'p', 'state-detail', detail));
  return root;
}

export function DataTable(document, columns, rows, label) {
  const wrapper = element(document, 'div', 'table-scroll');
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', label);
  const table = element(document, 'table', 'data-table');
  const caption = element(document, 'caption', 'sr-only', label);
  const head = element(document, 'thead');
  const header = element(document, 'tr');
  for (const column of columns) {
    const th = element(document, 'th', '', column.label);
    th.scope = 'col';
    header.append(th);
  }
  head.append(header);
  const body = element(document, 'tbody');
  for (const row of rows) {
    const tr = element(document, 'tr');
    for (const column of columns) {
      const td = element(document, 'td', column.mono === false ? '' : 'mono');
      td.dataset.label = column.label;
      const value = row[column.key];
      if (column.badge) td.append(StatusBadge(document, value));
      else td.textContent = value == null || value === '' ? 'Onbekend' : String(value);
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(caption, head, body);
  wrapper.append(table);
  return wrapper;
}

export function SystemSummary(document, health) {
  const list = element(document, 'dl', 'evidence-list');
  const items = [
    ['Gateway', health.service],
    ['Runtime', StatusBadge(document, health.status || 'unknown')],
    ['Apparaat', health.device_id],
    ['Toegang', health.auth_required ? 'Authenticatie vereist' : 'Lokale toegang'],
  ];
  for (const [label, value] of items) {
    const row = element(document, 'div', 'evidence-row');
    const dd = element(document, 'dd', label === 'Apparaat' ? 'mono' : '');
    if (typeof value === 'string') dd.textContent = value;
    else dd.append(value);
    row.append(element(document, 'dt', '', label), dd);
    list.append(row);
  }
  return list;
}

export const TABLES = Object.freeze({
  devices: {
    title: 'Apparaten', empty: 'Nog geen apparaten',
    detail: 'Er staan geen apparaten in deze waarneming.',
    columns: [
      { key: 'device_id', label: 'Apparaat' }, { key: 'health', label: 'Bereikbaarheid', badge: true },
      { key: 'lifecycle', label: 'Levenscyclus' }, { key: 'route', label: 'Route' },
    ],
  },
  sessions: {
    title: 'Sessies', empty: 'Geen actieve MCP-sessies',
    detail: 'Nieuwe clientverbindingen verschijnen na vernieuwen.',
    columns: [
      { key: 'session_id', label: 'Sessie' }, { key: 'kind', label: 'Soort' },
      { key: 'sub', label: 'Identiteit' }, { key: 'created', label: 'Aangemaakt' },
    ],
  },
  jobs: {
    title: 'Taken', empty: 'Geen taken in deze waarneming',
    detail: 'Deze console is alleen-lezen. Taken starten via je MCP-client.',
    columns: [
      { key: 'job_id', label: 'Taak' }, { key: 'state', label: 'Status', badge: true },
      { key: 'device_id', label: 'Apparaat' }, { key: 'session_id', label: 'Sessie' },
    ],
  },
  audit: {
    title: 'Audit', empty: 'Geen recente auditgebeurtenissen',
    detail: 'Alleen de begrensde, geredigeerde auditprojectie wordt getoond.',
    columns: [
      { key: 'ts', label: 'Tijd' }, { key: 'type', label: 'Gebeurtenis' },
      { key: 'redacted_summary', label: 'Samenvatting', mono: false },
    ],
  },
});

export function DataPanel(document, host, name) {
  function show(snapshot, { stale = false } = {}) {
    host.removeAttribute('aria-busy');
    host.dataset.state = stale ? 'stale' : 'ready';
    if (snapshot.availability[name] !== 'ready') {
      host.dataset.state = 'unavailable';
      host.replaceChildren(EmptyState(document, 'Bron niet beschikbaar', 'Er is geen betrouwbare waarneming. Probeer opnieuw met Vernieuwen.'));
      return;
    }
    if (name === 'health') {
      host.replaceChildren(SystemSummary(document, snapshot.health));
      return;
    }
    const definition = TABLES[name];
    const rows = snapshot[name];
    host.replaceChildren(rows.length
      ? DataTable(document, definition.columns, rows, definition.title)
      : EmptyState(document, definition.empty, definition.detail));
    host.dataset.state = stale ? 'stale' : rows.length ? 'ready' : 'empty';
  }

  return {
    show,
    loading(previous) {
      if (previous) show(previous, { stale: true });
      else host.replaceChildren(EmptyState(document, 'Waarneming laden', 'De gateway wordt uitgelezen.'));
      host.setAttribute('aria-busy', 'true');
    },
    error(previous) {
      if (previous) show(previous, { stale: true });
      else {
        host.removeAttribute('aria-busy');
        host.dataset.state = 'error';
        host.replaceChildren(EmptyState(document, 'Geen waarneming beschikbaar', 'Vernieuw om het opnieuw te proberen.'));
      }
    },
    unauthorized() {
      host.removeAttribute('aria-busy');
      host.dataset.state = 'unauthorized';
      host.replaceChildren(EmptyState(document, 'Sessie verlopen', 'Log opnieuw in om deze informatie te bekijken.'));
    },
  };
}

export function mountCopyActions(document) {
  const removers = [];
  for (const button of document.querySelectorAll('[data-copy-from]')) {
    const onClick = async () => {
      const group = button.closest('[data-copy-group]');
      const value = group?.querySelector('[data-copy]')?.textContent?.trim();
      const message = group?.querySelector('[data-copy-status]');
      if (!value || !message) return;
      try {
        const clipboard = document.defaultView?.navigator.clipboard;
        if (!clipboard?.writeText) throw new Error('Clipboard unavailable');
        await clipboard.writeText(value);
        message.textContent = 'Gekopieerd.';
      } catch {
        message.textContent = 'Kopiëren niet toegestaan. Selecteer en kopieer de tekst.';
      }
    };
    button.addEventListener('click', onClick);
    removers.push(() => button.removeEventListener('click', onClick));
  }
  return () => removers.forEach((remove) => remove());
}

export function mountTheme(document) {
  const button = document.querySelector('[data-theme-toggle]');
  const view = document.defaultView;
  if (!button || !view) return () => {};
  const preference = view.matchMedia('(prefers-color-scheme: dark)');
  let selected = null;
  try {
    const saved = view.localStorage.getItem('commander-theme');
    if (['light', 'dark'].includes(saved)) selected = saved;
  } catch {}
  const query = new URL(view.location.href).searchParams.get('theme');
  if (['light', 'dark'].includes(query)) selected = query;
  const apply = () => {
    const theme = selected || (preference.matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = theme;
    button.setAttribute('aria-label', `Schakel naar ${theme === 'dark' ? 'licht' : 'donker'} thema`);
    button.setAttribute('aria-pressed', String(theme === 'dark'));
    button.textContent = theme === 'dark' ? 'Licht thema' : 'Donker thema';
  };
  const toggle = () => {
    selected = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { view.localStorage.setItem('commander-theme', selected); } catch {}
    apply();
  };
  apply();
  button.addEventListener('click', toggle);
  preference.addEventListener?.('change', apply);
  return () => {
    button.removeEventListener('click', toggle);
    preference.removeEventListener?.('change', apply);
  };
}
