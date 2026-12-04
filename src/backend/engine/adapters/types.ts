/**
 * SPECTRA Anti-Piracy Intelligence & Evidence Platform
 * Modular Source Adapter Framework — Interfaces & Protocols
 */

import { PipelineStatus, CandidateClassification } from '../../types.js';
import { parseIso8601DurationSec } from '../sourceAdapters.js';

export interface StandardizedContentHints {
  seriesTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeLabel?: string;
  formatLabel?: string;
}

/**
 * Search and discovery provenance metadata.
 * STRICTLY SEPARATE from candidate content identity and MUST NEVER influence relevance scoring.
 */
export interface StandardizedDiscoveryProvenance {
  providerId?: string;
  providerName?: string;
  searchQuery?: string;
  seedSource?: string;
  configuredSource?: string;
  discoveryRank?: number;
  redirected?: boolean;
  embedIframeSrc?: string;
  providers?: string[];
  providerRecords?: StandardizedDiscoveryProvenance[];
}

export interface StandardizedMetadataConflictEntry {
  value: string | number | boolean;
  provider?: string;
}

/**
 * Universal, backward-compatible, content-type-agnostic candidate metadata contract.
 * All fields are optional and must reflect real observed provider/page data only
 * (never hardcoded or fabricated values).
 */
export interface StandardizedCandidateMetadata {
  // Core Candidate Identity & Context (provenance-free)
  platformVideoId?: string;
  canonicalTitle?: string;
  description?: string;
  uploader?: string;
  uploaderUrl?: string;
  uploaderVerified?: boolean;

  // Observed Technical & Media Attributes
  durationSec?: number;
  resolution?: string;
  qualityTags?: string[];
  thumbnailUrl?: string;
  isLive?: boolean;
  language?: string;
  tags?: string[];

  // Temporal & Engagement Signals
  publishedAt?: string;
  publishedDateRaw?: string;
  releaseYear?: number;
  viewCount?: number;

  // Optional Structured Content Hints (episodic, format, etc.)
  contentHints?: StandardizedContentHints;

  // Discovery Provenance (STRICTLY EXCLUDED from relevance scoring)
  provenance?: StandardizedDiscoveryProvenance;

  // Conservative record of conflicting non-empty values observed across multiple providers
  conflictingValues?: Record<string, StandardizedMetadataConflictEntry[]>;
}

const DEFAULT_MAX_DESCRIPTION_LENGTH = 1000;
const MAX_QUALITY_TAGS = 15;
const MAX_TAGS = 30;
const MIN_VALID_YEAR = 1900;

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripHtmlAndCleanText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = decodeHtmlEntities(
    raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return undefined;
}

function normalizeResolution(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = raw.trim().match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
  if (!match) return undefined;
  const w = parseInt(match[1], 10);
  const h = parseInt(match[2], 10);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined;
  return `${w}x${h}`;
}

function normalizeYear(raw: unknown): number | undefined {
  const maxValidYear = new Date().getUTCFullYear() + 2;
  let yr: number | undefined;
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    yr = raw;
  } else if (typeof raw === 'string' && /^\s*\d{4}\s*$/.test(raw)) {
    yr = parseInt(raw.trim(), 10);
  }
  if (yr === undefined || !Number.isFinite(yr) || yr < MIN_VALID_YEAR || yr > maxValidYear) {
    return undefined;
  }
  return yr;
}

function normalizePublishedAt(raw: unknown): string | undefined {
  const maxValidYear = new Date().getUTCFullYear() + 2;
  let date: Date | null = null;
  if (raw instanceof Date) {
    date = raw;
  } else if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Support Unix seconds (10 digits) or Unix milliseconds (13 digits)
    const ms = raw < 1e12 ? raw * 1000 : raw;
    date = new Date(ms);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    // Reject relative dates like "3 weeks ago" or plain malformed strings that Date.parse might misinterpret
    if (!/^\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?(?:[T\s].*)?$|^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|^[A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}/.test(trimmed)) {
      return undefined;
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isNaN(parsedMs)) {
      date = new Date(parsedMs);
    }
  }
  if (!date || Number.isNaN(date.getTime())) return undefined;
  const yr = date.getUTCFullYear();
  if (yr < MIN_VALID_YEAR || yr > maxValidYear) return undefined;
  return date.toISOString();
}

function normalizeNonNegativeInt(raw: unknown, opts?: { min?: number; max?: number }): number | undefined {
  const min = opts?.min ?? 0;
  const max = opts?.max ?? Number.MAX_SAFE_INTEGER;
  let val: number | undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    val = Math.floor(raw);
  } else if (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw)) {
    val = parseInt(raw.trim(), 10);
  }
  if (val === undefined || !Number.isFinite(val) || val < min || val > max) {
    return undefined;
  }
  return val;
}

function normalizeStringList(raw: unknown, maxItems: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const cleaned = stripHtmlAndCleanText(entry);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

function truncateCleanly(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength).trimEnd();
  return sliced;
}

/**
 * Parses a video/audio duration value into positive seconds.
 * Reuses parseIso8601DurationSec() from sourceAdapters.ts and enforces strict guards
 * against invalid, zero, negative, non-finite, or malformed inputs.
 *
 * Supported formats:
 * - Numeric seconds: 230, 230.44
 * - Numeric strings: "230", "230.44"
 * - Colon formats: "3:50", "03:50", "1:42:15", "01:42:15"
 * - ISO-8601 durations: "PT3M50S", "PT1H42M15S", "P1DT2H"
 */
export function parseDurationToSeconds(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== 'number' && typeof raw !== 'string') return undefined;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return undefined;
    return parseIso8601DurationSec(raw);
  }

  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Reject negative numbers or invalid strings upfront
  if (trimmed.startsWith('-')) return undefined;

  // Validate colon-separated durations strictly (seconds < 60, and minutes < 60 when hours present)
  if (trimmed.includes(':')) {
    const colonParts = trimmed.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.(\d+))?$/);
    if (!colonParts) return undefined;
    const hasHours = colonParts[1] !== undefined;
    const hours = parseInt(colonParts[1] || '0', 10);
    const mins = parseInt(colonParts[2], 10);
    const secs = parseInt(colonParts[3], 10);
    const frac = colonParts[4] ? parseFloat(`0.${colonParts[4]}`) : 0;
    if (secs >= 60 || (hasHours && mins >= 60)) return undefined;
    const total = hours * 3600 + mins * 60 + secs + frac;
    return Number.isFinite(total) && total > 0 ? total : undefined;
  }

  // Delegate numeric strings and ISO-8601 durations to the shared parser
  const parsed = parseIso8601DurationSec(trimmed);
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Normalizes uploader / channel / creator metadata from either a string or string array.
 * Rejects empty, null, undefined, or non-string values safely.
 */
export function normalizeUploader(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'string') {
    return stripHtmlAndCleanText(raw);
  }
  if (Array.isArray(raw)) {
    const seen = new Set<string>();
    const parts: string[] = [];
    for (const item of raw) {
      const cleaned = stripHtmlAndCleanText(item);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(cleaned);
    }
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
  return undefined;
}

function normalizeProvenance(raw: unknown): StandardizedDiscoveryProvenance | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, any>;
  const out: StandardizedDiscoveryProvenance = {};

  const providerId = stripHtmlAndCleanText(src.providerId);
  if (providerId) out.providerId = providerId;

  const providerName = stripHtmlAndCleanText(src.providerName);
  if (providerName) out.providerName = providerName;

  const searchQuery = stripHtmlAndCleanText(src.searchQuery);
  if (searchQuery) out.searchQuery = searchQuery;

  const seedSource = normalizeHttpUrl(src.seedSource);
  if (seedSource) out.seedSource = seedSource;

  const configuredSource = normalizeHttpUrl(src.configuredSource);
  if (configuredSource) out.configuredSource = configuredSource;

  const discoveryRank = normalizeNonNegativeInt(src.discoveryRank, { min: 1 });
  if (discoveryRank !== undefined) out.discoveryRank = discoveryRank;

  if (typeof src.redirected === 'boolean') {
    out.redirected = src.redirected;
  }

  const embedIframeSrc = normalizeHttpUrl(src.embedIframeSrc);
  if (embedIframeSrc) out.embedIframeSrc = embedIframeSrc;

  const providers = normalizeStringList(src.providers, 20);
  if (providers) out.providers = providers;

  if (Array.isArray(src.providerRecords)) {
    const normalizedRecords = src.providerRecords
      .map((rec: unknown) => {
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return undefined;
        const { providerRecords: _nested, ...flat } = rec as Record<string, any>;
        return normalizeProvenance(flat);
      })
      .filter((r): r is StandardizedDiscoveryProvenance => Boolean(r));
    if (normalizedRecords.length > 0) {
      out.providerRecords = normalizedRecords;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeContentHints(raw: unknown): StandardizedContentHints | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, any>;
  const out: StandardizedContentHints = {};

  const seriesTitle = stripHtmlAndCleanText(src.seriesTitle);
  if (seriesTitle) out.seriesTitle = seriesTitle;

  const seasonNumber = normalizeNonNegativeInt(src.seasonNumber, { min: 1, max: 100 });
  if (seasonNumber !== undefined) out.seasonNumber = seasonNumber;

  const episodeNumber = normalizeNonNegativeInt(src.episodeNumber, { min: 0, max: 2000 });
  if (episodeNumber !== undefined) out.episodeNumber = episodeNumber;

  const episodeLabel = stripHtmlAndCleanText(src.episodeLabel);
  if (episodeLabel) out.episodeLabel = episodeLabel;

  const formatLabel = stripHtmlAndCleanText(src.formatLabel);
  if (formatLabel) out.formatLabel = formatLabel;

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Safely normalizes raw or partial metadata into a clean StandardizedCandidateMetadata object.
 * - Trims strings, strips HTML tags and decodes HTML entities from descriptions/text fields.
 * - Caps description length (default 1000 chars).
 * - Validates URLs, dates, years, numbers, resolutions, and durations.
 * - Preserves explicit boolean false values.
 * - Never invents missing values.
 */
export function normalizeStandardizedMetadata(
  input: Record<string, any> | StandardizedCandidateMetadata | null | undefined,
  options: { maxDescriptionLength?: number } = {}
): StandardizedCandidateMetadata {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }

  const src = input as Record<string, any>;
  const maxDescLen = options.maxDescriptionLength ?? DEFAULT_MAX_DESCRIPTION_LENGTH;
  const out: StandardizedCandidateMetadata = {};

  const platformVideoId = stripHtmlAndCleanText(src.platformVideoId);
  if (platformVideoId) out.platformVideoId = platformVideoId;

  const canonicalTitle = stripHtmlAndCleanText(src.canonicalTitle);
  if (canonicalTitle) out.canonicalTitle = canonicalTitle;

  const rawDesc = stripHtmlAndCleanText(src.description);
  if (rawDesc) {
    const capped = truncateCleanly(rawDesc, maxDescLen);
    if (capped) out.description = capped;
  }

  const uploader = normalizeUploader(src.uploader);
  if (uploader) out.uploader = uploader;

  const uploaderUrl = normalizeHttpUrl(src.uploaderUrl);
  if (uploaderUrl) out.uploaderUrl = uploaderUrl;

  if (typeof src.uploaderVerified === 'boolean') {
    out.uploaderVerified = src.uploaderVerified;
  }

  const durationSec = parseDurationToSeconds(src.durationSec);
  if (durationSec !== undefined) out.durationSec = durationSec;

  const resolution = normalizeResolution(src.resolution);
  if (resolution) out.resolution = resolution;

  const qualityTags = normalizeStringList(src.qualityTags, MAX_QUALITY_TAGS);
  if (qualityTags) out.qualityTags = qualityTags;

  const thumbnailUrl = normalizeHttpUrl(src.thumbnailUrl);
  if (thumbnailUrl) out.thumbnailUrl = thumbnailUrl;

  if (typeof src.isLive === 'boolean') {
    out.isLive = src.isLive;
  }

  const language = stripHtmlAndCleanText(src.language);
  if (language) out.language = language;

  const tags = normalizeStringList(src.tags, MAX_TAGS);
  if (tags) out.tags = tags;

  const publishedAt = normalizePublishedAt(src.publishedAt);
  if (publishedAt) out.publishedAt = publishedAt;

  const publishedDateRaw = stripHtmlAndCleanText(src.publishedDateRaw);
  if (publishedDateRaw) out.publishedDateRaw = publishedDateRaw;

  const releaseYear = normalizeYear(src.releaseYear);
  if (releaseYear !== undefined) out.releaseYear = releaseYear;

  const viewCount = normalizeNonNegativeInt(src.viewCount, { min: 0 });
  if (viewCount !== undefined) out.viewCount = viewCount;

  const contentHints = normalizeContentHints(src.contentHints);
  if (contentHints) out.contentHints = contentHints;

  const provenance = normalizeProvenance(src.provenance);
  if (provenance) out.provenance = provenance;

  if (src.conflictingValues && typeof src.conflictingValues === 'object' && !Array.isArray(src.conflictingValues)) {
    const cleanedConflicts: Record<string, StandardizedMetadataConflictEntry[]> = {};
    for (const [field, entries] of Object.entries(src.conflictingValues)) {
      if (!Array.isArray(entries)) continue;
      const validEntries: StandardizedMetadataConflictEntry[] = [];
      for (const e of entries) {
        if (!e || typeof e !== 'object') continue;
        const val = (e as any).value;
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          const prov = stripHtmlAndCleanText((e as any).provider);
          validEntries.push(prov ? { value: val, provider: prov } : { value: val });
        }
      }
      if (validEntries.length > 0) {
        cleanedConflicts[field] = validEntries;
      }
    }
    if (Object.keys(cleanedConflicts).length > 0) {
      out.conflictingValues = cleanedConflicts;
    }
  }

  return out;
}

function getProviderLabel(meta: StandardizedCandidateMetadata): string | undefined {
  return meta.provenance?.providerName || meta.provenance?.providerId || meta.provenance?.providers?.[0];
}

function recordConflict(
  conflicts: Record<string, StandardizedMetadataConflictEntry[]>,
  field: string,
  primaryVal: string | number | boolean,
  primaryProvider: string | undefined,
  incomingVal: string | number | boolean,
  incomingProvider: string | undefined
): void {
  const existing = conflicts[field] ? [...conflicts[field]] : [];
  const addUnique = (value: string | number | boolean, provider?: string) => {
    const dup = existing.some(
      e =>
        (typeof e.value === 'string' && typeof value === 'string'
          ? e.value.toLowerCase() === value.toLowerCase()
          : e.value === value) &&
        (e.provider || '') === (provider || '')
    );
    if (!dup) {
      existing.push(provider ? { value, provider } : { value });
    }
  };
  addUnique(primaryVal, primaryProvider);
  addUnique(incomingVal, incomingProvider);
  conflicts[field] = existing;
}

function mergeProvenanceObjects(
  primary?: StandardizedDiscoveryProvenance,
  incoming?: StandardizedDiscoveryProvenance
): StandardizedDiscoveryProvenance | undefined {
  if (!primary && !incoming) return undefined;
  if (!primary) return { ...incoming };
  if (!incoming) return { ...primary };

  const providerSet = new Set<string>();
  const addProv = (p?: string) => {
    if (p && p.trim()) providerSet.add(p.trim());
  };
  addProv(primary.providerName || primary.providerId);
  for (const p of primary.providers || []) addProv(p);
  addProv(incoming.providerName || incoming.providerId);
  for (const p of incoming.providers || []) addProv(p);

  const flattenRecord = (p: StandardizedDiscoveryProvenance): StandardizedDiscoveryProvenance => {
    const { providerRecords: _pr, providers: _ps, ...rest } = p;
    return rest;
  };

  const recordList: StandardizedDiscoveryProvenance[] = [];
  const seenKeys = new Set<string>();
  const pushRecord = (rec: StandardizedDiscoveryProvenance) => {
    if (Object.keys(rec).length === 0) return;
    const key = JSON.stringify(rec);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      recordList.push(rec);
    }
  };

  if (primary.providerRecords?.length) {
    primary.providerRecords.forEach(pushRecord);
  } else {
    pushRecord(flattenRecord(primary));
  }
  if (incoming.providerRecords?.length) {
    incoming.providerRecords.forEach(pushRecord);
  } else {
    pushRecord(flattenRecord(incoming));
  }

  const merged: StandardizedDiscoveryProvenance = {
    providerId: primary.providerId ?? incoming.providerId,
    providerName: primary.providerName ?? incoming.providerName,
    searchQuery: primary.searchQuery ?? incoming.searchQuery,
    seedSource: primary.seedSource ?? incoming.seedSource,
    configuredSource: primary.configuredSource ?? incoming.configuredSource,
    discoveryRank: primary.discoveryRank ?? incoming.discoveryRank,
    embedIframeSrc: primary.embedIframeSrc ?? incoming.embedIframeSrc
  };

  if (primary.redirected === true || incoming.redirected === true) {
    merged.redirected = true;
  } else if (primary.redirected === false || incoming.redirected === false) {
    merged.redirected = false;
  }

  if (providerSet.size > 0) {
    merged.providers = Array.from(providerSet);
  }
  if (recordList.length > 1) {
    merged.providerRecords = recordList;
  }

  // Strip undefined keys for clean serialization
  for (const k of Object.keys(merged) as Array<keyof StandardizedDiscoveryProvenance>) {
    if (merged[k] === undefined) {
      delete merged[k];
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Merges two StandardizedCandidateMetadata objects conservatively:
 * - Preserves richer observed metadata without overwriting valid fields with undefined/empty values.
 * - Preserves explicit boolean false values.
 * - Preserves isLive: true if either provider reports live status.
 * - Retains provenance from both providers and records conflicting scalar values conservatively.
 */
export function mergeStandardizedMetadata(
  primary?: StandardizedCandidateMetadata | null,
  incoming?: StandardizedCandidateMetadata | null
): StandardizedCandidateMetadata {
  const a = normalizeStandardizedMetadata(primary);
  const b = normalizeStandardizedMetadata(incoming);

  const aHasKeys = Object.keys(a).length > 0;
  const bHasKeys = Object.keys(b).length > 0;
  if (!aHasKeys && !bHasKeys) return {};
  if (!aHasKeys) return b;
  if (!bHasKeys) return a;

  const provA = getProviderLabel(a);
  const provB = getProviderLabel(b);
  const conflicts: Record<string, StandardizedMetadataConflictEntry[]> = {};

  // Seed with any prior conflicts
  for (const sourceConflicts of [a.conflictingValues, b.conflictingValues]) {
    if (!sourceConflicts) continue;
    for (const [k, entries] of Object.entries(sourceConflicts)) {
      conflicts[k] = conflicts[k] ? [...conflicts[k], ...entries] : [...entries];
    }
  }

  const merged: StandardizedCandidateMetadata = {};

  const mergeStringField = (
    key: 'platformVideoId' | 'canonicalTitle' | 'uploader' | 'uploaderUrl' | 'resolution' | 'thumbnailUrl' | 'language' | 'publishedAt' | 'publishedDateRaw'
  ) => {
    const va = a[key];
    const vb = b[key];
    if (va !== undefined && vb === undefined) {
      merged[key] = va;
    } else if (va === undefined && vb !== undefined) {
      merged[key] = vb;
    } else if (va !== undefined && vb !== undefined) {
      if (va.toLowerCase() === vb.toLowerCase()) {
        merged[key] = va;
      } else {
        // Conservative retention of primary value + conflict record with provider provenance
        merged[key] = va;
        recordConflict(conflicts, key, va, provA, vb, provB);
      }
    }
  };

  mergeStringField('platformVideoId');
  mergeStringField('canonicalTitle');
  mergeStringField('uploader');
  mergeStringField('uploaderUrl');
  mergeStringField('resolution');
  mergeStringField('thumbnailUrl');
  mergeStringField('language');
  mergeStringField('publishedAt');
  mergeStringField('publishedDateRaw');

  // Description: upgrade cleanly if incoming is an untruncated expansion of primary; otherwise keep conservative + record conflict
  if (a.description !== undefined && b.description === undefined) {
    merged.description = a.description;
  } else if (a.description === undefined && b.description !== undefined) {
    merged.description = b.description;
  } else if (a.description !== undefined && b.description !== undefined) {
    const aNorm = a.description.replace(/(?:\.\.\.|…)+$/, '').trim().toLowerCase();
    const bNorm = b.description.replace(/(?:\.\.\.|…)+$/, '').trim().toLowerCase();
    if (aNorm === bNorm) {
      merged.description = a.description.length >= b.description.length ? a.description : b.description;
    } else if (aNorm.length >= 12 && b.description.toLowerCase().startsWith(aNorm)) {
      merged.description = b.description;
    } else if (bNorm.length >= 12 && a.description.toLowerCase().startsWith(bNorm)) {
      merged.description = a.description;
    } else {
      merged.description = a.description;
      recordConflict(conflicts, 'description', a.description, provA, b.description, provB);
    }
  }

  // Numeric fields
  const mergeNumberField = (key: 'durationSec' | 'releaseYear' | 'viewCount') => {
    const va = a[key];
    const vb = b[key];
    if (va !== undefined && vb === undefined) {
      merged[key] = va;
    } else if (va === undefined && vb !== undefined) {
      merged[key] = vb;
    } else if (va !== undefined && vb !== undefined) {
      if (va === vb) {
        merged[key] = va;
      } else {
        merged[key] = va;
        recordConflict(conflicts, key, va, provA, vb, provB);
      }
    }
  };

  mergeNumberField('durationSec');
  mergeNumberField('releaseYear');
  mergeNumberField('viewCount');

  // Booleans: preserve explicit false; for isLive, preserve true if either provider supplies it
  if (a.isLive === true || b.isLive === true) {
    merged.isLive = true;
    if (a.isLive === false || b.isLive === false) {
      recordConflict(conflicts, 'isLive', a.isLive as boolean, provA, b.isLive as boolean, provB);
    }
  } else if (a.isLive === false || b.isLive === false) {
    merged.isLive = false;
  }

  if (a.uploaderVerified !== undefined && b.uploaderVerified === undefined) {
    merged.uploaderVerified = a.uploaderVerified;
  } else if (a.uploaderVerified === undefined && b.uploaderVerified !== undefined) {
    merged.uploaderVerified = b.uploaderVerified;
  } else if (a.uploaderVerified !== undefined && b.uploaderVerified !== undefined) {
    merged.uploaderVerified = a.uploaderVerified;
    if (a.uploaderVerified !== b.uploaderVerified) {
      recordConflict(conflicts, 'uploaderVerified', a.uploaderVerified, provA, b.uploaderVerified, provB);
    }
  }

  // String array unions
  const combinedQuality = normalizeStringList([...(a.qualityTags || []), ...(b.qualityTags || [])], MAX_QUALITY_TAGS);
  if (combinedQuality) merged.qualityTags = combinedQuality;

  const combinedTags = normalizeStringList([...(a.tags || []), ...(b.tags || [])], MAX_TAGS);
  if (combinedTags) merged.tags = combinedTags;

  // Nested contentHints merge
  if (a.contentHints || b.contentHints) {
    const ha = a.contentHints || {};
    const hb = b.contentHints || {};
    const mergedHints: StandardizedContentHints = {};

    const mergeHintStr = (k: 'seriesTitle' | 'episodeLabel' | 'formatLabel') => {
      if (ha[k] !== undefined && hb[k] === undefined) mergedHints[k] = ha[k];
      else if (ha[k] === undefined && hb[k] !== undefined) mergedHints[k] = hb[k];
      else if (ha[k] !== undefined && hb[k] !== undefined) {
        mergedHints[k] = ha[k];
        if (ha[k]!.toLowerCase() !== hb[k]!.toLowerCase()) {
          recordConflict(conflicts, `contentHints.${k}`, ha[k]!, provA, hb[k]!, provB);
        }
      }
    };
    const mergeHintNum = (k: 'seasonNumber' | 'episodeNumber') => {
      if (ha[k] !== undefined && hb[k] === undefined) mergedHints[k] = ha[k];
      else if (ha[k] === undefined && hb[k] !== undefined) mergedHints[k] = hb[k];
      else if (ha[k] !== undefined && hb[k] !== undefined) {
        mergedHints[k] = ha[k];
        if (ha[k] !== hb[k]) {
          recordConflict(conflicts, `contentHints.${k}`, ha[k]!, provA, hb[k]!, provB);
        }
      }
    };

    mergeHintStr('seriesTitle');
    mergeHintNum('seasonNumber');
    mergeHintNum('episodeNumber');
    mergeHintStr('episodeLabel');
    mergeHintStr('formatLabel');

    if (Object.keys(mergedHints).length > 0) {
      merged.contentHints = mergedHints;
    }
  }

  // Provenance merge (always retains both providers)
  const mergedProvenance = mergeProvenanceObjects(a.provenance, b.provenance);
  if (mergedProvenance) {
    merged.provenance = mergedProvenance;
  }

  if (Object.keys(conflicts).length > 0) {
    merged.conflictingValues = conflicts;
  }

  return merged;
}

export interface DiscoveredItem {
  url: string;
  mediaUrl?: string;
  sourceType?: 'configured_website' | 'frame_search' | 'title_search' | 'candidate_expansion' | string;
  matchedContentId?: string;
  matchMethod?: string;
  originalUrl?: string;
  finalUrl?: string;
  finalDomain?: string;
  referringPage?: string;
  matchedKeywords?: string[];
  crawlStatus?: string;
  candidateClassification?: CandidateClassification;
  title: string;
  platform: string;
  sourceCategory: 'YOUTUBE' | 'STREAMING_SERVICE' | 'SUSPECTED_PIRACY' | 'PUBLIC_PLATFORM' | 'EMBEDDED_PLAYER' | 'DIRECT_STREAM' | 'OTHER';
  assetKind: 'DISCOVERED_PAGE' | 'VERIFIED_VIDEO_ASSET' | 'VIDEO_ASSET' | 'ARTICLE' | 'IMAGE' | 'GENERAL_WEBPAGE';
  suggestedType: 'HLS_M3U8' | 'MP4' | 'WEBM' | 'HTML_PLAYER' | 'DASH_MPD' | 'UNKNOWN';
  domain: string;
  isLive?: boolean;
  relevanceScore?: number;
  metadata?: Record<string, any>;
  standardizedMetadata?: StandardizedCandidateMetadata;
}

export interface AdapterDiagnostic {
  adapterId: string;
  adapterName: string;
  sourceCategory: string;
  status: 'LIVE_OK' | 'NO_RESULTS' | 'BLOCKED' | 'RATE_LIMITED' | 'REQUIRES_API_KEY' | 'NETWORK_ERROR';
  candidatesFound: number;
  message: string;
  requiresCredentials?: boolean;
  executedQueries?: string[];
  httpStatus?: number;
  providerUsed?: string;
}

export interface MediaAcquisitionResult {
  accessible: boolean;
  pipelineStatus: PipelineStatus;
  httpStatus: number;
  latencyMs: number;
  mediaType: 'HLS_M3U8' | 'MP4' | 'WEBM' | 'HTML_PLAYER' | 'DASH_MPD' | 'UNKNOWN';
  resolvedMediaUrl?: string; // e.g. direct .m3u8, .mpd, or .mp4 extracted from embedded player
  finalUrl?: string; // final resolved URL after HTTP redirects
  finalDomain?: string; // final resolved domain after HTTP redirects
  redirected?: boolean;
  crawlStatus?: string;
  candidateClassification?: CandidateClassification;
  pageTitle?: string;
  platform?: string;
  resolution?: string;
  durationSec?: number;
  drmScheme?: string; // 'Widevine' | 'PlayReady' | 'FairPlay' | 'None'
  headers: Record<string, string>;
  technicalLogs: string[];
  extractionNotice?: string;
  standardizedMetadata?: StandardizedCandidateMetadata;
}

export interface SourceAdapter {
  id: string;
  name: string;
  description: string;
  sourceCategory: 'YOUTUBE' | 'STREAMING_SERVICE' | 'SUSPECTED_PIRACY' | 'PUBLIC_PLATFORM' | 'EMBEDDED_PLAYER' | 'DIRECT_STREAM' | 'OTHER';
  canHandle(url: string): boolean;
  discover?(query: string, options: { maxResults?: number; page?: number; referenceTitle?: string; keywordCombinations?: string[]; seedSources?: string[] }): Promise<DiscoveredItem[]>;
  getLastDiagnostic?(): AdapterDiagnostic | null;
  acquireAndProbe(targetUrl: string, options?: { timeoutMs?: number }): Promise<MediaAcquisitionResult>;
}
