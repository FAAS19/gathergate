import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Bell,
  ChatCircleText,
  CheckCircle,
  CircleNotch,
  EnvelopeSimple,
  PaperPlaneTilt,
  ShieldCheck,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiJson,
  ApiError,
  formatRelativeTime,
  IS_DEMO,
  type ChatWebhookProvider,
  type NotificationEmailMode,
  type NotificationSettingsDto,
  type TriageEventType,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const EMAIL_MODES: ReadonlyArray<{
  id: NotificationEmailMode;
  title: string;
  description: string;
}> = [
  {
    id: "off",
    title: "Off",
    description: "No operator triage emails. Chat alerts still run if configured.",
  },
  {
    id: "instant",
    title: "Instant alert",
    description: "Send an email immediately whenever a selected event occurs.",
  },
  {
    id: "daily_digest",
    title: "Daily digest",
    description: "Group triage updates into one scheduled daily summary email.",
  },
];

const TRIAGE_EVENTS: ReadonlyArray<{
  id: TriageEventType;
  label: string;
  description: string;
}> = [
  {
    id: "request.in_review",
    label: "Checklist ready for review",
    description: "Client submits all required items and the pack moves to in_review.",
  },
  {
    id: "item.marked_na",
    label: "Item marked Not applicable",
    description: "Client flags an item as N/A with an explanation for operator review.",
  },
  {
    id: "request.overdue",
    label: "Checklist passed due date",
    description: "Active pack passes its due_at deadline during the scheduled sweep.",
  },
];

const UTC_HOURS = Array.from({ length: 24 }, (_, h) => h);

function providerLabel(provider: ChatWebhookProvider | null): string {
  if (provider === "slack") return "Slack";
  if (provider === "teams") return "Microsoft Teams";
  if (provider === "mattermost") return "Mattermost";
  return "Incoming webhook";
}

function formatUtcHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00 UTC`;
}

function formatLocalPreview(hourUtc: number): string {
  const sample = new Date(Date.UTC(2026, 0, 15, hourUtc, 0, 0));
  return sample.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function sameEvents(a: TriageEventType[], b: TriageEventType[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((ev) => setA.has(ev));
}

export function NotificationsSettings({
  notifications,
  defaultRecipient,
  onSaved,
}: {
  notifications: NotificationSettingsDto;
  defaultRecipient: string;
  onSaved: () => Promise<void>;
}) {
  const [emailMode, setEmailMode] = useState<NotificationEmailMode>(notifications.emailMode);
  const [emailTo, setEmailTo] = useState(notifications.emailTo);
  const [digestHourUtc, setDigestHourUtc] = useState(notifications.digestHourUtc);
  const [events, setEvents] = useState<TriageEventType[]>(notifications.events);
  const [chatWebhookUrl, setChatWebhookUrl] = useState("");
  const [clearChatWebhook, setClearChatWebhook] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<"email" | "chat" | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setEmailMode(notifications.emailMode);
    setEmailTo(notifications.emailTo);
    setDigestHourUtc(notifications.digestHourUtc);
    setEvents(notifications.events);
    setChatWebhookUrl("");
    setClearChatWebhook(false);
  }, [notifications]);

  const isDirty = useMemo(
    () =>
      emailMode !== notifications.emailMode ||
      emailTo.trim() !== notifications.emailTo.trim() ||
      digestHourUtc !== notifications.digestHourUtc ||
      !sameEvents(events, notifications.events) ||
      chatWebhookUrl.trim().length > 0 ||
      clearChatWebhook,
    [emailMode, emailTo, digestHourUtc, events, chatWebhookUrl, clearChatWebhook, notifications]
  );

  function toggleEvent(eventId: TriageEventType, checked: boolean) {
    setTestResult(null);
    setEvents((prev) => {
      const next = new Set(prev);
      if (checked) next.add(eventId);
      else next.delete(eventId);
      return TRIAGE_EVENTS.map((e) => e.id).filter((id) => next.has(id));
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      await apiJson("/api/settings/notifications", {
        method: "PUT",
        body: JSON.stringify({
          emailMode,
          emailTo: emailTo.trim(),
          digestHourUtc,
          events,
          ...(clearChatWebhook
            ? { clearChatWebhook: true }
            : chatWebhookUrl.trim()
              ? { chatWebhookUrl: chatWebhookUrl.trim() }
              : {}),
        }),
      });
      setChatWebhookUrl("");
      setClearChatWebhook(false);
      toast.success("Notification settings saved.");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save notification settings.");
    } finally {
      setSaving(false);
    }
  }

  async function sendTest(channel: "email" | "chat") {
    setTestingChannel(channel);
    setTestResult(null);
    try {
      const res = await apiJson<{
        ok: boolean;
        channel: "email" | "chat";
        backend?: string;
        to?: string;
        status?: number;
        provider?: ChatWebhookProvider;
      }>("/api/settings/notifications/test", {
        method: "POST",
        body: JSON.stringify({ channel }),
      });
      const msg =
        channel === "email"
          ? IS_DEMO
            ? `Test triage email captured in Local Outbox for ${res.to} (browser demo, no real email sent).`
            : res.backend === "console"
              ? `Test triage email captured in Local Outbox for ${res.to}.`
              : `Test triage email sent to ${res.to} via ${(res.backend || "email").toUpperCase()}.`
          : IS_DEMO
            ? `Demo mode: ${providerLabel(res.provider ?? null)} test alert simulated locally (no outbound request sent).`
            : `Test ${providerLabel(res.provider ?? null)} alert delivered (HTTP ${res.status ?? 200}).`;
      setTestResult({ ok: true, text: msg });
      toast.success(msg);
      await onSaved();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Notification test failed.";
      setTestResult({ ok: false, text: msg });
      toast.error(msg);
    } finally {
      setTestingChannel(null);
    }
  }

  const effectiveChatConnected = notifications.hasChatWebhook && !clearChatWebhook;

  return (
    <div className="max-w-2xl space-y-6">
      <Card className="paper-shadow">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Bell className="size-4 text-primary" />
              Operator Triage Notifications
            </CardTitle>
            {notifications.emailMode === "daily_digest" && (
              <Badge variant="outline" className="text-[11px] tabular-nums">
                {notifications.pendingDigestCount} queued for next digest
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs">
            Get notified when clients complete required items, mark an item Not applicable, or miss a due date. Alerts include metadata and review links only; sensitive national IDs, notes, and files are never sent.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={save} className="space-y-6">
            <fieldset className="space-y-2.5">
              <legend className="text-sm font-medium text-foreground">Triage events</legend>
              <div className="divide-y divide-border rounded-lg border border-border">
                {TRIAGE_EVENTS.map((ev) => {
                  const checked = events.includes(ev.id);
                  const checkboxId = `notify-ev-${ev.id}`;
                  return (
                    <label
                      key={ev.id}
                      htmlFor={checkboxId}
                      className="flex cursor-pointer items-start gap-3 p-3 transition-colors hover:bg-muted/40"
                    >
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        onCheckedChange={(val) => toggleEvent(ev.id, val === true)}
                        className="mt-0.5"
                      />
                      <span className="space-y-0.5">
                        <span className="block text-sm font-medium text-foreground">{ev.label}</span>
                        <span className="block text-xs text-muted-foreground">{ev.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="space-y-3">
              <Label className="text-sm font-medium">Email alerts</Label>
              <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Email alert frequency">
                {EMAIL_MODES.map((m) => {
                  const selected = emailMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setEmailMode(m.id);
                        setTestResult(null);
                      }}
                      className={cn(
                        "flex cursor-pointer flex-col rounded-lg border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-border bg-card hover:bg-muted/50"
                      )}
                    >
                      <span className="text-sm font-medium text-foreground">{m.title}</span>
                      <span className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {m.description}
                      </span>
                    </button>
                  );
                })}
              </div>

              {emailMode !== "off" && (
                <div className="grid gap-4 rounded-lg border border-border bg-muted/25 p-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="notify-email-to">Recipient email (optional)</Label>
                    <Input
                      id="notify-email-to"
                      type="email"
                      placeholder={defaultRecipient}
                      value={emailTo}
                      onChange={(e) => setEmailTo(e.target.value)}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Leave blank to notify <span className="font-mono">{defaultRecipient}</span>.
                    </p>
                  </div>

                  {emailMode === "daily_digest" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="notify-digest-hour">Daily digest hour (UTC)</Label>
                      <Select
                        value={String(digestHourUtc)}
                        onValueChange={(v) => setDigestHourUtc(Number(v))}
                      >
                        <SelectTrigger id="notify-digest-hour" aria-label="Daily digest hour (UTC)">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {UTC_HOURS.map((h) => (
                            <SelectItem key={h} value={String(h)}>
                              {formatUtcHour(h)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-[11px] text-muted-foreground">
                        Approx. {formatLocalPreview(digestHourUtc)} your local time.
                        {notifications.lastDigestSentAt
                          ? ` Last sent ${formatRelativeTime(notifications.lastDigestSentAt)}.`
                          : ""}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-3 rounded-lg border border-border bg-muted/25 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="notify-chat-webhook" className="flex items-center gap-1.5 text-sm font-medium">
                  <ChatCircleText className="size-4 text-primary" />
                  Slack, Microsoft Teams or Mattermost Webhook
                </Label>
                {effectiveChatConnected && (
                  <Badge variant="outline" className="text-[11px]">
                    {providerLabel(notifications.chatWebhookProvider)} connected
                  </Badge>
                )}
              </div>
              <Input
                id="notify-chat-webhook"
                type="url"
                placeholder={
                  effectiveChatConnected
                    ? "Saved (leave blank to keep existing URL)"
                    : "https://hooks.slack.com/services/..."
                }
                value={chatWebhookUrl}
                onChange={(e) => {
                  setChatWebhookUrl(e.target.value);
                  if (e.target.value.trim()) setClearChatWebhook(false);
                }}
              />
              <p className="text-xs text-muted-foreground">
                Single-field incoming webhook URL for Slack, Microsoft Teams (Workflows or Connectors), or Mattermost. Payload format is detected automatically and validated against SSRF rules.
              </p>

              {notifications.chatWebhookError && (
                <p className="text-xs text-destructive">{notifications.chatWebhookError}</p>
              )}

              {effectiveChatConnected && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs">
                  <span className="truncate font-mono text-muted-foreground">
                    {notifications.chatWebhookMaskedUrl || "Saved in encrypted vault"}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-destructive hover:text-destructive"
                    onClick={() => {
                      setClearChatWebhook(true);
                      setChatWebhookUrl("");
                    }}
                  >
                    <Trash className="mr-1 size-3.5" />
                    Remove
                  </Button>
                </div>
              )}

              {clearChatWebhook && (
                <p className="text-xs text-muted-foreground">
                  Chat webhook will be removed when you save.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="size-4 text-primary" />
                <span>Webhook URL encrypted via MASTER_KEY</span>
              </div>
              <Button type="submit" disabled={saving}>
                {saving && <CircleNotch className="size-4 animate-spin" />}
                Save notification settings
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="paper-shadow">
        <CardHeader>
          <CardTitle className="text-base">Test operator alerts</CardTitle>
          <CardDescription className="text-xs">
            Verify delivery using your currently saved notification configuration.
            {isDirty ? " Save your changes above first before testing new settings." : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={testingChannel !== null || isDirty || notifications.emailMode === "off"}
              onClick={() => sendTest("email")}
            >
              {testingChannel === "email" ? (
                <CircleNotch className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <EnvelopeSimple className="mr-1.5 size-3.5" />
              )}
              {testingChannel === "email" ? "Sending..." : "Send test email"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={testingChannel !== null || isDirty || !notifications.hasChatWebhook}
              onClick={() => sendTest("chat")}
            >
              {testingChannel === "chat" ? (
                <CircleNotch className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <PaperPlaneTilt className="mr-1.5 size-3.5" />
              )}
              {testingChannel === "chat" ? "Sending..." : "Send test chat alert"}
            </Button>
          </div>
          {testResult && (
            <div
              role="status"
              className={cn(
                "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
                testResult.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-200"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
              )}
            >
              {testResult.ok ? (
                <CheckCircle className="mt-0.5 size-4 shrink-0" />
              ) : (
                <WarningCircle className="mt-0.5 size-4 shrink-0" />
              )}
              <span>{testResult.text}</span>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
