FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
ENV DEBIAN_FRONTEND=noninteractive DISPLAY=:99 LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates=20250419~deb12u2 \
    curl=7.88.1-10+deb12u15 \
    chromium=156.0.8078.159-1~deb12u1 \
    xvfb=2:21.1.7-3+deb12u13 \
    xfce4=4.18 \
    xfce4-terminal=1.0.4-1 \
    x11vnc=0.9.16-9 \
    novnc=1:1.3.0-1 \
    dbus-x11=1.14.10-1~deb12u2 \
    xauth=1:1.1.2-1 \
    xdotool=1:3.20160805.1-5 \
    scrot=1.8.1-1 \
    python3=3.11.2-1+b1 \
    procps=2:4.0.2-3 \
    net-tools=2.10-0.1+deb12u2 \
    x11-utils=7.7+5 \
    iproute2=6.1.0-3 \
    util-linux=2.38.1-5+deb12u4 \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --no-log-init -m -s /bin/bash cua-operator \
    && install -d -m 0755 -o cua-operator -g cua-operator /opt/chefgroep/cua
COPY acceptance.html /opt/chefgroep/cua/acceptance.html
RUN chmod 0644 /opt/chefgroep/cua/acceptance.html
COPY smoke.sh /usr/local/bin/chefgroep-cua-smoke
RUN chmod 0755 /usr/local/bin/chefgroep-cua-smoke
# CDP, X11 and VNC are loopback-only; external authority is Daytona.
USER cua-operator
CMD ["sleep", "infinity"]
