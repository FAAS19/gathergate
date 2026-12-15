import { createEmailAdapterFromOptions, resolveWorkspaceEmail, type EmailAdapter } from "../adapters/email.js";
import type { AppConfig } from "../config.js";
import type { Store } from "../db/queries.js";
import { emailBrand, reminderEmail } from "../emails/templates.js";
import { resolveLocale } from "../i18n/index.js";
import { decryptField } from "../security/crypto.js";
import { resolvePublicHostname, type LookupAllFn } from "../security/ssrf.js";

export async function runReminderSweep(params: {
  store: Store;
  email: EmailAdapter;
  baseUrl: string;
  masterKey: Buffer;
  config?: AppConfig;
  nowIso?: string;
  saveToOutbox?: boolean;
  lookupImpl?: LookupAllFn;
  inFlightReminders?: Set<string>;
}): Promise<number> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const due = params.store.listDueReminders(nowIso);
  let sentCount = 0;

  for (const candidate of due) {
    if (params.inFlightReminders?.has(candidate.id)) continue;
    params.inFlightReminders?.add(candidate.id);
    try {
      const req = params.store.getRequestById(candidate.workspace_id, candidate.id);
      if (
        !req ||
        req.status !== "open" ||
        req.reminders_paused === 1 ||
        req.reminders_sent >= req.max_reminders ||
        !req.next_reminder_at ||
        req.next_reminder_at > nowIso
      ) {
        continue;
      }

      const items = params.store.listRequestItems(req.id);
      const requiredItems = items.filter((i) => i.required === 1);
      const checkSet = new Set((requiredItems.length > 0 ? requiredItems : items).map((i) => i.id));
      const outstanding = items.filter(
        (i) => (checkSet.has(i.id) || i.status === "rejected") && (i.status === "pending" || i.status === "rejected")
      );
      if (outstanding.length === 0) {
        params.store.clearNextReminder(req.id);
        continue;
      }
      const workspace = params.store.getWorkspaceById(req.workspace_id);
      if (!workspace) continue;

      try {
        const magicToken = decryptField(params.masterKey, req.token_encrypted, req.id);
        const message = reminderEmail({
          brand: emailBrand(workspace, params.baseUrl),
          clientName: req.client_name,
          title: req.title,
          portalUrl: `${params.baseUrl}/c/${magicToken}`,
          locale: resolveLocale(req.locale, workspace.default_locale),
          outstanding: outstanding.map((i) => ({
            label: i.label,
            needsRevision: i.status === "rejected",
            note: i.review_note,
          })),
        });

        const resolved = params.config
          ? resolveWorkspaceEmail(workspace, params.config, params.masterKey)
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
            ? createEmailAdapterFromOptions({ ...resolved, pinnedAddresses })
            : params.email;
        await adapter.send({
          to: req.client_email,
          replyTo: resolved?.replyTo || undefined,
          ...message,
        });
        const shouldSaveOutbox = resolved ? resolved.backend === "console" : Boolean(params.saveToOutbox);
        if (shouldSaveOutbox) {
          params.store.saveOutboxEmail({
            workspaceId: req.workspace_id,
            requestId: req.id,
            recipient: req.client_email,
            subject: message.subject,
            textBody: message.text,
            htmlBody: message.html,
            kind: "reminder",
            isDemo: req.is_demo === 1,
          });
        }

        params.store.recordReminderSent(req.id, nowIso);
        sentCount += 1;
      } catch (err) {
        console.error(`[GatherGate Cron] reminder failed for request ${req.id}:`, err);
        params.store.logAudit(req.workspace_id, req.id, "system", "reminder.failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        const retryAt = new Date(Date.parse(nowIso) + 3600_000).toISOString();
        params.store.deferReminderAfterError(req.id, retryAt);
      }
    } finally {
      params.inFlightReminders?.delete(candidate.id);
    }
  }

  return sentCount;
}
