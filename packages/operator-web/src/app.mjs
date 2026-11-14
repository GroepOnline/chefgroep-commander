import { createSnapshotController, SECTIONS } from './snapshot.mjs';
import {
  AccountPanel,
  DataPanel,
  DetailPanel,
  OverviewPanel,
  formatTime,
  mountCopyActions,
  mountNavigation,
  mountTheme,
  mountViews,
} from './components.mjs';

export function mountWebMcp(document, { refresh, readSnapshot }) {
  const context = document.modelContext;
  if (typeof context?.registerTool !== 'function') return () => {};
  const lifecycle = new AbortController();
  const tool = {
    name: 'commander_operator_snapshot',
    description:
      'Refresh and read the authenticated same-origin Commander operator snapshot. No commands or mutations.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, consequentialHint: false, untrustedContentHint: true },
    async execute(args = {}, { signal } = {}) {
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        Reflect.ownKeys(args).length
      ) {
        throw new Error('This read-only tool accepts no arguments');
      }
      if (lifecycle.signal.aborted) throw new Error('Operator view closed');
      if (signal?.aborted) throw new Error('Operator tool cancelled');
      await refresh();
      if (lifecycle.signal.aborted) throw new Error('Operator view closed');
      if (signal?.aborted) throw new Error('Operator tool cancelled');
      const snapshot = readSnapshot();
      if (!snapshot)
        throw new Error(
          'No fresh authenticated operator snapshot; use the visible login or retry controls'
        );
      return JSON.stringify(snapshot);
    },
  };
  try {
    Promise.resolve(context.registerTool(tool, { signal: lifecycle.signal })).catch(() =>
      lifecycle.abort()
    );
  } catch {
    lifecycle.abort();
  }
  return () => lifecycle.abort();
}

export function clearAuthenticatedState(identity, observed) {
  if (identity) {
    identity.replaceChildren();
    identity.hidden = true;
    identity.dataset.state = 'unauthorized';
  }
  if (observed) {
    observed.removeAttribute('datetime');
    observed.textContent = 'Geen actuele waarneming';
  }
}

export function mountOperator(
  document,
  { fetch: fetchImpl = document.defaultView.fetch.bind(document.defaultView) } = {}
) {
  const cleanup = [
    mountCopyActions(document),
    mountTheme(document),
    mountNavigation(document),
    mountViews(document),
  ];
  const status = document.querySelector('[data-snapshot-status]');
  const observed = document.querySelector('[data-observed]');
  const refresh = document.querySelector('[data-refresh]');
  // The access view's account refresh is a same-view action: a plain link to
  // /app#access is a no-op fragment navigation and never re-reads the session.
  const accountRefresh = document.querySelector('[data-refresh-account]');
  const identities = [...document.querySelectorAll('[data-authenticated-identity]')];
  const expired = document.querySelector('[data-access-expired]');
  let controller = null;
  let snapshotState = null;
  let clearPrivateView = () => {};
  for (const time of document.querySelectorAll('[data-format-time]'))
    time.textContent = formatTime(time.dateTime);
  if (status && refresh) {
    const detail = DetailPanel(document);
    const account = AccountPanel(document);
    const inspect = (name, row) => {
      const snapshot =
        snapshotState?.kind === 'ready' ? snapshotState.snapshot : snapshotState?.previous;
      detail.open(name, row, snapshot, { stale: snapshotState?.kind !== 'ready' });
    };
    const panels = SECTIONS.map((name) => {
      const host = document.querySelector(`[data-panel="${name}"]`);
      return host ? DataPanel(document, host, name, { onInspect: inspect }) : null;
    }).filter(Boolean);
    const overview = OverviewPanel(document, { onInspect: inspect });
    const dataViews = [...panels, overview];
    const login = document.querySelector('[data-login-again]');
    clearPrivateView = () => {
      identities.forEach((identity) => clearAuthenticatedState(identity));
      clearAuthenticatedState(null, observed);
      dataViews.forEach((panel) => panel.unauthorized());
      detail.clear();
      if (expired) expired.hidden = false;
    };
    cleanup.push(
      () => panels.forEach((panel) => panel.dispose()),
      () => detail.dispose()
    );
    controller = createSnapshotController({
      fetch: fetchImpl,
      includeAccount: true,
      expectedSubject: document.querySelector('[data-account-subject]')?.textContent ?? null,
      sessionBinding:
        document.querySelector('form[action="/app/logout"] input[name="csrf"]')?.value ?? null,
      render(state) {
        snapshotState = state;
        refresh.setAttribute('aria-busy', String(state.kind === 'loading'));
        refresh.setAttribute('aria-disabled', String(state.kind === 'loading'));
        refresh.querySelector('span').textContent =
          state.kind === 'loading' ? 'Vernieuwen…' : 'Vernieuwen';
        accountRefresh?.setAttribute('aria-busy', String(state.kind === 'loading'));
        accountRefresh?.setAttribute('aria-disabled', String(state.kind === 'loading'));
        if (login) login.hidden = state.kind !== 'unauthorized';
        status.dataset.state = state.kind;
        if (state.kind !== 'ready') detail.clear();
        if (state.kind === 'ready') {
          const snapshot = state.snapshot;
          const partial = Object.values(snapshot.availability).includes('unavailable');
          status.textContent = partial
            ? 'Waarneming geladen; niet alle bronnen beschikbaar.'
            : state.accountUnavailable
              ? 'Waarneming geladen; toegangsgegevens niet beschikbaar.'
              : 'Waarneming geladen.';
          if (observed) {
            const date = new Date(snapshot.observed_at);
            observed.dateTime = snapshot.observed_at;
            observed.textContent = new Intl.DateTimeFormat('nl-NL', {
              dateStyle: 'medium',
              timeStyle: 'medium',
              timeZone: 'Europe/Amsterdam',
            }).format(date);
          }
          dataViews.forEach((panel) => panel.show(snapshot));
          if (state.account) account.show(state.account);
          else account.unavailable();
        } else if (state.kind === 'loading') {
          status.textContent = state.previous
            ? 'Vernieuwen; vorige waarneming blijft zichtbaar.'
            : 'Waarneming laden.';
          dataViews.forEach((panel) => panel.loading(state.previous));
          account.loading();
        } else if (state.kind === 'unauthorized') {
          status.textContent = 'Sessie verlopen. Log opnieuw in.';
          clearPrivateView();
        } else {
          status.textContent = state.previous
            ? 'Vernieuwen mislukt. Getoonde gegevens zijn niet actueel.'
            : 'Waarneming niet beschikbaar. Probeer opnieuw.';
          dataViews.forEach((panel) => panel.error(state.previous));
          account.unavailable();
        }
      },
    });
    const onRefresh = () => {
      if (snapshotState?.kind !== 'loading') void controller.refresh();
    };
    refresh.addEventListener('click', onRefresh);
    cleanup.push(() => refresh.removeEventListener('click', onRefresh));
    accountRefresh?.addEventListener('click', onRefresh);
    cleanup.push(() => accountRefresh?.removeEventListener('click', onRefresh));
    cleanup.push(
      mountWebMcp(document, {
        refresh: controller.refresh,
        readSnapshot: () => (snapshotState?.kind === 'ready' ? snapshotState.snapshot : null),
      })
    );
    void controller.refresh();
  }
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      snapshotState = null;
      controller?.dispose();
      if (controller) clearPrivateView();
      cleanup.forEach((remove) => remove());
    },
  };
}

if (typeof document !== 'undefined') {
  const app = mountOperator(document);
  window.addEventListener('pagehide', () => app.dispose());
  // A cached page must acquire a newly validated session and CSRF form before
  // displaying private data again, including after logging out in another tab.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload();
  });
}
