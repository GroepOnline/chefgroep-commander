import { createSnapshotController, SECTIONS } from './snapshot.mjs';
import { DataPanel, mountCopyActions, mountTheme } from './components.mjs';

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

export function mountOperator(document, { fetch: fetchImpl = document.defaultView.fetch.bind(document.defaultView) } = {}) {
  const cleanup = [mountCopyActions(document), mountTheme(document)];
  const status = document.querySelector('[data-snapshot-status]');
  const observed = document.querySelector('[data-observed]');
  const refresh = document.querySelector('[data-refresh]');
  const identity = document.querySelector('[data-authenticated-identity]');
  let controller = null;
  if (status && refresh) {
    const panels = SECTIONS.map((name) => {
      const host = document.querySelector(`[data-panel="${name}"]`);
      return host ? DataPanel(document, host, name) : null;
    }).filter(Boolean);
    const login = document.querySelector('[data-login-again]');
    controller = createSnapshotController({
      fetch: fetchImpl,
      render(state) {
        refresh.setAttribute('aria-busy', String(state.kind === 'loading'));
        if (login) login.hidden = state.kind !== 'unauthorized';
        status.dataset.state = state.kind;
        if (state.kind === 'ready') {
          const snapshot = state.snapshot;
          const partial = Object.values(snapshot.availability).includes('unavailable');
          status.textContent = partial ? 'Waarneming geladen; niet alle bronnen beschikbaar.' : 'Waarneming geladen.';
          if (observed) {
            const date = new Date(snapshot.observed_at);
            observed.dateTime = snapshot.observed_at;
            observed.textContent = new Intl.DateTimeFormat('nl-NL', {
              dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Amsterdam',
            }).format(date);
          }
          panels.forEach((panel) => panel.show(snapshot));
        } else if (state.kind === 'loading') {
          status.textContent = state.previous ? 'Vernieuwen; vorige waarneming blijft zichtbaar.' : 'Waarneming laden.';
          panels.forEach((panel) => panel.loading(state.previous));
        } else if (state.kind === 'unauthorized') {
          status.textContent = 'Sessie verlopen. Log opnieuw in.';
          clearAuthenticatedState(identity, observed);
          panels.forEach((panel) => panel.unauthorized());
        } else {
          status.textContent = state.previous
            ? 'Vernieuwen mislukt. Getoonde gegevens zijn niet actueel.'
            : 'Waarneming niet beschikbaar. Probeer opnieuw.';
          panels.forEach((panel) => panel.error(state.previous));
        }
      },
    });
    refresh.addEventListener('click', controller.refresh);
    cleanup.push(() => refresh.removeEventListener('click', controller.refresh));
    void controller.refresh();
  }
  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      controller?.dispose();
      cleanup.forEach((remove) => remove());
    },
  };
}

if (typeof document !== 'undefined') {
  const app = mountOperator(document);
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) app.dispose();
  });
}
