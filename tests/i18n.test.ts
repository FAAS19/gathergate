import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MemoryEmailAdapter } from "../src/adapters/email.js";
import { createStorageAdapter } from "../src/adapters/storage.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { getSchemaVersion, LATEST_SCHEMA_VERSION, openDatabase } from "../src/db/client.js";
import {
  emailBrand,
  inviteEmail,
  otpEmail,
  reminderEmail,
  revisionEmail,
} from "../src/emails/templates.js";
import {
  formatDueDate,
  getLocalesDir,
  getLocaleMeta,
  isSupportedLocale,
  listLocales,
  resolveLocale,
  t,
  tPlural,
  type LocaleMeta,
} from "../src/i18n/index.js";
import { validateTextValue } from "../src/validators/index.js";

const EXTRA_PLURAL_CATEGORIES = new Set(["zero", "two", "few", "many"]);

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{([A-Za-z0-9_]+)\}/g);
  return [...new Set([...matches].map((m) => m[1]))].sort();
}

function makeTempTestApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gg-i18n-"));
  const dbPath = path.join(dir, "gathergate.sqlite");
  const storageDir = path.join(dir, "blobs");
  const config = loadConfig({
    DATA_DIR: dir,
    DATABASE_PATH: dbPath,
    STORAGE_DIR: storageDir,
    MASTER_KEY: crypto.randomBytes(32).toString("hex"),
    BASE_URL: "http://127.0.0.1:3080",
    EMAIL_BACKEND: "console",
  });
  const db = openDatabase(dbPath);
  const email = new MemoryEmailAdapter();
  const storage = createStorageAdapter(config);
  const { app, store } = createApp({ db, config, storage, email });
  return {
    dir,
    db,
    store,
    app,
    email,
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("locales/manifest.json and every locale file maintain strict key, placeholder, and HTML-safety parity", () => {
  const localesDir = getLocalesDir();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(localesDir, "manifest.json"), "utf8")
  ) as LocaleMeta[];
  assert.ok(Array.isArray(manifest) && manifest.length >= 1, "manifest must list at least en");
  assert.equal(manifest[0].code, "en", "first manifest entry should be en");

  const manifestCodes = new Set<string>();
  for (const entry of manifest) {
    assert.match(entry.code, /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, `invalid locale code: ${entry.code}`);
    assert.ok(!manifestCodes.has(entry.code), `duplicate locale code: ${entry.code}`);
    manifestCodes.add(entry.code);
    assert.ok(entry.name.trim().length > 0, `missing name for ${entry.code}`);
    assert.ok(entry.nativeName.trim().length > 0, `missing nativeName for ${entry.code}`);
    assert.ok(entry.bcp47.trim().length > 0, `missing bcp47 for ${entry.code}`);
    assert.ok(entry.dir === "ltr" || entry.dir === "rtl", `invalid dir for ${entry.code}`);
  }

  const diskLocaleFiles = fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith(".json") && f !== "manifest.json")
    .map((f) => f.slice(0, -".json".length))
    .sort();
  assert.deepEqual(
    diskLocaleFiles,
    [...manifestCodes].sort(),
    "locales/*.json files on disk must exactly match locales/manifest.json"
  );

  const en = JSON.parse(fs.readFileSync(path.join(localesDir, "en.json"), "utf8")) as Record<
    string,
    string
  >;
  const enKeys = Object.keys(en);
  assert.ok(enKeys.length >= 150, "en.json should hold all client-facing keys");

  const enPluralBases = new Set(
    enKeys.filter((k) => k.endsWith(".other")).map((k) => k.slice(0, -".other".length))
  );

  for (const code of manifestCodes) {
    const raw = fs.readFileSync(path.join(localesDir, `${code}.json`), "utf8");
    const cat = JSON.parse(raw) as Record<string, unknown>;
    const keys = Object.keys(cat);

    // Every en.json key must exist in every locale file.
    const missing = enKeys.filter((k) => !Object.prototype.hasOwnProperty.call(cat, k));
    assert.deepEqual(missing, [], `${code}.json is missing keys from en.json`);

    for (const key of keys) {
      const val = cat[key];
      assert.equal(typeof val, "string", `${code}.json["${key}"] must be a string`);
      assert.ok((val as string).length > 0, `${code}.json["${key}"] must not be empty`);
      assert.ok(
        !/<\/?[a-z][^>]*>/i.test(val as string),
        `${code}.json["${key}"] must not contain raw HTML tags`
      );

      if (Object.prototype.hasOwnProperty.call(en, key)) {
        assert.deepEqual(
          extractPlaceholders(val as string),
          extractPlaceholders(en[key]),
          `${code}.json["${key}"] placeholders must match en.json`
        );
      } else {
        // Only allow extra CLDR plural forms (.zero/.two/.few/.many) for plural bases in en.json.
        const dotIdx = key.lastIndexOf(".");
        const base = dotIdx > 0 ? key.slice(0, dotIdx) : "";
        const suffix = dotIdx > 0 ? key.slice(dotIdx + 1) : "";
        assert.ok(
          EXTRA_PLURAL_CATEGORIES.has(suffix) && enPluralBases.has(base),
          `${code}.json has unknown extra key "${key}"`
        );
        assert.deepEqual(
          extractPlaceholders(val as string),
          extractPlaceholders(en[`${base}.other`]),
          `${code}.json["${key}"] placeholders must match en.json["${base}.other"]`
        );
      }
    }
  }
});

test("i18n helpers resolve locales, interpolate params, pluralise, and fall back safely", () => {
  assert.ok(isSupportedLocale("en"));
  assert.equal(isSupportedLocale("zz"), false);
  assert.equal(isSupportedLocale(null), false);
  assert.equal(resolveLocale(null, "en"), "en");
  assert.equal(resolveLocale("zz", "en"), "en");
  assert.equal(getLocaleMeta("en").bcp47, "en-AU");
  assert.equal(getLocaleMeta("unknown").code, "en");
  assert.ok(listLocales().some((l) => l.code === "en"));

  assert.equal(t("en", "portal.hero.greeting", { name: "Sarah" }), "Hi Sarah,");
  assert.equal(t("unknown", "portal.hero.greeting", { name: "Sarah" }), "Hi Sarah,");
  assert.equal(t("en", "nonexistent.key"), "nonexistent.key");

  assert.equal(tPlural("en", "portal.itemsCount", 1), "1 item");
  assert.equal(tPlural("en", "portal.itemsCount", 0), "0 items");
  assert.equal(tPlural("en", "portal.itemsCount", 4), "4 items");
  assert.equal(
    tPlural("en", "email.reminder.subject", 1, { title: "FY26 Tax" }),
    "Reminder: 1 item left for FY26 Tax"
  );
  assert.equal(
    tPlural("en", "email.reminder.subject", 3, { title: "FY26 Tax" }),
    "Reminder: 3 items left for FY26 Tax"
  );

  const due = formatDueDate("2026-06-30T12:00:00.000Z", "en");
  assert.ok(due && due.includes("June"), `unexpected formatted due date: ${due}`);
  assert.equal(formatDueDate("not-a-date", "en"), null);
});

test("client emails render lang/dir attributes and safely escape dynamic HTML values", () => {
  const brand = emailBrand(
    {
      id: "ws_1",
      name: "Harbour & <Co>",
      slug: "harbour",
      plan: "self_hosted",
      max_active_requests: 0,
      max_storage_bytes: 0,
      webhook_url: null,
      webhook_secret: null,
      brand_color: "#0F5243",
      logo_mime: null,
      logo_b64: null,
      support_email: "help@harbour.test",
      support_phone: "+61 3 9000 0000",
      default_locale: "en",
      email_backend: null,
      email_from: null,
      email_reply_to: null,
      email_config_encrypted: null,
      notify_email_mode: "off",
      notify_email_to: null,
      notify_digest_hour_utc: 8,
      notify_events_json: "[]",
      notify_chat_webhook_encrypted: null,
      notify_last_digest_at: null,
      created_at: new Date().toISOString(),
    },
    "https://portal.test"
  );

  const inv = inviteEmail({
    brand,
    clientName: "Alice",
    title: "Tax <Pack>",
    portalUrl: "https://portal.test/c/tok",
    itemCount: 1,
    dueAt: "2026-06-30T12:00:00.000Z",
    locale: "en",
  });
  assert.ok(inv.html.includes('<html lang="en-AU" dir="ltr">'));
  assert.ok(inv.text.includes("1 item"));
  assert.ok(inv.html.includes("Harbour &amp; &lt;Co&gt;"));
  assert.ok(!inv.html.includes("<Pack>"));

  const otp = otpEmail({
    brand,
    clientName: "Alice",
    title: "Tax Pack",
    code: "123456",
    locale: "en",
  });
  assert.ok(otp.subject.includes("123456"));
  assert.ok(otp.html.includes('<html lang="en-AU" dir="ltr">'));

  const rev = revisionEmail({
    brand,
    clientName: "Alice",
    title: "Tax Pack",
    itemLabel: "ID Photo",
    note: "Please upload a clearer scan",
    portalUrl: "https://portal.test/c/tok",
    locale: "en",
  });
  assert.ok(rev.subject.includes("ID Photo"));
  assert.ok(rev.html.includes("Please upload a clearer scan"));

  const rem = reminderEmail({
    brand,
    clientName: "Alice",
    title: "Tax Pack",
    portalUrl: "https://portal.test/c/tok",
    outstanding: [{ label: "Driver licence", needsRevision: true, note: "Blurry" }],
    locale: "en",
  });
  assert.ok(rem.subject.includes("Reminder: 1 item left for Tax Pack"));
  assert.ok(rem.html.includes("Needs update"));

  // Verify non-English client emails render translated copy and locale-specific lang tags.
  const deInv = inviteEmail({
    brand,
    clientName: "Anna",
    title: "Steuerunterlagen 2026",
    portalUrl: "https://portal.test/c/tok",
    itemCount: 3,
    dueAt: "2026-06-30T12:00:00.000Z",
    locale: "de",
  });
  assert.ok(deInv.html.includes('<html lang="de-DE" dir="ltr">'));
  assert.ok(deInv.text.includes("Guten Tag Anna,"));
  assert.ok(deInv.html.includes("Checkliste öffnen"));

  const frRemZero = reminderEmail({
    brand,
    clientName: "Camille",
    title: "Dossier fiscal",
    portalUrl: "https://portal.test/c/tok",
    outstanding: [{ label: "Pièce d'identité", needsRevision: false }],
    locale: "fr",
  });
  assert.ok(frRemZero.html.includes('<html lang="fr-FR" dir="ltr">'));
  assert.equal(frRemZero.subject, "Rappel : 1 élément restant pour Dossier fiscal");

  const zhOtp = otpEmail({
    brand,
    clientName: "张伟",
    title: "2026 税务资料清单",
    code: "654321",
    locale: "zh-Hans",
  });
  assert.ok(zhOtp.html.includes('<html lang="zh-Hans" dir="ltr">'));
  assert.equal(zhOtp.subject, "您的验证码是 654321");
  assert.ok(zhOtp.text.includes("张伟，您好："));
});

test("validators return machine-readable errorCode and errorParams matching en.json", () => {
  const localesDir = getLocalesDir();
  const en = JSON.parse(fs.readFileSync(path.join(localesDir, "en.json"), "utf8")) as Record<
    string,
    string
  >;

  const cases: Array<[string, string, string]> = [
    ["email", "", "validator.required"],
    ["nonexistent_validator", "abc", "validator.unknown"],
    ["email", "not-an-email", "validator.email.invalid"],
    ["iban", "DE00123456789012345678", "validator.iban.checksum"],
    ["au_abn_mod89", "123", "validator.auAbn.format"],
    ["eu_vat", "ZZ12345678", "validator.euVat.country"],
    ["eu_vat", "DE123", "validator.euVat.format"],
  ];

  for (const [validator, raw, expectedCode] of cases) {
    const res = validateTextValue(validator, raw);
    assert.equal(res.valid, false);
    assert.equal(res.errorCode, expectedCode);
    assert.ok(Object.prototype.hasOwnProperty.call(en, expectedCode), `missing key ${expectedCode}`);
    assert.equal(t("en", expectedCode, res.errorParams), res.error);
  }
});

test("migration 008, workspace defaultLocale, per-request locale, and structured client error codes work end-to-end", async () => {
  const ctx = makeTempTestApp();
  try {
    assert.equal(getSchemaVersion(ctx.db), LATEST_SCHEMA_VERSION);
    assert.ok(LATEST_SCHEMA_VERSION >= 8);

    const setupRes = await ctx.app.request("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceName: "Nordic Advisory",
        email: "admin@nordic.test",
        password: "strong-password-123!",
      }),
    });
    assert.equal(setupRes.status, 200);
    const cookie = setupRes.headers.get("set-cookie")!.split(";")[0];

    // Reject unsupported workspace defaultLocale
    const badBrand = await ctx.app.request("/api/settings/branding", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ defaultLocale: "xx" }),
    });
    assert.equal(badBrand.status, 400);

    // Accept supported defaultLocale and transition from en -> de
    const okBrand = await ctx.app.request("/api/settings/branding", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ defaultLocale: "de" }),
    });
    assert.equal(okBrand.status, 200);
    const brandBody = (await okBrand.json()) as { branding: { defaultLocale: string } };
    assert.equal(brandBody.branding.defaultLocale, "de");
    const brandAudit = ctx.db
      .prepare("SELECT actor, action, meta_json FROM audit_events WHERE action = 'settings.branding_updated' ORDER BY created_at DESC LIMIT 1")
      .get() as { actor: string; action: string; meta_json: string } | undefined;
    assert.ok(brandAudit, "defaultLocale update should record an audit event");
    assert.equal(brandAudit.actor, "operator");
    const brandAuditMeta = JSON.parse(brandAudit.meta_json) as {
      actorEmail?: string;
      defaultLocaleFrom?: string;
      defaultLocaleTo?: string;
    };
    assert.equal(brandAuditMeta.actorEmail, "admin@nordic.test");
    assert.equal(brandAuditMeta.defaultLocaleFrom, "en");
    assert.equal(brandAuditMeta.defaultLocaleTo, "de");

    // Request without explicit locale inherits workspace default (de) and sends German invite
    const inheritRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "Unterlagen",
        clientName: "Lukas Meyer",
        clientEmail: "lukas@example.test",
        items: [{ section: "Daten", label: "Steuernummer", helpText: "", kind: "text", required: true, validator: "eu_vat" }],
      }),
    });
    assert.equal(inheritRes.status, 201);
    const inherited = (await inheritRes.json()) as { id: string; portalUrl: string };
    const inheritedToken = inherited.portalUrl.split("/c/")[1];
    const inheritedPortalRes = await ctx.app.request(`/api/client/${inheritedToken}`);
    assert.equal(inheritedPortalRes.status, 200);
    const inheritedPortal = (await inheritedPortalRes.json()) as {
      locale: string;
      items: Array<{ validator_hint: string | null }>;
    };
    assert.equal(inheritedPortal.locale, "de");
    assert.equal(inheritedPortal.items[0].validator_hint, "DE123456788 oder FR40303265045");
    assert.ok(
      ctx.email.sent.some((m) => m.to === "lukas@example.test" && m.html?.includes('<html lang="de-DE" dir="ltr">')),
      "inherited workspace locale should render German invite email"
    );

    // Create request with invalid locale fails closed
    const badReq = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "Onboarding Pack",
        clientName: "Matti Virtanen",
        clientEmail: "matti@example.test",
        locale: "invalid-locale",
        items: [{ section: "Details", label: "Work email", helpText: "", kind: "text", required: true, validator: "email" }],
      }),
    });
    assert.equal(badReq.status, 400);

    // Create request with explicit zh-Hans override
    const createRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "Onboarding Pack",
        clientName: "张伟",
        clientEmail: "wei@example.test",
        locale: "zh-Hans",
        items: [{ section: "Details", label: "Work email", helpText: "", kind: "text", required: true, validator: "email" }],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: string; portalUrl: string };
    const token = created.portalUrl.split("/c/")[1];
    assert.ok(
      ctx.email.sent.some((m) => m.to === "wei@example.test" && m.html?.includes('<html lang="zh-Hans" dir="ltr">')),
      "per-request locale override should render Simplified Chinese invite email"
    );

    // PATCH request locale rejects unknown and accepts supported (zh-Hans -> fr)
    const badPatch = await ctx.app.request(`/api/requests/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ locale: "nope" }),
    });
    assert.equal(badPatch.status, 400);

    const okPatch = await ctx.app.request(`/api/requests/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ locale: "fr" }),
    });
    assert.equal(okPatch.status, 200);
    const patchBody = (await okPatch.json()) as { locale: string };
    assert.equal(patchBody.locale, "fr");

    // Client portal GET exposes updated locale (fr)
    const portalRes = await ctx.app.request(`/api/client/${token}`);
    assert.equal(portalRes.status, 200);
    const portalBody = (await portalRes.json()) as {
      locale: string;
      request: { locale: string };
      items: Array<{ id: string }>;
    };
    assert.equal(portalBody.locale, "fr");
    assert.equal(portalBody.request.locale, "fr");

    // Invalid validator input returns structured code alongside backwards-compatible error
    const itemId = portalBody.items[0].id;
    const invalidSubmit = await ctx.app.request(`/api/client/${token}/items/${itemId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "not-an-email" }),
    });
    assert.equal(invalidSubmit.status, 400);
    const invalidBody = (await invalidSubmit.json()) as { error: string; code: string };
    assert.equal(invalidBody.code, "validator.email.invalid");
    assert.equal(invalidBody.error, "Enter a valid email address");

    // Unknown token returns structured LINK_INVALID code
    const missingPortal = await ctx.app.request("/api/client/nonexistent-token-123");
    assert.equal(missingPortal.status, 404);
    const missingBody = (await missingPortal.json()) as { code: string };
    assert.equal(missingBody.code, "LINK_INVALID");
  } finally {
    ctx.cleanup();
  }
});
