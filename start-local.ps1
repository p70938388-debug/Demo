$ErrorActionPreference = 'Stop'

# Chatwoot's development compose file references the locally built base image
# from the Rails and Vite services. Build it first so Compose does not try to
# pull chatwoot:development from Docker Hub.
docker compose build base
docker compose up -d
docker compose ps

Write-Host "Chatwoot: http://localhost:3000"
Write-Host "MailHog:  http://localhost:8025"
