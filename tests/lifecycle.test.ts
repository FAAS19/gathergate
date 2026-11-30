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
import { openDatabase } from "../src/db/client.js";
import { runReminderSweep } from "../src/jobs/chaser.js";
import { runExpirySweep, runPurgeSweep } from "../src/jobs/purge.js";
import { runOverdueSweep } from "../src/jobs/webhook.js";

function extractCookie(setCookieHeader: string | null, name: string): string {
  assert.ok(setCookieHeader, `Expected Set-Cookie containing ${name}`);
  const match = setCookieHeader.match(new RegExp(`${name}=([^;]+)`));
  assert.ok(match, `Cookie ${name} missing in ${setCookieHeader}`);
  return `${name}=${match[1]}`;
}

async function bootLifecycleApp(options?: { fetchImpl?: typeof fetch }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gathergate-lifecycle-"));
  let currentNow = Date.parse("2026-11-27T00:00:00.000Z");
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_DIR: tmpDir,
    MASTER_KEY: crypto.randomBytes(32).toString("hex"),
    BASE_URL: "http://localhost:3080",
    EMAIL_BACKEND: "console",
    STORAGE_BACKEND: "local",
    MULTI_TENANT: "true",
  });
  const db = openDatabase(path.join(tmpDir, "test.sqlite"));
  const storage = createStorageAdapter(config);
  const email = new MemoryEmailAdapter();
  const { app, store } = createApp({
    config,
    db,
    storage,
    email,
    fetchImpl: options?.fetchImpl,
    now: () => currentNow,
  });

  const setup = await app.request("/api/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceName: "Lifecycle Firm",
      email: "admin@lifecycle.test",
      password: "super-secure-password-123",
      loadDemo: false,
    }),
  });
  assert.equal(setup.status, 200);
  const cookie = extractCookie(setup.headers.get("set-cookie"), "gg_session");

  return {
    config,
    db,
    storage,
    email,
    app,
    store,
    cookie,
    nowMs: () => currentNow,
    nowIso: () => new Date(currentNow).toISOString(),
    advanceTime: (ms: number) => {
      currentNow += ms;
    },
    cleanup: () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test("Lifecycle: expires_at transitions open links to expired, blocks portal/reminders/overdue, and schedules purge", async () => {
  const ctx = await bootLifecycleApp();
  try {
    // Rejects invalid or past expiresAt on create
    const pastRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Past Expiry",
        clientName: "Alice",
        clientEmail: "alice@example.com",
        sendInvite: false,
        expiresAt: new Date(ctx.nowMs() - 60_000).toISOString(),
        items: [{ label: "ABN", kind: "text", required: true, validator: "au_abn_mod89" }],
      }),
    });
    assert.equal(pastRes.status, 400);

    // Create request with dueAt in 1h and expiresAt in 2h
    const dueIso = new Date(ctx.nowMs() + 3600_000).toISOString();
    const initialExpiryIso = new Date(ctx.nowMs() + 2 * 3600_000).toISOString();
    const createRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Expiring Pack",
        clientName: "Alice Smith",
        clientEmail: "alice@example.com",
        sendInvite: false,
        dueAt: dueIso,
        expiresAt: initialExpiryIso,
        purgeAfterDays: 10,
        items: [
          { label: "Statement", kind: "file", required: true, allowedGroups: ["pdf"] },
          { label: "ABN", kind: "text", required: true, validator: "au_abn_mod89" },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { id: reqId, portalUrl } = (await createRes.json()) as { id: string; portalUrl: string };
    const token = portalUrl.split("/c/")[1];
    const [fileItem, abnItem] = ctx.store.listRequestItems(reqId);

    // Update expiresAt via PATCH; reject past timestamp
    const badPatch = await ctx.app.request(`/api/requests/${reqId}`, {
      method: "PATCH",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresAt: new Date(ctx.nowMs() - 1000).toISOString() }),
    });
    assert.equal(badPatch.status, 400);

    const updatedExpiryIso = new Date(ctx.nowMs() + 4 * 3600_000).toISOString();
    const goodPatch = await ctx.app.request(`/api/requests/${reqId}`, {
      method: "PATCH",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresAt: updatedExpiryIso }),
    });
    assert.equal(goodPatch.status, 200);
    const patchJson = (await goodPatch.json()) as { expires_at: string | null };
    assert.equal(patchJson.expires_at, updatedExpiryIso);

    // Before expiry: client uploads a file
    const pdfBuf = Buffer.from("%PDF-1.4\n% BEFORE_EXPIRY\n%%EOF\n");
    const form = new FormData();
    form.append("file", new File([pdfBuf], "statement.pdf", { type: "application/pdf" }));
    const uploadRes = await ctx.app.request(`/api/client/${token}/items/${fileItem.id}`, {
      method: "POST",
      body: form,
    });
    assert.equal(uploadRes.status, 200);

    // Advance past expiresAt (5 hours)
    ctx.advanceTime(5 * 3600_000);

    // Reminders and overdue sweeps must skip expired links even before cron expiry runs
    const remindersSent = await runReminderSweep({
      store: ctx.store,
      email: ctx.email,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      nowIso: ctx.nowIso(),
    });
    assert.equal(remindersSent, 0);

    const overdueCount = await runOverdueSweep({
      store: ctx.store,
      masterKey: ctx.config.masterKey,
      baseUrl: ctx.config.baseUrl,
      nowIso: ctx.nowIso(),
    });
    assert.equal(overdueCount, 0);

    // Client portal enforces expiry immediately and transitions status to expired + schedules purge_at
    const expiredPortal = await ctx.app.request(`/api/client/${token}`);
    assert.equal(expiredPortal.status, 410);
    const expiredWrite = await ctx.app.request(`/api/client/${token}/items/${abnItem.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "51824753556" }),
    });
    assert.equal(expiredWrite.status, 403);

    const detailRes = await ctx.app.request(`/api/requests/${reqId}`, { headers: { cookie: ctx.cookie } });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      request: { status: string; expires_at: string | null; purge_at: string | null; next_reminder_at: string | null };
      auditEvents: Array<{ action: string }>;
    };
    assert.equal(detail.request.status, "expired");
    assert.equal(detail.request.next_reminder_at, null);
    assert.ok(detail.request.purge_at);
    assert.ok(detail.auditEvents.some((e) => e.action === "request.expired"));
    assert.ok(detail.auditEvents.some((e) => e.action === "request.expiry_updated"));

    // Export ZIP still works while expired before purge
    const zipRes = await ctx.app.request(`/api/requests/${reqId}/export.zip`, {
      headers: { cookie: ctx.cookie },
    });
    assert.equal(zipRes.status, 200);

    // Also test runExpirySweep directly on a second open request
    const r2Res = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Cron Expiry Pack",
        clientName: "Bob Jones",
        clientEmail: "bob@example.com",
        sendInvite: false,
        expiresAt: new Date(ctx.nowMs() + 3600_000).toISOString(),
        purgeAfterDays: 7,
        items: [{ label: "ABN", kind: "text", required: true, validator: "au_abn_mod89" }],
      }),
    });
    const { id: req2Id } = (await r2Res.json()) as { id: string };
    ctx.advanceTime(2 * 3600_000);
    const sweepRes = runExpirySweep({ store: ctx.store, nowIso: ctx.nowIso() });
    assert.equal(sweepRes.requestsExpired, 1);
    const req2 = ctx.store.getRequestById(ctx.store.getUserByEmail("admin@lifecycle.test")!.workspace_id, req2Id)!;
    assert.equal(req2.status, "expired");
    assert.ok(req2.purge_at);

    // Advance past 10-day purge_at -> purge sweep deletes both expired requests
    ctx.advanceTime(11 * 86400_000);
    const purgeRes = await runPurgeSweep({
      store: ctx.store,
      storage: ctx.storage,
      masterKey: ctx.config.masterKey,
      nowIso: ctx.nowIso(),
    });
    assert.equal(purgeRes.requestsPurged, 2);
    assert.equal(purgeRes.filesDeleted, 1);
  } finally {
    ctx.cleanup();
  }
});

test("Lifecycle: admin-only audited legal hold pauses purge/shred, and manual 'Shred now' cryptographically deletes pack", async () => {
  const webhooks: Array<{ event: string; body: string }> = [];
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers as Record<string, string>) || {};
    webhooks.push({
      event: headers["x-gathergate-event"] || "",
      body: String(init?.body || ""),
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const ctx = await bootLifecycleApp({ fetchImpl: mockFetch });
  try {
    // Configure webhook
    await ctx.app.request("/api/settings/webhook", {
      method: "PUT",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ webhookUrl: "https://hooks.example.com/gg", webhookSecret: "whsec_test_123" }),
    });

    // Mint API key with all scopes to verify legal-hold & shred are session-only (admin-only)
    const keyRes = await ctx.app.request("/api/api-keys", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Full Automation Key",
        scopes: ["requests:read", "requests:write", "templates:read", "mcp:read"],
      }),
    });
    const { secret: apiSecret } = (await keyRes.json()) as { secret: string };

    // Create request with TFN + PDF
    const createRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Statutory Audit Pack",
        clientName: "Clara Bell",
        clientEmail: "clara@example.com",
        sendInvite: true,
        purgeAfterDays: 14,
        items: [
          { label: "TFN", kind: "text", required: true, validator: "au_tfn_mod11" },
          { label: "Tax PDF", kind: "file", required: true, allowedGroups: ["pdf"] },
        ],
      }),
    });
    const { id: reqId, portalUrl } = (await createRes.json()) as { id: string; portalUrl: string };
    const token = portalUrl.split("/c/")[1];
    const [tfnItem, fileItem] = ctx.store.listRequestItems(reqId);

    await ctx.app.request(`/api/client/${token}/items/${tfnItem.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "876543210" }),
    });
    const form = new FormData();
    form.append("file", new File([Buffer.from("%PDF-1.4\n% AUDIT_PDF\n%%EOF\n")], "tax.pdf", { type: "application/pdf" }));
    await ctx.app.request(`/api/client/${token}/items/${fileItem.id}`, {
      method: "POST",
      body: form,
    });
    await ctx.app.request(`/api/requests/${reqId}/approve-all-submitted`, {
      method: "POST",
      headers: { cookie: ctx.cookie },
    });

    const uploadsBefore = ctx.store.listUploadsForRequest(reqId);
    assert.equal(uploadsBefore.length, 1);
    const blobKey = uploadsBefore[0].storage_key;
    assert.equal(fs.existsSync(path.join(ctx.config.dataDir, "blobs", blobKey)), true);

    // 1. API keys & unauthenticated callers cannot toggle legal hold or shred (401/403)
    assert.equal((await ctx.app.request(`/api/requests/${reqId}/legal-hold`, { method: "POST" })).status, 401);
    assert.equal((await ctx.app.request(`/api/requests/${reqId}/shred`, { method: "POST" })).status, 401);
    assert.equal(
      (
        await ctx.app.request(`/api/requests/${reqId}/legal-hold`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiSecret}`, "content-type": "application/json" },
          body: JSON.stringify({ legalHold: true }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await ctx.app.request(`/api/requests/${reqId}/shred`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiSecret}` },
        })
      ).status,
      403
    );

    // 2. Second workspace cannot access Workspace A's legal-hold or shred (tenant isolation)
    const ws2 = await ctx.app.request("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceName: "Other Firm",
        email: "other@firm.test",
        password: "other-secure-password",
      }),
    });
    const cookie2 = extractCookie(ws2.headers.get("set-cookie"), "gg_session");
    assert.equal(
      (
        await ctx.app.request(`/api/requests/${reqId}/legal-hold`, {
          method: "POST",
          headers: { cookie: cookie2, "content-type": "application/json" },
          body: JSON.stringify({ legalHold: true }),
        })
      ).status,
      404
    );
    assert.equal(
      (await ctx.app.request(`/api/requests/${reqId}/shred`, { method: "POST", headers: { cookie: cookie2 } })).status,
      404
    );

    // 3. Admin enables legal hold with reason -> audited + blocks automated purge & manual shred
    const holdOnRes = await ctx.app.request(`/api/requests/${reqId}/legal-hold`, {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ legalHold: true, reason: "ATO dispute #2026-99" }),
    });
    assert.equal(holdOnRes.status, 200);
    assert.deepEqual(await holdOnRes.json(), { ok: true, legal_hold: true });

    // Advance well past 14-day retention window -> runPurgeSweep must NOT purge while held
    ctx.advanceTime(30 * 86400_000);
    const blockedPurge = await runPurgeSweep({
      store: ctx.store,
      storage: ctx.storage,
      masterKey: ctx.config.masterKey,
      nowIso: ctx.nowIso(),
    });
    assert.equal(blockedPurge.requestsPurged, 0);
    assert.equal(fs.existsSync(path.join(ctx.config.dataDir, "blobs", blobKey)), true);

    // Manual shred also blocked while legal hold is active
    const blockedShred = await ctx.app.request(`/api/requests/${reqId}/shred`, {
      method: "POST",
      headers: { cookie: ctx.cookie },
    });
    assert.equal(blockedShred.status, 409);

    // 4. Release legal hold -> audited, and manual "Shred now" immediately wipes files/PII/outbox
    const holdOffRes = await ctx.app.request(`/api/requests/${reqId}/legal-hold`, {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ legalHold: false, reason: "Dispute closed" }),
    });
    assert.equal(holdOffRes.status, 200);
    assert.deepEqual(await holdOffRes.json(), { ok: true, legal_hold: false });

    const shredRes = await ctx.app.request(`/api/requests/${reqId}/shred`, {
      method: "POST",
      headers: { cookie: ctx.cookie },
    });
    assert.equal(shredRes.status, 200);
    const shredJson = (await shredRes.json()) as { ok: boolean; status: string; filesDeleted: number };
    assert.equal(shredJson.ok, true);
    assert.equal(shredJson.status, "purged");
    assert.equal(shredJson.filesDeleted, 1);

    // Encrypted blob deleted from disk & per-upload crypto key material + item values/outbox/tokens shredded
    assert.equal(fs.existsSync(path.join(ctx.config.dataDir, "blobs", blobKey)), false);
    const purgedUploadRow = ctx.db
      .prepare("SELECT storage_key, enc_iv, enc_tag, enc_salt, sha256, purged_at FROM uploads WHERE id = ?")
      .get(uploadsBefore[0].id) as {
      storage_key: string;
      enc_iv: string;
      enc_tag: string;
      enc_salt: string;
      sha256: string;
      purged_at: string | null;
    };
    assert.ok(purgedUploadRow.purged_at);
    assert.equal(purgedUploadRow.storage_key, "");
    assert.equal(purgedUploadRow.enc_iv, "");
    assert.equal(purgedUploadRow.enc_tag, "");
    assert.equal(purgedUploadRow.enc_salt, "");
    assert.equal(purgedUploadRow.sha256, "");
    const shreddedItem = ctx.store.getRequestItem(reqId, tfnItem.id)!;
    assert.equal(shreddedItem.value_encrypted, null);
    assert.equal(
      (ctx.db.prepare("SELECT COUNT(*) as c FROM outbox_emails WHERE request_id = ?").get(reqId) as { c: number }).c,
      0
    );
    const detailAfter = (await (
      await ctx.app.request(`/api/requests/${reqId}`, { headers: { cookie: ctx.cookie } })
    ).json()) as {
      request: { status: string; legal_hold: boolean };
      portalUrl: string;
      auditEvents: Array<{ action: string; meta_json: string }>;
    };
    assert.equal(detailAfter.request.status, "purged");
    assert.equal(detailAfter.portalUrl, "");
    const actions = detailAfter.auditEvents.map((a) => a.action);
    assert.ok(actions.includes("request.legal_hold_enabled"));
    assert.ok(actions.includes("request.legal_hold_released"));
    assert.ok(actions.includes("request.shredded"));

    // Metadata-only request.purged webhook was emitted without client email or TFN
    const purgedHook = webhooks.find((w) => w.event === "request.purged");
    assert.ok(purgedHook);
    assert.equal(purgedHook.body.includes("clara@example.com"), false);
    assert.equal(purgedHook.body.includes("876 543 210"), false);

    // Repeated shred or legal hold on already purged request fails with 409
    assert.equal(
      (await ctx.app.request(`/api/requests/${reqId}/shred`, { method: "POST", headers: { cookie: ctx.cookie } })).status,
      409
    );
    assert.equal(
      (
        await ctx.app.request(`/api/requests/${reqId}/legal-hold`, {
          method: "POST",
          headers: { cookie: ctx.cookie, "content-type": "application/json" },
          body: JSON.stringify({ legalHold: true }),
        })
      ).status,
      409
    );
  } finally {
    ctx.cleanup();
  }
});

test("Lifecycle hardening: rejects non-4-digit expiry years, blocks overdue claim and client writes past expires_at", async () => {
  const ctx = await bootLifecycleApp();
  try {
    // 1. Expanded-year ISO string rejected on POST /api/requests
    const badCreate = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Expanded Year Test",
        clientName: "Dana",
        clientEmail: "dana@example.com",
        requireOtp: false,
        expiresAt: "+010000-01-01T00:00:00.000Z",
        items: [{ label: "Notes", kind: "text", validator: "none", required: true }],
      }),
    });
    assert.equal(badCreate.status, 400);

    // Create valid request with dueAt and expiresAt 2 hours from now
    const dueIso = new Date(ctx.nowMs() + 60 * 60_000).toISOString();
    const expiresIso = new Date(ctx.nowMs() + 2 * 60 * 60_000).toISOString();
    const createRes = await ctx.app.request("/api/requests", {
      method: "POST",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Boundary Test",
        clientName: "Dana",
        clientEmail: "dana@example.com",
        requireOtp: false,
        dueAt: dueIso,
        expiresAt: expiresIso,
        items: [{ label: "Notes", kind: "text", validator: "none", required: true }],
      }),
    });
    assert.equal(createRes.status, 201);
    const { id: reqId } = (await createRes.json()) as { id: string };
    const reqRow = ctx.db.prepare("SELECT workspace_id FROM requests WHERE id = ?").get(reqId) as {
      workspace_id: string;
    };
    const item = ctx.store.listRequestItems(reqId)[0];

    // 2. Expanded-year ISO string rejected on PATCH /api/requests/:id
    const badPatch = await ctx.app.request(`/api/requests/${reqId}`, {
      method: "PATCH",
      headers: { cookie: ctx.cookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresAt: "+010000-01-01T00:00:00.000Z" }),
    });
    assert.equal(badPatch.status, 400);

    // 3. Past expires_at without running sweep yet: claimOverdueNotification refuses to claim
    const pastExpiryIso = new Date(ctx.nowMs() + 3 * 60 * 60_000).toISOString();
    const overdueClaim = ctx.store.claimOverdueNotification({
      requestId: reqId,
      workspaceId: reqRow.workspace_id,
      expectedDueAt: dueIso,
      nowIso: pastExpiryIso,
    });
    assert.equal(overdueClaim.claimed, false);

    // 4. Past expires_at without running sweep yet: saveTextOrCheckboxSubmission rejects at write time
    assert.throws(
      () => {
        ctx.store.saveTextOrCheckboxSubmission(item.id, reqId, "enc:dummy", pastExpiryIso);
      },
      (err: unknown) => err instanceof Error && err.message === "Checklist is closed."
    );
  } finally {
    ctx.cleanup();
  }
});

