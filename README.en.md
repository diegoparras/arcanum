<div align="center">

<img src="docs/media/portada.png" alt="Arcanum: all of ARCA in one API, on your server" width="100%">

# Arcanum

**All of ARCA in one API. On your server.**

Self-hosted REST gateway for the web services of ARCA (formerly AFIP, Argentina's tax agency),
with a web panel, 100 % local WSAA signing and no middlemen.

[![Latest release](https://img.shields.io/github/v/release/diegoparras/arcanum?label=release&color=27408b)](https://github.com/diegoparras/arcanum/releases)
[![Docker image](https://img.shields.io/badge/image-ghcr.io-27408b)](https://github.com/diegoparras/arcanum/pkgs/container/arcanum)
[![MIT license](https://img.shields.io/badge/license-MIT-27408b)](LICENSE)

**English** · [Español](README.md)

</div>

## Why

ARCA has no modern API: it has SOAP web services. Before any request you go through WSAA: build a
request ticket, sign it in CMS/PKCS#7 with the taxpayer's certificate, and get a token that lasts
twelve hours and can't be requested again before it expires. One certificate per CUIT (tax ID),
different endpoints for testing and production, about twenty services with their own quirks, and
days when ARCA simply doesn't answer.

Arcanum does that work once, on your server, and gives you a clean REST API and a web panel. Each
certificate's private key is used only to sign, in memory, and never leaves the container.

```
  n8n · ERP · AI · panel  ──REST──►  Arcanum  ──SOAP──►  ARCA
                                     ├─ local WSAA signing (CMS/PKCS#7)
                                     ├─ caches the 12 h ticket and renews it
                                     ├─ SOAP ⇄ JSON, retries, never duplicates
                                     └─ PostgreSQL: clients, encrypted certificates, audit log
```

```bash
curl -X POST https://arcanum.example.com/api/wsfev1/comprobantes \
  -H "X-API-Key: YOUR_KEY" -H "Content-Type: application/json" \
  -d '{ "cuit": "30777777773", "puntoVenta": 4, "tipoComprobante": 11,
        "importeTotal": 254100, "idempotencyKey": "sale-0042" }'
```

You get the CAE (authorization code), the number and a link to the PDF with ARCA's QR. If the
request is repeated, Arcanum returns the same invoice: it never issues twice.

## What it does

- **Electronic invoicing**: invoices A, B, C, M, receipts, MiPyME credit invoices and export
  invoices; preview validated against ARCA before requesting the CAE; PDF identical to ARCA's, with
  QR; idempotency.
- **Contingency**: a queue with retries, recovery of a CAE whose response was lost, optional CAEA.
- **Mis Comprobantes and Mis Retenciones**: issued and received invoices, and the withholdings and
  perceptions reported for a taxpayer, downloaded from ARCA's portal with the
  [Fisherboy](https://github.com/diegoparras/fisherboy) browser agent (optional). Captchas are
  solved live from the panel.
- **Verification**: each received invoice against ARCA (WSCDC) and its issuer against the list of
  fraudulent issuers.
- **The whole catalog**: 48 ARCA services (invoicing, tax registry, e-Ventanilla, SIRE, customs…),
  with an editable catalog and a generic engine for any operation.
- **Built to integrate**: documented REST API at `/docs`, signed webhooks, an n8n node and an MCP
  server for AI assistants.
- **Secure**: local signing, AES-256-GCM encryption at rest, roles and per-CUIT scope, revocable
  sessions, audit log, per-key rate limits.

The panel and the documentation are in Spanish (the users are Argentine accountants and companies).

## Run it

Two pieces: **PostgreSQL** and the **app**. With Docker Compose:

```bash
git clone https://github.com/diegoparras/arcanum && cd arcanum
cp .env.example .env     # set POSTGRES_PASSWORD, ARCANUM_MASTER_KEY and ARCANUM_ADMIN_PASS
docker compose up -d     # → http://127.0.0.1:8094 (put HTTPS in front)
```

## Managed hosting (PikaPods, Railway, Elestio, Coolify, Dokploy…)

| Setting | Value |
|---|---|
| Image | `ghcr.io/diegoparras/arcanum:latest` (multi-arch, runs as an unprivileged user) |
| Port | `8094` (HTTP; the platform's HTTPS goes in front) |
| Volume | `/data` (cache and transient files; certificates live in PostgreSQL) |
| Database | PostgreSQL 16+: `DATABASE_URL`, or `POSTGRES_HOST`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` |
| Health check | `GET /api/health` → `200` (also built into the image) |
| Required env | `ARCANUM_ENV=prod`, `ARCANUM_MASTER_KEY` (64 hex chars: `openssl rand -hex 32`), `ARCANUM_ADMIN_USER`, `ARCANUM_ADMIN_PASS` |
| Recommended | `ARCANUM_API_KEY` (otherwise one is generated into a file on the volume), `ARCANUM_PUBLIC_URL` |
| Optional | `FISHERBOY_URL` + `FISHERBOY_TOKEN` for Mis Comprobantes and Mis Retenciones; SMTP; OIDC. See [`.env.example`](.env.example) |

- **`ARCANUM_MASTER_KEY` is never generated in production**, by design: it encrypts the
  certificates' private keys and must not live on the same volume as the data and the backups. Keep
  it in the platform's secrets and back it up elsewhere: without it, the certificates can't be
  decrypted.
- **Set `ARCANUM_ADMIN_PASS` and `ARCANUM_API_KEY`**: without them, Arcanum generates the first
  admin's password and the API key into files on the volume (never into the logs), which a managed
  platform may not let you read.
- **To verify on each platform**: ARCA's web services answer from servers outside Argentina, but
  the portal (Mis Comprobantes, Mis Retenciones) may ask for more captchas from foreign datacenters.

Full guide (Spanish): [DESPLIEGUE.md](DESPLIEGUE.md).

## License

[MIT](LICENSE). Part of the [Escriba](https://github.com/diegoparras/escriba) suite.
