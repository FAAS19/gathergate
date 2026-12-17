# Changelog

All notable changes to GatherGate are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.5.0] - 2026-12-17

### Added
- **Multilingual Client Portal, Emails & Validation (`locales/`, #76, #83):** Added zero-dependency flat JSON client localisation (`locales/en.json` + `locales/manifest.json`) with append-only SQLite migration `008_client_portal_locales` (`workspaces.default_locale` and per-request `requests.locale`), audited workspace default and per-request language pickers in Settings, New Request, Request Detail, and MCP `create_request`, localised HTML and plain-text client emails (invite, OTP, revision, reminder) with safe HTML escaping and `<html lang dir>`, structured client API error codes (`code` + `params`) with backwards-compatible English `error` fallbacks, localised validator errors and prose hints, lazy Vite chunk code-splitting, interactive browser demo parity, and strict key/placeholder/HTML-safety parity tests.
- **Six Client Locales Out of the Box (#76, #85, #89):** Added German (`de`), French (`fr`), Spanish (`es`), Dutch (`nl`), Simplified Chinese (`zh-Hans`), and Finnish (`fi`, contributed by `@Auditris`) alongside English (`en`), covering all 209 client-facing keys with locale-aware date and plural formatting via `Intl.DateTimeFormat` and `Intl.PluralRules`.
- **Umbrel Community App Store Links (#77):** Linked the self-hosted Umbrel Community App Store (`FAAS19/gathergate-umbrel-store`) in `README.md` and `docs/src/content/docs/deployment/one-click-templates.mdx`.

### Fixed
- **Deterministic Request Status Clock (#78):** Injected a clock helper into `Store` for deterministic `recomputeRequestStatus` timestamp handling and test stability.

## [1.4.0] - 2026-12-04

### Added
- **Operator Triage Notifications (#28, #74):** Added configurable **Off**, **Instant alert**, and **Daily digest** (scheduled UTC hour, draining >200 queued events cleanly within a slot and skipping quiet days without early sends) operator triage emails alongside a single-field **Slack**, **Microsoft Teams** (Workflows Adaptive Cards and legacy MessageCards), and **Mattermost** incoming webhook URL for `request.in_review`, `item.marked_na`, and `request.overdue` events.
- **SQLite Migration `007_operator_triage_notifications` & Settings UI (#74):** Added append-only workspace notification columns and the `operator_notifications` digest queue table (automatically pruned on settings changes and shredded during request purge/manual shred), session-only `PUT /api/settings/notifications` and rate-limited `POST /api/settings/notifications/test`, detached background delivery drained on graceful shutdown, **Settings > Notifications** (Light and Dark WCAG 2.2 AA), interactive browser demo parity, and documentation in `docs/`.

### Security
- **Dependabot & CodeQL Alert Remediation:** Updated `cross-spawn` in `client/package-lock.json` to `7.1.2` (`GHSA-ghv9-86vm-4v8m`), replaced `Math.random()` template builder item UIDs with `crypto.randomUUID()`, hardened the prerender inline `<script>` closing-tag CSP verifier regex, removed simulated credential persistence from browser demo `localStorage`, and replaced URL substring checks in `tests/security.test.ts` with structured JSON assertions.

## [1.3.0] - 2026-12-03

### Added
- **Ephemeral MCP `--demo` Sandbox & Glama Packaging (#70):** Added zero-config `npx gathergate mcp --demo` ephemeral in-memory sandbox mode for instant AI agent inspection and trial runs, plus `glama.json` and the Glama MCP score badge in `README.md`.
- **Structured MCP Tool Schemas & Sibling Routing (#72):** Added JSON `outputSchema`, full parameter descriptions, and sibling-tool routing guidance across all 7 metadata-only MCP tool definitions.
- **Official Railway 1-Click Template:** Published the official Railway Marketplace template (`https://railway.com/deploy/gathergate`) backed by `ghcr.io/faas19/gathergate:latest`, a persistent `/data` volume, `/healthz` checks, and an auto-generated 64-character hex `MASTER_KEY`, and linked it in `README.md` and `docs/src/content/docs/deployment/one-click-templates.mdx`.

### Changed
- **Documentation & Registry Presentation (#66, #71):** Documented `v1.2.0` lifecycle controls, Official MCP Registry publishing, and the merged Dokploy template in docs, and switched `README.md` screenshots to standard Markdown with the CodeRabbit PR review badge for consistent registry rendering.
- **Frontend & Build Tooling (#68, #69):** Updated `vite` (`8.4.0`), `vitest` (`5.1.2`), `@types/node` (`24.19.4`), and `@types/react` (`19.3.3`) across `/`, `/client`, and `/site`.

### Fixed
- **Colour Picker Accessibility (#69):** Updated `react-colorful` (`5.8.1` to `5.8.2`) to resolve the missing `aria-valuenow` attribute on the saturation control, accidental right/middle-click changes, and touch-then-mouse pointer handling.

### Security
- **Hono Security Patches (#67):** Updated `hono` to `4.13.23` (and raised the minimum range in `package.json` to `^4.13.23`) covering `GHSA-656w-x92q-369m`, `GHSA-586x-c76g-h528`, `GHSA-mhwf-w6q6-q58w`, and `4.13.22` hardening.

## [1.2.0] - 2026-12-01

### Added
- **Request Lifecycle Controls (#63):** Added optional `expires_at` link expiry across `POST /api/requests`, `PATCH /api/requests/:id`, MCP `create_request`, and the operator UI with append-only migration `006_request_lifecycle_controls`, proactive `runExpirySweep`, and `request.expired` audit events; added interactive-session-only immediate cryptographic shredding (`POST /api/requests/:id/shred`) logging `request.shredded` and emitting metadata-only `request.purged` webhooks; and added admin-only audited legal holds (`POST /api/requests/:id/legal-hold`) blocking both scheduled purges and manual shredding (`409 Conflict`) while active.
- **Launch Polish, US Demo Pack & Smithery Packaging (#64):** Added uncollapsed Production Self-Hosting Notes in `README.md`, promoted a seeded `US Contractor W-9 & Onboarding Pack` (`Northwind Studio LLC`) in the interactive browser demo, clarified the unrestricted MIT self-hosted pledge in `site/src/components/CloudFooter.tsx`, and added `smithery.yaml` for `npx -y gathergate mcp`.

### Fixed
- **Social Preview Framing (#62):** Added horizontal safe-zone padding to `social-preview.png` and updated `e2e/capture-showcase.mjs` framing.

## [1.1.2] - 2026-11-29

### Fixed
- **Backend, Webhooks & Streaming Export:** Switched `GET /api/requests/:id/export.zip` to sequential pre-flight GCM tag verification plus `createDecryptStream` ZIP streaming (eliminating full-pack RAM buffering) with operator attribution in audit logs; made `resolveWebhookSecret` fail closed (dead-letter instead of sending unsigned webhooks) and isolated per-row errors in `runWebhookRetrySweep` and `runOverdueSweep`; fixed UTF-8 multi-byte `.csv`/`.txt` rejection across byte 4096 and replaced full-buffer OpenXML string conversion with zero-copy checks blocking `vbaProject.bin` macros; excluded `is_demo = 1` packs and reopened packs from `runPurgeSweep` / `markRequestPurged`; returned HTTP 404 for missing `/assets/*` files; added same-site CSRF `Origin` / `Sec-Fetch-Site` validation on cookie-authenticated API mutations; validated `BASE_URL` and clamped `CRON_INTERVAL_MINUTES` timer delay.
- **MCP 2.0 & CLI:** Sanitised outbound email errors in MCP tool responses unconditionally (preventing unmasked email leaks in `MULTI_TENANT=false` audit trails); enforced `additionalProperties: false`, strict calendar-valid ISO 8601 `due_at`, `client_email` length bounds, `due_at ASC` overdue sorting, and HTTP `415` `Content-Type: application/json` enforcement on `POST /mcp`; guarded loopback `Origin` fallback to loopback `BASE_URL` hosts; drained unconsumed HTTP probe bodies and switched `src/index.ts` to `process.exitCode` for clean Windows teardown; checkpointed WAL migrations so `doctor` reads updated `schema_v`.
- **Frontend & Accessibility:** Fixed `ReviewSheet` keyboard triage (`J`/`K`/`ArrowLeft`/`ArrowRight`/`A`/`R`/`?`) blocked by Radix `[role="dialog"]` selector; eliminated `/c/:token` to Operator error flash; made `/clients` rows keyboard-activatable; added `15` MB and `25` MB presets to Template Builder; guarded single-file replace deletes, `too-many-files` drop errors, Enter+Blur double-POSTs, expired/purged action guards, dark-mode delete contrast, and focus rings.
- **Live Site, Docs & Deploy Manifests:** Added Cloudflare Workers Static Assets `Range` / `206 Partial Content` Worker for `/media/*.mp4`, root `robots.txt`, canonical `/` link, and Docs `og:image`; updated `ai-agents.mdx`, `one-click-templates.mdx`, `.env.example`, issue templates, `server.json` (`-y` `runtimeArguments`), and `deploy/{casaos,umbrel,dokploy}/` manifests.

## [1.1.1] - 2026-11-28

### Added
- **Official MCP Registry Metadata:** Added `"mcpName": "app.gathergate/gathergate"` and `"homepage": "https://gathergate.app"` to `package.json`, aligned `server.json` (`name`, `websiteUrl`, `version`), and enforced `package.json` / `server.json` parity in `tests/mcp.test.ts`.

### Changed
- **Canonical `gathergate.app` Domain Cutover (#57):** Switched public links, OpenGraph tags, `llms.txt`, Starlight docs origin, deploy templates, and Cloudflare Workers custom domain from `gathergate.tensorforge.dev` to `gathergate.app`.
- **Showcase Performance & Agentic Browsing (#55, #56):** Added static SSR prerendering, responsive WebP screenshots, Latin-subset fonts, inline SVG icons, strict `connect-src 'self'` CSP, and Markdown links in `llms.txt`.

## [1.1.0] - 2026-11-28

### Added
- **Scoped Workspace API Keys & 6-Event Webhook Retry Queue (#43):** Least-privilege workspace Bearer tokens (`gg_live_...`, SHA-256 at rest, optional expiry, instant revocation, per-key rate limits, strict session-only route boundary), 6 HMAC-SHA256 lifecycle events (`request.opened`, `item.submitted`, `request.in_review`, `request.completed`, `request.overdue`, `request.purged`), durable SQLite retry queue (6 total attempts across 5 exponential delays), dead-letter manual replay, pre-purge payload shredding, DNS-pinned outbound delivery, and WCAG 2.2 AA Light/Dark Settings UI.
- **Built-In Stateless MCP 2.0 Server & Bundled Skill (#44):** Metadata-only Streamable HTTP `POST /mcp` supporting MCP `2026-07-28` (`server/discover`, `resultType: "complete"`, `Mcp-Method`/`Mcp-Name`, `ttlMs`/`cacheScope`, `404` unknown methods) and legacy revisions (`2025-11-25`..`2024-11-05`), 7 metadata-only tools, bundled `SEP-2640` Agent Skill (`skills/gathergate/SKILL.md` with SHA-256 digests and byte sizes), Official MCP Registry `server.json`, and shared per-request reminder concurrency lock.
- **Zero-Dependency CLI (`serve`, `doctor`, `setup`, stdio `mcp`) (#50):** Backwards-compatible `npx gathergate` server boot with automatic `.env` loading, dynamic `--port 0` base URL binding, and graceful shutdown deadlines; read-only `gathergate doctor [--url] [--json]` (non-mutating SQLite page/header validation, `/healthz`, and authenticated `POST /mcp` probe); `gathergate setup` config generator across 9 MCP clients with atomic JSON merge (`--write`) for JSON-configured clients (preserving existing credentials for identical endpoints and refusing symlinks); and zero-dependency `gathergate mcp` stdio-to-HTTP bridge (replacing `mcp-remote`, enforcing `https://` on non-loopback hosts and `redirect: "error"`).
- **1-Click Self-Hosted Deploy Templates & Agentic Docs (#45, #46, #51):** Root `render.yaml` Blueprint and manifests for Coolify, Dokploy, Railway, Umbrel, CasaOS, and Fly.io; auto-generated `/docs/llms-full.txt` and 12 per-page raw Markdown endpoints (`/docs/<slug>.md`); AI Agents & MCP 2.0 guide; updated webhooks, quickstart, configuration, and security documentation; and automatic container `/data` ownership handoff via `su-exec` entrypoint.

### Changed
- Extended `e2e/verify-readme.mjs` to enforce version alignment across `docs/package.json`, `server.json`, `deploy/umbrel/umbrel-app.yml`, and the `README.md` release badge, plus zero em-dashes across `AGENTS.md`, `site/public/llms.txt`, `skills/gathergate/`, and `docs/src/content/docs/` (#51).
- Updated `client/src/pages/request-detail-page.tsx` audit timeline labels for multi-event webhook deliveries, replays, SSRF blocks, overdue transitions, and email send failures (#51).
- Updated `docs/astro.config.mjs`, `docs/scripts/generate-agent-docs.mjs`, and `.github/workflows/pages.yml` so Starlight sidebar links, relative doc routes, and canonical URLs work across both root (`/docs/`) and GitHub Pages subpath (`/gathergate/docs/`) deployments (#51).

### Security
- Hardened `POST /mcp` with canonical `Origin` validation, `OPTIONS` CORS preflight, RFC 9110 `Accept` specificity checks (`406`), `Cache-Control: no-store` on authenticated `/api/*` and `/mcp`, JSON `404` for `/.well-known/*`, and JSON-RPC `-32603` error handling (#46).
- Redacted `portal_url`, `portalUrl`, and `demoPortalUrl` on `requests:read`-only API keys unless `requests:write` is also granted, pinned multi-tenant workspace SMTP sockets against DNS rebinding, expanded IPv6 SSRF guards (`2002::/16`, `fec0::/10`, `2001::/32`, `100::/64`), isolated password-change rate limits, and resolved the dev-only `minimatch` advisory in `client/package-lock.json` (#46).
- Enforced `https://` for non-loopback Bearer transmission, `redirect: "error"`, CWD `.env` destination isolation for inherited API keys, and sanitised upstream error/version output across `gathergate doctor` and `gathergate mcp` (#50).

## [1.0.0] - 2026-11-27

### Added
- **Launch Assets & Release Verification (`e2e/`):** Animated workflow WebP (`.github/assets/demo-workflow.webp`), dark repository banner (`.github/assets/banner-dark.webp`), `2160x1080` social preview / OpenGraph card (`site/public/social-preview.png`), timed `<60s` 1-command Docker quickstart check (`e2e/verify-docker-quickstart.mjs`), and README asset/version verification script (`e2e/verify-readme.mjs`).
- **Global Validator Packs & Starter Templates:** Added United Kingdom (`uk_utr_mod11`, `uk_nino`, `uk_sort_code`), United States (`us_ein`, `us_routing_aba`, `us_ssn`), and European Union (`eu_vat`) deterministic validator packs alongside Legal/KYC and Mortgage/Loan starter templates.
- **Dashboard Keyboard Triage & Filter Strip:** Added `J`/`K`/`Enter` keyboard row selection and opening on the operator dashboard, a unified status filter strip, and macOS `⌘K` command-palette shortcut labelling.
- **Landing-Page Validator Playground & Typography (`site/`):** Added an interactive deterministic validator playground, Plus Jakarta Sans display typography, and neutral zinc dark mode on the static showcase site.
- **OSS Community & Container Defaults:** Added `CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/feature_request.yml`, `.github/ISSUE_TEMPLATE/config.yml`, and `TZ=${TZ:-UTC}` default in `docker-compose.yml`.
- **GitHub Pages Showcase & Interactive Browser Demo (`site/`, `VITE_DEMO=1`):** Daylight-first static showcase site with product walkthrough tabs, pluggable Validator Pack overview, 1-command Docker quickstart, comparison table, and Managed Cloud enquiry CTA; backed by a zero-server `HashRouter` interactive demo (`site/dist/demo/`) and automated `.github/workflows/pages.yml` deployment.
- **Launch Assets & Subpath Verification:** Automated viewport screenshot capture (`e2e/capture-showcase.mjs`), strict `/gathergate/` subpath + interactive demo Playwright E2E & WCAG 2.2 AA suite (`e2e/pages.spec.ts`), and global launch-ready `README.md`.
- Versioned SQLite migration runner (`schema_migrations` + `PRAGMA user_version`) supporting clean upgrades from legacy v0.1.0 databases and fail-closed downgrade protection.
- Versioned blob encryption metadata (`enc_version = "v1"` on `uploads` + HKDF derivation check) for future `MASTER_KEY` rotation.
- Zero-config `MASTER_KEY` auto-generation (`DATA_DIR/.master.key`) on first boot with a persistent operator reminder banner (`AppShell` + `/settings?section=instance`) and optional `.env` loading in `docker-compose.yml`.
- Dedicated migration upgrade suite (`tests/migrations.test.ts`) and negative security suite (`tests/security.test.ts`) covering cross-tenant IDOR, OTP lockouts/expiry/replay, rate limits, spoofed uploads, expired/purged tokens, and HMAC webhooks.
- Trunk-based contributor workflow (`CONTRIBUTING.md`), security policy and threat model (`SECURITY.md`), GitHub Actions CI (`ci.yml`), SemVer multi-arch GHCR release workflow (`release.yml`), issue/PR templates, and Dependabot configuration.
- In-app **Email Delivery** configuration (`PUT /api/settings/email`, `POST /api/settings/email/test`) supporting Local Outbox, SMTP (Gmail, Outlook/M365, Fastmail, Amazon SES, Custom presets), and Resend with AES-256-GCM encrypted credentials and non-echoed secrets.
- **Account & Security** settings (`PUT /api/account`, `PUT /api/account/password`) for workspace name, display name, sign-in email, and password updates with automatic revocation of other sessions.
- Custom popover colour picker (`react-colorful`) with synced HEX, `R`/`G`/`B` numeric inputs, live `rgb(...)` readout, and 10 WCAG-AA preset swatches.
- Standalone `/outbox` route (`OutboxPage`) and backend `tests/settings.test.ts` coverage.
- **Clients Directory (`/clients`, `GET /api/clients`):** Aggregated client list with active/awaiting-review/completed pack counts, slide-over checklist history drawer, and 1-click pre-filled repeat request creation (`/requests/new?clientName=...&clientEmail=...`).
- Live `Awaiting review` badge on the `Requests` sidebar link (`readiness.awaitingReviewCount`).

### Changed
- Neutral zinc dark-mode tokens (`#09090b` canvas, `#121215` cards, `#0e0e11` sidebar) reserving pine/emerald strictly for primary actions and focus rings.
- Redesigned `/settings` with vertical left sub-navigation (`?section=branding|email|account|webhooks|instance`), upgraded `AppShell` with a 1-click header theme toggle, compact sidebar collapse toggle inside `SidebarHeader` (`[` keyboard shortcut), clean separation between workspace branding and operator identity in the footer menu, conditional `Local Outbox` sidebar visibility when using console delivery, and removed redundant Vault telemetry from the sidebar footer.
- Migrated app and portal icons to `@phosphor-icons/react` and removed unused `next-themes` and `@fontsource-variable/geist` client packages.

### Fixed
- Smart initials extraction (`getInitials` / `operatorDisplayName`) strips `&`, punctuation, and business stop-words so names like `Spine & Strength Chiropractic` render `SS` instead of `S&`, while operator profiles derive clean names instead of displaying raw email prefixes.
- Linked Outbox preview tabs to `TabsContent` ARIA panels and included `/outbox` and `/clients` in Light/Dark WCAG 2.2 AA `axe-core` E2E verification.

### Security
- In-memory fixed-window per-IP and per-token rate limiting (`429` + `Retry-After`) on `/api/login`, `/api/client/:token/otp/send`, `/api/client/:token/otp/verify`, and file upload endpoints, with opt-in `TRUST_PROXY` header parsing.
- Immediate 5th-attempt OTP lockout (`429`), strict expired (`410`) and purged (`200` empty items / `403` writes) portal guards, malformed multipart error handling, and unauthenticated file-delete enumeration prevention.
- Default 14-day auto-purge retention window whenever a request or starter template includes sensitive national IDs (`au_tfn_mod11`, `au_medicare_mod10`, `uk_nino`, `us_ssn`).

## [0.1.0] - 2026-11-22

### Added
- **Core Vault & Auth:** Self-hosted Node.js + Hono JSON API, SQLite WAL (`node:sqlite`), Argon2id/scrypt operator auth, per-record HKDF AES-256-GCM encryption at rest, magic-byte file verification, streaming decrypted ZIP export, HMAC-SHA256 completion webhooks, Local Email Outbox, and single-container Docker build.
- **Validator Packs (Milestone 1):** Pluggable validator registry with generic (`email`, `url`, `phone_e164`, `iban`) and Australian statutory (`au_abn_mod89`, `au_bsb`, `au_tfn_mod11`, `au_medicare_mod10`, `au_phone_e164`) packs; unknown validators fail closed.
- **White-Label Client Portal (Milestone 1):** Split-screen `/setup` with live portal preview, workspace branding (logo, WCAG-checked accent colour, support email/phone), branded HTML + plain-text emails, XHR upload progress bar, file delete/replace before approval, encrypted client notes and "Not applicable" escape hatch, mobile camera upload, and jump sheet.
- **High-Velocity Operator Console (Milestone 2):** Continuous document review sheet (`Prev`/`Next`, 75%-200% zoom, `Approve & next`, `Request revision`), keyboard-first triage (`J`/`K`/`Space`/`A`/`R`/`Esc`/`?`), optimistic updates with functional-updater rollback, manual `"Send reminder now"` with 15-minute cooldown, inline due-date editing, live `"Add item"` on active requests, Dashboard bulk pause/resume, instant template duplication, and white-label template builder preview.
- **Automated Test Pyramid:** Backend `node:test` suites, client Vitest + Testing Library tests, and Desktop/Mobile Playwright E2E + WCAG 2.2 AA `axe-core` gates across Light and Dark themes.
