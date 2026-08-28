import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const screenshotXml = `<node><interface name="org.freedesktop.portal.Screenshot">
<method name="Screenshot"><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/>
<arg type="o" direction="out"/></method></interface></node>`;
const requestXml = `<node><interface name="org.freedesktop.portal.Request">
<signal name="Response"><arg type="u"/><arg type="a{sv}"/></signal></interface></node>`;

const ScreenshotProxy = Gio.DBusProxy.makeProxyWrapper(screenshotXml);
const RequestProxy = Gio.DBusProxy.makeProxyWrapper(requestXml);
const outputPath = ARGV[0];
const interactive = ARGV[1] === '1';
const parsedTimeout = Number(ARGV[2]);
const portalTimeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 25_000;

function emit(value) {
  print(JSON.stringify(value));
}

if (!outputPath) {
  emit({ ok: false, code: 'INVALID_ARGUMENT', message: 'output path is required' });
} else {
  run();
}

function run() {
  const bus = Gio.DBus.session;
  const token = `commander_${GLib.uuid_string_random().replaceAll('-', '')}`;
  const sender = bus.get_unique_name().slice(1).replaceAll('.', '_');
  const requestPath = `/org/freedesktop/portal/desktop/request/${sender}/${token}`;
  const loop = new GLib.MainLoop(null, false);
  let settled = false;
  const finish = (payload) => {
    if (settled) return;
    settled = true;
    emit(payload);
    loop.quit();
  };

  const request = new RequestProxy(bus, 'org.freedesktop.portal.Desktop', requestPath);
  request.connectSignal('Response', (_proxy, _sender, [response, results]) => {
    if (response !== 0) {
      finish({
        ok: false,
        code: response === 1 ? 'CANCELLED' : 'PORTAL_DENIED',
        response,
        message: 'desktop portal did not grant screenshot capture',
      });
      return;
    }
    const uri = results?.uri?.deepUnpack?.() ?? null;
    if (!uri || !String(uri).startsWith('file://')) {
      finish({ ok: false, code: 'INVALID_PORTAL_RESULT', message: 'portal returned no file URI' });
      return;
    }
    try {
      const source = Gio.File.new_for_uri(uri);
      const target = Gio.File.new_for_path(outputPath);
      source.copy(target, Gio.FileCopyFlags.NONE, null, null);
      const sourcePath = source.get_path();
      if (sourcePath && sourcePath !== outputPath) {
        try { source.delete(null); } catch { /* best-effort portal temp cleanup */ }
      }
      finish({ ok: true, backend: 'xdg-desktop-portal', uri, outputPath });
    } catch (error) {
      finish({ ok: false, code: 'COPY_FAILED', message: error.message });
    }
  });
  const portal = new ScreenshotProxy(
    bus,
    'org.freedesktop.portal.Desktop',
    '/org/freedesktop/portal/desktop',
  );
  portal.ScreenshotRemote(
    '',
    {
      interactive: new GLib.Variant('b', interactive),
      handle_token: new GLib.Variant('s', token),
    },
    (_result, error) => {
      if (error) finish({ ok: false, code: 'PORTAL_CALL_FAILED', message: error.message });
    },
  );

  GLib.timeout_add(GLib.PRIORITY_DEFAULT, portalTimeoutMs, () => {
    finish({ ok: false, code: 'TIMEOUT', message: 'desktop portal screenshot timed out' });
    return GLib.SOURCE_REMOVE;
  });
  loop.run();
}
