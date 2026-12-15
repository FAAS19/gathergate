import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import manifestJson from "@locales/manifest.json";
import enCatalogue from "@locales/en.json";

export interface LocaleMeta {
  code: string;
  name: string;
  nativeName: string;
  bcp47: string;
  dir: "ltr" | "rtl";
}

export type LocaleKey = keyof typeof enCatalogue;
export type TranslationParams = Record<string, string | number>;

const MANIFEST: LocaleMeta[] = manifestJson as LocaleMeta[];
const META_BY_CODE = new Map<string, LocaleMeta>(MANIFEST.map((m) => [m.code, m]));
const DEFAULT_LOCALE = "en";
const EN_CATALOGUE: Record<string, string> = enCatalogue;

// Lazy-load non-English catalogues so adding languages keeps the initial client bundle lean.
const LOCALE_LOADERS = import.meta.glob<Record<string, string>>(
  ["@locales/*.json", "!@locales/manifest.json", "!@locales/en.json"],
  { import: "default" }
);

const LOADED_CATALOGUES = new Map<string, Record<string, string>>([[DEFAULT_LOCALE, EN_CATALOGUE]]);

function loaderPathFor(code: string): string | undefined {
  const suffix = `/${code}.json`;
  return Object.keys(LOCALE_LOADERS).find((p) => p.endsWith(suffix));
}

export async function loadLocaleCatalogue(code: string): Promise<Record<string, string>> {
  const resolved = resolveClientLocale(code);
  const cached = LOADED_CATALOGUES.get(resolved);
  if (cached) return cached;
  const key = loaderPathFor(resolved);
  if (!key) return EN_CATALOGUE;
  const loaded = await LOCALE_LOADERS[key]();
  LOADED_CATALOGUES.set(resolved, loaded);
  return loaded;
}

export function listLocales(): LocaleMeta[] {
  return MANIFEST.map((m) => ({ ...m }));
}

export function isSupportedLocale(code: unknown): code is string {
  return typeof code === "string" && META_BY_CODE.has(code);
}

export function resolveClientLocale(code?: string | null): string {
  if (code && META_BY_CODE.has(code)) return code;
  return DEFAULT_LOCALE;
}

export function detectBrowserLocale(): string {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const candidates = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const raw of candidates) {
    if (!raw) continue;
    const exact = MANIFEST.find(
      (m) => m.code.toLowerCase() === raw.toLowerCase() || m.bcp47.toLowerCase() === raw.toLowerCase()
    );
    if (exact) return exact.code;
    const base = raw.split("-")[0]?.toLowerCase();
    const prefix = MANIFEST.find((m) => m.code.toLowerCase() === base || m.bcp47.toLowerCase().startsWith(`${base}-`));
    if (prefix) return prefix.code;
  }
  return DEFAULT_LOCALE;
}

export function getLocaleMeta(code?: string | null): LocaleMeta {
  return META_BY_CODE.get(resolveClientLocale(code)) ?? META_BY_CODE.get(DEFAULT_LOCALE)!;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

function translateFromCatalogue(
  catalogue: Record<string, string>,
  key: string,
  params?: TranslationParams
): string {
  const template = catalogue[key] ?? EN_CATALOGUE[key] ?? key;
  return interpolate(template, params);
}

function translatePluralFromCatalogue(
  meta: LocaleMeta,
  catalogue: Record<string, string>,
  baseKey: string,
  count: number,
  params?: TranslationParams
): string {
  const category = new Intl.PluralRules(meta.bcp47).select(count);
  const template =
    catalogue[`${baseKey}.${category}`] ??
    catalogue[`${baseKey}.other`] ??
    EN_CATALOGUE[`${baseKey}.${category}`] ??
    EN_CATALOGUE[`${baseKey}.other`] ??
    `${baseKey}.other`;
  return interpolate(template, { ...params, count });
}

/** Splits a translated template on `{name}` tokens and injects React nodes in locale-native order. */
export function renderRichTemplate(template: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts = template.split(/(\{[A-Za-z0-9_]+\})/g);
  return parts.map((part, idx) => {
    const match = /^\{([A-Za-z0-9_]+)\}$/.exec(part);
    if (match && Object.prototype.hasOwnProperty.call(nodes, match[1])) {
      return <Fragment key={idx}>{nodes[match[1]]}</Fragment>;
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

/** Uses first space-separated token for Latin names, keeping full name intact for CJK/no-space names. */
export function formatGreetingName(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "";
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(trimmed)) {
    return trimmed;
  }
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

export const API_ERROR_CODE_TO_KEY: Record<string, LocaleKey> = {
  PAYLOAD_TOO_LARGE: "error.payloadTooLarge",
  LINK_INVALID: "error.linkInvalid",
  LINK_EXPIRED: "error.linkExpired",
  NOT_FOUND: "error.notFound",
  OTP_RATE_LIMIT: "error.otpRateLimit",
  OTP_NOT_REQUIRED: "error.otpNotRequired",
  OTP_SEND_FAILED: "error.otpSendFailed",
  OTP_VERIFY_RATE_LIMIT: "error.otpVerifyRateLimit",
  OTP_EXPIRED: "error.otpExpired",
  OTP_TOO_MANY_ATTEMPTS: "error.otpTooManyAttempts",
  OTP_INCORRECT: "error.otpIncorrect",
  CHECKLIST_CLOSED: "error.checklistClosed",
  EMAIL_VERIFICATION_REQUIRED: "error.emailVerificationRequired",
  ITEM_NOT_FOUND: "error.itemNotFound",
  ITEM_LOCKED: "error.itemLocked",
  CONFIRM_CHECKBOX_REQUIRED: "error.confirmCheckboxRequired",
  VALUE_TOO_LONG: "error.valueTooLong",
  INVALID_VALUE: "error.invalidValue",
  UPLOAD_RATE_LIMIT: "error.uploadRateLimit",
  INVALID_MULTIPART: "error.invalidMultipart",
  NO_FILE_CHOSEN: "error.noFileChosen",
  SINGLE_FILE_ONLY: "error.singleFileOnly",
  TOO_MANY_FILES: "error.tooManyFiles",
  FILE_EXCEEDS_MAX_SIZE: "error.fileExceedsMaxSize",
  STORAGE_LIMIT_REACHED: "error.storageLimitReached",
  FILE_TYPE_VERIFICATION_FAILED: "error.fileTypeVerificationFailed",
  NOTE_TOO_LONG: "error.noteTooLong",
  NA_REASON_REQUIRED: "error.naReasonRequired",
  FILE_NOT_FOUND: "error.fileNotFound",
  NETWORK_LOST: "error.networkLost",
  REQUEST_FAILED: "error.requestFailed",
  UPLOAD_FAILED: "error.uploadFailed",
};

export interface PortalI18nContextValue {
  locale: string;
  meta: LocaleMeta;
  t: (key: LocaleKey, params?: TranslationParams) => string;
  tRaw: (key: string, params?: TranslationParams) => string;
  tPlural: (baseKey: string, count: number, params?: TranslationParams) => string;
  tRich: (key: LocaleKey, nodes: Record<string, ReactNode>) => ReactNode;
  formatDue: (iso: string | null | undefined, style?: "short" | "long") => string | null;
  formatDateTime: (iso: string) => string;
  formatBytes: (bytes: number) => string;
  translateApiError: (
    err: { message?: string; code?: string; params?: TranslationParams } | unknown,
    fallbackKey: LocaleKey
  ) => string;
  translateValidatorHint: (validatorKey: string, fallbackHint?: string | null) => string | undefined;
}

function buildContextValue(locale: string, catalogue: Record<string, string>): PortalI18nContextValue {
  const meta = getLocaleMeta(locale);
  const tRaw = (key: string, params?: TranslationParams) => translateFromCatalogue(catalogue, key, params);
  const t = (key: LocaleKey, params?: TranslationParams) => tRaw(key, params);
  const tPlural = (baseKey: string, count: number, params?: TranslationParams) =>
    translatePluralFromCatalogue(meta, catalogue, baseKey, count, params);
  const tRich = (key: LocaleKey, nodes: Record<string, ReactNode>) =>
    renderRichTemplate(catalogue[key] ?? EN_CATALOGUE[key] ?? key, nodes);

  const formatDue = (iso: string | null | undefined, style: "short" | "long" = "long") => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString(meta.bcp47, {
      ...(style === "long"
        ? { weekday: "long", day: "numeric", month: "long" }
        : { day: "numeric", month: "short" }),
      timeZone: "UTC",
    });
  };

  const formatDateTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(meta.bcp47, { dateStyle: "medium", timeStyle: "short" });
  };

  const formatBytes = (bytes: number) => {
    const fmt = (n: number, digits: number) =>
      new Intl.NumberFormat(meta.bcp47, {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(n);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${fmt(bytes / 1024, 1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${fmt(bytes / (1024 * 1024), 1)} MB`;
    return `${fmt(bytes / (1024 * 1024 * 1024), 2)} GB`;
  };

  const translateApiError = (
    err: { message?: string; code?: string; params?: TranslationParams } | unknown,
    fallbackKey: LocaleKey
  ) => {
    if (err && typeof err === "object") {
      const e = err as { message?: string; code?: string; params?: TranslationParams };
      if (e.code) {
        const mappedKey = API_ERROR_CODE_TO_KEY[e.code];
        if (mappedKey) return t(mappedKey, e.params);
        if (Object.prototype.hasOwnProperty.call(EN_CATALOGUE, e.code)) {
          return tRaw(e.code, e.params);
        }
      }
      if (typeof e.message === "string" && e.message.trim()) {
        return e.message;
      }
    }
    return t(fallbackKey);
  };

  const translateValidatorHint = (validatorKey: string, fallbackHint?: string | null) => {
    const hintKey = `validator.hint.${validatorKey}`;
    if (Object.prototype.hasOwnProperty.call(EN_CATALOGUE, hintKey)) {
      return tRaw(hintKey);
    }
    return fallbackHint ?? undefined;
  };

  return {
    locale: meta.code,
    meta,
    t,
    tRaw,
    tPlural,
    tRich,
    formatDue,
    formatDateTime,
    formatBytes,
    translateApiError,
    translateValidatorHint,
  };
}

const DEFAULT_CONTEXT = buildContextValue(DEFAULT_LOCALE, EN_CATALOGUE);
const PortalI18nContext = createContext<PortalI18nContextValue>(DEFAULT_CONTEXT);

export function PortalI18nProvider({
  locale,
  children,
}: {
  locale?: string | null;
  children: ReactNode;
}) {
  const resolved = resolveClientLocale(locale);
  const [catalogue, setCatalogue] = useState<Record<string, string>>(
    () => LOADED_CATALOGUES.get(resolved) ?? EN_CATALOGUE
  );

  useEffect(() => {
    let active = true;
    const cached = LOADED_CATALOGUES.get(resolved);
    if (cached) {
      setCatalogue(cached);
    } else {
      void loadLocaleCatalogue(resolved).then((loaded) => {
        if (active) setCatalogue(loaded);
      });
    }
    return () => {
      active = false;
    };
  }, [resolved]);

  const value = useMemo(() => buildContextValue(resolved, catalogue), [resolved, catalogue]);

  useEffect(() => {
    const prevLang = document.documentElement.lang;
    const prevDir = document.documentElement.dir;
    document.documentElement.lang = value.meta.bcp47;
    document.documentElement.dir = value.meta.dir;
    return () => {
      document.documentElement.lang = prevLang;
      document.documentElement.dir = prevDir;
    };
  }, [value.meta.bcp47, value.meta.dir]);

  return <PortalI18nContext.Provider value={value}>{children}</PortalI18nContext.Provider>;
}

export function usePortalI18n(): PortalI18nContextValue {
  return useContext(PortalI18nContext);
}
