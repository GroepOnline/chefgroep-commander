#!/usr/bin/env bash
set -euo pipefail
umask 077
export DISPLAY=:99
XDG_RUNTIME_DIR="/tmp/cua-runtime-$(id -u)"
export XDG_RUNTIME_DIR
mkdir -p "$XDG_RUNTIME_DIR"
chmod 0700 "$XDG_RUNTIME_DIR"
if ! pgrep -f '^Xvfb :99 ' >/dev/null; then Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/tmp/cua-xvfb.log 2>&1 & fi
for _ in $(seq 1 40); do xdpyinfo -display :99 >/dev/null 2>&1 && break; sleep 0.25; done
xdpyinfo -display :99 >/dev/null
if ! pgrep -f 'xfce4-session' >/dev/null; then (dbus-launch --exit-with-session xfce4-session >/tmp/cua-xfce.log 2>&1) & fi
if ! pgrep -x x11vnc >/dev/null; then (x11vnc -display :99 -localhost -nopw -rfbport 5900 -forever -shared >/tmp/cua-vnc.log 2>&1) & fi
if ! pgrep -f 'chromium.*remote-debugging-port=9222' >/dev/null; then
  chrome_cmd=(env DISPLAY=:99 chromium --no-sandbox --disable-gpu --disable-dev-shm-usage --disable-background-networking --no-first-run --no-default-browser-check --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir=/tmp/chefgroep-cua-chromium "--window-position=0,0" "--window-size=1024,720" file:///opt/chefgroep/cua/acceptance.html)
  if [ "$(id -u)" -eq 0 ]; then
    (runuser -u cua-operator -- "${chrome_cmd[@]}" >/tmp/cua-browser.log 2>&1) &
  else
    ("${chrome_cmd[@]}" >/tmp/cua-browser.log 2>&1) &
  fi
fi
for _ in $(seq 1 60); do if curl -fsS --max-time 2 http://127.0.0.1:9222/json >/dev/null 2>&1; then break; fi; sleep 0.5; done
curl -fsS --max-time 3 http://127.0.0.1:9222/json > /tmp/cua-before.json
scrot -d 1 /tmp/cua-before.png
echo "BEFORE=$(sha256sum /tmp/cua-before.png | cut -d' ' -f1)"
echo "CDP=$(curl -fsS --max-time 2 http://127.0.0.1:9222/json/version | python3 -c 'import json,sys;print(json.load(sys.stdin)["Browser"])')"
echo "LISTEN=$(ss -lnt | grep -Ec '127.0.0.1:(5900|9222)' || true)"
echo "TITLE_BEFORE=$(python3 -c 'import json;print(next(x["title"] for x in json.load(open("/tmp/cua-before.json")) if x["type"]=="page"))')"
