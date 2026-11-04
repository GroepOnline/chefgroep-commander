FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
ENV DEBIAN_FRONTEND=noninteractive DISPLAY=:99 LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl chromium xvfb xfce4 xfce4-terminal x11vnc novnc dbus-x11 xauth xdotool scrot python3 procps net-tools x11-utils iproute2 util-linux && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash cua-operator && install -d -m 0755 /opt/chefgroep/cua
COPY acceptance.html /opt/chefgroep/cua/acceptance.html
COPY smoke.sh /usr/local/bin/chefgroep-cua-smoke
RUN chmod 0755 /usr/local/bin/chefgroep-cua-smoke
# CDP, X11 and VNC are loopback-only; external authority is Daytona.
CMD ["sleep", "infinity"]
