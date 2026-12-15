// Transactional client emails: plain-text first, table-based inline-styled HTML for broad client support.
import type { WorkspaceRow } from "../db/queries.js";
import { formatDueDate, getLocaleMeta, t, tPlural } from "../i18n/index.js";

export interface EmailBrand {
  name: string;
  color: string | null;
  logoUrl: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
}

export function emailBrand(ws: WorkspaceRow, baseUrl: string): EmailBrand {
  return {
    name: ws.name,
    color: ws.brand_color,
    // Email clients block data: URIs, so logos are served from a public route.
    logoUrl: ws.logo_b64 ? `${baseUrl}/api/public/workspaces/${ws.id}/logo` : null,
    supportEmail: ws.support_email,
    supportPhone: ws.support_phone,
  };
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const DEFAULT_ACCENT = "#0F5243";
const INK = "#11181C";
const MUTED = "#5B6B66";
const HAIRLINE = "#E2E7E3";
const CANVAS = "#F8F9F7";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function isHexColor(value: string | null | undefined): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio between two #RRGGBB colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Picks white or ink text, whichever reads better on the accent. */
export function readableTextOn(hex: string): string {
  return contrastRatio(hex, "#FFFFFF") >= contrastRatio(hex, INK) ? "#FFFFFF" : INK;
}

/** HTML-escapes the translated template first, then injects explicitly escaped/formatted HTML params. */
function tHtml(locale: string | null | undefined, key: string, htmlParams?: Record<string, string>): string {
  const escaped = escapeHtml(t(locale, key));
  if (!htmlParams) return escaped;
  return escaped.replace(/\{([A-Za-z0-9_]+)\}/g, (match, k: string) =>
    Object.prototype.hasOwnProperty.call(htmlParams, k) ? htmlParams[k] : match
  );
}

function layout(params: {
  brand: EmailBrand;
  preheader: string;
  heading: string;
  bodyHtml: string;
  cta?: { label: string; url: string };
  footerHtml?: string;
  locale?: string | null;
}): string {
  const meta = getLocaleMeta(params.locale);
  const accent = isHexColor(params.brand.color) ? params.brand.color : DEFAULT_ACCENT;
  const onAccent = readableTextOn(accent);
  const name = escapeHtml(params.brand.name);
  const header = params.brand.logoUrl
    ? `<img src="${escapeHtml(params.brand.logoUrl)}" alt="${name}" height="32" style="display:block;height:32px;max-width:200px;border:0;">`
    : `<span style="font-size:15px;font-weight:600;color:${INK};letter-spacing:-0.01em;">${name}</span>`;
  const cta = params.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 8px;">
        <tr><td style="border-radius:8px;background:${accent};">
          <a href="${escapeHtml(params.cta.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:${onAccent};text-decoration:none;border-radius:8px;">${escapeHtml(params.cta.label)}</a>
        </td></tr>
      </table>
      <p style="margin:12px 0 0;font-size:12px;line-height:18px;color:${MUTED};">${escapeHtml(t(meta.code, "email.layout.buttonFallback"))}<br><a href="${escapeHtml(params.cta.url)}" style="color:${MUTED};word-break:break-all;">${escapeHtml(params.cta.url)}</a></p>`
    : "";
  const support = [params.brand.supportEmail, params.brand.supportPhone].filter(Boolean).map((v) => escapeHtml(v!));
  const supportOr = escapeHtml(t(meta.code, "email.layout.supportOr"));
  const supportLine = support.length
    ? tHtml(meta.code, "email.layout.supportWithContacts", {
        brand: name,
        contacts: support.join(supportOr),
      })
    : tHtml(meta.code, "email.layout.supportDirect", { brand: name });
  const footer =
    params.footerHtml ??
    `${supportLine}<br>${escapeHtml(t(meta.code, "email.layout.footerNote"))}`;

  return `<!doctype html>
<html lang="${escapeHtml(meta.bcp47)}" dir="${meta.dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(params.heading)}</title></head>
<body style="margin:0;padding:0;background:${CANVAS};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CANVAS};">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 20px;">${header}</td></tr>
      <tr><td style="background:#FFFFFF;border:1px solid ${HAIRLINE};border-radius:12px;padding:32px;">
        <h1 style="margin:0 0 16px;font-size:20px;line-height:28px;font-weight:600;color:${INK};letter-spacing:-0.01em;">${escapeHtml(params.heading)}</h1>
        ${params.bodyHtml}
        ${cta}
      </td></tr>
      <tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:${MUTED};">
        ${footer}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

const p = (html: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:24px;color:${INK};">${html}</p>`;

function formatDue(dueAt: string | null | undefined, locale?: string | null): string | null {
  return formatDueDate(dueAt, locale);
}

export function inviteEmail(params: {
  brand: EmailBrand;
  clientName: string;
  title: string;
  portalUrl: string;
  itemCount: number;
  welcomeNote?: string | null;
  dueAt?: string | null;
  subject?: string | null;
  locale?: string | null;
}): RenderedEmail {
  const locale = params.locale;
  const due = formatDue(params.dueAt, locale);
  const subject = params.subject || t(locale, "email.invite.defaultSubject", { brand: params.brand.name });
  const items = tPlural(locale, "email.common.itemCount", params.itemCount);
  const text = [
    t(locale, "email.common.greeting", { clientName: params.clientName }),
    "",
    t(locale, "email.invite.textIntro", { brand: params.brand.name, items, title: params.title }),
    ...(params.welcomeNote ? ["", params.welcomeNote] : []),
    ...(due ? ["", t(locale, "email.invite.dueLine", { due })] : []),
    "",
    t(locale, "email.common.openChecklistText"),
    params.portalUrl,
  ].join("\n");
  const html = layout({
    brand: params.brand,
    locale,
    preheader: t(locale, "email.invite.preheader", { items, title: params.title }),
    heading: params.title,
    bodyHtml: [
      p(tHtml(locale, "email.common.greeting", { clientName: escapeHtml(params.clientName) })),
      p(tHtml(locale, "email.invite.htmlIntro", { brand: escapeHtml(params.brand.name), items: escapeHtml(items) })),
      params.welcomeNote
        ? `<p style="margin:0 0 14px;padding:12px 14px;border-left:3px solid ${HAIRLINE};font-size:14px;line-height:22px;color:${MUTED};white-space:pre-line;">${escapeHtml(params.welcomeNote)}</p>`
        : "",
      due ? p(tHtml(locale, "email.invite.dueLine", { due: `<strong>${escapeHtml(due)}</strong>` })) : "",
    ].join(""),
    cta: { label: t(locale, "email.invite.cta"), url: params.portalUrl },
  });
  return { subject, text, html };
}

export function otpEmail(params: {
  brand: EmailBrand;
  clientName: string;
  title: string;
  code: string;
  locale?: string | null;
}): RenderedEmail {
  const locale = params.locale;
  const subject = t(locale, "email.otp.subject", { code: params.code });
  const text = [
    t(locale, "email.common.greeting", { clientName: params.clientName }),
    "",
    t(locale, "email.otp.textIntro", { title: params.title, brand: params.brand.name }),
    "",
    params.code,
    "",
    t(locale, "email.otp.expiryNote"),
  ].join("\n");
  const html = layout({
    brand: params.brand,
    locale,
    preheader: t(locale, "email.otp.preheader", { code: params.code }),
    heading: t(locale, "email.otp.heading"),
    bodyHtml: [
      p(tHtml(locale, "email.otp.htmlIntro", { title: `<strong>${escapeHtml(params.title)}</strong>` })),
      `<p style="margin:20px 0;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:30px;line-height:36px;font-weight:600;letter-spacing:8px;color:${INK};">${escapeHtml(params.code)}</p>`,
      p(`<span style="color:${MUTED};font-size:13px;">${escapeHtml(t(locale, "email.otp.expiryNote"))}</span>`),
    ].join(""),
  });
  return { subject, text, html };
}

export function revisionEmail(params: {
  brand: EmailBrand;
  clientName: string;
  title: string;
  itemLabel: string;
  note: string;
  portalUrl: string;
  locale?: string | null;
}): RenderedEmail {
  const locale = params.locale;
  const subject = t(locale, "email.revision.subject", { itemLabel: params.itemLabel });
  const text = [
    t(locale, "email.common.greeting", { clientName: params.clientName }),
    "",
    t(locale, "email.revision.textIntro", {
      brand: params.brand.name,
      itemLabel: params.itemLabel,
      title: params.title,
    }),
    "",
    params.note,
    "",
    t(locale, "email.revision.textClosing"),
    params.portalUrl,
  ].join("\n");
  const html = layout({
    brand: params.brand,
    locale,
    preheader: t(locale, "email.revision.preheader", { itemLabel: params.itemLabel }),
    heading: t(locale, "email.revision.heading"),
    bodyHtml: [
      p(tHtml(locale, "email.common.greeting", { clientName: escapeHtml(params.clientName) })),
      p(
        tHtml(locale, "email.revision.htmlIntro", {
          brand: escapeHtml(params.brand.name),
          itemLabel: `<strong>${escapeHtml(params.itemLabel)}</strong>`,
        })
      ),
      `<p style="margin:0 0 14px;padding:12px 14px;background:#FFF8EB;border:1px solid #F5D9A8;border-radius:8px;font-size:14px;line-height:22px;color:${INK};white-space:pre-line;">${escapeHtml(params.note)}</p>`,
      p(escapeHtml(t(locale, "email.revision.htmlClosing"))),
    ].join(""),
    cta: { label: t(locale, "email.revision.cta"), url: params.portalUrl },
  });
  return { subject, text, html };
}

export function reminderEmail(params: {
  brand: EmailBrand;
  clientName: string;
  title: string;
  portalUrl: string;
  outstanding: Array<{ label: string; needsRevision: boolean; note?: string | null }>;
  locale?: string | null;
}): RenderedEmail {
  const locale = params.locale;
  const count = params.outstanding.length;
  const subject = tPlural(locale, "email.reminder.subject", count, { title: params.title });
  const needsUpdateText = t(locale, "email.reminder.needsUpdateText");
  const needsUpdateHtml = escapeHtml(t(locale, "email.reminder.needsUpdateHtml"));
  const text = [
    t(locale, "email.common.greeting", { clientName: params.clientName }),
    "",
    t(locale, "email.reminder.textIntro", { brand: params.brand.name, title: params.title }),
    "",
    ...params.outstanding.map(
      (i) => `  - ${i.label}${i.needsRevision ? ` ${needsUpdateText}` : ""}${i.note ? `: ${i.note}` : ""}`
    ),
    "",
    t(locale, "email.common.openChecklistText"),
    params.portalUrl,
  ].join("\n");
  const rows = params.outstanding
    .map(
      (i) => `<tr><td style="padding:10px 0;border-top:1px solid ${HAIRLINE};font-size:14px;line-height:20px;color:${INK};">
        ${escapeHtml(i.label)}${i.needsRevision ? ` <span style="color:#B45309;font-size:12px;font-weight:600;">${needsUpdateHtml}</span>` : ""}
        ${i.note ? `<br><span style="color:${MUTED};font-size:13px;">${escapeHtml(i.note)}</span>` : ""}
      </td></tr>`
    )
    .join("");
  const html = layout({
    brand: params.brand,
    locale,
    preheader: tPlural(locale, "email.reminder.preheader", count),
    heading: tPlural(locale, "email.reminder.heading", count),
    bodyHtml: [
      p(
        tHtml(locale, "email.reminder.htmlIntro", {
          clientName: escapeHtml(params.clientName),
          brand: escapeHtml(params.brand.name),
          title: `<strong>${escapeHtml(params.title)}</strong>`,
        })
      ),
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 0;border-bottom:1px solid ${HAIRLINE};">${rows}</table>`,
    ].join(""),
    cta: { label: t(locale, "email.reminder.cta"), url: params.portalUrl },
  });
  return { subject, text, html };
}

export function testDeliveryEmail(params: { brand: EmailBrand; backendLabel: string }): RenderedEmail {
  const subject = `${params.brand.name} test email`;
  const text = [
    `This is a test email from ${params.brand.name} via GatherGate (${params.backendLabel}).`,
    "",
    "Your outbound email settings are working.",
  ].join("\n");
  const html = layout({
    brand: params.brand,
    preheader: `Test email from ${params.brand.name}`,
    heading: "Outbound email is connected",
    bodyHtml: [
      p(`This is a test message sent from <strong>${escapeHtml(params.brand.name)}</strong> using <strong>${escapeHtml(params.backendLabel)}</strong>.`),
      p(`<span style="color:${MUTED};font-size:13px;">Client portal invites, 6-digit verification codes, revision notices and scheduled reminders use this configuration.</span>`),
    ].join(""),
  });
  return { subject, text, html };
}

export type OperatorTriageEmailEvent = "request.in_review" | "item.marked_na" | "request.overdue";

export interface OperatorDigestEntry {
  event: OperatorTriageEmailEvent;
  requestId: string | null;
  requestTitle: string;
  clientName: string;
  itemLabel?: string | null;
  dueAt?: string | null;
  outstandingItems?: number | null;
  submittedItems?: number | null;
  createdAt: string;
  reviewUrl: string;
}

const OPERATOR_EMAIL_FOOTER =
  "Operator triage notification from GatherGate. Sensitive client IDs, notes, and files are never included in alerts. Manage preferences in Settings &gt; Notifications.";

export function operatorTriageEmail(params: {
  brand: EmailBrand;
  event: OperatorTriageEmailEvent;
  requestTitle: string;
  clientName: string;
  reviewUrl: string;
  itemLabel?: string | null;
  dueAt?: string | null;
  outstandingItems?: number | null;
  submittedItems?: number | null;
}): RenderedEmail {
  const due = formatDue(params.dueAt);
  let subject: string;
  let heading: string;
  let preheader: string;
  let summaryText: string;
  let summaryHtml: string;
  let detailLines: string[] = [];
  let detailRowsHtml = "";

  if (params.event === "request.in_review") {
    subject = `Ready for review: ${params.requestTitle} (${params.clientName})`;
    heading = "Checklist ready for review";
    preheader = `${params.clientName} completed all required items for ${params.requestTitle}`;
    summaryText = `${params.clientName} has submitted all required items for "${params.requestTitle}" and the pack is ready for operator review.`;
    summaryHtml = p(
      `<strong>${escapeHtml(params.clientName)}</strong> has submitted all required items for <strong>${escapeHtml(params.requestTitle)}</strong> and the pack is ready for review.`
    );
    if (typeof params.submittedItems === "number") {
      detailLines.push(`Submitted items awaiting review: ${params.submittedItems}`);
      detailRowsHtml += `<tr><td style="padding:6px 0;font-size:13px;color:${MUTED};">Submitted items</td><td style="padding:6px 0;font-size:13px;font-weight:600;color:${INK};text-align:right;">${params.submittedItems}</td></tr>`;
    }
  } else if (params.event === "item.marked_na") {
    const label = params.itemLabel || "Checklist item";
    subject = `Item marked N/A: ${label} (${params.clientName})`;
    heading = "Item marked Not applicable";
    preheader = `${params.clientName} marked ${label} as Not applicable on ${params.requestTitle}`;
    summaryText = `${params.clientName} marked "${label}" as Not applicable on "${params.requestTitle}". Open GatherGate to inspect their explanation.`;
    summaryHtml = p(
      `<strong>${escapeHtml(params.clientName)}</strong> marked <strong>${escapeHtml(label)}</strong> as Not applicable on <strong>${escapeHtml(params.requestTitle)}</strong>. Open GatherGate to inspect their explanation.`
    );
    detailLines.push(`Checklist item: ${label}`);
    detailRowsHtml += `<tr><td style="padding:6px 0;font-size:13px;color:${MUTED};">Item</td><td style="padding:6px 0;font-size:13px;font-weight:600;color:${INK};text-align:right;">${escapeHtml(label)}</td></tr>`;
  } else {
    subject = `Overdue checklist: ${params.requestTitle} (${params.clientName})`;
    heading = "Checklist passed due date";
    preheader = `${params.requestTitle} for ${params.clientName} is now overdue`;
    summaryText = `"${params.requestTitle}" for ${params.clientName} has passed its due date${due ? ` (${due})` : ""} and still has items requiring attention.`;
    summaryHtml = p(
      `<strong>${escapeHtml(params.requestTitle)}</strong> for <strong>${escapeHtml(params.clientName)}</strong> has passed its due date${due ? ` (<strong>${escapeHtml(due)}</strong>)` : ""} and still has items requiring attention.`
    );
    if (due) {
      detailLines.push(`Due date: ${due}`);
      detailRowsHtml += `<tr><td style="padding:6px 0;font-size:13px;color:${MUTED};">Due date</td><td style="padding:6px 0;font-size:13px;font-weight:600;color:${INK};text-align:right;">${escapeHtml(due)}</td></tr>`;
    }
    if (typeof params.outstandingItems === "number") {
      detailLines.push(`Outstanding items: ${params.outstandingItems}`);
      detailRowsHtml += `<tr><td style="padding:6px 0;font-size:13px;color:${MUTED};">Outstanding items</td><td style="padding:6px 0;font-size:13px;font-weight:600;color:${INK};text-align:right;">${params.outstandingItems}</td></tr>`;
    }
  }

  const text = [
    summaryText,
    ...(detailLines.length > 0 ? ["", ...detailLines] : []),
    "",
    "Review in GatherGate:",
    params.reviewUrl,
    "",
    "Sensitive client IDs, notes, and files are never included in triage alerts.",
  ].join("\n");

  const tableHtml = detailRowsHtml
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;border-top:1px solid ${HAIRLINE};border-bottom:1px solid ${HAIRLINE};">${detailRowsHtml}</table>`
    : "";

  const html = layout({
    brand: params.brand,
    preheader,
    heading,
    bodyHtml: `${summaryHtml}${tableHtml}`,
    cta: { label: "Open request in GatherGate", url: params.reviewUrl },
    footerHtml: OPERATOR_EMAIL_FOOTER,
  });

  return { subject, text, html };
}

export function operatorDigestEmail(params: {
  brand: EmailBrand;
  entries: OperatorDigestEntry[];
  dashboardUrl: string;
  dateLabel: string;
}): RenderedEmail {
  const total = params.entries.length;
  const inReview = params.entries.filter((e) => e.event === "request.in_review");
  const markedNa = params.entries.filter((e) => e.event === "item.marked_na");
  const overdue = params.entries.filter((e) => e.event === "request.overdue");

  const subject = `Daily triage digest: ${total} update${total === 1 ? "" : "s"} (${params.dateLabel})`;
  const preheader = `${inReview.length} ready for review, ${markedNa.length} marked N/A, ${overdue.length} overdue`;

  const sections: Array<{ title: string; items: OperatorDigestEntry[] }> = [
    { title: "Ready for review", items: inReview },
    { title: "Items marked Not applicable", items: markedNa },
    { title: "Overdue checklists", items: overdue },
  ].filter((s) => s.items.length > 0);

  const textParts: string[] = [
    `Daily triage digest for ${params.brand.name} (${params.dateLabel})`,
    `${total} update${total === 1 ? "" : "s"} awaiting attention:`,
    "",
  ];
  for (const section of sections) {
    textParts.push(`${section.title} (${section.items.length}):`);
    for (const entry of section.items) {
      const detail =
        entry.event === "item.marked_na" && entry.itemLabel
          ? ` [Item: ${entry.itemLabel}]`
          : entry.event === "request.overdue" && typeof entry.outstandingItems === "number"
            ? ` [${entry.outstandingItems} outstanding]`
            : "";
      textParts.push(`  - ${entry.requestTitle} (${entry.clientName})${detail}`);
      textParts.push(`    ${entry.reviewUrl}`);
    }
    textParts.push("");
  }
  textParts.push(`Open dashboard: ${params.dashboardUrl}`);

  const sectionsHtml = sections
    .map((section) => {
      const rows = section.items
        .map((entry) => {
          const meta =
            entry.event === "item.marked_na" && entry.itemLabel
              ? `Item marked N/A: ${escapeHtml(entry.itemLabel)}`
              : entry.event === "request.overdue" && typeof entry.outstandingItems === "number"
                ? `${entry.outstandingItems} outstanding item${entry.outstandingItems === 1 ? "" : "s"}`
                : "All required items submitted";
          return `<tr><td style="padding:10px 0;border-top:1px solid ${HAIRLINE};font-size:14px;line-height:20px;color:${INK};">
            <a href="${escapeHtml(entry.reviewUrl)}" style="color:${INK};font-weight:600;text-decoration:none;">${escapeHtml(entry.requestTitle)}</a>
            <span style="color:${MUTED};"> (${escapeHtml(entry.clientName)})</span><br>
            <span style="font-size:12px;color:${MUTED};">${meta}</span>
          </td></tr>`;
        })
        .join("");
      return `<h2 style="margin:20px 0 8px;font-size:14px;line-height:20px;font-weight:600;color:${INK};">${escapeHtml(section.title)} (${section.items.length})</h2>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid ${HAIRLINE};">${rows}</table>`;
    })
    .join("");

  const html = layout({
    brand: params.brand,
    preheader,
    heading: `Daily triage digest (${params.dateLabel})`,
    bodyHtml: [
      p(`You have <strong>${total} triage update${total === 1 ? "" : "s"}</strong> in ${escapeHtml(params.brand.name)}:`),
      sectionsHtml,
    ].join(""),
    cta: { label: "Open GatherGate dashboard", url: params.dashboardUrl },
    footerHtml: OPERATOR_EMAIL_FOOTER,
  });

  return { subject, text: textParts.join("\n"), html };
}

export function operatorTriageTestEmail(params: {
  brand: EmailBrand;
  emailMode: string;
  dashboardUrl: string;
}): RenderedEmail {
  const modeLabel =
    params.emailMode === "daily_digest"
      ? "Daily digest"
      : params.emailMode === "instant"
        ? "Instant alerts"
        : "Operator alerts";
  const subject = `${params.brand.name}: Operator triage alerts connected`;
  const text = [
    `This is a test operator triage notification from ${params.brand.name} (${modeLabel}).`,
    "",
    "GatherGate will notify you when clients submit checklists for review, mark an item Not applicable, or miss a due date.",
    "",
    `Open dashboard: ${params.dashboardUrl}`,
  ].join("\n");
  const html = layout({
    brand: params.brand,
    preheader: `Test operator triage alert from ${params.brand.name}`,
    heading: "Operator triage alerts connected",
    bodyHtml: [
      p(`This is a test operator alert for <strong>${escapeHtml(params.brand.name)}</strong> (mode: <strong>${escapeHtml(modeLabel)}</strong>).`),
      p(`<span style="color:${MUTED};font-size:13px;">Sensitive client identifiers, notes, and uploaded files are never included in notification emails.</span>`),
    ].join(""),
    cta: { label: "Open dashboard", url: params.dashboardUrl },
    footerHtml: OPERATOR_EMAIL_FOOTER,
  });
  return { subject, text, html };
}
