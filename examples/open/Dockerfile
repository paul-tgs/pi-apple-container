# Tools that need the network itself, not just HTTP(S): they work only with egress: open.
ARG PIBOX_BASE
FROM ${PIBOX_BASE}

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-client dnsutils netcat-openbsd \
 && rm -rf /var/lib/apt/lists/*
USER node
