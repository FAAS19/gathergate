import { createEmailAdapterFromOptions, resolveWorkspaceEmail, type EmailAdapter } from "../adapters/email.js";
import type { AppConfig } from "../config.js";
import type { OperatorNotificationRow, RequestItemRow, RequestRow, Store, WorkspaceRow } from "../db/queries.js";
import {
  emailBrand,
  operatorDigestEmail,
  operatorTriageEmail,
  type OperatorDigestEntry,
  type OperatorTriageEmailEvent,
} from "../emails/templates.js";
import { decryptField } from "../security/crypto.js";
import {
  postPinnedHttps,
  resolvePublicHostname,
  resolveWebhookEndpointRuntime,
  type LookupAllFn,
} from "../security/ssrf.js";

export const TRIAGE_NOTIFICATION_EVENTS = [
  "request.in_review",
  "item.marked_na",
  "request.overdue",
] as const;

export type TriageEventType = (typeof TRIAGE_NOTIFICATION_EVENTS)[number];

export type NotificationEmailMode = "off" | "instant" | "daily_digest";

export type ChatWebhookProvider = "slack" | "teams" | "mattermost" | "generic";

type InternalChatFormat = "slack" | "teams_workflow" | "teams_connector" | "mattermost";

export interface WorkspaceNotificationsSummary {
  emailMode: NotificationEmailMode;
  emailTo: string;
  resolvedEmailTo: string;
  digestHourUtc: number;
  events: TriageEventType[];
  hasChatWebhook: boolean;
  chatWebhookMaskedUrl: string;
  chatWebhookProvider: ChatWebhookProvider | null;
  chatWebhookError?: string;
  lastDigestSentAt: string | null;
  pendingDigestCount: number;
}

const TRIAGE_EVENT_SET = new Set<string>(TRIAGE_NOTIFICATION_EVENTS);

export function normalizeNotificationEmailMode(raw: unknown): NotificationEmailMode {
  if (raw === "instant" || raw === "daily_digest" || raw === "off") return raw;
  return "off";
}

export function normalizeDigestHourUtc(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 23) return 8;
  return n;
}

export function normalizeTriageEvents(raw: unknown): TriageEventType[] {
  let list: unknown[] = [];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return [...TRIAGE_NOTIFICATION_EVENTS];
    }
  } else if (Array.isArray(raw)) {
    list = raw;
  } else {
    return [...TRIAGE_NOTIFICATION_EVENTS];
  }
  const seen = new Set<TriageEventType>();
  for (const item of list) {
    if (typeof item === "string" && TRIAGE_EVENT_SET.has(item)) {
      seen.add(item as TriageEventType);
    }
  }
  return TRIAGE_NOTIFICATION_EVENTS.filter((e) => seen.has(e));
}

function detectInternalChatFormat(rawUrl: string): InternalChatFormat {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "hooks.slack.com" ||
      host === "hooks.slack-gov.com" ||
      host.endsWith(".slack.com") ||
      host.endsWith(".slack-gov.com")
    ) {
      return "slack";
    }
    if (host.endsWith(".webhook.office.com") || host === "webhook.office.com") {
      return "teams_connector";
    }
    if (
      host.endsWith(".logic.azure.com") ||
      host.endsWith(".powerplatform.com") ||
      host.endsWith(".api.powerplatform.com")
    ) {
      return "teams_workflow";
    }
    return "mattermost";
  } catch {
    return "mattermost";
  }
}

export function detectChatWebhookProvider(rawUrl: string): ChatWebhookProvider {
  try {
    const parsed = new URL(rawUrl);
    const fmt = detectInternalChatFormat(rawUrl);
    if (fmt === "slack") return "slack";
    if (fmt === "teams_connector" || fmt === "teams_workflow") return "teams";
    if (parsed.pathname.toLowerCase().includes("/hooks/")) return "mattermost";
    return "generic";
  } catch {
    return "generic";
  }
}

/** Never leak incoming webhook path secrets or query tokens in API responses, audit logs, or errors. */
export function maskChatWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.split("/").filter(Boolean);
    const first = segments[0]?.toLowerCase() ?? "";
    const isSafeStaticPrefix =
      ((host === "hooks.slack.com" || host === "hooks.slack-gov.com") &&
        first === "services" &&
        segments.length > 1) ||
      (first === "hooks" && segments.length > 1);
    const prefix = isSafeStaticPrefix ? `/${segments[0]}/...` : "/...";
    return `${parsed.origin}${prefix}`;
  } catch {
    return "";
  }
}

export function resolveChatWebhookUrl(
  workspace: Pick<WorkspaceRow, "id" | "notify_chat_webhook_encrypted">,
  masterKey?: Buffer
): string | null {
  const raw = workspace.notify_chat_webhook_encrypted?.trim();
  if (!raw) return null;
  if (raw.startsWith("v1:")) {
    if (!masterKey) {
      throw new Error("Chat webhook URL could not be decrypted (MASTER_KEY missing).");
    }
    try {
      return decryptField(masterKey, raw, `${workspace.id}:notify_chat`);
    } catch {
      throw new Error("Chat webhook URL could not be decrypted (check MASTER_KEY).");
    }
  }
  return raw;
}

export function summarizeWorkspaceNotifications(params: {
  store: Store;
  workspace: WorkspaceRow;
  fallbackEmail: string;
  masterKey: Buffer;
}): WorkspaceNotificationsSummary {
  const { workspace } = params;
  const emailMode = normalizeNotificationEmailMode(workspace.notify_email_mode);
  const emailTo = workspace.notify_email_to?.trim() || "";
  const resolvedEmailTo =
    emailTo || params.store.getPrimaryWorkspaceUserEmail(workspace.id) || params.fallbackEmail;
  const digestHourUtc = normalizeDigestHourUtc(workspace.notify_digest_hour_utc);
  const events = normalizeTriageEvents(workspace.notify_events_json);

  let hasChatWebhook = false;
  let chatWebhookMaskedUrl = "";
  let chatWebhookProvider: ChatWebhookProvider | null = null;
  let chatWebhookError: string | undefined;

  if (workspace.notify_chat_webhook_encrypted?.trim()) {
    try {
      const decrypted = resolveChatWebhookUrl(workspace, params.masterKey);
      if (decrypted) {
        hasChatWebhook = true;
        chatWebhookMaskedUrl = maskChatWebhookUrl(decrypted);
        chatWebhookProvider = detectChatWebhookProvider(decrypted);
      }
    } catch (err) {
      hasChatWebhook = true;
      chatWebhookError =
        err instanceof Error ? err.message : "Saved chat webhook URL could not be decrypted.";
    }
  }

  return {
    emailMode,
    emailTo,
    resolvedEmailTo,
    digestHourUtc,
    events,
    hasChatWebhook,
    chatWebhookMaskedUrl,
    chatWebhookProvider,
    ...(chatWebhookError ? { chatWebhookError } : {}),
    lastDigestSentAt: workspace.notify_last_digest_at ?? null,
    pendingDigestCount: params.store.countPendingOperatorNotifications(workspace.id),
  };
}

export interface ChatTriageMessage {
  workspaceName: string;
  title: string;
  summary: string;
  facts: Array<{ label: string; value: string }>;
  reviewUrl: string;
  accentColor?: string | null;
}

function escapeSlackText(input: string): string {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeMarkdownText(input: string): string {
  return input.replace(/([\\`*_{}[\]()#+\-.!|])/g, "\\$1");
}

function normalizeThemeHex(color: string | null | undefined): string {
  if (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color)) {
    return color.slice(1).toUpperCase();
  }
  return "0F5243";
}

export function formatChatWebhookPayload(
  rawUrl: string,
  msg: ChatTriageMessage
): { provider: ChatWebhookProvider; body: string } {
  const format = detectInternalChatFormat(rawUrl);
  const provider = detectChatWebhookProvider(rawUrl);

  if (format === "slack") {
    const fallbackText = `${msg.title}: ${msg.summary} (${msg.reviewUrl})`;
    const factFields = msg.facts.map((f) => ({
      type: "mrkdwn",
      text: `*${escapeSlackText(f.label)}*\n${escapeSlackText(f.value)}`,
    }));
    const payload = {
      text: fallbackText,
      blocks: [
        {
          type: "header",
          text: {
            type: "plain_text",
            text: msg.title.slice(0, 150),
            emoji: false,
          },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: escapeSlackText(msg.summary),
          },
        },
        ...(factFields.length > 0
          ? [
              {
                type: "section",
                fields: factFields.slice(0, 10),
              },
            ]
          : []),
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `${escapeSlackText(msg.workspaceName)} | <${msg.reviewUrl}|Open in GatherGate>`,
            },
          ],
        },
      ],
    };
    return { provider, body: JSON.stringify(payload) };
  }

  if (format === "teams_workflow") {
    const payload = {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              {
                type: "TextBlock",
                size: "Medium",
                weight: "Bolder",
                text: msg.title,
                wrap: true,
              },
              {
                type: "TextBlock",
                text: msg.summary,
                wrap: true,
              },
              ...(msg.facts.length > 0
                ? [
                    {
                      type: "FactSet",
                      facts: msg.facts.map((f) => ({ title: f.label, value: f.value })),
                    },
                  ]
                : []),
            ],
            actions: [
              {
                type: "Action.OpenUrl",
                title: "Open in GatherGate",
                url: msg.reviewUrl,
              },
            ],
          },
        },
      ],
    };
    return { provider, body: JSON.stringify(payload) };
  }

  if (format === "teams_connector") {
    const payload = {
      "@type": "MessageCard",
      "@context": "https://schema.org/extensions",
      themeColor: normalizeThemeHex(msg.accentColor),
      summary: `${msg.title} - ${msg.workspaceName}`,
      title: msg.title,
      text: msg.summary,
      sections:
        msg.facts.length > 0
          ? [
              {
                facts: msg.facts.map((f) => ({ name: f.label, value: f.value })),
              },
            ]
          : [],
      potentialAction: [
        {
          "@type": "OpenUri",
          name: "Open in GatherGate",
          targets: [{ os: "default", uri: msg.reviewUrl }],
        },
      ],
    };
    return { provider, body: JSON.stringify(payload) };
  }

  // Mattermost / Slack-compatible / generic webhook: clean Markdown text payload.
  const lines = [
    `**${escapeMarkdownText(msg.title)}** (${escapeMarkdownText(msg.workspaceName)})`,
    escapeMarkdownText(msg.summary),
    ...msg.facts.map((f) => `- **${escapeMarkdownText(f.label)}:** ${escapeMarkdownText(f.value)}`),
    `[Open in GatherGate](${msg.reviewUrl})`,
  ];
  return {
    provider,
    body: JSON.stringify({
      username: "GatherGate",
      text: lines.join("\n"),
    }),
  };
}

async function postChatWebhook(params: {
  url: string;
  body: string;
  multiTenant: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
}): Promise<{ ok: boolean; blocked?: boolean; status?: number; error?: string }> {
  const resolved = await resolveWebhookEndpointRuntime(params.url, params.multiTenant, {
    skipDns: Boolean(params.fetchImpl) && !params.lookupImpl,
    lookupImpl: params.lookupImpl,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      blocked: resolved.kind === "policy",
      error: resolved.error,
    };
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "GatherGate/1.4 (TensorForge; contact@tensorforge.dev)",
  };

  try {
    if (
      !params.fetchImpl &&
      params.multiTenant &&
      resolved.resolvedAddresses &&
      resolved.resolvedAddresses.length > 0
    ) {
      const res = await postPinnedHttps({
        url: params.url,
        headers,
        body: params.body,
        resolvedAddresses: resolved.resolvedAddresses,
        timeoutMs: 10_000,
      });
      return res.ok
        ? { ok: true, status: res.status }
        : { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }

    const doFetch = params.fetchImpl ?? fetch;
    const res = await doFetch(params.url, {
      method: "POST",
      headers,
      body: params.body,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => {});
    return res.ok
      ? { ok: true, status: res.status }
      : { ok: false, status: res.status, error: `HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    };
  }
}

async function sendWorkspaceOperatorEmail(params: {
  store: Store;
  workspace: WorkspaceRow;
  config?: AppConfig;
  email?: EmailAdapter;
  masterKey: Buffer;
  to: string;
  requestId: string | null;
  message: { subject: string; text: string; html: string };
  kind: "triage" | "digest";
  isDemo?: boolean;
  saveToOutbox?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
}): Promise<void> {
  const resolved = params.config
    ? resolveWorkspaceEmail(params.workspace, params.config, params.masterKey)
    : null;
  let pinnedAddresses: Array<{ address: string; family: 4 | 6 }> | undefined;
  if (
    params.config?.multiTenant &&
    resolved &&
    resolved.source === "workspace" &&
    resolved.backend === "smtp" &&
    resolved.smtp?.host
  ) {
    const dnsRes = await resolvePublicHostname(resolved.smtp.host, params.lookupImpl);
    if (!dnsRes.ok) {
      throw new Error("SMTP host must resolve to a public address in multi-tenant mode.");
    }
    pinnedAddresses = dnsRes.addresses;
  }

  const adapter =
    resolved && resolved.source === "workspace"
      ? createEmailAdapterFromOptions({
          ...resolved,
          pinnedAddresses,
          fetchImpl: params.fetchImpl,
        })
      : params.email;

  if (!adapter) {
    throw new Error("No email adapter available for operator notification.");
  }

  await adapter.send({
    to: params.to,
    replyTo: resolved?.replyTo || undefined,
    subject: params.message.subject,
    text: params.message.text,
    html: params.message.html,
  });

  const shouldSaveOutbox = resolved
    ? resolved.backend === "console"
    : Boolean(params.saveToOutbox);
  if (shouldSaveOutbox) {
    params.store.saveOutboxEmail({
      workspaceId: params.workspace.id,
      requestId: params.requestId,
      recipient: params.to,
      subject: params.message.subject,
      textBody: params.message.text,
      htmlBody: params.message.html,
      kind: params.kind,
      isDemo: params.isDemo,
    });
  }
}

function buildChatTriageMessage(params: {
  workspace: WorkspaceRow;
  request: RequestRow;
  event: TriageEventType;
  baseUrl: string;
  item?: RequestItemRow;
  outstandingItems?: number;
  submittedItems?: number;
}): ChatTriageMessage {
  const reviewUrl = `${params.baseUrl}/requests/${params.request.id}`;
  if (params.event === "request.in_review") {
    return {
      workspaceName: params.workspace.name,
      title: "Checklist ready for review",
      summary: `${params.request.client_name} submitted all required items for "${params.request.title}".`,
      facts: [
        { label: "Checklist", value: params.request.title },
        { label: "Client", value: params.request.client_name },
        ...(typeof params.submittedItems === "number"
          ? [{ label: "Submitted items", value: String(params.submittedItems) }]
          : []),
      ],
      reviewUrl,
      accentColor: params.workspace.brand_color,
    };
  }
  if (params.event === "item.marked_na") {
    const label = params.item?.label || "Checklist item";
    return {
      workspaceName: params.workspace.name,
      title: "Item marked Not applicable",
      summary: `${params.request.client_name} marked "${label}" as Not applicable on "${params.request.title}". Open GatherGate to review their explanation.`,
      facts: [
        { label: "Checklist", value: params.request.title },
        { label: "Client", value: params.request.client_name },
        { label: "Item", value: label },
      ],
      reviewUrl,
      accentColor: params.workspace.brand_color,
    };
  }
  return {
    workspaceName: params.workspace.name,
    title: "Checklist overdue",
    summary: `"${params.request.title}" for ${params.request.client_name} has passed its due date.`,
    facts: [
      { label: "Checklist", value: params.request.title },
      { label: "Client", value: params.request.client_name },
      ...(params.request.due_at ? [{ label: "Due date (UTC)", value: params.request.due_at.slice(0, 10) }] : []),
      ...(typeof params.outstandingItems === "number"
        ? [{ label: "Outstanding items", value: String(params.outstandingItems) }]
        : []),
    ],
    reviewUrl,
    accentColor: params.workspace.brand_color,
  };
}

function safeAudit(
  store: Store,
  workspaceId: string,
  requestId: string | null,
  action: string,
  meta: Record<string, unknown>
): void {
  try {
    store.logAudit(workspaceId, requestId, "system", action, meta);
  } catch (err) {
    console.error(`[GatherGate Notify] failed to log audit ${action}:`, err);
  }
}

function isRequestActiveForNotification(store: Store, workspaceId: string, requestId: string): boolean {
  const current = store.getRequestById(workspaceId, requestId);
  return Boolean(current && current.status !== "purged");
}

/**
 * Synchronously queues a daily-digest entry in SQLite when daily_digest mode is active.
 * Safe to call inside HTTP handlers before detaching async network delivery.
 */
export function enqueueOperatorDigestNotification(params: {
  store: Store;
  workspace: WorkspaceRow;
  request: RequestRow;
  event: TriageEventType;
  item?: RequestItemRow;
  nowIso?: string;
}): boolean {
  const events = normalizeTriageEvents(params.workspace.notify_events_json);
  if (!events.includes(params.event)) return false;
  if (normalizeNotificationEmailMode(params.workspace.notify_email_mode) !== "daily_digest") {
    return false;
  }
  if (params.request.is_demo !== 0) return false;

  const items = params.store.listRequestItems(params.request.id);
  const submittedItems = items.filter((i) => i.status === "submitted").length;
  const outstandingItems = items.filter((i) => i.status === "pending" || i.status === "rejected").length;
  const summary = {
    requestTitle: params.request.title,
    clientName: params.request.client_name,
    itemLabel: params.item?.label ?? null,
    dueAt: params.request.due_at ?? null,
    outstandingItems,
    submittedItems,
  };
  const inserted = params.store.enqueueOperatorNotification({
    workspaceId: params.workspace.id,
    requestId: params.request.id,
    event: params.event,
    summaryJson: JSON.stringify(summary),
    nowIso: params.nowIso ?? new Date().toISOString(),
  });
  return Boolean(inserted);
}

export async function dispatchOperatorTriageEvent(params: {
  store: Store;
  workspace: WorkspaceRow;
  request: RequestRow;
  event: TriageEventType;
  masterKey: Buffer;
  baseUrl: string;
  config?: AppConfig;
  email?: EmailAdapter;
  item?: RequestItemRow;
  multiTenant?: boolean;
  saveToOutbox?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
  nowIso?: string;
  skipDigestEnqueue?: boolean;
}): Promise<{ emailSent: boolean; digestQueued: boolean; chatSent: boolean }> {
  const events = normalizeTriageEvents(params.workspace.notify_events_json);
  if (!events.includes(params.event)) {
    return { emailSent: false, digestQueued: false, chatSent: false };
  }
  if (!isRequestActiveForNotification(params.store, params.workspace.id, params.request.id)) {
    return { emailSent: false, digestQueued: false, chatSent: false };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const emailMode = normalizeNotificationEmailMode(params.workspace.notify_email_mode);
  const items = params.store.listRequestItems(params.request.id);
  const submittedItems = items.filter((i) => i.status === "submitted").length;
  const outstandingItems = items.filter((i) => i.status === "pending" || i.status === "rejected").length;
  const reviewUrl = `${params.baseUrl}/requests/${params.request.id}`;

  let emailSent = false;
  let digestQueued = false;
  let chatSent = false;

  // 1. Email delivery (instant or daily digest queue)
  if (emailMode === "instant") {
    const recipient =
      params.workspace.notify_email_to?.trim() ||
      params.store.getPrimaryWorkspaceUserEmail(params.workspace.id);
    if (recipient && isRequestActiveForNotification(params.store, params.workspace.id, params.request.id)) {
      try {
        const message = operatorTriageEmail({
          brand: emailBrand(params.workspace, params.baseUrl),
          event: params.event,
          requestTitle: params.request.title,
          clientName: params.request.client_name,
          reviewUrl,
          itemLabel: params.item?.label ?? null,
          dueAt: params.request.due_at,
          outstandingItems,
          submittedItems,
        });
        await sendWorkspaceOperatorEmail({
          store: params.store,
          workspace: params.workspace,
          config: params.config,
          email: params.email,
          masterKey: params.masterKey,
          to: recipient,
          requestId: params.request.id,
          message,
          kind: "triage",
          isDemo: params.request.is_demo === 1,
          saveToOutbox: params.saveToOutbox,
          fetchImpl: params.fetchImpl,
          lookupImpl: params.lookupImpl,
        });
        emailSent = true;
        safeAudit(params.store, params.workspace.id, params.request.id, "notification.email_sent", {
          event: params.event,
          mode: "instant",
        });
      } catch (err) {
        safeAudit(params.store, params.workspace.id, params.request.id, "notification.email_failed", {
          event: params.event,
          mode: "instant",
          error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
        });
      }
    }
  } else if (emailMode === "daily_digest" && !params.skipDigestEnqueue && params.request.is_demo === 0) {
    try {
      digestQueued = enqueueOperatorDigestNotification({
        store: params.store,
        workspace: params.workspace,
        request: params.request,
        event: params.event,
        item: params.item,
        nowIso,
      });
    } catch (err) {
      console.error(`[GatherGate Notify] failed to enqueue daily digest event:`, err);
    }
  }

  // 2. Chat incoming webhook (Slack, Microsoft Teams, Mattermost)
  // Re-check request status after any awaited email I/O so shredded requests never send chat alerts.
  if (
    params.workspace.notify_chat_webhook_encrypted?.trim() &&
    isRequestActiveForNotification(params.store, params.workspace.id, params.request.id)
  ) {
    try {
      const chatUrl = resolveChatWebhookUrl(params.workspace, params.masterKey);
      if (chatUrl) {
        const chatMessage = buildChatTriageMessage({
          workspace: params.workspace,
          request: params.request,
          event: params.event,
          baseUrl: params.baseUrl,
          item: params.item,
          outstandingItems,
          submittedItems,
        });
        const formatted = formatChatWebhookPayload(chatUrl, chatMessage);
        const res = await postChatWebhook({
          url: chatUrl,
          body: formatted.body,
          multiTenant: Boolean(params.multiTenant ?? params.config?.multiTenant),
          fetchImpl: params.fetchImpl,
          lookupImpl: params.lookupImpl,
        });
        if (res.ok) {
          chatSent = true;
          safeAudit(params.store, params.workspace.id, params.request.id, "notification.chat_sent", {
            event: params.event,
            provider: formatted.provider,
            status: res.status ?? 200,
          });
        } else {
          safeAudit(
            params.store,
            params.workspace.id,
            params.request.id,
            res.blocked ? "notification.chat_blocked" : "notification.chat_failed",
            {
              event: params.event,
              provider: formatted.provider,
              status: res.status ?? null,
              error: res.error ?? "Delivery failed",
            }
          );
        }
      }
    } catch (err) {
      safeAudit(params.store, params.workspace.id, params.request.id, "notification.chat_failed", {
        event: params.event,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      });
    }
  }

  return { emailSent, digestQueued, chatSent };
}

export async function sendTestOperatorChatNotification(params: {
  workspace: WorkspaceRow;
  masterKey: Buffer;
  baseUrl: string;
  multiTenant?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
}): Promise<{ ok: boolean; status?: number; provider?: ChatWebhookProvider; error?: string }> {
  let chatUrl: string | null;
  try {
    chatUrl = resolveChatWebhookUrl(params.workspace, params.masterKey);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not decrypt chat webhook URL." };
  }
  if (!chatUrl) {
    return { ok: false, error: "Save a Slack, Microsoft Teams, or Mattermost webhook URL first." };
  }

  const formatted = formatChatWebhookPayload(chatUrl, {
    workspaceName: params.workspace.name,
    title: "GatherGate triage alerts connected",
    summary: `Test notification from ${params.workspace.name}. Alerts will post here when clients submit checklists, mark items Not applicable, or miss due dates.`,
    facts: [
      { label: "Workspace", value: params.workspace.name },
      { label: "Privacy", value: "Metadata only (no sensitive IDs or files)" },
    ],
    reviewUrl: `${params.baseUrl}/`,
    accentColor: params.workspace.brand_color,
  });

  const res = await postChatWebhook({
    url: chatUrl,
    body: formatted.body,
    multiTenant: Boolean(params.multiTenant),
    fetchImpl: params.fetchImpl,
    lookupImpl: params.lookupImpl,
  });
  return {
    ok: res.ok,
    status: res.status,
    provider: formatted.provider,
    error: res.error,
  };
}

function computeUtcDigestSlotIso(nowIso: string, digestHourUtc: number): string {
  const date = new Date(nowIso);
  const slot = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), digestHourUtc, 0, 0, 0)
  );
  return slot.toISOString();
}

function parsePendingEntry(row: OperatorNotificationRow, baseUrl: string): OperatorDigestEntry | null {
  if (!TRIAGE_EVENT_SET.has(row.event)) return null;
  let parsed: {
    requestTitle?: string;
    clientName?: string;
    itemLabel?: string | null;
    dueAt?: string | null;
    outstandingItems?: number | null;
    submittedItems?: number | null;
  } = {};
  try {
    parsed = JSON.parse(row.summary_json || "{}");
  } catch {
    parsed = {};
  }
  return {
    event: row.event as OperatorTriageEmailEvent,
    requestId: row.request_id,
    requestTitle: parsed.requestTitle || "Checklist request",
    clientName: parsed.clientName || "Client",
    itemLabel: parsed.itemLabel ?? null,
    dueAt: parsed.dueAt ?? null,
    outstandingItems: typeof parsed.outstandingItems === "number" ? parsed.outstandingItems : null,
    submittedItems: typeof parsed.submittedItems === "number" ? parsed.submittedItems : null,
    createdAt: row.created_at,
    reviewUrl: row.request_id ? `${baseUrl}/requests/${row.request_id}` : `${baseUrl}/`,
  };
}

const DIGEST_BATCH_SIZE = 200;

export async function runOperatorDigestSweep(params: {
  store: Store;
  email: EmailAdapter;
  baseUrl: string;
  masterKey: Buffer;
  config?: AppConfig;
  nowIso?: string;
  saveToOutbox?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
  inFlightDigests?: Set<string>;
  retryAfterMs?: Map<string, number>;
}): Promise<number> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const workspaces = params.store.listWorkspacesWithDailyDigest();
  let digestsSent = 0;

  for (const ws of workspaces) {
    if (params.inFlightDigests?.has(ws.id)) continue;
    const retryAfter = params.retryAfterMs?.get(ws.id);
    if (retryAfter && nowMs < retryAfter) continue;

    const hourUtc = normalizeDigestHourUtc(ws.notify_digest_hour_utc);
    const todaySlotIso = computeUtcDigestSlotIso(nowIso, hourUtc);
    if (nowIso < todaySlotIso) continue;
    if (ws.notify_last_digest_at && ws.notify_last_digest_at >= todaySlotIso) continue;

    const recipient =
      ws.notify_email_to?.trim() || params.store.getPrimaryWorkspaceUserEmail(ws.id);
    if (!recipient) continue;

    const enabledEvents = new Set<string>(normalizeTriageEvents(ws.notify_events_json));
    // Cutoff strictly at todaySlotIso so events arriving after an empty scheduled slot wait for tomorrow's slot.
    const initialCheck = params.store.listPendingOperatorNotifications(ws.id, todaySlotIso, 1);
    if (initialCheck.length === 0) continue;

    params.inFlightDigests?.add(ws.id);
    try {
      const dateLabel = new Date(todaySlotIso).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });

      let sentForWorkspace = false;
      while (true) {
        const fetched = params.store.listPendingOperatorNotifications(
          ws.id,
          todaySlotIso,
          DIGEST_BATCH_SIZE + 1
        );
        if (fetched.length === 0) break;

        const hasMore = fetched.length > DIGEST_BATCH_SIZE;
        const batch = hasMore ? fetched.slice(0, DIGEST_BATCH_SIZE) : fetched;
        const entries = batch
          .filter((row) => enabledEvents.has(row.event))
          .map((row) => parsePendingEntry(row, params.baseUrl))
          .filter((e): e is OperatorDigestEntry => e !== null);

        if (entries.length === 0) {
          // Dismiss rows whose event types are disabled without recording a sent digest timestamp.
          params.store.markOperatorNotificationsDigested(
            ws.id,
            batch.map((r) => r.id),
            nowIso,
            false
          );
          if (!hasMore) break;
          continue;
        }

        const message = operatorDigestEmail({
          brand: emailBrand(ws, params.baseUrl),
          entries,
          dashboardUrl: `${params.baseUrl}/`,
          dateLabel,
        });

        await sendWorkspaceOperatorEmail({
          store: params.store,
          workspace: ws,
          config: params.config,
          email: params.email,
          masterKey: params.masterKey,
          to: recipient,
          requestId: null,
          message,
          kind: "digest",
          isDemo: false,
          saveToOutbox: params.saveToOutbox,
          fetchImpl: params.fetchImpl,
          lookupImpl: params.lookupImpl,
        });

        // Only advance notify_last_digest_at once the final batch for this slot has drained.
        params.store.markOperatorNotificationsDigested(
          ws.id,
          batch.map((r) => r.id),
          nowIso,
          !hasMore
        );
        params.retryAfterMs?.delete(ws.id);
        safeAudit(params.store, ws.id, null, "notification.digest_sent", {
          count: entries.length,
        });
        digestsSent += 1;
        sentForWorkspace = true;
        if (!hasMore) break;
      }

      if (sentForWorkspace) {
        params.retryAfterMs?.delete(ws.id);
      }
    } catch (err) {
      console.error(`[GatherGate Cron] operator digest failed for workspace ${ws.id}:`, err);
      params.retryAfterMs?.set(ws.id, nowMs + 30 * 60_000);
      safeAudit(params.store, ws.id, null, "notification.digest_failed", {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      });
    } finally {
      params.inFlightDigests?.delete(ws.id);
    }
  }

  return digestsSent;
}
