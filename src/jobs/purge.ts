import type { StorageAdapter } from "../adapters/storage.js";
import type { Store } from "../db/queries.js";
import type { LookupAllFn } from "../security/ssrf.js";
import {
  attemptWebhookDelivery,
  buildWebhookEventPayload,
  MAX_WEBHOOK_ATTEMPTS,
} from "./webhook.js";

export function runExpirySweep(params: {
  store: Store;
  nowIso?: string;
}): { requestsExpired: number } {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const due = params.store.listExpiredDueRequests(nowIso);
  let requestsExpired = 0;

  for (const req of due) {
    try {
      const res = params.store.expireRequestIfDue(req.id, nowIso);
      if (res.expired) {
        requestsExpired += 1;
      }
    } catch (err) {
      console.error(`[GatherGate Cron] expiry failed for request ${req.id}:`, err);
    }
  }

  return { requestsExpired };
}

export async function runPurgeSweep(params: {
  store: Store;
  storage: StorageAdapter;
  nowIso?: string;
  masterKey?: Buffer;
  baseUrl?: string;
  multiTenant?: boolean;
  fetchImpl?: typeof fetch;
  lookupImpl?: LookupAllFn;
}): Promise<{ requestsPurged: number; filesDeleted: number }> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const due = params.store.listPurgeDueRequests(nowIso);
  let requestsPurged = 0;
  let filesDeleted = 0;

  for (const req of due) {
    try {
      const workspace = params.masterKey ? params.store.getWorkspaceById(req.workspace_id) : undefined;
      const targetUrl = workspace?.webhook_url?.trim() || "";

      // Atomically verify legal_hold=0, capture storage keys, crypto-shred DB key material/PII,
      // transition status to purged, and enqueue metadata-only request.purged before async blob deletes.
      const { finalized, storageKeys, delivery } = params.store.markRequestPurged(
        req.id,
        nowIso,
        (lockedReq, filesCount) =>
          params.masterKey && workspace && targetUrl
            ? {
                workspaceId: workspace.id,
                targetUrl,
                payloadJson: buildWebhookEventPayload({
                  store: params.store,
                  workspace,
                  request: lockedReq,
                  event: "request.purged",
                  filesDeleted: filesCount,
                  masterKey: params.masterKey,
                  baseUrl: params.baseUrl ?? "",
                  nowIso,
                }),
                maxAttempts: MAX_WEBHOOK_ATTEMPTS,
              }
            : null
      );
      if (!finalized) continue;
      requestsPurged += 1;

      for (const storageKey of storageKeys) {
        try {
          await params.storage.delete(storageKey);
          filesDeleted += 1;
        } catch (err) {
          console.error(
            `[GatherGate Cron] blob delete failed after cryptographic erasure for request ${req.id} (${storageKey}):`,
            err
          );
        }
      }

      if (delivery && params.masterKey && workspace) {
        await attemptWebhookDelivery({
          store: params.store,
          delivery,
          masterKey: params.masterKey,
          multiTenant: params.multiTenant,
          fetchImpl: params.fetchImpl,
          lookupImpl: params.lookupImpl,
          nowMs,
          workspaceOverride: workspace,
        });
      }
    } catch (err) {
      console.error(`[GatherGate Cron] purge failed for request ${req.id}:`, err);
    }
  }

  return { requestsPurged, filesDeleted };
}
