function createMcpUiBridge(config) {
  const get = (id) => document.getElementById(id);
  const pending = new Map();
  let sequence = 0;
  let ready = false;
  let busy = false;
  let canCallServerTools = false;
  let disposed = false;
  let refreshHadFocus = false;
  const protocolVersion = '2026-01-26';

  function applyHostContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    const root = document.documentElement;
    if (!root) return;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      if (root.dataset) root.dataset.theme = ctx.theme;
    }
    const insets = ctx.safeAreaInsets;
    if (insets && typeof insets === 'object' && root.style?.setProperty) {
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const value = insets[side];
        if (Number.isFinite(value) && value >= 0) {
          root.style.setProperty(`--commander-safe-${side}`, `${Math.min(value, 4096)}px`);
        }
      }
    }
    const vars = ctx.styles?.variables;
    if (vars && typeof vars === 'object' && root.style?.setProperty) {
      for (const [key, val] of Object.entries(vars)) {
        if (typeof key === 'string' && key.startsWith('--') && typeof val === 'string') {
          root.style.setProperty(key, val);
        }
      }
    }
  }

  function reportSize() {
    const h = document.body?.scrollHeight;
    if (ready && !disposed && typeof h === 'number' && h > 0) {
      notify('ui/notifications/size-changed', { height: h });
    }
  }

  function status(text, error = false) {
    const el = get('status');
    if (!el) return;
    el.textContent = text;
    el.dataset.error = String(error);
  }

  function restoreRefreshFocus() {
    const refresh = get('refresh');
    if (
      refreshHadFocus &&
      refresh &&
      !disposed &&
      !refresh.disabled &&
      document.activeElement !== refresh
    ) {
      refresh.focus?.();
    }
  }

  function controls() {
    const refresh = get('refresh');
    if (!refresh) return;
    const canRefresh =
      !disposed &&
      ready &&
      canCallServerTools &&
      (typeof config.canRefresh === 'function' ? config.canRefresh() : true);
    if (!canRefresh) {
      refresh.disabled = true;
      refresh.removeAttribute?.('aria-disabled');
      refresh.removeAttribute?.('aria-busy');
      return;
    }
    refresh.disabled = false;
    if (busy) {
      refresh.setAttribute?.('aria-disabled', 'true');
      refresh.setAttribute?.('aria-busy', 'true');
    } else {
      refresh.removeAttribute?.('aria-disabled');
      refresh.removeAttribute?.('aria-busy');
    }
  }

  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  function request(method, params) {
    if (disposed) return Promise.reject(new Error('Commander view closed'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Host response timed out'));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    ready = false;
    busy = false;
    refreshHadFocus = false;
    config.onDispose?.();
    controls();
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('Commander view closed'));
    }
    pending.clear();
    window.removeEventListener('message', onHostMessage);
    window.removeEventListener('pagehide', dispose);
  }

  function onHostMessage(event) {
    if (disposed) return;
    if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
    const message = event.data;
    if (message.method === 'ping' && message.id !== undefined) {
      window.parent.postMessage({ jsonrpc: '2.0', id: message.id, result: {} }, '*');
      return;
    }
    if (message.method === 'ui/resource-teardown' && message.id !== undefined) {
      dispose();
      window.parent.postMessage({ jsonrpc: '2.0', id: message.id, result: {} }, '*');
      return;
    }
    // Host requests have independent IDs and must never resolve an app request.
    const isResponse =
      message.method === undefined &&
      (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'));
    const item = isResponse ? pending.get(message.id) : undefined;
    if (item) {
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (Object.hasOwn(message, 'error')) item.reject(new Error('Commander request failed'));
      else item.resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-input') {
      status(config.messages.loading);
    } else if (message.method === 'ui/notifications/tool-cancelled') {
      status(config.messages.cancelled, true);
    } else if (message.method === 'ui/notifications/host-context-changed') {
      applyHostContext(message.params);
      reportSize();
      restoreRefreshFocus();
    } else if (message.method === 'ui/notifications/tool-result') {
      config.onResult(message.params);
      restoreRefreshFocus();
    }
  }

  window.addEventListener('message', onHostMessage);
  window.addEventListener('pagehide', dispose);

  get('refresh').addEventListener('click', async () => {
    const canRefresh = typeof config.canRefresh === 'function' ? config.canRefresh() : true;
    if (disposed || !ready || busy || !canCallServerTools || !canRefresh) return;
    const refresh = get('refresh');
    refreshHadFocus = document.activeElement === refresh;
    busy = true;
    controls();
    status(config.messages.refreshing);
    try {
      let result;
      try {
        const toolCall = config.refreshRequest();
        result = await request('tools/call', toolCall);
      } catch {
        if (disposed) return;
        status(config.messages.refreshFailed, true);
        return;
      }
      if (disposed) return;
      try {
        config.onResult(result);
      } catch {
        if (disposed) return;
        status(config.messages.refreshFailed, true);
      }
    } finally {
      busy = false;
      controls();
      restoreRefreshFocus();
      refreshHadFocus = false;
    }
  });

  request('ui/initialize', {
    appInfo: { name: config.appName, version: '1.0.0' },
    appCapabilities: {},
    protocolVersion,
  })
    .then((initResult) => {
      if (disposed) return;
      if (initResult?.protocolVersion !== protocolVersion) {
        throw new Error('Unsupported Commander UI protocol');
      }
      const serverTools = initResult?.hostCapabilities?.serverTools;
      canCallServerTools =
        serverTools !== null && typeof serverTools === 'object' && !Array.isArray(serverTools);
      ready = true;
      applyHostContext(initResult?.hostContext);
      notify('ui/notifications/initialized', {});
      controls();
      reportSize();
    })
    .catch(() => {
      if (disposed) return;
      status(config.messages.connectFailed, true);
    });

  return {
    get,
    status,
    controls,
    reportSize,
    isDisposed: () => disposed,
  };
}
