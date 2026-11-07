function escape(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char]
  );
}

const ICONS = Object.freeze({
  command: '<path d="m6 7 5 5-5 5M13 17h5"/>',
  overview:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  devices: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4M7 8h4"/>',
  sessions: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 8 4 4-4 4m7 0h3"/>',
  jobs: '<path d="M9 4h6m-6 0a1 1 0 0 0-1 1v1h8V5a1 1 0 0 0-1-1M8 5H6a2 2 0 0 0-2 2v13h16V7a2 2 0 0 0-2-2h-2M8 11h8M8 15h5"/>',
  audit: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5"/>',
  access: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5"/>',
  connect:
    '<path d="m10 13 4-4M8 15l-1 1a4.2 4.2 0 0 1-6-6l5-5a4.2 4.2 0 0 1 6 0m0 4 1-1a4.2 4.2 0 0 1 6 6l-5 5a4.2 4.2 0 0 1-6 0" transform="translate(2 0)"/>',
  home: '<path d="m3 11 9-8 9 8M5 10v11h14V10M9 21v-7h6v7"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v13h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  refresh:
    '<path d="M20 7v5h-5M4 17v-5h5M5.2 8a7 7 0 0 1 11.5-3L20 9M4 15l3.3 4A7 7 0 0 0 18.8 16"/>',
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  alert: '<path d="m12 3 10 18H2zM12 9v5m0 3v.01"/>',
});

function Icon(name, className = '') {
  return `<svg class="icon ${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] || ICONS.command}</svg>`;
}

function CopyAction(value, label = 'Kopieer URL') {
  return `<div class="copy-group" data-copy-group>
    <pre class="copy-value"><code data-copy>${escape(value)}</code></pre>
    <button class="button" type="button" data-copy-from>${Icon('copy')}<span>${escape(label)}</span></button>
    <p class="copy-feedback" role="status" data-copy-status></p>
  </div>`;
}

function PageHeading(title, description) {
  return `<header class="page-heading"><div><h1>${escape(title)}</h1>
    <p class="intro">${escape(description)}</p></div></header>`;
}

function LoginNotice(config) {
  if (config.loginEnabled)
    return `<p class="identity-note">${Icon('access')}<span>Aanmelden via ${escape(config.identityProviderLabel)}.</span></p>`;
  return `<div class="setup-note" role="note">${Icon('access')}<div><strong>Webaanmelding nog niet ingesteld</strong>
    <p>${
      config.authConfigured
        ? 'De MCP-verbinding gebruikt de ingestelde autorisatie. De webconsole moet nog worden gekoppeld aan je identityprovider.'
        : 'Vraag de beheerder om de toegang voor deze gateway in te stellen.'
    }</p></div></div>`;
}

function Endpoint(config, { compact = false } = {}) {
  return `<section class="endpoint-section${compact ? ' compact' : ''}" aria-labelledby="endpoint-title">
    <div class="section-heading"><div><h2 id="endpoint-title">Jouw MCP-verbinding</h2><p>Kopieer dit adres naar je client.</p></div><span class="protocol-label">Streamable HTTP</span></div>
    ${CopyAction(config.mcpUrl)}
  </section>`;
}

function ClientGuide({ id, title, description, steps, snippet }, index) {
  return `<details class="client-guide" id="${id}" name="commander-client"${index === 0 ? ' open' : ''}>
    <summary><span class="client-symbol" aria-hidden="true">${Icon('command')}</span><span class="client-title"><strong>${escape(title)}</strong><span>${escape(description)}</span></span><span class="disclosure" aria-hidden="true">+</span></summary>
    <div class="client-body"><ol class="client-steps">${steps.map((step) => `<li>${escape(step)}</li>`).join('')}</ol>
    ${snippet ? CopyAction(snippet, 'Kopieer configuratie') : ''}</div>
  </details>`;
}

function ConnectPage(config) {
  const authStep = config.authConfigured
    ? `Rond de autorisatie af bij ${config.identityProviderLabel}. Controleer welke apparaten en rechten je client mag gebruiken.`
    : 'Gebruik de toegangsmethode die de beheerder voor deze gateway heeft ingesteld.';
  const clients = [
    {
      id: 'chatgpt',
      title: 'ChatGPT',
      description: 'Commander in je gesprekken',
      steps: [
        'Open de instellingen voor apps en voeg de Commander-connector toe, of maak een custom MCP-verbinding als je workspace dat toestaat.',
        'Gebruik het bovenstaande MCP-adres.',
        authStep,
        'Ververs de tools en vraag Commander welke apparaten voor jou beschikbaar zijn.',
      ],
    },
    {
      id: 'claude',
      title: 'Claude',
      description: 'Een remote connector voor je assistent',
      steps: [
        'Voeg in de connectorinstellingen een remote MCP-server toe.',
        'Gebruik het bovenstaande MCP-adres met HTTP-transport.',
        authStep,
      ],
    },
    {
      id: 'cursor',
      title: 'Cursor',
      description: 'Toegang vanuit je ontwikkelomgeving',
      steps: [
        'Voeg deze MCP-configuratie toe aan je project- of gebruikersinstellingen.',
        'Ververs de MCP-verbindingen.',
        authStep,
      ],
      snippet: JSON.stringify({ mcpServers: { commander: { url: config.mcpUrl } } }, null, 2),
    },
    {
      id: 'codex',
      title: 'Codex',
      description: 'Dezelfde apparaten en toegangsregels',
      steps: [
        'Voeg Commander toe als remote MCP-server in de MCP-instellingen van Codex.',
        'Gebruik het bovenstaande adres met Streamable HTTP.',
        authStep,
      ],
    },
    {
      id: 'generic',
      title: 'Andere MCP-client',
      description: 'Elke client met ondersteund HTTP-transport',
      steps: [
        'Configureer een remote Streamable HTTP-verbinding met het MCP-adres.',
        'Laat de client de autorisatieserver ontdekken via de OAuth-metadata van de gateway.',
        authStep,
        'Kies bij elke actie expliciet het bedoelde apparaat.',
      ],
    },
  ];
  return `${PageHeading('Verbind je client.', 'Gebruik Commander vanuit de assistent of ontwikkelomgeving waarmee je al werkt.')}
    <div class="connect-layout"><div>${Endpoint(config)}
      <div class="client-list" aria-label="Instellen per client">${clients.map(ClientGuide).join('')}</div>
    </div><aside class="connection-guide" aria-labelledby="connection-guide-title">
      <span class="guide-symbol" aria-hidden="true">${Icon('connect')}</span><h2 id="connection-guide-title">Van aanmelden naar werken</h2>
      <ol class="connection-steps"><li><strong>Verbind</strong><p>Voeg het MCP-adres toe aan je client.</p></li><li><strong>Geef toegang</strong><p>Bevestig je identiteit en controleer de gevraagde rechten.</p></li><li><strong>Controleer</strong><p>Laat de client de beschikbare tools en apparaten ophalen.</p></li></ol>
      ${LoginNotice(config)}
      ${config.loginEnabled ? '<a class="button full-width" href="/app">Open Control Center</a>' : ''}
    </aside></div>
    <section class="help-section" aria-labelledby="help-title"><h2 id="help-title">Hulp bij verbinden</h2>
      <details><summary>Inloggen gelukt, maar geen tools?</summary><p>Aanmelden en tools ophalen zijn afzonderlijke stappen. Controleer of je client precies het MCP-adres hierboven gebruikt en ververs de verbinding. Blijft het probleem bestaan, laat de beheerder de toegang tot dit adres en de gateway controleren.</p></details>
      <details><summary>Een apparaat ontbreekt</summary><p>Een verbonden client krijgt alleen toegang binnen de ingestelde rechten. Controleer met de beheerder of het apparaat is geregistreerd, een actieve route heeft en aan jouw identiteit is toegewezen.</p></details>
      <details><summary>Je toegang is verlopen</summary><p>Meld je opnieuw aan in de client die je gebruikt. Een browsersessie in Control Center en een MCP-client hebben ieder hun eigen verbinding.</p></details>
    </section>`;
}

function LandingPage(config) {
  return `<section class="welcome"><div class="welcome-copy"><p class="product-name">ChefGroep Commander</p>
      <h1>Je apparaten.<br>Onder jouw controle.</h1><p class="intro">Verbind je AI-client met je eigen apparaten. Houd overzicht over sessies, volg taken en zie wat er werkelijk is gebeurd.</p>
      <div class="hero-actions">${config.loginEnabled ? `<a class="button primary" href="/app">Open Control Center ${Icon('arrow')}</a>` : ''}<a class="button${config.loginEnabled ? '' : ' primary'}" href="/connect">Clients koppelen ${Icon('connect')}</a></div>
      ${LoginNotice(config)}
    </div><div class="welcome-panel" aria-labelledby="welcome-panel-title"><span class="welcome-mark" aria-hidden="true">${Icon('command')}</span>
      <h2 id="welcome-panel-title">Eén plek voor je uitvoering.</h2><p>Van de gekozen machine tot de vastgelegde gebeurtenis: houd de context bij je werk.</p>
      <ul class="welcome-features"><li>${Icon('devices')}<span><strong>Het juiste apparaat</strong>Bekijk identiteit, bereikbaarheid en route.</span></li><li>${Icon('access')}<span><strong>De juiste toegang</strong>Aanmelden en rechten blijven onder jouw beheer.</span></li><li>${Icon('audit')}<span><strong>Een herleidbaar resultaat</strong>Volg sessies, taken en geredigeerde gebeurtenissen.</span></li></ul>
    </div></section>
    ${Endpoint(config, { compact: true })}
    <section class="getting-started" aria-labelledby="getting-started-title"><div><h2 id="getting-started-title">Begin met een verbinding</h2><p>ChatGPT, Claude, Cursor, Codex of een andere MCP-client: je gebruikt dezelfde gateway en dezelfde toegangsregels.</p></div><a class="text-action" href="/connect">Bekijk de stappen ${Icon('arrow')}</a></section>`;
}

const VIEWS = Object.freeze([
  ['overview', 'Overzicht', 'Systeem en recente activiteit uit één waarneming.'],
  ['devices', 'Apparaten', 'Bekijk geregistreerde apparaten, bereikbaarheid en routes.'],
  ['sessions', 'Sessies', 'Volg de MCP-verbindingen en bijbehorende identiteit.'],
  ['jobs', 'Taken', 'Bekijk de laatst waargenomen toestand van het werk.'],
  ['audit', 'Audit', 'Bekijk gebeurtenissen en hun geredigeerde context.'],
  ['access', 'Toegang', 'Je browsersessie, identityprovider en rechten.'],
]);

function DataView(name, title, description, filterLabel) {
  return `<section id="${name}" class="workspace-view" data-view="${name}" data-view-title="${title}" data-view-description="${escape(description)}" aria-labelledby="view-${name}" data-table-section>
    <h2 class="sr-only" id="view-${name}">${title}</h2>
    <div class="table-toolbar"><label class="search-field" for="search-${name}">${Icon('search')}<span class="sr-only">Zoek in ${title.toLowerCase()}</span><input id="search-${name}" type="search" data-table-search placeholder="Zoek in ${title.toLowerCase()}…" autocomplete="off" spellcheck="false" maxlength="256"></label>
      <label class="filter-field" for="filter-${name}"><span>${filterLabel}</span><select id="filter-${name}" data-table-filter disabled><option value="">Alles</option></select></label>
      <button class="button quiet" type="button" data-clear-filters hidden>Filters wissen</button></div>
    <div class="table-meta"><p data-result-count role="status">Waarneming laden.</p><p>Maximaal 200 rijen per bron</p></div>
    <div data-panel="${name}" aria-busy="true"><p class="state-detail">Waarneming laden.</p></div>
  </section>`;
}

function trustedIdentityLink(value, issuer) {
  if (typeof value !== 'string' || typeof issuer !== 'string') return null;
  try {
    const target = new URL(value);
    const identity = new URL(issuer);
    if (
      target.protocol !== 'https:' ||
      identity.protocol !== 'https:' ||
      target.origin !== identity.origin ||
      target.username ||
      target.password
    )
      return null;
    return target.href;
  } catch {
    return null;
  }
}

function AccountView(config) {
  const account = config.account;
  const accountUrl = trustedIdentityLink(account?.accountUrl, account?.issuer);
  const connectionsUrl = trustedIdentityLink(account?.connectionsUrl, account?.issuer);
  const expires =
    typeof account?.expiresAt === 'string' && Number.isFinite(Date.parse(account.expiresAt))
      ? account.expiresAt
      : null;
  const scopeList = Array.isArray(account?.scopes)
    ? account.scopes.filter((scope) => typeof scope === 'string')
    : [];
  return `<section id="access" class="workspace-view" data-view="access" data-view-title="Toegang" data-view-description="Je browsersessie, identityprovider en rechten." aria-labelledby="view-access">
    <h2 class="sr-only" id="view-access">Toegang</h2><div data-authenticated-identity>
      <div class="access-heading">${Icon('access')}<div><h2>Je Commander-sessie</h2><p>Aangemeld via ${escape(config.identityProviderLabel)}.</p></div><span class="read-only-label">Alleen lezen</span></div>
      <p class="account-status" data-account-status role="status">Sessiegegevens bij openen van de pagina.</p>
      <div data-account-fields><dl class="account-details"><div><dt>Identiteit</dt><dd>${escape(account?.subject || config.user?.sub || 'Niet beschikbaar')}</dd></div>
        <div><dt>Identityprovider</dt><dd>${escape(account?.issuer || config.identityProviderLabel)}</dd></div>
        <div><dt>Commander-resource</dt><dd class="identifier">${escape(account?.resource || config.mcpUrl)}</dd></div>
        ${account?.clientId ? `<div><dt>Browserclient</dt><dd class="identifier">${escape(account.clientId)}</dd></div>` : ''}
        <div><dt>Rechten in deze sessie</dt><dd>${scopeList.length ? `<ul class="scope-list">${scopeList.map((scope) => `<li>${escape(scope)}</li>`).join('')}</ul>` : 'Geen rechten beschikbaar in deze weergave'}</dd></div>
        <div><dt>Toegang geldig tot</dt><dd>${expires ? `<time datetime="${escape(expires)}" data-format-time>${escape(expires)}</time>` : 'Niet beschikbaar'}</dd></div></dl></div>
      <p class="access-explanation">Deze console leest de gegevens waarvoor je toegang hebt. Uitvoering via een client en toegang tot afzonderlijke apparaten worden apart gecontroleerd.</p>
      <div class="account-actions" data-account-links>${accountUrl ? `<a class="button" href="${escape(accountUrl)}">Account beheren ${Icon('account')}</a>` : ''}${connectionsUrl ? `<a class="button" href="${escape(connectionsUrl)}">Verbindingen beheren ${Icon('connect')}</a>` : ''}</div>
      <div class="account-actions"><button class="button" type="button" data-refresh-account>Sessiegegevens vernieuwen</button><form method="post" action="/app/logout"><input type="hidden" name="csrf" value="${escape(config.csrf)}"><button class="button" type="submit">Uitloggen bij Commander</button></form></div>
      <p class="state-detail">Uitloggen bij Commander sluit deze browsersessie. Je account en verbindingen in andere clients beheer je bij je identityprovider.</p>
    </div><div class="access-expired" data-access-expired hidden><h2>Sessie verlopen</h2><p>Meld je opnieuw aan om je account en toegangsgegevens te bekijken.</p><a class="button primary" href="/app/login">Opnieuw inloggen</a></div>
  </section>`;
}

function OperatorPage(config) {
  return `<div class="operator-heading"><header class="page-heading"><div><h1 data-view-heading>Overzicht</h1><p class="intro" data-view-description>Systeem en recente activiteit uit één waarneming.</p></div></header>
    <div class="observation-actions"><a class="button primary" href="/app/login" data-login-again hidden>Opnieuw inloggen</a><button class="button" type="button" data-refresh>${Icon('refresh')}<span>Vernieuwen</span></button></div></div>
    <section class="observation-bar" aria-label="Waarneming"><p data-snapshot-status role="status" class="observation-status">Waarneming laden.</p><p class="observation-time">Laatst opgehaald: <time data-observed>nog niet beschikbaar</time></p></section>
    <noscript><p class="setup-note">Schakel JavaScript in om de actuele gatewaygegevens op te halen. De links voor toegang en verbindingen blijven beschikbaar.</p></noscript>
    <div class="operator-workspace">
      <section id="overview" class="workspace-view" data-view="overview" data-view-title="Overzicht" data-view-description="Systeem en recente activiteit uit één waarneming." aria-labelledby="view-overview"><h2 class="sr-only" id="view-overview">Overzicht</h2>
        <div class="snapshot-facts" data-snapshot-facts aria-label="In deze waarneming"><p class="state-detail">Overzicht laden.</p></div>
        <div class="overview-grid"><section id="health" class="system-section" aria-labelledby="health-title"><div class="section-heading"><div><h2 id="health-title">Gateway</h2><p>Status en identiteit van deze aansluiting.</p></div>${Icon('devices')}</div><div data-panel="health" aria-busy="true"><p class="state-detail">Waarneming laden.</p></div><p class="section-note">Een bereikbare gateway bevestigt nog geen uitvoering op een apparaat.</p></section>
          <section class="activity-section" aria-labelledby="activity-title"><div class="section-heading"><div><h2 id="activity-title">Recente activiteit</h2><p>De laatste geredigeerde gebeurtenissen.</p></div><a class="text-action" href="#audit">Bekijk audit ${Icon('arrow')}</a></div><div data-activity aria-busy="true"><p class="state-detail">Activiteit laden.</p></div></section></div>
        <section class="workspace-next" aria-labelledby="workspace-next-title"><div>${Icon('connect')}<h2 id="workspace-next-title">Werken vanuit je client</h2><p>Koppel je assistent en kies bij iedere actie expliciet het apparaat waarop je wilt werken.</p></div><a class="button" href="/connect">Clients koppelen</a></section>
      </section>
      ${DataView('devices', 'Apparaten', VIEWS[1][2], 'Bereikbaarheid')}
      ${DataView('sessions', 'Sessies', VIEWS[2][2], 'Authenticatie')}
      ${DataView('jobs', 'Taken', VIEWS[3][2], 'Status')}
      ${DataView('audit', 'Audit', VIEWS[4][2], 'Resultaat')}
      ${AccountView(config)}
    </div>
    <dialog class="detail-dialog" data-detail-dialog aria-labelledby="detail-title"><div class="detail-header"><div><p class="detail-kind" data-detail-kind></p><h2 id="detail-title" data-detail-title>Details</h2></div><button class="button icon-button" type="button" data-close-details aria-label="Details sluiten">${Icon('close')}</button></div><div class="detail-body" data-detail-body></div><form method="dialog" class="detail-footer"><button class="button" type="submit">Sluiten</button></form></dialog>`;
}

function ErrorPage(config) {
  const error = config.error || {};
  let retry = '/connect';
  if (
    typeof error.retryHref === 'string' &&
    error.retryHref.startsWith('/') &&
    !error.retryHref.startsWith('//') &&
    !error.retryHref.includes('\\')
  ) {
    try {
      const candidate = new URL(error.retryHref, config.origin);
      if (candidate.origin === new URL(config.origin).origin)
        retry = candidate.pathname + candidate.search + candidate.hash;
    } catch {}
  }
  return `<section class="error-page"><span class="error-symbol" aria-hidden="true">${Icon('alert')}</span><h1>${escape(error.title || 'Aanmelden niet voltooid')}</h1><p class="intro" role="alert">${escape(error.message || 'Je browsersessie is niet aangemaakt. Probeer opnieuw of controleer de verbindingsinstellingen.')}</p><div class="hero-actions"><a class="button primary" href="${escape(retry)}">${escape(error.retryLabel || 'Verbinding controleren')}</a><a class="button" href="/">Naar start</a></div></section>`;
}

export function renderPage({
  page,
  origin,
  mcpUrl,
  loginEnabled = false,
  authConfigured = loginEnabled,
  user = null,
  csrf = null,
  account = null,
  error = null,
  identityProviderLabel = 'de ingestelde identityprovider',
  assetBasePath = '/ui',
}) {
  const config = {
    origin,
    mcpUrl: mcpUrl || `${origin}/mcp`,
    loginEnabled,
    authConfigured,
    user,
    csrf,
    account,
    error,
    identityProviderLabel,
  };
  const app = page === 'app';
  const title = app
    ? 'Control Center'
    : page === 'connect'
      ? 'Clients koppelen'
      : page === 'error'
        ? 'Aanmelden'
        : 'Commander';
  const body = app
    ? OperatorPage(config)
    : page === 'connect'
      ? ConnectPage(config)
      : page === 'error'
        ? ErrorPage(config)
        : LandingPage(config);
  const links = app
    ? VIEWS.map(
        ([id, label]) =>
          `<a href="#${id}" data-view-link="${id}"${id === 'overview' ? ' aria-current="page"' : ''}>${Icon(id)}<span>${label}</span>${['devices', 'sessions', 'jobs', 'audit'].includes(id) ? `<span class="nav-count" data-nav-count="${id}" aria-hidden="true">—</span>` : ''}</a>`
      ).join('')
    : [
        ['/', 'Start', 'home', page === 'home'],
        ['/connect', 'Clients koppelen', 'connect', page === 'connect'],
        ...(loginEnabled ? [['/app', 'Control Center', 'overview', false]] : []),
      ]
        .map(
          ([href, label, icon, current]) =>
            `<a href="${href}"${current ? ' aria-current="page"' : ''}>${Icon(icon)}<span>${label}</span></a>`
        )
        .join('');
  const subject = account?.subject || user?.sub;
  const identity = user
    ? `<div class="account-menu" data-authenticated-identity><a class="account-link" href="/app#access" aria-label="Bekijk toegang voor ${escape(subject)}"><span class="avatar" aria-hidden="true">${Icon('account')}</span><span class="account-label"><strong data-account-subject>${escape(subject)}</strong><span>Browsersessie</span></span></a><form method="post" action="/app/logout"><input type="hidden" name="csrf" value="${escape(csrf)}"><button class="button quiet logout-button" type="submit">Uitloggen bij Commander</button></form></div>`
    : loginEnabled
      ? '<a class="button" href="/app/login">Inloggen</a>'
      : '<span class="access-label">Webaanmelding niet ingesteld</span>';
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#102b46"><title>${escape(title)} · Commander</title><link rel="stylesheet" href="${escape(assetBasePath)}/connect.css"><script type="module" src="${escape(assetBasePath)}/connect.js"></script></head>
<body data-page="${app ? 'app' : 'public'}"><a class="skip-link" href="#main">Naar inhoud</a>
<div class="app-shell"><aside class="rail" id="commander-navigation" aria-label="Commander navigatie"><a class="brand" href="/" aria-label="Commander start"><span class="brand-mark">${Icon('command')}</span><span>Commander<small>ChefGroep</small></span></a><button class="button icon-button rail-close" type="button" data-close-navigation aria-label="Navigatie sluiten">${Icon('close')}</button>
    <div class="rail-content"><nav class="primary-navigation" aria-label="${app ? 'Control Center' : 'Hoofdnavigatie'}">${links}</nav>
      ${app ? `<nav class="utility-navigation" aria-label="Verbindingen"><a href="/connect">${Icon('connect')}<span>Clients koppelen</span></a><a href="/">${Icon('home')}<span>Startpagina</span></a></nav>` : ''}
      <div class="rail-bottom"><span class="rail-boundary">${Icon('access')}<span>${app ? 'Alleen lezen' : 'Expliciete toegang'}</span></span><p>${app ? 'De waarneming blijft verbonden aan de bron en het apparaat.' : 'Jouw client. Jouw apparaten. Jouw toegangsregels.'}</p></div></div>
  </aside><button class="nav-backdrop" type="button" data-nav-backdrop hidden aria-label="Navigatie sluiten"></button>
  <div class="main-column"><header class="workspace-header"><div class="header-context"><button class="button icon-button menu-toggle" type="button" data-menu-toggle aria-controls="commander-navigation" aria-expanded="false" aria-label="Navigatie openen">${Icon('menu')}</button><p class="breadcrumb">${app ? 'Control Center <span aria-hidden="true">/</span> <strong data-breadcrumb>Overzicht</strong>' : escape(title)}</p></div><div class="header-actions"><button class="button quiet theme-button" type="button" data-theme-toggle aria-label="Wissel thema">${Icon('moon')}<span data-theme-label>Thema</span></button>${identity}</div></header>
    <main id="main" tabindex="-1">${body}</main><footer class="page-footer"><span>Commander<span class="footer-divider" aria-hidden="true">/</span>${app ? 'Alleen lezen' : 'Apparaten en uitvoering'}</span><span class="footer-endpoint">${escape(config.mcpUrl)}</span></footer>
  </div></div></body></html>`;
}
