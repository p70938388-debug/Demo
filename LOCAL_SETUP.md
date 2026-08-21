# Local customer-app setup

This directory is a shallow clone of Chatwoot used as the interaction-heavy
customer-support frontend for the Innovation Radar proof of concept.

## Start

From this directory:

```powershell
docker compose up --build
```

Open http://localhost:3000. The first build can take several minutes because
the development image installs Ruby and JavaScript dependencies. MailHog is
available at http://localhost:8025.

## Stop

```powershell
docker compose down
```

The named PostgreSQL and Redis volumes are retained. Add `--volumes` only when
you intentionally want to reset the local Chatwoot data.

## Innovation Radar boundary

The customer app runs on port 3000 and the Radar runs independently on port
8000. Runtime interaction instrumentation will be added in a later step and
should send PII-scrubbed events to the Radar/PostHog pipeline.
