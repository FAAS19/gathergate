import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MemoryEmailAdapter, type EmailAdapter, type EmailMessage } from "../src/adapters/email.js";
import { createStorageAdapter } from "../src/adapters/storage.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import {
  detectChatWebhookProvider,
  formatChatWebhookPayload,
  maskChatWebhookUrl,
  runOperatorDigestSweep,
} from "../src/jobs/notifications.js";
import { runOverdueSweep } from "../src/jobs/webhook.js";
import type { LookupAllFn } from "../src/security/ssrf.js";

async function bootNotificationsApp(options?: {
  multiTenant?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
  emailAdapter?: EmailAdapter;
  now?: () => number;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gathergate-notify-"));
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_DIR: tmpDir,
    MASTER_KEY: crypto.randomBytes(32).toString("hex"),
    BASE_URL: "https://intake.harbour.test",
    EMAIL_BACKEND: "console",
    STORAGE_BACKEND: "local",
    MULTI_TENANT: options?.multiTenant ? "true" : "false",
  });
  const db = openDatabase(path.join(tmpDir, "test.sqlite"));
  const email = options?.emailAdapter ?? new MemoryEmailAdapter();
  const { app, store, waitForPendingNotifications } = createApp({
    config,
    db,
    storage: createStorageAdapter(config),
    email,
    fetchImpl: options?.fetchImpl,
    lookupImpl: options?.lookupImpl,
    now: options?.now,
  });

  const setup = await app.request("/api/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceName: "Harbour Advisory",
      email: "ops@harbour.test",
      password: "correct-horse-battery",
      loadDemo: false,
    }),
  });
  assert.equal(setup.status, 200);
  const setupJson = (await setup.json()) as { workspace: { id: string } };
  const cookie = setup.headers.get("set-cookie")!.match(/gg_session=[^;]+/)![0];

  const json = (method: string, url: string, body?: unknown, extraHeaders?: Record<string, string>) =>
    app.request(url, {
      method,
      headers: {
        cookie,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(extraHeaders ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  return {
    app,
    db,
    store,
    config,
    email,
    workspaceId: setupJson.workspace.id,
    cookie,
    json,
    waitForPendingNotifications,
    cleanup: () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test("Chat webhook provider detection, URL masking, and Slack/Teams/Mattermost payload formatting", () => {
  const slackUrl = "https://hooks.slack.com/services/T00000000/B00000000/SECRETTOKEN12345";
  assert.equal(detectChatWebhookProvider(slackUrl), "slack");
  const maskedSlack = maskChatWebhookUrl(slackUrl);
  assert.equal(maskedSlack, "https://hooks.slack.com/services/...");
  assert.ok(!maskedSlack.includes("SECRETTOKEN12345"));

  const msg = {
    workspaceName: "Harbour Advisory",
    title: "Checklist ready for review",
    summary: 'Claire Nguyen submitted all required items for "FY26 Tax & <BAS>".',
    facts: [
      { label: "Checklist", value: "FY26 Tax & <BAS>" },
      { label: "Client", value: "Claire Nguyen" },
    ],
    reviewUrl: "https://intake.harbour.test/requests/req_123",
    accentColor: "#0F5243",
  };

  const slackFormatted = formatChatWebhookPayload(slackUrl, msg);
  assert.equal(slackFormatted.provider, "slack");
  const slackPayload = JSON.parse(slackFormatted.body) as {
    text: string;
    blocks: Array<{ type: string; text?: { text: string } }>;
  };
  assert.ok(slackPayload.text.includes("Checklist ready for review"));
  assert.equal(slackPayload.blocks[0].type, "header");
  assert.ok(slackPayload.blocks[1].text?.text.includes("&amp; &lt;BAS&gt;"));

  const teamsWorkflowUrl =
    "https://prod-12.australiasoutheast.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=secret";
  assert.equal(detectChatWebhookProvider(teamsWorkflowUrl), "teams");
  const teamsWf = formatChatWebhookPayload(teamsWorkflowUrl, msg);
  assert.equal(teamsWf.provider, "teams");
  const teamsWfPayload = JSON.parse(teamsWf.body) as {
    type: string;
    attachments: Array<{ contentType: string; content: { type: string; actions: Array<{ url: string }> } }>;
  };
  assert.equal(teamsWfPayload.type, "message");
  assert.equal(teamsWfPayload.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
  assert.equal(teamsWfPayload.attachments[0].content.type, "AdaptiveCard");
  assert.equal(teamsWfPayload.attachments[0].content.actions[0].url, msg.reviewUrl);

  const teamsConnectorUrl = "https://harbour.webhook.office.com/webhookb2/secret-id/IncomingWebhook/token";
  assert.equal(detectChatWebhookProvider(teamsConnectorUrl), "teams");
  const teamsCard = formatChatWebhookPayload(teamsConnectorUrl, msg);
  const teamsCardPayload = JSON.parse(teamsCard.body) as {
    "@type": string;
    themeColor: string;
    potentialAction: Array<{ targets: Array<{ uri: string }> }>;
  };
  assert.equal(teamsCardPayload["@type"], "MessageCard");
  assert.equal(teamsCardPayload.themeColor, "0F5243");
  assert.equal(teamsCardPayload.potentialAction[0].targets[0].uri, msg.reviewUrl);

  const mmUrl = "https://chat.harbour.test/hooks/supersecretmattermostkey";
  assert.equal(detectChatWebhookProvider(mmUrl), "mattermost");
  assert.equal(maskChatWebhookUrl(mmUrl), "https://chat.harbour.test/hooks/...");
  const mmFormatted = formatChatWebhookPayload(mmUrl, msg);
  assert.equal(mmFormatted.provider, "mattermost");
  const mmPayload = JSON.parse(mmFormatted.body) as { username: string; text: string };
  assert.equal(mmPayload.username, "GatherGate");
  assert.ok(mmPayload.text.includes("Open in GatherGate"));
  assert.ok(mmPayload.text.includes(msg.reviewUrl));

  // Generic webhook URLs must never disclose a token embedded in the first path segment
  const genericSecretUrl = "https://notify.harbour.test/SUPER_SECRET_FIRST_SEG/hook?token=abc";
  const maskedGeneric = maskChatWebhookUrl(genericSecretUrl);
  assert.equal(maskedGeneric, "https://notify.harbour.test/...");
  assert.ok(!maskedGeneric.includes("SUPER_SECRET_FIRST_SEG"));
  assert.ok(!maskedGeneric.includes("token=abc"));
});

test("Notification settings: encrypts chat webhook, redacts secrets on GET/audit, validates inputs, blocks API keys", async () => {
  const ctx = await bootNotificationsApp({ multiTenant: true });
  try {
    // Default settings on fresh workspace
    const initialRes = await ctx.json("GET", "/api/settings");
    assert.equal(initialRes.status, 200);
    const initial = (await initialRes.json()) as {
      notifications: {
        emailMode: string;
        emailTo: string;
        resolvedEmailTo: string;
        digestHourUtc: number;
        events: string[];
        hasChatWebhook: boolean;
        chatWebhookMaskedUrl: string;
        chatWebhookProvider: string | null;
      };
    };
    assert.equal(initial.notifications.emailMode, "off");
    assert.equal(initial.notifications.resolvedEmailTo, "ops@harbour.test");
    assert.deepEqual(initial.notifications.events, [
      "request.in_review",
      "item.marked_na",
      "request.overdue",
    ]);
    assert.equal(initial.notifications.hasChatWebhook, false);

    // Invalid inputs fail closed
    assert.equal(
      (await ctx.json("PUT", "/api/settings/notifications", { emailMode: "hourly" })).status,
      400
    );
    assert.equal(
      (await ctx.json("PUT", "/api/settings/notifications", { emailMode: "instant", emailTo: "not-an-email" })).status,
      400
    );
    assert.equal(
      (await ctx.json("PUT", "/api/settings/notifications", { emailMode: "daily_digest", digestHourUtc: 25 })).status,
      400
    );
    assert.equal(
      (await ctx.json("PUT", "/api/settings/notifications", { events: ["request.in_review", "unknown.event"] })).status,
      400
    );
    // Multi-tenant SSRF guard blocks private/http chat webhook URLs on save
    assert.equal(
      (
        await ctx.json("PUT", "/api/settings/notifications", {
          chatWebhookUrl: "http://127.0.0.1:8080/hooks/test",
        })
      ).status,
      400
    );

    // Save valid settings + Slack webhook URL
    const rawSlackSecret = "T999/B888/VERY_SECRET_TOKEN";
    const saveRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "daily_digest",
      emailTo: "triage@harbour.test",
      digestHourUtc: 22,
      events: ["request.in_review", "item.marked_na"],
      chatWebhookUrl: `https://hooks.slack.com/services/${rawSlackSecret}`,
    });
    assert.equal(saveRes.status, 200);
    const savedText = await saveRes.text();
    assert.ok(!savedText.includes(rawSlackSecret), "Raw chat webhook secret must never be returned in API response");
    const saved = JSON.parse(savedText) as {
      notifications: {
        emailMode: string;
        emailTo: string;
        resolvedEmailTo: string;
        digestHourUtc: number;
        events: string[];
        hasChatWebhook: boolean;
        chatWebhookMaskedUrl: string;
        chatWebhookProvider: string;
      };
    };
    assert.equal(saved.notifications.emailMode, "daily_digest");
    assert.equal(saved.notifications.emailTo, "triage@harbour.test");
    assert.equal(saved.notifications.digestHourUtc, 22);
    assert.deepEqual(saved.notifications.events, ["request.in_review", "item.marked_na"]);
    assert.equal(saved.notifications.hasChatWebhook, true);
    assert.equal(saved.notifications.chatWebhookProvider, "slack");
    assert.equal(saved.notifications.chatWebhookMaskedUrl, "https://hooks.slack.com/services/...");

    // Stored encrypted in SQLite (not plaintext) and never leaked in audit logs
    const wsRow = ctx.store.getWorkspaceById(ctx.workspaceId)!;
    assert.ok(wsRow.notify_chat_webhook_encrypted?.startsWith("v1:"));
    assert.ok(!wsRow.notify_chat_webhook_encrypted?.includes(rawSlackSecret));
    const audits = ctx.db
      .prepare("SELECT meta_json FROM audit_events WHERE workspace_id = ? AND action = 'settings.notifications_updated'")
      .all(ctx.workspaceId) as Array<{ meta_json: string }>;
    assert.equal(audits.length, 1);
    assert.ok(!audits[0].meta_json.includes(rawSlackSecret));

    // Omitting chatWebhookUrl preserves the existing encrypted webhook
    const keepRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "instant",
      emailTo: "",
      digestHourUtc: 8,
      events: ["request.in_review", "item.marked_na", "request.overdue"],
    });
    assert.equal(keepRes.status, 200);
    const kept = (await keepRes.json()) as {
      notifications: { emailTo: string; resolvedEmailTo: string; hasChatWebhook: boolean };
    };
    assert.equal(kept.notifications.emailTo, "");
    assert.equal(kept.notifications.resolvedEmailTo, "ops@harbour.test");
    assert.equal(kept.notifications.hasChatWebhook, true);

    // Clearing removes the stored chat webhook
    const clearRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "off",
      clearChatWebhook: true,
    });
    assert.equal(clearRes.status, 200);
    const cleared = (await clearRes.json()) as { notifications: { hasChatWebhook: boolean } };
    assert.equal(cleared.notifications.hasChatWebhook, false);

    // Scoped API keys cannot read or mutate notification settings
    const keyRes = await ctx.json("POST", "/api/api-keys", {
      name: "Automation Key",
      scopes: ["requests:read", "requests:write", "templates:read", "mcp:read"],
    });
    assert.equal(keyRes.status, 201);
    const { secret: apiKeySecret } = (await keyRes.json()) as { secret: string };
    const apiPutRes = await ctx.app.request("/api/settings/notifications", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${apiKeySecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ emailMode: "instant" }),
    });
    assert.equal(apiPutRes.status, 403);
    const apiTestRes = await ctx.app.request("/api/settings/notifications/test", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKeySecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ channel: "email" }),
    });
    assert.equal(apiTestRes.status, 403);
  } finally {
    ctx.cleanup();
  }
});

test("Instant operator alerts fire on item.marked_na, request.in_review, and request.overdue without leaking sensitive IDs or notes", async () => {
  const chatPosts: Array<{ url: string; body: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    chatPosts.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response("ok", { status: 200 });
  };

  let clockMs = Date.parse("2026-12-01T09:00:00.000Z");
  const ctx = await bootNotificationsApp({
    fetchImpl: fakeFetch,
    now: () => clockMs,
  });

  try {
    // Enable instant email + Slack incoming webhook
    const saveRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "instant",
      emailTo: "triage@harbour.test",
      events: ["request.in_review", "item.marked_na", "request.overdue"],
      chatWebhookUrl: "https://hooks.slack.com/services/T1/B2/SECRET_SLACK_PATH",
    });
    assert.equal(saveRes.status, 200);

    // Send test email and test chat alert
    const testEmailRes = await ctx.json("POST", "/api/settings/notifications/test", { channel: "email" });
    assert.equal(testEmailRes.status, 200);
    const testChatRes = await ctx.json("POST", "/api/settings/notifications/test", { channel: "chat" });
    assert.equal(testChatRes.status, 200);
    assert.equal(chatPosts.length, 1);
    assert.ok(chatPosts[0].body.includes("GatherGate triage alerts connected"));

    // Create checklist with a sensitive TFN field and an optional item
    const reqRes = await ctx.json("POST", "/api/requests", {
      title: "FY26 Tax Pack",
      clientName: "Claire Nguyen",
      clientEmail: "claire@example.com.au",
      sendInvite: false,
      dueAt: "2026-12-02T00:00:00.000Z",
      items: [
        {
          section: "Tax",
          label: "Tax File Number (TFN)",
          kind: "text",
          required: true,
          validator: "au_tfn_mod11",
        },
        {
          section: "Deductions",
          label: "Private Health Insurance Statement",
          kind: "text",
          required: false,
          validator: "none",
        },
      ],
    });
    assert.equal(reqRes.status, 201);
    const created = (await reqRes.json()) as { id: string; portalUrl: string };
    const token = created.portalUrl.split("/c/")[1];
    const items = ctx.store.listRequestItems(created.id);
    const tfnItem = items.find((i) => i.validator === "au_tfn_mod11")!;
    const healthItem = items.find((i) => i.label.includes("Private Health"))!;

    const sentEmails = (ctx.email as MemoryEmailAdapter).sent;
    sentEmails.length = 0;
    chatPosts.length = 0;

    // 1. Client marks optional item N/A with private personal explanation
    const secretNote = "No hospital cover due to confidential medical condition XYZ";
    const naRes = await ctx.app.request(`/api/client/${token}/items/${healthItem.id}/note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notApplicable: true, note: secretNote }),
    });
    assert.equal(naRes.status, 200);
    await ctx.waitForPendingNotifications();

    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, "triage@harbour.test");
    assert.ok(sentEmails[0].subject.includes("Item marked N/A"));
    assert.ok(sentEmails[0].text.includes("Private Health Insurance Statement"));
    assert.ok(!sentEmails[0].text.includes(secretNote), "Client free-text note must never leak into email alert");
    assert.ok(!sentEmails[0].html?.includes(secretNote));

    assert.equal(chatPosts.length, 1);
    assert.ok(chatPosts[0].body.includes("Item marked Not applicable"));
    assert.ok(!chatPosts[0].body.includes(secretNote), "Client free-text note must never leak into Slack alert");

    // Re-saving N/A note on an already-N/A item does not spam duplicate item.marked_na alerts
    const naEditRes = await ctx.app.request(`/api/client/${token}/items/${healthItem.id}/note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notApplicable: true, note: "Updated private note" }),
    });
    assert.equal(naEditRes.status, 200);
    await ctx.waitForPendingNotifications();
    assert.equal(sentEmails.length, 1);
    assert.equal(chatPosts.length, 1);

    // 2. Client submits required TFN -> request transitions to in_review -> instant alert fires without raw TFN
    const rawTfn = "876543210";
    const submitRes = await ctx.app.request(`/api/client/${token}/items/${tfnItem.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: rawTfn }),
    });
    assert.equal(submitRes.status, 200);
    assert.equal(((await submitRes.json()) as { requestStatus: string }).requestStatus, "in_review");
    await ctx.waitForPendingNotifications();

    assert.equal(sentEmails.length, 2);
    assert.ok(sentEmails[1].subject.includes("Ready for review: FY26 Tax Pack"));
    assert.ok(sentEmails[1].text.includes(`/requests/${created.id}`));
    assert.ok(!sentEmails[1].text.includes(rawTfn), "Raw TFN must never appear in triage alert email");
    assert.ok(!sentEmails[1].text.includes("876 543 210"));

    assert.equal(chatPosts.length, 2);
    assert.ok(chatPosts[1].body.includes("Checklist ready for review"));
    assert.ok(!chatPosts[1].body.includes(rawTfn), "Raw TFN must never appear in Slack alert");

    // 3. Overdue sweep fires request.overdue operator alert once per deadline
    const overdueCount = await runOverdueSweep({
      store: ctx.store,
      masterKey: ctx.config.masterKey,
      baseUrl: ctx.config.baseUrl,
      config: ctx.config,
      email: ctx.email,
      saveToOutbox: true,
      fetchImpl: fakeFetch,
      nowIso: "2026-12-03T01:00:00.000Z",
    });
    assert.equal(overdueCount, 1);
    assert.equal(sentEmails.length, 3);
    assert.ok(sentEmails[2].subject.includes("Overdue checklist: FY26 Tax Pack"));
    assert.equal(chatPosts.length, 3);
    assert.ok(chatPosts[2].body.includes("Checklist overdue"));

    // Second sweep on same deadline does not resend
    const overdueCount2 = await runOverdueSweep({
      store: ctx.store,
      masterKey: ctx.config.masterKey,
      baseUrl: ctx.config.baseUrl,
      config: ctx.config,
      email: ctx.email,
      saveToOutbox: true,
      fetchImpl: fakeFetch,
      nowIso: "2026-12-03T02:00:00.000Z",
    });
    assert.equal(overdueCount2, 0);
    assert.equal(sentEmails.length, 3);
    assert.equal(chatPosts.length, 3);
  } finally {
    ctx.cleanup();
  }
});

test("Daily digest queues events, sends grouped summary at configured UTC hour, retries after transient failure, and shreds on purge", async () => {
  let failEmail = false;
  const delivered: EmailMessage[] = [];
  const flakyEmail: EmailAdapter = {
    send: async (msg) => {
      if (failEmail) throw new Error("Simulated transient SMTP outage");
      delivered.push(msg);
    },
  };

  let clockMs = Date.parse("2026-12-04T05:00:00.000Z");
  const ctx = await bootNotificationsApp({
    emailAdapter: flakyEmail,
    now: () => clockMs,
  });

  try {
    // Configure daily_digest at 08:00 UTC
    const saveRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "daily_digest",
      emailTo: "digest@harbour.test",
      digestHourUtc: 8,
      events: ["request.in_review", "item.marked_na", "request.overdue"],
    });
    assert.equal(saveRes.status, 200);

    // Create two requests: one stays active, one will be shredded before digest
    const req1Res = await ctx.json("POST", "/api/requests", {
      title: "Q2 BAS Pack",
      clientName: "Harbourline Pty Ltd",
      clientEmail: "accounts@harbourline.test",
      sendInvite: false,
      dueAt: "2026-12-04T06:00:00.000Z",
      items: [
        { section: "Sign-Off", label: "Director Declaration", kind: "checkbox", required: true, validator: "none" },
        { section: "Notes", label: "Optional Invoices", kind: "text", required: false, validator: "none" },
      ],
    });
    const req1 = (await req1Res.json()) as { id: string; portalUrl: string };
    const token1 = req1.portalUrl.split("/c/")[1];
    const req1Items = ctx.store.listRequestItems(req1.id);

    const req2Res = await ctx.json("POST", "/api/requests", {
      title: "Shredded Pack",
      clientName: "Ephemeral Client",
      clientEmail: "ephemeral@test.example",
      sendInvite: false,
      items: [
        { section: "Sign-Off", label: "Confirm", kind: "checkbox", required: true, validator: "none" },
      ],
    });
    const req2 = (await req2Res.json()) as { id: string; portalUrl: string };
    const token2 = req2.portalUrl.split("/c/")[1];
    const req2Item = ctx.store.listRequestItems(req2.id)[0];

    // Trigger item.marked_na + request.in_review on req1, and request.in_review on req2
    await ctx.app.request(`/api/client/${token1}/items/${req1Items[1].id}/note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notApplicable: true, note: "None this quarter" }),
    });
    await ctx.app.request(`/api/client/${token1}/items/${req1Items[0].id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checked: true }),
    });
    await ctx.app.request(`/api/client/${token2}/items/${req2Item.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checked: true }),
    });

    // No instant emails should have been sent in daily_digest mode
    assert.equal(delivered.length, 0);
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 3);

    // Trigger overdue on req1 at 06:30 UTC
    await runOverdueSweep({
      store: ctx.store,
      masterKey: ctx.config.masterKey,
      baseUrl: ctx.config.baseUrl,
      config: ctx.config,
      email: flakyEmail,
      nowIso: "2026-12-04T06:30:00.000Z",
    });
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 4);

    // Shred req2 -> its pending operator_notifications row must be deleted immediately
    const shredRes = await ctx.json("POST", `/api/requests/${req2.id}/shred`);
    assert.equal(shredRes.status, 200);
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 3);

    // Sweep before 08:00 UTC does not send yet
    const sentBeforeHour = await runOperatorDigestSweep({
      store: ctx.store,
      email: flakyEmail,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-04T07:55:00.000Z",
    });
    assert.equal(sentBeforeHour, 0);
    assert.equal(delivered.length, 0);

    // Simulate transient failure at 08:05 UTC -> rows stay queued for retry
    failEmail = true;
    const retryMap = new Map<string, number>();
    const sentOnFailure = await runOperatorDigestSweep({
      store: ctx.store,
      email: flakyEmail,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-04T08:05:00.000Z",
      retryAfterMs: retryMap,
    });
    assert.equal(sentOnFailure, 0);
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 3);

    // Recover email after backoff window (08:40 UTC) -> grouped digest sends once
    failEmail = false;
    const sentAfterRecovery = await runOperatorDigestSweep({
      store: ctx.store,
      email: flakyEmail,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      saveToOutbox: true,
      nowIso: "2026-12-04T08:40:00.000Z",
      retryAfterMs: retryMap,
    });
    assert.equal(sentAfterRecovery, 1);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].to, "digest@harbour.test");
    assert.ok(delivered[0].subject.includes("Daily triage digest: 3 updates"));
    assert.ok(delivered[0].text.includes("Q2 BAS Pack"));
    assert.ok(delivered[0].text.includes("Optional Invoices"));
    assert.ok(!delivered[0].text.includes("Shredded Pack"), "Shredded request must never appear in digest");
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 0);

    // Outbox captured the digest email
    const outbox = ctx.store.listOutboxEmails(ctx.workspaceId, 10);
    assert.ok(outbox.some((m) => m.kind === "digest" && m.recipient === "digest@harbour.test"));

    // Subsequent sweep on same day does not resend
    const sentSameDayAgain = await runOperatorDigestSweep({
      store: ctx.store,
      email: flakyEmail,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-04T09:00:00.000Z",
    });
    assert.equal(sentSameDayAgain, 0);
    assert.equal(delivered.length, 1);
  } finally {
    ctx.cleanup();
  }
});

test("Multi-tenant SSRF defense blocks chat webhooks resolving to private IPs at runtime", async () => {
  let fetchCalled = false;
  const ctx = await bootNotificationsApp({
    multiTenant: true,
    lookupImpl: async () => [{ address: "10.0.0.42", family: 4 }],
    fetchImpl: async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    },
  });

  try {
    // Public HTTPS hostname passes save-time syntax validation
    const saveRes = await ctx.json("PUT", "/api/settings/notifications", {
      emailMode: "off",
      chatWebhookUrl: "https://hooks.slack.com/services/T1/B2/PRIVATE_DNS_TEST",
    });
    assert.equal(saveRes.status, 200);

    // Runtime test must block because DNS resolves to RFC1918 10.0.0.42
    const testRes = await ctx.json("POST", "/api/settings/notifications/test", { channel: "chat" });
    assert.equal(testRes.status, 400);
    assert.equal(fetchCalled, false);
    const body = (await testRes.json()) as { error: string };
    assert.match(body.error, /public https endpoint/i);
  } finally {
    ctx.cleanup();
  }
});

test("Daily digest edge cases: empty slot defers later same-day events, >200 rows drain in one slot, deselection prunes queue, and purged requests never enqueue", async () => {
  const delivered: EmailMessage[] = [];
  const emailAdapter: EmailAdapter = {
    send: async (msg) => {
      delivered.push(msg);
    },
  };
  const ctx = await bootNotificationsApp({ emailAdapter });

  try {
    // Configure daily_digest at 08:00 UTC
    assert.equal(
      (
        await ctx.json("PUT", "/api/settings/notifications", {
          emailMode: "daily_digest",
          emailTo: "digest@harbour.test",
          digestHourUtc: 8,
          events: ["request.in_review", "item.marked_na", "request.overdue"],
        })
      ).status,
      200
    );

    const reqRes = await ctx.json("POST", "/api/requests", {
      title: "High-Volume Pack",
      clientName: "Acme Holdings",
      clientEmail: "ops@acme.test",
      sendInvite: false,
      items: [{ section: "Sign-Off", label: "Confirm", kind: "checkbox", required: true, validator: "none" }],
    });
    const req = (await reqRes.json()) as { id: string };

    // 1. Empty 08:00 UTC slot -> event added at 14:05 UTC must NOT fire early at 14:10 UTC
    const emptySlotSent = await runOperatorDigestSweep({
      store: ctx.store,
      email: emailAdapter,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-04T08:05:00.000Z",
    });
    assert.equal(emptySlotSent, 0);
    ctx.store.enqueueOperatorNotification({
      workspaceId: ctx.workspaceId,
      requestId: req.id,
      event: "item.marked_na",
      summaryJson: JSON.stringify({ requestTitle: "High-Volume Pack", clientName: "Acme Holdings", itemLabel: "Item A" }),
      nowIso: "2026-12-04T14:05:00.000Z",
    });
    const earlyCheck = await runOperatorDigestSweep({
      store: ctx.store,
      email: emailAdapter,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-04T14:10:00.000Z",
    });
    assert.equal(earlyCheck, 0, "Events queued after today's digest slot must wait for next day's slot");
    assert.equal(delivered.length, 0);
    assert.equal(ctx.store.getWorkspaceById(ctx.workspaceId)!.notify_last_digest_at, null);

    // 2. Deselecting item.marked_na prunes pending item.marked_na rows immediately
    assert.equal(
      (
        await ctx.json("PUT", "/api/settings/notifications", {
          emailMode: "daily_digest",
          emailTo: "digest@harbour.test",
          digestHourUtc: 8,
          events: ["request.in_review", "request.overdue"],
        })
      ).status,
      200
    );
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 0);

    // 3. Queue 205 request.in_review rows before tomorrow's 08:00 UTC slot -> ALL 205 drain in the same slot (2 emails: 200 + 5)
    for (let i = 0; i < 205; i += 1) {
      const row = ctx.store.enqueueOperatorNotification({
        workspaceId: ctx.workspaceId,
        requestId: req.id,
        event: "request.in_review",
        summaryJson: JSON.stringify({ requestTitle: `Pack #${i + 1}`, clientName: "Acme Holdings" }),
        nowIso: "2026-12-05T07:00:00.000Z",
      });
      assert.ok(row);
    }
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 205);

    const drainedCount = await runOperatorDigestSweep({
      store: ctx.store,
      email: emailAdapter,
      baseUrl: ctx.config.baseUrl,
      masterKey: ctx.config.masterKey,
      config: ctx.config,
      nowIso: "2026-12-05T08:05:00.000Z",
    });
    assert.equal(drainedCount, 2);
    assert.equal(delivered.length, 2);
    assert.ok(delivered[0].subject.includes("200 updates"));
    assert.ok(delivered[1].subject.includes("5 updates"));
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 0);
    assert.equal(
      ctx.store.getWorkspaceById(ctx.workspaceId)!.notify_last_digest_at,
      "2026-12-05T08:05:00.000Z"
    );

    // 4. Purged/shredded requests refuse new operator_notifications inserts at the SQL layer
    assert.equal((await ctx.json("POST", `/api/requests/${req.id}/shred`)).status, 200);
    const lateInsert = ctx.store.enqueueOperatorNotification({
      workspaceId: ctx.workspaceId,
      requestId: req.id,
      event: "request.overdue",
      summaryJson: JSON.stringify({ requestTitle: "High-Volume Pack", clientName: "Acme Holdings" }),
      nowIso: "2026-12-05T09:00:00.000Z",
    });
    assert.equal(lateInsert, null);
    assert.equal(ctx.store.countPendingOperatorNotifications(ctx.workspaceId), 0);
  } finally {
    ctx.cleanup();
  }
});
