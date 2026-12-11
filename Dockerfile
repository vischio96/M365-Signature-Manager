# Email Signature Manager
# Node.js (web, API, scheduler, SQLite integrato, API Google Workspace) + PowerShell 7 con il modulo ExchangeOnlineManagement (tenant Microsoft 365).
FROM node:24-bookworm-slim

ARG EXO_VERSION=""
ENV EXO_VERSION=${EXO_VERSION}

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl openssl tar tzdata \
 && curl -fsSL https://packages.microsoft.com/config/debian/12/packages-microsoft-prod.deb -o /tmp/packages-microsoft-prod.deb \
 && dpkg -i /tmp/packages-microsoft-prod.deb \
 && rm /tmp/packages-microsoft-prod.deb \
 && apt-get update \
 && apt-get install -y --no-install-recommends powershell \
 && rm -rf /var/lib/apt/lists/*

RUN pwsh -NoLogo -NoProfile -Command " \
      \$ErrorActionPreference = 'Stop'; \
      Set-PSRepository -Name PSGallery -InstallationPolicy Trusted; \
      if (\$env:EXO_VERSION) { Install-Module ExchangeOnlineManagement -RequiredVersion \$env:EXO_VERSION -Scope AllUsers -Force } \
      else { Install-Module ExchangeOnlineManagement -Scope AllUsers -Force }; \
      (Get-Module -ListAvailable ExchangeOnlineManagement | Select-Object -First 1).Version.ToString()"

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    POWERSHELL_TELEMETRY_OPTOUT=1 \
    TZ=Europe/Rome

WORKDIR /app/app
COPY app/ /app/app/

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "launcher.js"]
