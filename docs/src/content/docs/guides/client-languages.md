---
title: Client Languages (i18n)
description: Built-in multilingual support for the client portal, client emails, API errors, and validator messages across 7 languages, plus how to contribute a new locale.
---

GatherGate localises every client-facing touchpoint (the magic-link portal, all four transactional client emails, client API error messages, and validator errors/hints) using flat JSON catalogues under `locales/` with zero external i18n runtime dependencies.

## Supported Client Languages

| Code | Language | Native Name | BCP 47 | Direction |
| :--- | :--- | :--- | :--- | :---: |
| `en` | English | English | `en-AU` | `ltr` |
| `de` | German | Deutsch | `de-DE` | `ltr` |
| `fr` | French | Français | `fr-FR` | `ltr` |
| `es` | Spanish | Español | `es-ES` | `ltr` |
| `nl` | Dutch | Nederlands | `nl-NL` | `ltr` |
| `zh-Hans` | Chinese (Simplified) | 简体中文 | `zh-Hans` | `ltr` |
| `fi` | Finnish | Suomi | `fi-FI` | `ltr` |

Dates and pluralised counts format automatically via built-in `Intl.DateTimeFormat` and `Intl.PluralRules` using each locale's BCP 47 tag, and non-English browser bundles load on demand as small lazy Vite chunks (~4.5 KB gzipped per language).

## Configuring Languages

Language resolution follows a strict hierarchy: **per-request `locale` -> workspace `default_locale` -> `en` fallback**. Unknown locale codes fail closed with HTTP `400`.

### Workspace Default

Set a default client language for all new requests in **Settings > Branding** (or via `PUT /api/settings/branding` with `defaultLocale`). Changes are recorded in `audit_events` (`settings.branding_updated`).

### Per-Request Override

Override the workspace default for individual clients when creating or managing a pack:

- **Operator UI:** Select a language in **New Request** or update it anytime on **Request Detail** (audited as `request.locale_updated`).
- **REST API:** Pass `"locale": "fi"` on `POST /api/requests` or `PATCH /api/requests/:id` (pass `null` on `PATCH` to revert to the workspace default).
- **MCP 2.0 (`create_request`):** Pass optional `locale` (for example `"de"`, `"fi"`, or `"zh-Hans"`) alongside template and client metadata.

## What Gets Localised vs What Stays Stable

- **Localised for clients:**
  - Magic-link client portal UI, OTP verification gate, upload/text/note controls, and expired/closed states (`<html lang dir>` updated dynamically).
  - All four client emails (invite, 6-digit OTP, revision request, and reminder) in both HTML and plain-text formats, with translated strings HTML-escaped before parameter injection.
  - Client API error banners and deterministic validator errors/prose hints.
- **Stable for operators and integrations:**
  - Machine-readable API error codes (`code`, `params`) and webhook payloads remain stable; English `error` text is preserved alongside structured codes for backwards compatibility.
  - The operator console currently remains in English.

## Contributing a New Client Language

Adding a new language requires zero code changes outside `locales/` and one test assertion:

1. Copy `locales/en.json` to `locales/<code>.json` using a BCP 47 code (for example `sv.json` or `ja.json`).
2. Translate every value while keeping keys and `{placeholder}` tokens exact. Do not put raw HTML tags or em-dashes (`U+2014`) in translation values, and use RFC 2606 `https://example.com` for URL examples.
   - Pluralised keys use `.one` and `.other` suffixes; languages with extra CLDR plural forms (`.zero`, `.two`, `.few`, `.many`) may add those alongside `.other`.
3. Register the locale in `locales/manifest.json` (`code`, `name`, `nativeName`, `bcp47`, `dir`) and update the supported-locales list in `client/src/lib/i18n.test.tsx`.
4. Run `npm run typecheck && npm run build && npm test` (which enforces JSON validity, key parity, `{placeholder}` parity, and HTML safety across every catalogue) and open a PR against `main`.
