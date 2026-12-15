import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowSquareOut as ExternalLink,
  CalendarBlank as Calendar,
  Checks as CheckCheck,
  Clock,
  ClockCounterClockwise as History,
  Copy,
  DownloadSimple as Download,
  Eye,
  EyeSlash as EyeOff,
  FileText,
  Globe,
  Keyboard,
  Lock,
  PaperPlaneTilt as Send,
  Pause,
  Play,
  Plus,
  Scales,
  ShieldCheck,
  Trash,
  Warning as AlertTriangle,
  XCircle,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { findNextReviewUploadId, ReviewSheet, type ReviewDoc } from "@/components/review-sheet";
import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  apiJson,
  ApiError,
  formatBytes,
  formatRelativeTime,
  IS_DEMO,
  triggerDemoDownload,
  VALIDATOR_OPTIONS,
  type AuditEventDto,
  type ItemKind,
  type RequestDetailResponse,
  type RequestItemDto,
  type SessionResponse,
  type ValidatorKey,
} from "@/lib/api";
import { getLocaleMeta, listLocales } from "@/lib/i18n";
import { copyText } from "@/lib/utils";

function demoPortalPath(url: string): string {
  const hashIdx = url.indexOf("#/c/");
  if (hashIdx >= 0) return url.slice(hashIdx + 1);
  const pathIdx = url.indexOf("/c/");
  return pathIdx >= 0 ? url.slice(pathIdx) : "/";
}

type ItemFilter = "all" | "submitted" | "rejected" | "approved" | "pending";

const MANUAL_COOLDOWN_MS = 15 * 60_000;

const QUICK_REJECTION_CHIPS = [
  "Blurry or unreadable scan",
  "Missing page or cut-off corners",
  "Wrong financial period or date",
  "Document is unsigned",
];

const FILE_GROUP_OPTIONS = [
  { key: "pdf", label: "PDF" },
  { key: "image", label: "Images" },
  { key: "spreadsheet", label: "CSV / XLSX" },
  { key: "document", label: "DOCX / TXT" },
];

const AUDIT_LABELS: Record<string, string> = {
  "request.created": "Checklist request created",
  "invite.sent": "Initial magic-link invite emailed",
  "invite.failed": "Initial magic-link invite failed to send",
  "otp.sent": "6-digit verification code emailed",
  "otp.send_failed": "6-digit verification code failed to send",
  "otp.verified": "Client verified email via OTP",
  "item.submitted": "Client submitted response",
  "item.files_uploaded": "Client uploaded encrypted document(s)",
  "item.file_removed": "Client removed uploaded file",
  "item.note_saved": "Client saved note on item",
  "item.marked_na": "Client marked item not applicable",
  "item.added": "Operator added checklist item",
  "item.approved": "Operator approved and locked item",
  "item.rejected": "Operator requested revision",
  "revision.email_failed": "Revision email failed to send",
  "request.approved_all_submitted": "Operator batch-approved submitted items",
  "request.due_date_updated": "Operator updated due date",
  "item.sensitive_revealed": "Sensitive field revealed (audited)",
  "upload.previewed": "Operator previewed encrypted document",
  "upload.downloaded": "Operator downloaded decrypted document",
  "request.exported_zip": "Operator exported pack (.zip)",
  "reminder.sent": "Scheduled reminder email dispatched",
  "reminder.failed": "Scheduled reminder email failed to send",
  "reminder.manual_sent": "Operator sent manual reminder",
  "reminders.paused": "Automated follow-ups paused",
  "reminders.resumed": "Automated follow-ups resumed",
  "webhook.dispatched": "Webhook delivered",
  "webhook.failed": "Webhook delivery failed",
  "webhook.replayed": "Operator replayed webhook delivery",
  "webhook.blocked": "Webhook delivery blocked by SSRF guard",
  "request.overdue": "Pack marked overdue",
  "request.expired": "Magic link expired automatically",
  "request.expiry_updated": "Operator updated link expiry date",
  "request.locale_updated": "Operator updated client language",
  "request.legal_hold_enabled": "Admin enabled legal hold (auto-purge paused)",
  "request.legal_hold_released": "Admin released legal hold",
  "request.shredded": "Operator shredded pack immediately",
  "request.purged": "Expired pack shredded per retention policy",
};

const IS_APPLE =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

const SHORTCUTS = [
  { keys: ["J", "K"], desc: "Move to next / previous item (or step documents in preview)" },
  { keys: ["Space"], desc: "Open document preview for selected item" },
  { keys: ["A"], desc: "Approve & lock selected submitted item" },
  { keys: ["R"], desc: "Request revision on selected item" },
  { keys: ["Esc"], desc: "Close overlay or clear item selection" },
  { keys: ["?"], desc: "Show or hide keyboard shortcuts" },
  { keys: ["C"], desc: "Create a new checklist request" },
  { keys: [IS_APPLE ? "⌘K" : "Ctrl K"], desc: "Open quick jump command palette" },
];

function canInlinePreview(mime: string): boolean {
  return (
    mime === "application/pdf" ||
    mime.startsWith("image/") ||
    mime === "text/csv" ||
    mime === "text/plain"
  );
}

function computeOptimisticRequestStatus(
  items: RequestItemDto[],
  currentStatus: RequestDetailResponse["request"]["status"]
): RequestDetailResponse["request"]["status"] {
  if (currentStatus === "purged" || currentStatus === "expired") return currentStatus;
  const requiredItems = items.filter((i) => i.required);
  const checkSet = requiredItems.length > 0 ? requiredItems : items;
  const allApproved = checkSet.length > 0 && checkSet.every((i) => i.status === "approved");
  const allSubmittedOrApproved =
    checkSet.length > 0 &&
    checkSet.every((i) => i.status === "submitted" || i.status === "approved");
  const hasRejected = items.some((i) => i.status === "rejected");
  const hasSubmitted = items.some((i) => i.status === "submitted");
  if (allApproved && !hasRejected && !hasSubmitted) return "completed";
  if (allSubmittedOrApproved && !hasRejected) return "in_review";
  return "open";
}

export function RequestDetailPage({
  session,
  onSessionRefresh,
  theme,
  onToggleTheme,
}: {
  session: SessionResponse;
  onSessionRefresh: () => Promise<void>;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [data, setData] = useState<RequestDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("checklist");
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [compact, setCompact] = useState(false);
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [batchApproving, setBatchApproving] = useState(false);

  // Keyboard triage & continuous review
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [previewUploadId, setPreviewUploadId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const itemCardRefs = useRef<Record<string, HTMLElement | null>>({});
  const inFlightReviewsRef = useRef(0);

  // Revision modal state
  const [reviseTarget, setReviseTarget] = useState<RequestItemDto | null>(null);
  const [reviseNote, setReviseNote] = useState("");
  const [reviseSubmitting, setReviseSubmitting] = useState(false);
  const [resumeReviewAfterRevision, setResumeReviewAfterRevision] = useState(false);

  // Live controls: manual nudge, due date, link expiry, legal hold, shred now, add item
  const [reminding, setReminding] = useState(false);
  const [duePopoverOpen, setDuePopoverOpen] = useState(false);
  const [dueDateDraft, setDueDateDraft] = useState("");
  const [savingDue, setSavingDue] = useState(false);

  const [expiryPopoverOpen, setExpiryPopoverOpen] = useState(false);
  const [expiryDateDraft, setExpiryDateDraft] = useState("");
  const [savingExpiry, setSavingExpiry] = useState(false);

  const [localePopoverOpen, setLocalePopoverOpen] = useState(false);
  const [savingLocale, setSavingLocale] = useState(false);
  const availableLocales = useMemo(() => listLocales(), []);

  const [legalHoldOpen, setLegalHoldOpen] = useState(false);
  const [legalHoldReason, setLegalHoldReason] = useState("");
  const [savingLegalHold, setSavingLegalHold] = useState(false);

  const [shredOpen, setShredOpen] = useState(false);
  const [shredding, setShredding] = useState(false);

  const [addItemOpen, setAddItemOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newSection, setNewSection] = useState("Additional Items");
  const [newKind, setNewKind] = useState<ItemKind>("file");
  const [newValidator, setNewValidator] = useState<ValidatorKey>("none");
  const [newAllowedGroups, setNewAllowedGroups] = useState<string[]>(["pdf", "image"]);
  const [newMultiple, setNewMultiple] = useState(false);
  const [newRequired, setNewRequired] = useState(true);
  const [newHelpText, setNewHelpText] = useState("");
  const [addingItem, setAddingItem] = useState(false);

  const loadDetail = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!id) return;
      try {
        const res = await apiJson<RequestDetailResponse>(`/api/requests/${id}`);
        setData(res);
        setLoadError(null);
      } catch (err) {
        if (!opts?.silent) {
          setLoadError(err instanceof ApiError ? err.message : "Request not found.");
          toast.error("Request not found.");
        }
      } finally {
        setLoading(false);
      }
    },
    [id]
  );

  useEffect(() => {
    setShredOpen(false);
    setLegalHoldOpen(false);
    setLegalHoldReason("");
    setExpiryPopoverOpen(false);
    setLocalePopoverOpen(false);
    setDuePopoverOpen(false);
    setAddItemOpen(false);
    setReviseTarget(null);
    setPreviewUploadId(null);
    setRevealedValues({});
  }, [id]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const sections = useMemo(() => {
    if (!data) return [];
    const filtered = data.items.filter((it) => filter === "all" || it.status === filter);
    const groups = new Map<string, RequestItemDto[]>();
    for (const item of filtered) {
      const arr = groups.get(item.section) ?? [];
      arr.push(item);
      groups.set(item.section, arr);
    }
    return [...groups.entries()];
  }, [data, filter]);

  const visibleItems = useMemo(() => sections.flatMap(([, items]) => items), [sections]);

  const reviewDocs = useMemo<ReviewDoc[]>(() => {
    if (!data) return [];
    const out: ReviewDoc[] = [];
    for (const item of data.items) {
      for (const upload of item.uploads) {
        if (canInlinePreview(upload.detected_mime)) {
          out.push({ item, upload });
        }
      }
    }
    return out;
  }, [data]);

  const submittedCount = useMemo(
    () => data?.items.filter((i) => i.status === "submitted").length ?? 0,
    [data]
  );

  const outstandingCount = useMemo(
    () =>
      data?.items.filter(
        (i) => (i.required || i.status === "rejected") && (i.status === "pending" || i.status === "rejected")
      ).length ?? 0,
    [data]
  );

  const handleReview = useCallback(
    async (
      item: RequestItemDto,
      decision: "approved" | "rejected",
      note?: string,
      opts?: { fromPreview?: boolean; nextPreviewUploadId?: string | null }
    ) => {
      if (!id) return;
      const prevStatus = item.status;
      const prevNote = item.review_note;

      setData((cur) => {
        if (!cur) return cur;
        const nextItems = cur.items.map((it) =>
          it.id === item.id
            ? {
                ...it,
                status: decision,
                review_note:
                  decision === "rejected" ? (note || "Please review and re-upload.").trim() : null,
              }
            : it
        );
        return {
          ...cur,
          request: {
            ...cur.request,
            status: computeOptimisticRequestStatus(nextItems, cur.request.status),
          },
          items: nextItems,
        };
      });

      if (opts?.fromPreview) {
        setPreviewUploadId(opts.nextPreviewUploadId ?? null);
      }

      inFlightReviewsRef.current += 1;
      try {
        const res = await apiJson<{ ok: boolean; justCompleted: boolean; emailError?: string }>(
          `/api/requests/${id}/items/${item.id}/review`,
          {
            method: "POST",
            body: JSON.stringify({ decision, note }),
          }
        );
        if (decision === "approved") {
          toast.success(
            res.justCompleted ? "Pack completed and webhook notified." : `Approved "${item.label}".`
          );
        } else if (res.emailError) {
          toast.warning("Revision saved, but the notification email failed to send.");
        } else {
          toast.success("Revision requested and client emailed.");
        }
      } catch (err) {
        setData((cur) => {
          if (!cur) return cur;
          const revertedItems = cur.items.map((it) =>
            it.id === item.id ? { ...it, status: prevStatus, review_note: prevNote } : it
          );
          return {
            ...cur,
            request: {
              ...cur.request,
              status: computeOptimisticRequestStatus(revertedItems, cur.request.status),
            },
            items: revertedItems,
          };
        });
        toast.error(
          err instanceof ApiError ? err.message : "Could not save review. Changes reverted."
        );
      } finally {
        inFlightReviewsRef.current -= 1;
        if (inFlightReviewsRef.current === 0) {
          void loadDetail({ silent: true });
          void onSessionRefresh();
        }
      }
    },
    [id, loadDetail, onSessionRefresh]
  );

  // Keyboard-first triage across list and continuous document preview
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isTyping) return;

      const modalOpen =
        Boolean(reviseTarget) ||
        addItemOpen ||
        duePopoverOpen ||
        expiryPopoverOpen ||
        localePopoverOpen ||
        legalHoldOpen ||
        shredOpen ||
        Boolean(
          document.querySelector(
            '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sidebar"][role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]'
          )
        );

      if (e.key === "?") {
        if (shortcutsOpen || !modalOpen) {
          e.preventDefault();
          setShortcutsOpen((o) => !o);
        }
        return;
      }

      if (modalOpen) return;

      const key = e.key.toLowerCase();

      if (previewUploadId) {
        if (e.shiftKey && e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const idx = reviewDocs.findIndex((d) => d.upload.id === previewUploadId);
        if (idx < 0) return;
        const current = reviewDocs[idx];

        if (key === "j" || e.key === "ArrowRight") {
          if (idx < reviewDocs.length - 1) {
            e.preventDefault();
            setPreviewUploadId(reviewDocs[idx + 1].upload.id);
          }
          return;
        }
        if (key === "k" || e.key === "ArrowLeft") {
          if (idx > 0) {
            e.preventDefault();
            setPreviewUploadId(reviewDocs[idx - 1].upload.id);
          }
          return;
        }
        if (key === "a") {
          if (
            data?.request.status !== "purged" &&
            data?.request.status !== "expired" &&
            current.item.status === "submitted"
          ) {
            e.preventDefault();
            const nextId = findNextReviewUploadId(reviewDocs, idx);
            void handleReview(current.item, "approved", undefined, {
              fromPreview: true,
              nextPreviewUploadId: nextId,
            });
          }
          return;
        }
        if (key === "r") {
          if (
            data?.request.status !== "purged" &&
            data?.request.status !== "expired" &&
            current.item.status !== "pending"
          ) {
            e.preventDefault();
            setResumeReviewAfterRevision(true);
            setReviseTarget(current.item);
            setReviseNote(current.item.review_note || "");
          }
        }
        return;
      }

      if (activeTab !== "checklist" || e.shiftKey || visibleItems.length === 0) return;

      if (key === "j") {
        e.preventDefault();
        const idx = visibleItems.findIndex((i) => i.id === activeItemId);
        const nextIdx = idx < 0 ? 0 : Math.min(visibleItems.length - 1, idx + 1);
        const nextId = visibleItems[nextIdx].id;
        setActiveItemId(nextId);
        itemCardRefs.current[nextId]?.scrollIntoView({ block: "nearest" });
        return;
      }

      if (key === "k") {
        e.preventDefault();
        const idx = visibleItems.findIndex((i) => i.id === activeItemId);
        const prevIdx = idx < 0 ? visibleItems.length - 1 : Math.max(0, idx - 1);
        const prevId = visibleItems[prevIdx].id;
        setActiveItemId(prevId);
        itemCardRefs.current[prevId]?.scrollIntoView({ block: "nearest" });
        return;
      }

      const activeItem = visibleItems.find((i) => i.id === activeItemId);
      if (!activeItem) return;

      if (e.key === " ") {
        if (
          target?.closest(
            'button, a, input, textarea, select, [role="button"], [role="switch"], [role="tab"], [role="checkbox"], [role="menuitem"]'
          )
        ) {
          return;
        }
        const firstPreview = activeItem.uploads.find((u) => canInlinePreview(u.detected_mime));
        if (firstPreview) {
          e.preventDefault();
          setPreviewUploadId(firstPreview.id);
        }
        return;
      }

      if (key === "a") {
        if (
          data?.request.status !== "purged" &&
          data?.request.status !== "expired" &&
          activeItem.status === "submitted"
        ) {
          e.preventDefault();
          void handleReview(activeItem, "approved");
        }
        return;
      }

      if (key === "r") {
        if (
          data?.request.status !== "purged" &&
          data?.request.status !== "expired" &&
          activeItem.status !== "pending"
        ) {
          e.preventDefault();
          setResumeReviewAfterRevision(false);
          setReviseTarget(activeItem);
          setReviseNote(activeItem.review_note || "");
        }
        return;
      }

      if (e.key === "Escape" && activeItemId) {
        setActiveItemId(null);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeItemId,
    activeTab,
    addItemOpen,
    data?.request.status,
    duePopoverOpen,
    expiryPopoverOpen,
    localePopoverOpen,
    handleReview,
    legalHoldOpen,
    previewUploadId,
    reviewDocs,
    reviseTarget,
    shortcutsOpen,
    shredOpen,
    visibleItems,
  ]);

  async function handleReveal(itemId: string) {
    if (!id) return;
    if (revealedValues[itemId]) {
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }
    try {
      const res = await apiJson<{ value: string }>(`/api/requests/${id}/items/${itemId}/reveal`, {
        method: "POST",
      });
      setRevealedValues((prev) => ({ ...prev, [itemId]: res.value }));
      toast.info("Sensitive value revealed and recorded in audit trail.");
      await loadDetail({ silent: true });
      void onSessionRefresh();
    } catch {
      toast.error("Failed to reveal field.");
    }
  }

  async function handleApproveAllSubmitted() {
    if (!id) return;
    setBatchApproving(true);
    try {
      const res = await apiJson<{ approvedCount: number; justCompleted: boolean }>(
        `/api/requests/${id}/approve-all-submitted`,
        { method: "POST" }
      );
      toast.success(
        res.justCompleted
          ? `Approved ${res.approvedCount} items. Checklist complete.`
          : `Approved ${res.approvedCount} submitted items.`
      );
      await loadDetail({ silent: true });
      void onSessionRefresh();
    } catch {
      toast.error("Batch approve failed.");
    } finally {
      setBatchApproving(false);
    }
  }

  async function handleToggleReminders() {
    if (!id || !data) return;
    const prevPaused = data.request.reminders_paused;
    setData((cur) =>
      cur ? { ...cur, request: { ...cur.request, reminders_paused: !prevPaused } } : cur
    );
    try {
      const res = await apiJson<{ reminders_paused: boolean }>(
        `/api/requests/${id}/toggle-reminders`,
        { method: "POST" }
      );
      toast.success(
        res.reminders_paused ? "Follow-up reminders paused." : "Follow-up reminders resumed."
      );
      void loadDetail({ silent: true });
    } catch (err) {
      setData((cur) =>
        cur ? { ...cur, request: { ...cur.request, reminders_paused: prevPaused } } : cur
      );
      toast.error(
        err instanceof ApiError ? err.message : "Could not update reminders. Changes reverted."
      );
    }
  }

  async function handleRemindNow() {
    if (!id) return;
    setReminding(true);
    try {
      const res = await apiJson<{
        reminders_sent: number;
        last_manual_reminder_at: string;
        next_reminder_at: string | null;
      }>(`/api/requests/${id}/remind-now`, { method: "POST" });
      setData((cur) =>
        cur
          ? {
              ...cur,
              request: {
                ...cur.request,
                reminders_sent: res.reminders_sent,
                last_manual_reminder_at: res.last_manual_reminder_at,
                next_reminder_at: res.next_reminder_at,
              },
            }
          : cur
      );
      toast.success("Reminder email sent to client.");
      void loadDetail({ silent: true });
      void onSessionRefresh();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not send reminder.");
      if (err instanceof ApiError && err.status === 429) {
        void loadDetail({ silent: true });
      }
    } finally {
      setReminding(false);
    }
  }

  async function handleSaveDueDate(nextDateStr: string) {
    if (!id || !data) return;
    const prevDue = data.request.due_at;
    const iso = nextDateStr ? new Date(`${nextDateStr}T12:00:00Z`).toISOString() : null;
    setSavingDue(true);
    setDuePopoverOpen(false);
    setData((cur) => (cur ? { ...cur, request: { ...cur.request, due_at: iso } } : cur));
    try {
      await apiJson(`/api/requests/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ dueAt: iso }),
      });
      toast.success(iso ? "Due date updated." : "Due date cleared.");
      void loadDetail({ silent: true });
    } catch (err) {
      setData((cur) => (cur ? { ...cur, request: { ...cur.request, due_at: prevDue } } : cur));
      toast.error(
        err instanceof ApiError ? err.message : "Could not update due date. Changes reverted."
      );
    } finally {
      setSavingDue(false);
    }
  }

  async function handleSaveExpiryDate(nextDateStr: string) {
    if (!id || !data) return;
    const prevExpiry = data.request.expires_at;
    const iso = nextDateStr ? new Date(`${nextDateStr}T23:59:59Z`).toISOString() : null;
    setSavingExpiry(true);
    setExpiryPopoverOpen(false);
    setData((cur) => (cur ? { ...cur, request: { ...cur.request, expires_at: iso } } : cur));
    try {
      await apiJson(`/api/requests/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ expiresAt: iso }),
      });
      toast.success(iso ? "Link expiry updated." : "Link expiry cleared.");
      void loadDetail({ silent: true });
    } catch (err) {
      setData((cur) => (cur ? { ...cur, request: { ...cur.request, expires_at: prevExpiry } } : cur));
      toast.error(
        err instanceof ApiError ? err.message : "Could not update link expiry. Changes reverted."
      );
    } finally {
      setSavingExpiry(false);
    }
  }

  async function handleSaveLocale(nextLocale: string) {
    if (!id || !data) return;
    const prevLocale = data.request.locale ?? "en";
    if (nextLocale === prevLocale) {
      setLocalePopoverOpen(false);
      return;
    }
    setSavingLocale(true);
    setLocalePopoverOpen(false);
    setData((cur) => (cur ? { ...cur, request: { ...cur.request, locale: nextLocale } } : cur));
    try {
      await apiJson(`/api/requests/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ locale: nextLocale }),
      });
      toast.success(`Client language updated to ${getLocaleMeta(nextLocale).name}.`);
      void loadDetail({ silent: true });
    } catch (err) {
      setData((cur) => (cur ? { ...cur, request: { ...cur.request, locale: prevLocale } } : cur));
      toast.error(
        err instanceof ApiError ? err.message : "Could not update client language. Changes reverted."
      );
    } finally {
      setSavingLocale(false);
    }
  }

  async function handleConfirmLegalHold() {
    if (!id || !data) return;
    const nextHold = !data.request.legal_hold;
    setSavingLegalHold(true);
    try {
      const res = await apiJson<{ ok: boolean; legal_hold: boolean }>(
        `/api/requests/${id}/legal-hold`,
        {
          method: "POST",
          body: JSON.stringify({
            legalHold: nextHold,
            reason: legalHoldReason.trim() || undefined,
          }),
        }
      );
      setData((cur) =>
        cur ? { ...cur, request: { ...cur.request, legal_hold: res.legal_hold } } : cur
      );
      setLegalHoldOpen(false);
      setLegalHoldReason("");
      toast.success(
        res.legal_hold
          ? "Legal hold enabled. Automated purge is paused."
          : "Legal hold released."
      );
      void loadDetail({ silent: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update legal hold.");
    } finally {
      setSavingLegalHold(false);
    }
  }

  async function handleConfirmShred() {
    if (!id || !data) return;
    setShredding(true);
    try {
      const res = await apiJson<{ ok: boolean; status: "purged"; filesDeleted: number; purged_at: string }>(
        `/api/requests/${id}/shred`,
        { method: "POST" }
      );
      setShredOpen(false);
      setRevealedValues({});
      setData((prev) =>
        prev
          ? {
              ...prev,
              portalUrl: "",
              request: {
                ...prev.request,
                status: res.status,
                purge_at: res.purged_at,
                next_reminder_at: null,
              },
              items: prev.items.map((item) => ({
                ...item,
                currentValue: null,
                hasValue: false,
                client_note: null,
                review_note: null,
                client_na: false,
                uploads: [],
              })),
            }
          : prev
      );
      toast.success("Pack cryptographically shredded.");
      await loadDetail({ silent: true });
      void onSessionRefresh();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not shred pack.");
    } finally {
      setShredding(false);
    }
  }

  async function handleAddItem(e: FormEvent) {
    e.preventDefault();
    if (!id || !newLabel.trim()) {
      toast.error("Enter an item label.");
      return;
    }
    setAddingItem(true);
    try {
      await apiJson(`/api/requests/${id}/items`, {
        method: "POST",
        body: JSON.stringify({
          label: newLabel.trim(),
          section: newSection.trim() || "Additional Items",
          kind: newKind,
          required: newRequired,
          validator: newKind === "text" || newKind === "textarea" ? newValidator : "none",
          allowedGroups: newKind === "file" ? newAllowedGroups : undefined,
          multiple: newKind === "file" ? newMultiple : false,
          helpText: newHelpText.trim(),
        }),
      });
      toast.success("Checklist item added.");
      setAddItemOpen(false);
      setNewLabel("");
      setNewHelpText("");
      setNewKind("file");
      setNewValidator("none");
      setNewAllowedGroups(["pdf", "image"]);
      setNewMultiple(false);
      setNewRequired(true);
      await loadDetail({ silent: true });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not add item.");
    } finally {
      setAddingItem(false);
    }
  }

  async function submitRevisionDialog() {
    if (!reviseTarget) return;
    if (!reviseNote.trim()) {
      toast.error("Enter a brief explanation for the client.");
      return;
    }
    setReviseSubmitting(true);
    try {
      let nextPreviewUploadId: string | null = null;
      if (resumeReviewAfterRevision) {
        const idx = previewUploadId
          ? reviewDocs.findIndex((d) => d.upload.id === previewUploadId)
          : reviewDocs.findIndex((d) => d.item.id === reviseTarget.id);
        nextPreviewUploadId = idx >= 0 ? findNextReviewUploadId(reviewDocs, idx) : null;
      }
      await handleReview(reviseTarget, "rejected", reviseNote.trim(), {
        fromPreview: resumeReviewAfterRevision,
        nextPreviewUploadId,
      });
      setReviseTarget(null);
      setReviseNote("");
      setResumeReviewAfterRevision(false);
    } finally {
      setReviseSubmitting(false);
    }
  }

  if (loading) {
    return (
      <AppShell
        session={session}
        breadcrumbs={[{ label: "Requests", to: "/" }, { label: "Loading..." }]}
        onSessionRefresh={onSessionRefresh}
        theme={theme}
        onToggleTheme={onToggleTheme}
      >
        <div className="space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <Skeleton className="h-8 w-72" />
              <Skeleton className="h-4 w-96" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-8 w-36" />
            </div>
          </div>
          <Skeleton className="h-16 w-full rounded-xl" />
          <div className="space-y-3">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
        </div>
      </AppShell>
    );
  }

  if (loadError || !data) {
    return (
      <AppShell
        session={session}
        breadcrumbs={[{ label: "Requests", to: "/" }, { label: "Not found" }]}
        onSessionRefresh={onSessionRefresh}
        theme={theme}
        onToggleTheme={onToggleTheme}
      >
        <Card className="paper-shadow">
          <CardContent className="flex flex-col items-center py-14 text-center">
            <h1 className="text-lg font-semibold text-foreground">Request not found</h1>
            <p className="mt-1.5 max-w-md text-sm text-muted-foreground">
              {loadError || "This checklist does not exist or may have been cleared."}
            </p>
            <Button asChild className="mt-5">
              <Link to="/">Back to requests</Link>
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const { request } = data;
  const validatorLabel = (key: string) =>
    VALIDATOR_OPTIONS.find((v) => v.value === key)?.short ?? key;
  const isEditableRequest = request.status === "open" || request.status === "in_review";
  const inCooldown = Boolean(
    request.last_manual_reminder_at &&
      Date.now() - Date.parse(request.last_manual_reminder_at) < MANUAL_COOLDOWN_MS
  );

  return (
    <AppShell
      session={session}
      breadcrumbs={[{ label: "Requests", to: "/" }, { label: request.title }]}
      onSessionRefresh={onSessionRefresh}
      onDemoChanged={async () => {
        const res = await apiJson<RequestDetailResponse>(`/api/requests/${id}`).catch(() => null);
        if (!res) navigate("/");
        else setData(res);
      }}
      theme={theme}
      onToggleTheme={onToggleTheme}
    >
      <div className="space-y-6">
        {/* Header & Primary Controls */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">
                {request.title}
              </h1>
              <StatusBadge status={request.status} />
              {request.legal_hold && (
                <Badge
                  variant="outline"
                  className="gap-1 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                >
                  <Scales className="size-3" />
                  Legal hold
                </Badge>
              )}
              {request.require_otp && (
                <Badge
                  variant="outline"
                  className="gap-1 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                >
                  <ShieldCheck className="size-3" />
                  Email OTP gated
                </Badge>
              )}
              {request.is_demo && <Badge variant="secondary">Sample pack</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground tabular-nums">
              <span>
                <strong className="font-medium text-foreground">{request.client_name}</strong> (
                {request.client_email})
              </span>
              <span>· Chaser: {request.reminders_sent}/{request.max_reminders} sent</span>
              {request.reminders_paused && (
                <span className="text-amber-700 dark:text-amber-300">· Paused</span>
              )}
              {isEditableRequest ? (
                <>
                  <span>·</span>
                  <Popover
                    open={duePopoverOpen}
                    onOpenChange={(open) => {
                      setDuePopoverOpen(open);
                      if (open) setDueDateDraft(request.due_at ? request.due_at.slice(0, 10) : "");
                    }}
                  >
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-foreground underline-offset-4 hover:bg-muted hover:underline"
                      >
                        <Calendar className="size-3 text-muted-foreground" />
                        {request.due_at ? `Due ${request.due_at.slice(0, 10)}` : "Set due date"}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-64 space-y-3 p-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="edit-due-date" className="text-xs">
                          Target due date
                        </Label>
                        <Input
                          id="edit-due-date"
                          type="date"
                          value={dueDateDraft}
                          onChange={(e) => setDueDateDraft(e.target.value)}
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        {request.due_at && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={savingDue}
                            onClick={() => void handleSaveDueDate("")}
                          >
                            Clear
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          disabled={savingDue || !dueDateDraft}
                          onClick={() => void handleSaveDueDate(dueDateDraft)}
                        >
                          Save
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                  <span>·</span>
                  <Popover
                    open={expiryPopoverOpen}
                    onOpenChange={(open) => {
                      setExpiryPopoverOpen(open);
                      if (open) {
                        setExpiryDateDraft(request.expires_at ? request.expires_at.slice(0, 10) : "");
                      }
                    }}
                  >
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-foreground underline-offset-4 hover:bg-muted hover:underline"
                      >
                        <Clock className="size-3 text-muted-foreground" />
                        {request.expires_at
                          ? `Expires ${request.expires_at.slice(0, 10)}`
                          : "Set expiry"}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-64 space-y-3 p-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="edit-expiry-date" className="text-xs">
                          Link expiry date (23:59 UTC)
                        </Label>
                        <Input
                          id="edit-expiry-date"
                          type="date"
                          min={new Date().toISOString().slice(0, 10)}
                          value={expiryDateDraft}
                          onChange={(e) => setExpiryDateDraft(e.target.value)}
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        {request.expires_at && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={savingExpiry}
                            onClick={() => void handleSaveExpiryDate("")}
                          >
                            Clear
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          disabled={savingExpiry || !expiryDateDraft}
                          onClick={() => void handleSaveExpiryDate(expiryDateDraft)}
                        >
                          Save expiry
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                  <span>·</span>
                  <Popover open={localePopoverOpen} onOpenChange={setLocalePopoverOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        disabled={savingLocale}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-foreground underline-offset-4 hover:bg-muted hover:underline"
                      >
                        <Globe className="size-3 text-muted-foreground" />
                        {getLocaleMeta(request.locale).name}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-56 space-y-2 p-3">
                      <Label htmlFor="edit-request-locale" className="text-xs">
                        Client portal & email language
                      </Label>
                      <Select
                        value={request.locale || "en"}
                        onValueChange={(v) => void handleSaveLocale(v)}
                        disabled={savingLocale}
                      >
                        <SelectTrigger id="edit-request-locale" size="sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {availableLocales.map((loc) => (
                            <SelectItem key={loc.code} value={loc.code}>
                              {loc.nativeName === loc.name ? loc.name : `${loc.name} (${loc.nativeName})`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </PopoverContent>
                  </Popover>
                </>
              ) : (
                <>
                  {request.due_at && <span>· Due {request.due_at.slice(0, 10)}</span>}
                  {request.expires_at && (
                    <span>
                      · {request.status === "expired" ? "Expired" : "Expires"}{" "}
                      {request.expires_at.slice(0, 10)}
                    </span>
                  )}
                  <span>· {getLocaleMeta(request.locale).name}</span>
                </>
              )}
              {request.purge_at && (
                <span>
                  ·{" "}
                  {request.status === "purged"
                    ? `Shredded ${request.purge_at.slice(0, 10)}`
                    : request.legal_hold
                      ? `Auto-purge ${request.purge_at.slice(0, 10)} (paused by legal hold)`
                      : `Auto-purge ${request.purge_at.slice(0, 10)}`}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {request.status !== "purged" && request.status !== "expired" && submittedCount > 0 && (
              <Button onClick={handleApproveAllSubmitted} disabled={batchApproving} size="sm">
                <CheckCheck className="mr-1.5 size-4" />
                {batchApproving ? "Approving..." : `Approve all submitted (${submittedCount})`}
              </Button>
            )}
            {request.status !== "purged" && (
              IS_DEMO ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void triggerDemoDownload("export", request.id)}
                >
                  <Download className="mr-1.5 size-4" />
                  Download Pack (.zip)
                </Button>
              ) : (
                <Button asChild variant="outline" size="sm">
                  <a href={`/api/requests/${request.id}/export.zip`}>
                    <Download className="mr-1.5 size-4" />
                    Download Pack (.zip)
                  </a>
                </Button>
              )
            )}
            {request.status === "open" && outstandingCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleRemindNow}
                disabled={reminding || inCooldown}
              >
                <Send className="mr-1.5 size-3.5" />
                {reminding
                  ? "Sending..."
                  : inCooldown
                    ? "Reminder sent recently"
                    : "Send reminder now"}
              </Button>
            )}
            {isEditableRequest && (
              <Button variant="outline" size="sm" onClick={handleToggleReminders}>
                {request.reminders_paused ? (
                  <>
                    <Play className="mr-1.5 size-3.5" />
                    Resume chaser
                  </>
                ) : (
                  <>
                    <Pause className="mr-1.5 size-3.5" />
                    Pause chaser
                  </>
                )}
              </Button>
            )}
            {request.status !== "purged" && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLegalHoldReason("");
                    setLegalHoldOpen(true);
                  }}
                >
                  <Scales className="mr-1.5 size-3.5" />
                  {request.legal_hold ? "Release legal hold" : "Legal hold"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={request.legal_hold}
                  title={
                    request.legal_hold
                      ? "Release the legal hold before shredding this pack."
                      : "Permanently delete encrypted files and client fields now."
                  }
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                  onClick={() => setShredOpen(true)}
                >
                  <Trash className="mr-1.5 size-3.5" />
                  Shred now
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Compact Magic Link Bar */}
        <Card className="paper-shadow">
          <CardContent className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Passwordless client magic link
              </p>
              {request.status === "expired" ? (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Magic link expired. Client access is closed.
                </p>
              ) : data.portalUrl ? (
                <code className="mt-0.5 block truncate font-mono text-xs text-primary">
                  {data.portalUrl}
                </code>
              ) : (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Magic link purged after retention window.
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!data.portalUrl || request.status === "expired"}
                onClick={async () => {
                  const ok = await copyText(data.portalUrl);
                  if (ok) toast.success("Magic link copied.");
                  else toast.error("Could not copy magic link.");
                }}
              >
                <Copy className="mr-1.5 size-3.5" />
                Copy link
              </Button>
              {data.portalUrl && request.status !== "expired" && (
                <Button asChild size="sm" variant="secondary">
                  {IS_DEMO ? (
                    <Link to={demoPortalPath(data.portalUrl)}>
                      Preview as client
                      <ExternalLink className="ml-1.5 size-3.5" />
                    </Link>
                  ) : (
                    <a href={data.portalUrl} target="_blank" rel="noopener noreferrer">
                      Preview as client
                      <ExternalLink className="ml-1.5 size-3.5" />
                    </a>
                  )}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Tabs: Checklist Items vs Audit Timeline */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList>
              <TabsTrigger value="checklist">
                Checklist Items ({data.items.length})
              </TabsTrigger>
              <TabsTrigger value="audit">
                <History className="mr-1.5 size-3.5" />
                Audit Timeline ({data.auditEvents.length})
              </TabsTrigger>
            </TabsList>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-muted/60 p-0.5 text-xs">
                {(
                  [
                    ["all", "All"],
                    ["submitted", "To review"],
                    ["rejected", "Needs revision"],
                    ["approved", "Locked"],
                    ["pending", "Pending"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filter === key}
                    onClick={() => setFilter(key)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                      filter === key
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch id="compact-mode" checked={compact} onCheckedChange={setCompact} />
                <Label htmlFor="compact-mode" className="cursor-pointer text-xs font-normal">
                  Compact view
                </Label>
              </div>
              {isEditableRequest && (
                <Button size="sm" variant="outline" onClick={() => setAddItemOpen(true)}>
                  <Plus className="mr-1 size-3.5" />
                  Add item
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-xs text-muted-foreground"
                onClick={() => setShortcutsOpen(true)}
              >
                <Keyboard className="size-3.5" />
                <span className="hidden sm:inline">Shortcuts</span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                  ?
                </kbd>
              </Button>
            </div>
          </div>

          <TabsContent value="checklist" className="space-y-6">
            {sections.length === 0 ? (
              <Card className="paper-shadow p-8 text-center">
                <p className="text-sm text-muted-foreground">
                  No checklist items match this status filter.
                </p>
                {filter !== "all" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-4"
                    onClick={() => setFilter("all")}
                  >
                    Show all items
                  </Button>
                )}
              </Card>
            ) : (
              sections.map(([sectionName, sectionItems]) => (
                <div key={sectionName} className="space-y-3">
                  <h2 className="text-sm font-semibold tracking-tight text-muted-foreground">
                    {sectionName}
                  </h2>
                  <div className="space-y-3">
                    {sectionItems.map((item) => {
                      const revealed = revealedValues[item.id];
                      const shownValue = revealed ?? item.displayValue;
                      const isLocked = item.status === "approved";
                      const isSelected = activeItemId === item.id;

                      return (
                        <Card
                          key={item.id}
                          ref={(el) => {
                            itemCardRefs.current[item.id] = el;
                          }}
                          data-item-id={item.id}
                          data-selected={isSelected ? "true" : undefined}
                          onClick={() => setActiveItemId(item.id)}
                          className={`paper-shadow transition-colors ${
                            isLocked
                              ? "border-emerald-200/90 bg-emerald-50/35 dark:border-emerald-900/50 dark:bg-emerald-950/15"
                              : item.status === "rejected"
                                ? "border-amber-300 bg-amber-50/30 dark:border-amber-800/60 dark:bg-amber-950/15"
                                : ""
                          } ${isSelected ? "border-primary/60 ring-2 ring-primary/50" : ""}`}
                        >
                          <CardContent className={compact ? "py-3.5" : "py-5"}>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-medium text-foreground">
                                    {item.label}
                                    {item.required && <span className="ml-1 text-destructive">*</span>}
                                  </span>
                                  {item.validator !== "none" && (
                                    <Badge variant="secondary" className="text-[11px] font-normal">
                                      {validatorLabel(item.validator)}
                                    </Badge>
                                  )}
                                </div>
                                {!compact && item.help_text && (
                                  <p className="text-xs text-muted-foreground">{item.help_text}</p>
                                )}
                              </div>
                              <StatusBadge status={item.status} />
                            </div>

                            {shownValue && (
                              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                                <code className="font-mono text-xs font-medium text-foreground">
                                  {shownValue}
                                </code>
                                {item.isSensitiveMasked && (
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    className="h-7 gap-1 text-xs"
                                    onClick={() => handleReveal(item.id)}
                                  >
                                    {revealed ? (
                                      <>
                                        <EyeOff className="size-3" />
                                        Hide
                                      </>
                                    ) : (
                                      <>
                                        <Eye className="size-3" />
                                        Reveal value (logged)
                                      </>
                                    )}
                                  </Button>
                                )}
                              </div>
                            )}

                            {item.uploads.length > 0 && (
                              <ul className="mt-3 space-y-2">
                                {item.uploads.map((u) => (
                                  <li
                                    key={u.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"
                                  >
                                    <div className="flex min-w-0 items-center gap-2.5">
                                      <FileText className="size-4 shrink-0 text-primary" />
                                      <div className="min-w-0">
                                        <p className="truncate font-mono font-medium text-foreground">
                                          {u.canonical_name}
                                        </p>
                                        <p className="text-[11px] text-muted-foreground tabular-nums">
                                          {u.original_name} · {u.detected_mime} · {formatBytes(u.size_bytes)}
                                        </p>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      {u.sha256 && (
                                        <Tooltip>
                                          <TooltipTrigger asChild>
                                            <Badge
                                              variant="outline"
                                              className="hidden cursor-help font-mono text-[10px] sm:inline-flex"
                                            >
                                              SHA-256
                                            </Badge>
                                          </TooltipTrigger>
                                          <TooltipContent className="font-mono text-[11px]">
                                            {u.sha256}
                                          </TooltipContent>
                                        </Tooltip>
                                      )}
                                      {canInlinePreview(u.detected_mime) && (
                                        <Button
                                          size="xs"
                                          variant="secondary"
                                          className="h-7 gap-1 text-xs"
                                          onClick={() => {
                                            setActiveItemId(item.id);
                                            setPreviewUploadId(u.id);
                                          }}
                                        >
                                          <Eye className="size-3" />
                                          Preview
                                        </Button>
                                      )}
                                      {IS_DEMO ? (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          className="h-7 gap-1 text-xs"
                                          onClick={() => void triggerDemoDownload("upload", u.id)}
                                        >
                                          <Download className="size-3" />
                                          Download
                                        </Button>
                                      ) : (
                                        <Button asChild size="xs" variant="outline" className="h-7 gap-1 text-xs">
                                          <a href={`/api/uploads/${u.id}/download`}>
                                            <Download className="size-3" />
                                            Download
                                          </a>
                                        </Button>
                                      )}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}

                            {(item.client_na || item.client_note) && (
                              <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                                <span className="font-medium text-foreground">
                                  {item.client_na ? "Client says this doesn't apply:" : "Client note:"}
                                </span>{" "}
                                <span className="whitespace-pre-line text-muted-foreground">
                                  {item.client_note}
                                </span>
                              </div>
                            )}

                            {item.review_note && (
                              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                                <span>
                                  <strong>Revision feedback sent to client:</strong> {item.review_note}
                                </span>
                              </div>
                            )}

                            {request.status !== "purged" && request.status !== "expired" && item.status !== "pending" && (
                              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-3">
                                {item.status !== "approved" && (
                                  <Button
                                    size="sm"
                                    className="h-8 gap-1.5 text-xs"
                                    onClick={() => void handleReview(item, "approved")}
                                  >
                                    <Lock className="size-3.5" />
                                    Approve & lock
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-8 gap-1.5 text-xs text-amber-800 hover:bg-amber-50 hover:text-amber-900 dark:text-amber-300 dark:hover:bg-amber-950/40"
                                  onClick={() => {
                                    setResumeReviewAfterRevision(false);
                                    setReviseTarget(item);
                                    setReviseNote(item.review_note || "");
                                  }}
                                >
                                  <XCircle className="size-3.5" />
                                  Request revision
                                </Button>
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </TabsContent>

          <TabsContent value="audit">
            <Card className="paper-shadow">
              <CardContent className="divide-y divide-border p-0">
                {data.auditEvents.map((ev: AuditEventDto) => {
                  const meta = (() => {
                    try {
                      return JSON.parse(ev.meta_json) as Record<string, unknown>;
                    } catch {
                      return {};
                    }
                  })();
                  const detailStr = Object.entries(meta)
                    .filter(([, v]) => v !== undefined && v !== "")
                    .map(([k, v]) => `${k}: ${String(v)}`)
                    .join(" · ");

                  return (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-xs"
                    >
                      <div className="flex items-center gap-3">
                        <Badge variant="outline" className="w-16 justify-center text-[11px] capitalize">
                          {ev.actor}
                        </Badge>
                        <div>
                          <p className="font-medium text-foreground">
                            {AUDIT_LABELS[ev.action] || ev.action}
                          </p>
                          {detailStr && (
                            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                              {detailStr}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {formatRelativeTime(ev.created_at)} · {ev.created_at.replace("T", " ").slice(0, 19)}Z
                      </span>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      <ReviewSheet
        docs={reviewDocs}
        activeUploadId={previewUploadId}
        requestStatus={request.status}
        overlayOpen={Boolean(reviseTarget) || shortcutsOpen}
        onSelectUpload={setPreviewUploadId}
        onApproveAndNext={(item, nextUploadId) =>
          void handleReview(item, "approved", undefined, {
            fromPreview: true,
            nextPreviewUploadId: nextUploadId,
          })
        }
        onRequestRevision={(item) => {
          setResumeReviewAfterRevision(true);
          setReviseTarget(item);
          setReviseNote(item.review_note || "");
        }}
      />

      {/* Request Revision Modal */}
      <Dialog
        open={Boolean(reviseTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setReviseTarget(null);
            setResumeReviewAfterRevision(false);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request revision</DialogTitle>
            <DialogDescription>
              Explain what needs updating for <strong>{reviseTarget?.label}</strong>. GatherGate emails{" "}
              {request.client_email} with their magic link.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REJECTION_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setReviseNote(chip)}
                  className="rounded-md border border-border bg-muted/60 px-2.5 py-1 text-xs text-foreground hover:border-primary/50 hover:bg-accent"
                >
                  {chip}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="revise-note">Client-facing note</Label>
              <Textarea
                id="revise-note"
                rows={3}
                placeholder="e.g. Page 2 is missing from the PDF scan."
                value={reviseNote}
                onChange={(e) => setReviseNote(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setReviseTarget(null);
                setResumeReviewAfterRevision(false);
              }}
            >
              Cancel
            </Button>
            <Button onClick={submitRevisionDialog} disabled={reviseSubmitting}>
              {reviseSubmitting ? "Sending..." : "Send revision request"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Item Dialog */}
      <Dialog open={addItemOpen} onOpenChange={setAddItemOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add checklist item</DialogTitle>
            <DialogDescription>
              Append a new requirement directly to this live checklist. The client sees it immediately on their link.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddItem} className="space-y-3.5 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="add-item-label">Item label</Label>
              <Input
                id="add-item-label"
                required
                placeholder="e.g. Supplier Invoice Photo"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="add-item-section">Section</Label>
                <Input
                  id="add-item-section"
                  value={newSection}
                  onChange={(e) => setNewSection(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="add-item-kind">Field type</Label>
                <Select
                  value={newKind}
                  onValueChange={(v) => {
                    const nextKind = v as ItemKind;
                    setNewKind(nextKind);
                    if (nextKind === "file" || nextKind === "checkbox") setNewValidator("none");
                  }}
                >
                  <SelectTrigger id="add-item-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="file">File upload</SelectItem>
                    <SelectItem value="text">Short text / ID</SelectItem>
                    <SelectItem value="textarea">Long text notes</SelectItem>
                    <SelectItem value="checkbox">Declaration checkbox</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {(newKind === "text" || newKind === "textarea") && (
              <div className="space-y-1.5">
                <Label htmlFor="add-item-validator">Validator</Label>
                <Select value={newValidator} onValueChange={setNewValidator}>
                  <SelectTrigger id="add-item-validator">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VALIDATOR_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {newKind === "file" && (
              <div className="space-y-2">
                <Label className="text-xs">Allowed file types</Label>
                <div className="flex flex-wrap gap-1.5">
                  {FILE_GROUP_OPTIONS.map((g) => {
                    const active = newAllowedGroups.includes(g.key);
                    return (
                      <button
                        key={g.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setNewAllowedGroups((prev) => {
                            const next = prev.includes(g.key)
                              ? prev.filter((k) => k !== g.key)
                              : [...prev, g.key];
                            return next.length > 0 ? next : [g.key];
                          })
                        }
                        className={`rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                          active
                            ? "border-primary bg-accent text-accent-foreground"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {g.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="add-item-help">Helper text (optional)</Label>
              <Input
                id="add-item-help"
                placeholder="Brief instructions shown to client"
                value={newHelpText}
                onChange={(e) => setNewHelpText(e.target.value)}
              />
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-1">
              <label htmlFor="add-item-required" className="flex items-center gap-2 text-xs text-foreground">
                <Switch
                  id="add-item-required"
                  checked={newRequired}
                  onCheckedChange={setNewRequired}
                />
                Required item
              </label>
              {newKind === "file" && (
                <label htmlFor="add-item-multiple" className="flex items-center gap-2 text-xs text-foreground">
                  <Switch
                    id="add-item-multiple"
                    checked={newMultiple}
                    onCheckedChange={setNewMultiple}
                  />
                  Allow multiple files
                </label>
              )}
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setAddItemOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={addingItem}>
                {addingItem ? "Adding..." : "Add to checklist"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Keyboard Shortcut Cheat-Sheet */}
      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>
              Triage uploaded items and documents without leaving the keyboard.
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-border text-xs">
            {SHORTCUTS.map((s) => (
              <li key={s.desc} className="flex items-center justify-between gap-4 py-2.5">
                <span className="text-muted-foreground">{s.desc}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {s.keys.map((k) => (
                    <kbd
                      key={k}
                      className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
                    >
                      {k}
                    </kbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter showCloseButton />
        </DialogContent>
      </Dialog>

      {/* Legal Hold Dialog */}
      <Dialog open={legalHoldOpen} onOpenChange={setLegalHoldOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {request.legal_hold ? "Release legal hold" : "Place pack under legal hold"}
            </DialogTitle>
            <DialogDescription>
              {request.legal_hold
                ? "Releasing the legal hold allows scheduled retention purge and manual shredding to proceed normally."
                : "Legal hold pauses automated retention purge and blocks manual shredding while this pack is under statutory audit or dispute. All changes are recorded in the audit timeline."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 py-2">
            <Label htmlFor="legal-hold-reason">Audit note / reference (optional)</Label>
            <Input
              id="legal-hold-reason"
              placeholder={
                request.legal_hold
                  ? "e.g. Audit finalised"
                  : "e.g. ATO statutory review #2026-41"
              }
              maxLength={500}
              value={legalHoldReason}
              onChange={(e) => setLegalHoldReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={savingLegalHold}
              onClick={() => setLegalHoldOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={savingLegalHold}
              onClick={() => void handleConfirmLegalHold()}
            >
              {savingLegalHold
                ? "Saving..."
                : request.legal_hold
                  ? "Release hold"
                  : "Enable legal hold"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Manual Shred Confirmation */}
      <AlertDialog open={shredOpen} onOpenChange={setShredOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Shred this pack now?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes all encrypted files from storage, wipes submitted field values,
              client notes, outbox emails, and invalidates the magic link. Audit timestamps and
              metadata are preserved.
              {(request.status === "open" || request.status === "in_review") &&
                " This checklist is not yet completed, so export the ZIP first if you still need the records."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={shredding}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={shredding}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirmShred();
              }}
            >
              {shredding ? "Shredding..." : "Shred permanently"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
