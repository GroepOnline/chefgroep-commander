import { trustedAccountUrl } from './snapshot.mjs';

function element(document, tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = String(value);
  return node;
}

const STATUS = Object.freeze({
  healthy: ['success', 'Bereikbaar'],
  ok: ['success', 'In orde'],
  online: ['success', 'Online'],
  connected: ['success', 'Verbonden'],
  running: ['neutral', 'Bezig'],
  pending: ['neutral', 'In afwachting'],
  queued: ['neutral', 'In wachtrij'],
  exited: ['neutral', 'Beëindigd'],
  completed: ['neutral', 'Afgerond'],
  succeeded: ['success', 'Geslaagd'],
  stopped: ['neutral', 'Gestopt'],
  cancelled: ['neutral', 'Geannuleerd'],
  error: ['error', 'Fout'],
  failed: ['error', 'Mislukt'],
  unhealthy: ['error', 'Niet bereikbaar'],
  offline: ['warning', 'Offline'],
  disconnected: ['warning', 'Verbroken'],
  lost: ['warning', 'Verbinding verloren'],
  stale: ['warning', 'Verouderd'],
  degraded: ['warning', 'Verminderd'],
  timeout: ['warning', 'Tijd verstreken'],
  timed_out: ['warning', 'Tijd verstreken'],
  unknown: ['neutral', 'Onbekend'],
  unavailable: ['neutral', 'Niet beschikbaar'],
});

export function statusLabel(value) {
  return STATUS[value]?.[1] || value || 'Onbekend';
}

export function formatTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Onbekend';
  return new Intl.DateTimeFormat('nl-NL', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Amsterdam',
  }).format(new Date(value));
}

function timeElement(document, value) {
  const time = element(document, 'time', '', formatTime(value));
  if (value && Number.isFinite(Date.parse(value))) {
    time.dateTime = value;
    time.title = value;
  }
  return time;
}

export function StatusBadge(document, value) {
  const tone = STATUS[value]?.[0] || 'neutral';
  const badge = element(document, 'span', `status-badge ${tone}`);
  const marker = element(document, 'span', 'status-marker');
  marker.setAttribute('aria-hidden', 'true');
  badge.append(marker, document.createTextNode(statusLabel(value)));
  if (value) badge.title = value;
  return badge;
}

export function EmptyState(document, title, detail) {
  const root = element(document, 'div', 'empty-state');
  root.append(
    element(document, 'p', 'state-title', title),
    element(document, 'p', 'state-detail', detail)
  );
  return root;
}

export const TABLES = Object.freeze({
  devices: {
    title: 'Apparaten',
    singular: 'Apparaat',
    identity: 'device_id',
    filter: 'health',
    empty: 'Nog geen apparaten',
    detail: 'Vraag de beheerder een apparaat te registreren en toegang toe te wijzen.',
    columns: [
      { key: 'device_id', label: 'Apparaat' },
      { key: 'health', label: 'Bereikbaarheid', badge: true },
      { key: 'lifecycle', label: 'Levenscyclus' },
      { key: 'route', label: 'Route' },
    ],
  },
  sessions: {
    title: 'Sessies',
    singular: 'Sessie',
    identity: 'session_id',
    filter: 'kind',
    empty: 'Geen actieve MCP-sessies',
    detail: 'Koppel een client. Nieuwe verbindingen verschijnen na vernieuwen.',
    columns: [
      { key: 'session_id', label: 'Sessie' },
      { key: 'kind', label: 'Authenticatie' },
      { key: 'sub', label: 'Identiteit' },
      { key: 'created', label: 'Aangemaakt', time: true },
    ],
  },
  jobs: {
    title: 'Taken',
    singular: 'Taak',
    identity: 'job_id',
    filter: 'state',
    empty: 'Geen taken in deze waarneming',
    detail: 'Start werk vanuit je MCP-client. Deze console geeft je inzicht in de uitvoering.',
    columns: [
      { key: 'job_id', label: 'Taak' },
      { key: 'state', label: 'Status', badge: true },
      { key: 'device_id', label: 'Apparaat' },
      { key: 'session_id', label: 'Sessie' },
    ],
  },
  audit: {
    title: 'Audit',
    singular: 'Gebeurtenis',
    identity: 'audit_id',
    filter: 'status',
    empty: 'Geen recente auditgebeurtenissen',
    detail: 'Hier verschijnen geredigeerde gebeurtenissen zodra de bron ze beschikbaar stelt.',
    columns: [
      { key: 'ts', label: 'Tijd', time: true },
      { key: 'action', label: 'Actie' },
      { key: 'status', label: 'Resultaat', badge: true },
      { key: 'redacted_summary', label: 'Samenvatting', mono: false },
    ],
  },
});

export function filterRows(name, rows, { query = '', status } = {}) {
  const terms = String(query)
    .slice(0, 256)
    .toLocaleLowerCase('nl-NL')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const field = TABLES[name]?.filter;
  return rows.filter((row) => {
    if (status !== undefined && (row[field] ?? null) !== status) return false;
    const searchable = Object.values(row)
      .filter((value) => value != null)
      .join(' ')
      .toLocaleLowerCase('nl-NL');
    return terms.every((term) => searchable.includes(term));
  });
}

export function DataTable(
  document,
  columns,
  rows,
  { label = '', onInspect = null, identity = null } = {}
) {
  const wrapper = element(document, 'div', 'table-scroll');
  wrapper.tabIndex = 0;
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', label);
  const table = element(document, 'table', 'data-table');
  table.setAttribute('role', 'table');
  const head = element(document, 'thead');
  const header = element(document, 'tr');
  header.setAttribute('role', 'row');
  for (const column of [...columns, ...(onInspect ? [{ label: 'Details' }] : [])]) {
    const th = element(document, 'th', '', column.label);
    th.scope = 'col';
    th.setAttribute('role', 'columnheader');
    header.append(th);
  }
  head.append(header);
  const body = element(document, 'tbody');
  for (const row of rows) {
    const tr = element(document, 'tr');
    tr.setAttribute('role', 'row');
    for (const column of columns) {
      const td = element(
        document,
        'td',
        column.mono === false ? 'summary-cell' : column.time || column.badge ? '' : 'mono'
      );
      td.setAttribute('role', 'cell');
      td.dataset.label = column.label;
      const value = row[column.key];
      if (column.badge) td.append(StatusBadge(document, value));
      else if (column.time) td.append(timeElement(document, value));
      else td.textContent = value == null || value === '' ? 'Onbekend' : String(value);
      tr.append(td);
    }
    if (onInspect) {
      const td = element(document, 'td', 'row-actions');
      td.dataset.label = 'Details';
      td.setAttribute('role', 'cell');
      const button = element(document, 'button', 'button quiet row-action');
      button.type = 'button';
      const reference =
        (identity && row[identity]) ||
        row.job_id ||
        row.audit_id ||
        row.session_id ||
        row.device_id ||
        row.ts ||
        '';
      button.append(document.createTextNode('Bekijken'));
      if (reference) button.append(element(document, 'span', 'sr-only', ` ${reference}`));
      button.addEventListener('click', () => onInspect(row));
      td.append(button);
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(element(document, 'caption', 'sr-only', label), head, body);
  wrapper.append(table);
  return wrapper;
}

function evidenceList(document, items, className = 'evidence-list') {
  const list = element(document, 'dl', className);
  for (const [label, value] of items) {
    const row = element(document, 'div', className === 'evidence-list' ? 'evidence-row' : '');
    const dd = element(document, 'dd');
    if (value && typeof value === 'object') dd.append(value);
    else dd.textContent = value == null || value === '' ? 'Onbekend' : String(value);
    row.append(element(document, 'dt', '', label), dd);
    list.append(row);
  }
  return list;
}

export function SystemSummary(document, health) {
  return evidenceList(document, [
    ['Gateway', health.service],
    ['Runtime', StatusBadge(document, health.status || 'unknown')],
    ['Gatewaycontrole', health.ok ? 'Geslaagd' : 'Niet geslaagd'],
    ['Apparaat', health.device_id],
    ['Toegang', health.auth_required ? 'Authenticatie vereist' : 'Lokale toegang'],
  ]);
}

export function DataPanel(document, host, name, { onInspect = null } = {}) {
  const section = host.closest('[data-table-section]');
  const search = section?.querySelector('[data-table-search]');
  const filter = section?.querySelector('[data-table-filter]');
  const count = section?.querySelector('[data-result-count]');
  const reset = section?.querySelector('[data-clear-filters]');
  let current = null;
  let isStale = false;

  function controls(enabled, message) {
    if (search) search.disabled = !enabled;
    if (filter) filter.disabled = !enabled;
    if (count && message) count.textContent = message;
  }

  function paint() {
    if (!current) return;
    let status;
    try {
      if (filter?.value) status = JSON.parse(filter.value);
    } catch {}
    const rows = filterRows(name, current[name], { query: search?.value || '', status });
    const definition = TABLES[name];
    if (count) count.textContent = `${rows.length} van ${current[name].length} in deze waarneming`;
    if (reset) reset.hidden = !search?.value && !filter?.value;
    host.replaceChildren(
      rows.length
        ? DataTable(document, definition.columns, rows, {
            label: definition.title,
            onInspect: onInspect && ((row) => onInspect(name, row)),
            identity: definition.identity,
          })
        : EmptyState(
            document,
            current[name].length ? 'Geen resultaten voor deze filters' : definition.empty,
            current[name].length
              ? 'Pas je zoekterm aan of wis de filters om de hele waarneming te zien.'
              : definition.detail
          )
    );
    host.dataset.state = isStale
      ? 'stale'
      : rows.length
        ? 'ready'
        : current[name].length
          ? 'filtered'
          : 'empty';
  }

  function show(snapshot, { stale = false } = {}) {
    host.removeAttribute('aria-busy');
    isStale = stale;
    if (snapshot.availability[name] !== 'ready') {
      current = null;
      controls(false, 'Bron niet beschikbaar');
      host.dataset.state = 'unavailable';
      host.replaceChildren(
        EmptyState(
          document,
          'Bron niet beschikbaar',
          'Er is geen betrouwbare waarneming. Probeer opnieuw met Vernieuwen.'
        )
      );
      return;
    }
    host.dataset.state = stale ? 'stale' : 'ready';
    if (name === 'health') {
      host.replaceChildren(SystemSummary(document, snapshot.health));
      return;
    }
    current = snapshot;
    controls(true);
    if (filter) {
      const selected = filter.value;
      const values = [
        ...new Set(snapshot[name].map((row) => JSON.stringify(row[TABLES[name].filter] ?? null))),
      ];
      if (selected && !values.includes(selected)) values.push(selected);
      const all = element(document, 'option', '', 'Alles');
      all.value = '';
      filter.replaceChildren(
        all,
        ...values.sort().map((value) => {
          const option = element(document, 'option', '', statusLabel(JSON.parse(value)));
          option.value = value;
          return option;
        })
      );
      filter.value = selected;
    }
    paint();
  }

  const clearFilters = () => {
    if (search) search.value = '';
    if (filter) filter.value = '';
    paint();
    search?.focus();
  };
  search?.addEventListener('input', paint);
  filter?.addEventListener('change', paint);
  reset?.addEventListener('click', clearFilters);
  return {
    show,
    loading(previous) {
      if (previous) show(previous, { stale: true });
      else {
        controls(false, 'Waarneming laden.');
        host.replaceChildren(
          EmptyState(document, 'Waarneming laden', 'De gateway wordt uitgelezen.')
        );
      }
      host.setAttribute('aria-busy', 'true');
    },
    error(previous) {
      if (previous) show(previous, { stale: true });
      else {
        current = null;
        controls(false, 'Geen waarneming');
        host.removeAttribute('aria-busy');
        host.dataset.state = 'error';
        host.replaceChildren(
          EmptyState(
            document,
            'Geen waarneming beschikbaar',
            'Vernieuw om het opnieuw te proberen.'
          )
        );
      }
    },
    unauthorized() {
      current = null;
      if (search) search.value = '';
      if (filter) filter.replaceChildren();
      if (reset) reset.hidden = true;
      controls(false, 'Sessie verlopen');
      host.removeAttribute('aria-busy');
      host.dataset.state = 'unauthorized';
      host.replaceChildren(
        EmptyState(document, 'Sessie verlopen', 'Log opnieuw in om deze informatie te bekijken.')
      );
    },
    dispose() {
      current = null;
      search?.removeEventListener('input', paint);
      filter?.removeEventListener('change', paint);
      reset?.removeEventListener('click', clearFilters);
    },
  };
}

export function snapshotFacts(snapshot) {
  return ['devices', 'sessions', 'jobs', 'audit'].map((name) => {
    const ready = snapshot.availability[name] === 'ready';
    return {
      name,
      label: TABLES[name].title,
      value: ready ? snapshot[name].length : null,
      detail: !ready
        ? 'Bron niet beschikbaar'
        : name === 'devices'
          ? `${snapshot.devices.filter((device) => device.health === 'healthy').length} met status bereikbaar`
          : name === 'jobs'
            ? `${snapshot.jobs.filter((job) => job.state === 'running').length} met status bezig`
            : name === 'audit'
              ? 'Recente gebeurtenissen'
              : 'MCP-verbindingen',
    };
  });
}

export function OverviewPanel(document, { onInspect = null } = {}) {
  const facts = document.querySelector('[data-snapshot-facts]');
  const activity = document.querySelector('[data-activity]');
  const counts = [...document.querySelectorAll('[data-nav-count]')];
  function message(title, detail) {
    facts?.replaceChildren(element(document, 'p', 'state-detail', detail));
    activity?.replaceChildren(EmptyState(document, title, detail));
    counts.forEach((node) => {
      node.textContent = '—';
    });
  }
  function show(snapshot, { stale = false } = {}) {
    if (facts) {
      facts.dataset.state = stale ? 'stale' : 'ready';
      facts.replaceChildren(
        ...snapshotFacts(snapshot).map((fact) => {
          const link = element(document, 'a', 'snapshot-fact');
          link.href = `#${fact.name}`;
          link.dataset.state = fact.value === null ? 'unavailable' : 'ready';
          link.append(
            element(document, 'span', 'fact-label', fact.label),
            element(document, 'strong', 'fact-value', fact.value ?? '—'),
            element(document, 'span', 'fact-detail', fact.detail)
          );
          return link;
        })
      );
    }
    counts.forEach((node) => {
      node.textContent =
        snapshot.availability[node.dataset.navCount] === 'ready'
          ? String(snapshot[node.dataset.navCount].length)
          : '—';
    });
    if (!activity) return;
    activity.removeAttribute('aria-busy');
    activity.dataset.state = stale ? 'stale' : 'ready';
    if (snapshot.availability.audit !== 'ready') {
      activity.replaceChildren(
        EmptyState(document, 'Auditbron niet beschikbaar', 'Vernieuw om het opnieuw te proberen.')
      );
    } else if (!snapshot.audit.length) {
      activity.replaceChildren(
        EmptyState(
          document,
          'Nog geen recente activiteit',
          'Nieuwe gebeurtenissen verschijnen na vernieuwen.'
        )
      );
    } else {
      const list = element(document, 'ol', 'activity-list');
      for (const row of snapshot.audit.slice(0, 5)) {
        const item = element(document, 'li', 'activity-item');
        const marker = element(document, 'span', 'activity-mark', '↳');
        marker.setAttribute('aria-hidden', 'true');
        const body = element(document, 'div', 'activity-content');
        const title = element(
          document,
          'button',
          'activity-title',
          row.action || row.type || 'Gebeurtenis'
        );
        title.type = 'button';
        title.addEventListener('click', () => onInspect?.('audit', row));
        const time = timeElement(document, row.ts);
        time.className = 'activity-time';
        const summary =
          row.redacted_summary.length > 180
            ? row.redacted_summary.slice(0, 180) + '…'
            : row.redacted_summary;
        body.append(
          title,
          element(document, 'p', '', summary || 'Geen samenvatting beschikbaar.'),
          time
        );
        item.append(marker, body);
        list.append(item);
      }
      activity.replaceChildren(list);
    }
  }
  return {
    show,
    loading(previous) {
      if (previous) show(previous, { stale: true });
      else message('Activiteit laden', 'Waarneming laden.');
      activity?.setAttribute('aria-busy', 'true');
    },
    error(previous) {
      if (previous) show(previous, { stale: true });
      else message('Geen waarneming', 'Vernieuw om het opnieuw te proberen.');
      activity?.removeAttribute('aria-busy');
    },
    unauthorized() {
      message('Sessie verlopen', 'Log opnieuw in om de waarneming te bekijken.');
      facts?.removeAttribute('data-state');
      activity?.removeAttribute('aria-busy');
    },
  };
}

export function AccountPanel(document) {
  const fields = document.querySelector('[data-account-fields]');
  const links = document.querySelector('[data-account-links]');
  const status = document.querySelector('[data-account-status]');
  return {
    loading() {
      if (status) status.textContent = 'Toegang controleren…';
      fields?.setAttribute('aria-busy', 'true');
    },
    show(account) {
      if (!fields || !account) return;
      const scopes = element(document, 'ul', 'scope-list');
      scopes.append(...account.scopes.map((scope) => element(document, 'li', '', scope)));
      fields.replaceChildren(
        evidenceList(
          document,
          [
            ['Identiteit', account.subject],
            ['Identityprovider', account.issuer],
            ['Commander-resource', account.resource],
            ['Browserclient', account.clientId],
            ['Rechten in deze sessie', scopes],
            ['Toegang geldig tot', timeElement(document, account.expiresAt)],
          ],
          'account-details'
        )
      );
      fields.removeAttribute('aria-busy');
      if (status) status.textContent = 'Toegang gecontroleerd.';
      for (const subject of document.querySelectorAll('[data-account-subject]'))
        subject.textContent = account.subject;
      if (links) {
        links.replaceChildren();
        for (const [value, label] of [
          [account.accountUrl, 'Account beheren'],
          [account.connectionsUrl, 'Verbindingen beheren'],
        ]) {
          const href = trustedAccountUrl(value, account.issuer);
          if (!href) continue;
          const link = element(document, 'a', 'button', label);
          link.href = href;
          links.append(link);
        }
      }
    },
    unavailable() {
      fields?.removeAttribute('aria-busy');
      fields?.replaceChildren(
        EmptyState(
          document,
          'Sessiegegevens niet beschikbaar',
          'Kies Vernieuwen om je toegang opnieuw te controleren.'
        )
      );
      links?.replaceChildren();
      if (status) status.textContent = 'Toegangsgegevens konden niet worden opgehaald.';
    },
  };
}

export function DetailPanel(document) {
  const dialog = document.querySelector('[data-detail-dialog]');
  const body = document.querySelector('[data-detail-body]');
  const title = document.querySelector('[data-detail-title]');
  const kind = document.querySelector('[data-detail-kind]');
  const close = document.querySelector('[data-close-details]');
  function clear() {
    if (dialog?.open) dialog.close();
    body?.replaceChildren();
    if (title) title.textContent = 'Details';
    if (kind) kind.textContent = '';
  }
  close?.addEventListener('click', clear);
  dialog?.addEventListener('close', clear);
  return {
    open(name, row, snapshot, { stale = false } = {}) {
      if (!dialog || !body || !TABLES[name] || !snapshot) return;
      const definition = TABLES[name];
      title.textContent = row[definition.identity] || definition.singular;
      kind.textContent = definition.singular;
      const labels = {
        audit_id: 'Auditreferentie',
        ts: 'Tijd',
        type: 'Gebeurtenis',
        action: 'Actie',
        status: 'Resultaat',
        device_id: 'Apparaat',
        session_id: 'Sessie',
        principal: 'Identiteit',
        redacted_summary: 'Geredigeerde samenvatting',
      };
      const fields =
        name === 'audit'
          ? Object.entries(labels).map(([key, label]) => ({ key, label }))
          : definition.columns;
      body.replaceChildren(
        element(
          document,
          'p',
          'detail-observation',
          `Waargenomen op ${formatTime(snapshot.observed_at)} (Amsterdam).`
        ),
        evidenceList(
          document,
          fields.map(({ key, label, badge, time }) => [
            label,
            badge
              ? StatusBadge(document, row[key])
              : time
                ? timeElement(document, row[key])
                : row[key],
          ])
        )
      );
      if (stale)
        body.prepend(
          EmptyState(
            document,
            'Vorige waarneming',
            'Deze gegevens konden niet opnieuw worden opgehaald en zijn niet actueel.'
          )
        );
      const detail =
        name === 'devices'
          ? 'Gebruik bij een actie altijd deze expliciete apparaatidentiteit. Een bereikbare route is geen uitvoeringsrecht.'
          : name === 'jobs'
            ? 'Dit is de waargenomen taakstatus. Beëindigd is geen zelfstandig bewijs dat alle effecten zijn geverifieerd.'
            : name === 'sessions'
              ? 'Een MCP-sessie en je browsersessie hebben ieder hun eigen toegang.'
              : 'Alleen de geredigeerde gebeurtenis is beschikbaar. Ruwe uitvoer en tokens horen niet in dit overzicht.';
      body.append(element(document, 'p', 'detail-note', detail));
      if (!dialog.open) dialog.showModal();
    },
    clear,
    dispose() {
      clear();
      close?.removeEventListener('click', clear);
      dialog?.removeEventListener('close', clear);
    },
  };
}

export function operatorView(hash) {
  const view = String(hash || '').replace(/^#/, '');
  return ['devices', 'sessions', 'jobs', 'audit', 'access'].includes(view) ? view : 'overview';
}

export function mountViews(document) {
  const view = document.defaultView;
  const sections = [...document.querySelectorAll('[data-view]')];
  if (!view || !sections.length) return () => {};
  const heading = document.querySelector('[data-view-heading]');
  const description = document.querySelector('.page-heading [data-view-description]');
  const breadcrumb = document.querySelector('[data-breadcrumb]');
  const links = [...document.querySelectorAll('[data-view-link]')];
  function activate(focus = false) {
    const current = operatorView(view.location.hash);
    for (const section of sections) {
      section.hidden = section.dataset.view !== current;
      if (!section.hidden) {
        if (heading) heading.textContent = section.dataset.viewTitle;
        if (description) description.textContent = section.dataset.viewDescription;
        if (breadcrumb) breadcrumb.textContent = section.dataset.viewTitle;
        document.title = `${section.dataset.viewTitle} · Commander`;
      }
    }
    for (const link of links) {
      if (link.dataset.viewLink === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (focus && heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      view.scrollTo({ top: 0, behavior: 'auto' });
    }
  }
  const onHash = () => activate(true);
  // Native fragment scrolling happens after module initialization. Restore the
  // shared heading after initial navigation/reload has applied that scroll.
  const onShow = (event) => {
    if (!event.persisted && view.location.hash) activate(true);
  };
  activate();
  view.addEventListener('hashchange', onHash);
  view.addEventListener('pageshow', onShow);
  return () => {
    view.removeEventListener('hashchange', onHash);
    view.removeEventListener('pageshow', onShow);
  };
}

export function mountNavigation(document) {
  const view = document.defaultView;
  const toggle = document.querySelector('[data-menu-toggle]');
  const close = document.querySelector('[data-close-navigation]');
  const rail = document.querySelector('#commander-navigation');
  const backdrop = document.querySelector('[data-nav-backdrop]');
  const main = document.querySelector('.main-column');
  if (!view || !toggle || !rail) return () => {};
  const media = view.matchMedia('(max-width: 760px)');
  let open = false;
  document.body.dataset.enhanced = 'true';
  function setOpen(value, restore = false) {
    open = Boolean(value && media.matches);
    document.body.dataset.navigationOpen = String(open);
    rail.inert = media.matches && !open;
    if (main) main.inert = open;
    if (backdrop) backdrop.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Navigatie sluiten' : 'Navigatie openen');
    if (open) close?.focus();
    else if (restore) toggle.focus();
  }
  const onToggle = () => setOpen(!open, open);
  const onClose = () => setOpen(false, true);
  const onResize = () => setOpen(false);
  const onLink = (event) => {
    if (event.target.closest('a[href]')) setOpen(false);
  };
  const onKey = (event) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
    if (event.key !== 'Tab') return;
    const focusable = [...rail.querySelectorAll('a[href], button:not([disabled])')].filter(
      (node) => node.getClientRects().length
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (
      event.shiftKey &&
      (document.activeElement === first || !rail.contains(document.activeElement))
    ) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  setOpen(false);
  toggle.addEventListener('click', onToggle);
  close?.addEventListener('click', onClose);
  backdrop?.addEventListener('click', onClose);
  rail.addEventListener('click', onLink);
  document.addEventListener('keydown', onKey);
  media.addEventListener('change', onResize);
  return () => {
    setOpen(false);
    rail.inert = false;
    toggle.removeEventListener('click', onToggle);
    close?.removeEventListener('click', onClose);
    backdrop?.removeEventListener('click', onClose);
    rail.removeEventListener('click', onLink);
    document.removeEventListener('keydown', onKey);
    media.removeEventListener('change', onResize);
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
  const label = button.querySelector('[data-theme-label]') || button;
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
    button.setAttribute(
      'aria-label',
      `Schakel naar ${theme === 'dark' ? 'licht' : 'donker'} thema`
    );
    button.setAttribute('aria-pressed', String(theme === 'dark'));
    label.textContent = theme === 'dark' ? 'Licht thema' : 'Donker thema';
  };
  const toggle = () => {
    selected = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      view.localStorage.setItem('commander-theme', selected);
    } catch {}
    apply();
  };
  apply();
  button.addEventListener('click', toggle);
  preference.addEventListener('change', apply);
  return () => {
    button.removeEventListener('click', toggle);
    preference.removeEventListener('change', apply);
  };
}
