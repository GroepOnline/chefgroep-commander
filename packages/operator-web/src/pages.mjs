function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function CopyAction(value, label = 'Kopieer URL') {
  return `<div class="copy-group" data-copy-group>
    <pre class="copy-value"><code data-copy>${escape(value)}</code></pre>
    <button class="button" type="button" data-copy-from>${escape(label)}</button>
    <p class="copy-feedback" role="status" data-copy-status></p>
  </div>`;
}

function PageHeading(eyebrow, title, description) {
  return `<header class="page-heading"><p class="eyebrow">${escape(eyebrow)}</p>
    <h1>${escape(title)}</h1><p class="intro">${escape(description)}</p></header>`;
}

function Section(id, title, description) {
  return `<section id="${id}" class="data-section" aria-labelledby="title-${id}">
    <header class="section-heading"><div><h2 id="title-${id}">${escape(title)}</h2>
    <p>${escape(description)}</p></div><a class="section-link" href="#${id}" aria-label="${escape(title)}">#</a></header>
    <div data-panel="${id}" aria-busy="true"><p class="state-detail">Waarneming laden.</p></div>
  </section>`;
}

function ClientGuide({ id, title, description, steps, snippet }) {
  return `<section class="client-guide" id="${escape(id)}" aria-labelledby="client-${escape(id)}">
    <header><span class="client-initial" aria-hidden="true">${escape(title.slice(0, 1))}</span>
    <div><h2 id="client-${escape(id)}">${escape(title)}</h2><p>${escape(description)}</p></div></header>
    <ol class="client-steps">${steps.map((step) => `<li>${escape(step)}</li>`).join('')}</ol>
    ${snippet ? CopyAction(snippet, 'Kopieer configuratie') : ''}
  </section>`;
}

function ConnectOverview(config) {
  const { mcpUrl, authConfigured, identityProviderLabel } = config;
  const authStep = authConfigured
    ? `Voltooi de autorisatie bij ${identityProviderLabel}. De client vraagt zelf toegang.`
    : 'Gebruik de toegangsmethode die voor deze gateway is ingesteld. OAuth is hier niet geconfigureerd.';
  const cursor = JSON.stringify({ mcpServers: { commander: { url: mcpUrl } } }, null, 2);
  const clients = [
    {
      id: 'claude', title: 'Claude', description: 'Desktop, web en Claude Code',
      steps: ['Open Settings, Connectors en voeg een custom connector toe.', 'Gebruik de MCP-URL van deze gateway.', authStep],
      snippet: `claude mcp add --transport http commander ${mcpUrl}`,
    },
    {
      id: 'chatgpt', title: 'ChatGPT', description: 'Een eigen connector in Developer mode',
      steps: ['Open Settings, Apps & Connectors, Advanced en Developer mode.', 'Maak een connector met Streamable HTTP en deze MCP-URL.', authStep],
    },
    {
      id: 'cursor', title: 'Cursor', description: 'Remote MCP in je projectconfiguratie',
      steps: ['Voeg onderstaande configuratie toe aan je project- of gebruikersconfiguratie.', 'Ververs de MCP-verbindingen in Cursor.', authStep],
      snippet: cursor,
    },
    {
      id: 'codex', title: 'Codex', description: 'Dezelfde gateway, vanuit je eigen harness',
      steps: ['Voeg de MCP-URL toe als remote Streamable HTTP-server.', authStep, 'Lokale stdio-verbindingen blijven een afzonderlijke mogelijkheid.'],
    },
    {
      id: 'generic', title: 'Andere MCP-client', description: 'Protocol boven productkoppeling',
      steps: ['Gebruik Streamable HTTP met POST /mcp.', 'OAuth-discovery staat op /.well-known/oauth-protected-resource/mcp.', 'Een prompt is geen toestemming: scopes en gatewaybeleid blijven leidend.'],
    },
  ];
  return `${PageHeading('Verbindingen', 'Je client. Dezelfde uitvoeringslaag.',
    'Commander geeft je bestaande harness toegang tot expliciet gekozen apparaten. Zonder een nieuwe agent of modelroute.')}
    <section class="endpoint-section" aria-labelledby="endpoint-title">
      <div class="section-heading"><div><h2 id="endpoint-title">MCP-endpoint</h2><p>De geconfigureerde resource van deze gateway.</p></div><span class="protocol-label">Streamable HTTP</span></div>
      ${CopyAction(mcpUrl)}
    </section>
    <nav class="client-nav" aria-label="Client kiezen">${clients.map((client) => `<a href="#${client.id}">${escape(client.title)}</a>`).join('')}</nav>
    <div class="client-list">${clients.map(ClientGuide).join('')}</div>`;
}

function LandingPage(config) {
  const identity = config.authConfigured
    ? `Autorisatie verloopt via ${config.identityProviderLabel}. Client-toegang en je browsersessie blijven gescheiden.`
    : 'Toegang volgt de configuratie van deze gateway. De uitvoeringslaag vereist geen specifieke identityprovider.';
  return `${PageHeading('Commander / uitvoeringslaag', 'Van intentie naar controleerbaar werk.',
    'Eén interface voor apparaten, sessies en taken. Je harness bepaalt het werk; Commander bewaakt de uitvoering en legt het bewijs vast.')}
    <div class="hero-actions"><a class="button primary" href="/connect">Clients koppelen <span aria-hidden="true">↗</span></a>
      ${config.loginEnabled ? '<a class="button" href="/app">Open operatorconsole</a>' : '<span class="subtle">Operatorlogin niet geconfigureerd</span>'}</div>
    <section class="endpoint-section" aria-labelledby="endpoint-title"><div class="section-heading"><div>
      <h2 id="endpoint-title">Jouw gateway</h2><p>Geen impliciete hostkeuze. Geen extra model vereist.</p></div>
      <span class="protocol-label">MCP · HTTP</span></div>${CopyAction(config.mcpUrl)}</section>
    <section class="principles" aria-label="Uitvoeringsprincipes">
      <article><span class="principle-number">01</span><div><h2>Je eigen client</h2><p>Claude, ChatGPT, Cursor, Codex of een andere MCP-client. Adapters verbinden; ze nemen geen uitvoering over.</p></div></article>
      <article><span class="principle-number">02</span><div><h2>Expliciete toegang</h2><p>${escape(identity)}</p></div></article>
      <article><span class="principle-number">03</span><div><h2>Bewijs per apparaat</h2><p>Lees waarnemingen van apparaten, sessies, taken en audit. Bereikbaarheid is geen bewijs van een geslaagde opdracht.</p></div></article>
    </section>`;
}

function OperatorOverview(config) {
  return `${PageHeading('Operatorconsole / alleen-lezen', 'Uitvoering, met zicht op het bewijs.',
    'Afzonderlijke waarnemingen van gateway, apparaten en werk. Een onbekende bron blijft onbekend.')}
    <section class="observation-bar" aria-label="Waarneming">
      <div><p data-snapshot-status role="status" class="observation-status">Waarneming laden.</p>
        <p class="observation-time">Laatst opgehaald: <time data-observed>nog niet beschikbaar</time></p></div>
      <div class="observation-actions"><a class="button" href="/app/login" data-login-again hidden>Opnieuw inloggen</a>
      <button class="button" type="button" data-refresh>Vernieuwen <span aria-hidden="true">↻</span></button></div>
    </section>
    <div class="operator-workspace">
      ${Section('health', 'Systeem', 'Gateway-identiteit en runtime. Geen samengevoegde gezondheidsclaim.')}
      ${Section('devices', 'Apparaten', 'Geregistreerde routes; uitvoering blijft expliciet apparaatgebonden.')}
      ${Section('sessions', 'Sessies', 'MCP-verbindingen en de bijbehorende identiteit.')}
      ${Section('jobs', 'Taken', 'Een begrensde waarneming van recent werk.')}
      ${Section('audit', 'Audit', 'Geredigeerde gebeurtenissen. Geen command-output of tokens.')}
    </div>`;
}

function ErrorPage(config) {
  const error = config.error || {};
  let retry = '/connect';
  if (typeof error.retryHref === 'string' && error.retryHref.startsWith('/') && !error.retryHref.startsWith('//') && !error.retryHref.includes('\\')) {
    try {
      const candidate = new URL(error.retryHref, config.origin);
      if (candidate.origin === new URL(config.origin).origin) retry = candidate.pathname + candidate.search + candidate.hash;
    } catch {}
  }
  return `<section class="error-page"><span class="error-symbol" aria-hidden="true">!</span><h1>${escape(error.title || 'Aanmelden niet voltooid')}</h1><p class="intro" role="alert">${escape(error.message || 'Je browsersessie is niet aangemaakt. Probeer opnieuw of controleer de verbindingsinstellingen.')}</p><div class="hero-actions"><a class="button primary" href="${escape(retry)}">${escape(error.retryLabel || 'Verbinding controleren')}</a><a class="button" href="/">Naar start</a></div></section>`;
}

export function renderPage({ page, origin, mcpUrl, loginEnabled = false, authConfigured = loginEnabled, user = null, csrf = null, error = null, identityProviderLabel = 'de ingestelde identityprovider' }) {
  const config = { origin, mcpUrl: mcpUrl || `${origin}/mcp`, loginEnabled, authConfigured, user, csrf, error, identityProviderLabel };
  const app = page === 'app';
  const title = app ? 'Operatorconsole' : page === 'connect' ? 'Clients koppelen' : 'Commander';
  const body = page === 'error' ? ErrorPage(config) : app ? OperatorOverview(config) : page === 'connect' ? ConnectOverview(config) : LandingPage(config);
  const sections = [
    ['/', 'Start', page === 'home'],
    ['/connect', 'Clients koppelen', page === 'connect'],
    ...(loginEnabled ? [['/app', 'Operatorconsole', app]] : []),
  ];
  const identity = user
    ? `<div data-authenticated-identity><p class="account-label">Ingelogd als <span class="mono">${escape(user.sub)}</span></p>
       <form method="post" action="/app/logout"><input type="hidden" name="csrf" value="${escape(csrf)}"><button class="button" type="submit">Uitloggen</button></form></div>`
    : loginEnabled ? '<a class="button" href="/app/login">Inloggen</a>' : '<span class="access-label">Login niet geconfigureerd</span>';
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${escape(title)} · Commander</title>
<link rel="stylesheet" href="/ui/connect.css"><script type="module" src="/ui/connect.js"></script></head>
<body><a class="skip-link" href="#main">Naar inhoud</a>
<div class="app-shell">
  <aside class="rail"><a class="brand" href="/" aria-label="Commander start"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 6 6 6-6 6M13 18h6"/></svg><span>Commander</span></a>
    <p class="rail-label">Uitvoering onder controle</p>
    <nav aria-label="Hoofdnavigatie">${sections.map(([href, label, current]) => `<a href="${href}"${current ? ' aria-current="page"' : ''}>${escape(label)}</a>`).join('')}</nav>
    ${app ? '<nav class="section-nav" aria-label="Consoleonderdelen"><p class="rail-label">In deze waarneming</p><a href="#health">Systeem</a><a href="#devices">Apparaten</a><a href="#sessions">Sessies</a><a href="#jobs">Taken</a><a href="#audit">Audit</a></nav>' : ''}
    <div class="rail-bottom"><span class="scope-label">Standalone kern</span><p>Clients en providers zijn verwisselbare aansluitingen.</p></div>
  </aside>
  <div class="main-column"><header class="workspace-header"><span class="breadcrumb">Commander <span aria-hidden="true">/</span> ${escape(title)}</span>
    <div class="header-actions"><button class="button theme-button" type="button" data-theme-toggle aria-label="Wissel thema">Thema</button>${identity}</div></header>
    <main id="main" tabindex="-1">${body}</main>
    <footer class="page-footer"><span>Commander · expliciete uitvoering</span><span class="mono">${escape(config.mcpUrl)}</span></footer>
  </div>
</div></body></html>`;
}
