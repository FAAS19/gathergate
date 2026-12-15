import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface LocaleMeta {
  code: string;
  name: string;
  nativeName: string;
  bcp47: string;
  dir: "ltr" | "rtl";
}

export type TranslationParams = Record<string, string | number>;

const DEFAULT_LOCALE = "en";
const LOCALES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "locales");

function loadManifest(): LocaleMeta[] {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, "manifest.json"), "utf8");
  const parsed = JSON.parse(raw) as LocaleMeta[];
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("locales/manifest.json must be a non-empty array");
  }
  return parsed;
}

const MANIFEST: LocaleMeta[] = loadManifest();
const META_BY_CODE = new Map<string, LocaleMeta>(MANIFEST.map((m) => [m.code, m]));
const CATALOGUES = new Map<string, Record<string, string>>();

for (const meta of MANIFEST) {
  const filePath = path.join(LOCALES_DIR, `${meta.code}.json`);
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, string>;
  CATALOGUES.set(meta.code, parsed);
}

const EN_CATALOGUE = CATALOGUES.get(DEFAULT_LOCALE);
if (!EN_CATALOGUE) {
  throw new Error('Default locale "en" is missing from locales/manifest.json');
}

export function getLocalesDir(): string {
  return LOCALES_DIR;
}

export function listLocales(): LocaleMeta[] {
  return MANIFEST.map((m) => ({ ...m }));
}

export function isSupportedLocale(code: unknown): code is string {
  return typeof code === "string" && META_BY_CODE.has(code);
}

export function getLocaleMeta(code: string | null | undefined): LocaleMeta {
  if (code && META_BY_CODE.has(code)) {
    return META_BY_CODE.get(code)!;
  }
  return META_BY_CODE.get(DEFAULT_LOCALE)!;
}

export function resolveLocale(
  requestLocale?: string | null,
  workspaceLocale?: string | null
): string {
  if (requestLocale && META_BY_CODE.has(requestLocale)) return requestLocale;
  if (workspaceLocale && META_BY_CODE.has(workspaceLocale)) return workspaceLocale;
  return DEFAULT_LOCALE;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export function t(
  locale: string | null | undefined,
  key: string,
  params?: TranslationParams
): string {
  const resolved = resolveLocale(locale);
  const catalogue = CATALOGUES.get(resolved) ?? EN_CATALOGUE!;
  const template = catalogue[key] ?? EN_CATALOGUE![key] ?? key;
  return interpolate(template, params);
}

export function tPlural(
  locale: string | null | undefined,
  baseKey: string,
  count: number,
  params?: TranslationParams
): string {
  const meta = getLocaleMeta(locale);
  const catalogue = CATALOGUES.get(meta.code) ?? EN_CATALOGUE!;
  const category = new Intl.PluralRules(meta.bcp47).select(count);
  const template =
    catalogue[`${baseKey}.${category}`] ??
    catalogue[`${baseKey}.other`] ??
    EN_CATALOGUE![`${baseKey}.${category}`] ??
    EN_CATALOGUE![`${baseKey}.other`] ??
    `${baseKey}.other`;
  return interpolate(template, { ...params, count });
}

export function formatDueDate(
  dueAt: string | null | undefined,
  locale?: string | null
): string | null {
  if (!dueAt) return null;
  const d = new Date(dueAt);
  if (Number.isNaN(d.getTime())) return null;
  const meta = getLocaleMeta(locale);
  return d.toLocaleDateString(meta.bcp47, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

export function getValidatorHintKey(validatorKey: string): string | null {
  const key = `validator.hint.${validatorKey}`;
  return Object.prototype.hasOwnProperty.call(EN_CATALOGUE, key) ? key : null;
}

export function getLocalisedValidatorHint(
  validatorKey: string,
  fallbackHint: string | undefined,
  locale?: string | null
): string | undefined {
  const hintKey = getValidatorHintKey(validatorKey);
  if (hintKey) return t(locale, hintKey);
  return fallbackHint;
}
