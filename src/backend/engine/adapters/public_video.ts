/**
 * SPECTRA Source Adapter: Public Video Platforms & Digital Archives
 * Supports Dailymotion Public API and Internet Archive (archive.org) Search & Metadata APIs.
 * Keeps Dailymotion and Internet Archive extraction paths strictly separate.
 * Never fabricates video IDs, durations, resolutions, thumbnails, or nonexistent URLs.
 */

import {
  SourceAdapter,
  DiscoveredItem,
  MediaAcquisitionResult,
  AdapterDiagnostic,
  StandardizedCandidateMetadata,
  parseDurationToSeconds,
  normalizeUploader,
  normalizeStandardizedMetadata,
  mergeStandardizedMetadata
} from './types.js';
import { YouTubeAdapter } from './youtube.js';
import { CandidateResearchEngine } from '../candidateResearch.js';

const DAILYMOTION_SEARCH_FIELDS = [
  'id',
  'title',
  'url',
  'description',
  'duration',
  'created_time',
  'owner.screenname',
  'owner.username',
  'owner.url',
  'owner.verified',
  'thumbnail_url',
  'thumbnail_720_url',
  'thumbnail_480_url',
  'thumbnail_360_url',
  'thumbnail_240_url',
  'views_total',
  'language',
  'tags',
  'onair',
  'mode',
  'channel',
  'available_formats'
].join(',');

const INTERNET_ARCHIVE_SEARCH_FIELDS = [
  'identifier',
  'title',
  'description',
  'creator',
  'date',
  'publicdate',
  'year',
  'subject',
  'language',
  'runtime',
  'format',
  'downloads'
];

const DAILYMOTION_FORMAT_TAG_MAP: Record<string, string> = {
  uhd: '4K',
  '2160': '4K',
  hd1080: '1080p',
  '1080': '1080p',
  hd720: '720p',
  '720': '720p',
  hq: 'HQ',
  sd: 'SD',
  ld: 'LD',
  l2: 'LD',
  l1: 'LD'
};

const IA_MEDIA_FORMAT_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /^h\.?264\s+hd$/i, label: 'h.264 HD' },
  { pattern: /^h\.?264\s+ia$/i, label: 'h.264 IA' },
  { pattern: /^h\.?264$/i, label: 'h.264' },
  { pattern: /^512kb\s+mpeg4$/i, label: '512Kb MPEG4' },
  { pattern: /^mpeg4$/i, label: 'MPEG4' },
  { pattern: /^matroska$/i, label: 'Matroska' },
  { pattern: /^webm$/i, label: 'WebM' },
  { pattern: /^ogg\s+video$/i, label: 'Ogg Video' },
  { pattern: /^quicktime$/i, label: 'QuickTime' },
  { pattern: /^flash\s+video$/i, label: 'Flash Video' },
  { pattern: /^windows\s+media$/i, label: 'Windows Media' },
  { pattern: /^mpeg2$/i, label: 'MPEG2' },
  { pattern: /^mpeg1$/i, label: 'MPEG1' },
  { pattern: /^avi$/i, label: 'AVI' },
  { pattern: /^divx$/i, label: 'DivX' },
  { pattern: /^hevc|h\.?265$/i, label: 'HEVC' },
  { pattern: /^vp9$/i, label: 'VP9' },
  { pattern: /^av1$/i, label: 'AV1' }
];

function firstNonEmptyText(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const t = raw.trim();
    return t.length > 0 ? t : undefined;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        return item.trim();
      }
    }
  }
  return undefined;
}

function joinTextValues(raw: unknown, sep: string = '\n'): string | undefined {
  if (typeof raw === 'string') {
    const t = raw.trim();
    return t.length > 0 ? t : undefined;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map(v => v.trim());
    return parts.length > 0 ? parts.join(sep) : undefined;
  }
  return undefined;
}

function normalizeValidHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) trimmed = `https:${trimmed}`;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return undefined;
}

function parsePositiveIntDimension(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  if (typeof raw === 'string' && /^\s*\d{2,5}\s*$/.test(raw)) {
    const val = parseInt(raw.trim(), 10);
    return Number.isFinite(val) && val > 0 ? val : undefined;
  }
  return undefined;
}

function parseNonNegativeCount(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.floor(raw);
  }
  if (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw)) {
    const val = parseInt(raw.trim(), 10);
    return Number.isFinite(val) && val >= 0 ? val : undefined;
  }
  return undefined;
}

function mergeDiscoveredDuplicate(existing: DiscoveredItem, incoming: DiscoveredItem, query: string): void {
  existing.matchedKeywords = Array.from(
    new Set([...(existing.matchedKeywords || []), ...(incoming.matchedKeywords || [query])])
  );
  if ((incoming.relevanceScore ?? 0) > (existing.relevanceScore ?? 0)) {
    existing.relevanceScore = incoming.relevanceScore;
  }
  if (incoming.isLive === true) {
    existing.isLive = true;
  } else if (existing.isLive === undefined && incoming.isLive === false) {
    existing.isLive = false;
  }
  if (existing.standardizedMetadata || incoming.standardizedMetadata) {
    const mergedStd = mergeStandardizedMetadata(existing.standardizedMetadata, incoming.standardizedMetadata);
    if (Object.keys(mergedStd).length > 0) {
      existing.standardizedMetadata = mergedStd;
    }
  }
  if (incoming.metadata) {
    const mergedMeta: Record<string, any> = { ...(existing.metadata || {}) };
    for (const [k, v] of Object.entries(incoming.metadata)) {
      const cur = mergedMeta[k];
      const curEmpty = cur === undefined || cur === null || (typeof cur === 'string' && cur.trim() === '');
      const incomingValid = v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
      if (curEmpty && incomingValid) {
        mergedMeta[k] = v;
      }
    }
    existing.metadata = mergedMeta;
  }
}

export class PublicVideoPlatformsAdapter implements SourceAdapter {
  public id = 'adapter_public_video';
  public name = 'Public Video Platforms (Dailymotion & Internet Archive)';
  public description = 'Queries live Dailymotion REST API and Internet Archive Advanced Search API for public video uploads.';
  public sourceCategory = 'PUBLIC_PLATFORM' as const;
  private lastDiagnostic: AdapterDiagnostic | null = null;

  public canHandle(url: string): boolean {
    const u = url.toLowerCase();
    return (
      u.includes('dailymotion.com') ||
      u.includes('dai.ly') ||
      u.includes('vimeo.com') ||
      u.includes('archive.org') ||
      u.includes('peertube')
    );
  }

  public getLastDiagnostic(): AdapterDiagnostic | null {
    return this.lastDiagnostic;
  }

  /**
   * Sanitizes raw search strings for Internet Archive's Lucene/Solr parser by removing
   * syntax-breaking punctuation (parentheses, brackets, quotes, dashes, colons, etc.).
   */
  public static sanitizeInternetArchiveQuery(rawQuery: string, stripParenthetical: boolean = false): string {
    let q = rawQuery;
    if (stripParenthetical) {
      q = q.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
    }
    return q
      .replace(/[()[\]{}"'–—\-:/\\|*?~^!+&,;]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // =========================================================================
  // DAILYMOTION EXTRACTION PATH (Strictly separate from Internet Archive)
  // =========================================================================

  /**
   * Extracts a valid Dailymotion alphanumeric video ID from standard, embed, or dai.ly URLs.
   */
  public static extractDailymotionVideoId(url: string): string | null {
    if (typeof url !== 'string' || !url.trim()) return null;
    const trimmed = url.trim();
    const match =
      trimmed.match(/dailymotion\.com\/(?:embed\/)?video\/([a-zA-Z0-9]+)(?:[?_#/]|$)/i) ||
      trimmed.match(/dai\.ly\/([a-zA-Z0-9]+)(?:[?#/]|$)/i);
    return match && /^[a-zA-Z0-9]+$/.test(match[1]) ? match[1] : null;
  }

  /**
   * Builds the canonical Dailymotion watch URL for a video ID.
   */
  public static buildDailymotionCanonicalUrl(videoId: string): string {
    return `https://www.dailymotion.com/video/${videoId}`;
  }

  /**
   * Selects the best genuinely observed thumbnail URL from a Dailymotion REST or player metadata payload.
   * Never fabricates a thumbnail URL.
   */
  public static pickDailymotionThumbnailUrl(payload: any): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined;

    // 1. Direct REST API thumbnail fields (prefer highest available resolution)
    const directCandidates = [
      payload.thumbnail_url,
      payload.thumbnail_1080_url,
      payload.thumbnail_720_url,
      payload.thumbnail_480_url,
      payload.thumbnail_360_url,
      payload.thumbnail_240_url
    ];
    for (const candidate of directCandidates) {
      const valid = normalizeValidHttpUrl(candidate);
      if (valid) return valid;
    }

    // 2. Player metadata thumbnails / posters map keyed by numeric height ("60", "120", ..., "720", "1080")
    for (const mapField of [payload.thumbnails, payload.posters]) {
      if (!mapField || typeof mapField !== 'object' || Array.isArray(mapField)) continue;
      let bestUrl: string | undefined;
      let bestHeight = -1;
      for (const [key, value] of Object.entries(mapField)) {
        const valid = normalizeValidHttpUrl(value);
        if (!valid) continue;
        const h = /^\d+$/.test(key) ? parseInt(key, 10) : 0;
        if (h >= bestHeight) {
          bestHeight = h;
          bestUrl = valid;
        }
      }
      if (bestUrl) return bestUrl;
    }

    return undefined;
  }

  /**
   * Parses Dailymotion creation timestamps (Unix seconds/ms or ISO date strings) into
   * ISO `publishedAt`, `publishedDateRaw`, and `releaseYear`.
   */
  public static parseDailymotionDate(raw: unknown): {
    publishedAt?: string;
    publishedDateRaw?: string;
    releaseYear?: number;
  } {
    if (raw === null || raw === undefined) return {};

    let normalizedInput: unknown = raw;
    let rawLabel: string | undefined;

    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      normalizedInput = raw;
      const ms = raw < 1e12 ? raw * 1000 : raw;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) {
        rawLabel = d.toISOString();
      }
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return {};
      if (/^\d{9,13}$/.test(trimmed)) {
        const num = parseInt(trimmed, 10);
        normalizedInput = num;
        const ms = num < 1e12 ? num * 1000 : num;
        const d = new Date(ms);
        if (!Number.isNaN(d.getTime())) {
          rawLabel = d.toISOString();
        }
      } else {
        normalizedInput = trimmed;
        rawLabel = trimmed;
      }
    } else {
      return {};
    }

    const normalized = normalizeStandardizedMetadata({ publishedAt: normalizedInput });
    const publishedAt = normalized.publishedAt;
    const releaseYear = publishedAt ? new Date(publishedAt).getUTCFullYear() : undefined;

    return {
      ...(publishedAt ? { publishedAt } : {}),
      ...(rawLabel ? { publishedDateRaw: rawLabel } : {}),
      ...(releaseYear ? { releaseYear } : {})
    };
  }

  /**
   * Extracts genuine Dailymotion quality/format indicator tags from observed `available_formats`
   * and live status without ever inferring pixel resolution strings.
   */
  public static extractDailymotionQualityTags(rawFormats: unknown, isLive?: boolean): string[] | undefined {
    const tags: string[] = [];
    const pushUnique = (tag: string) => {
      if (!tags.includes(tag)) tags.push(tag);
    };

    if (Array.isArray(rawFormats)) {
      for (const fmt of rawFormats) {
        if (typeof fmt !== 'string') continue;
        const key = fmt.trim().toLowerCase();
        if (!key) continue;
        const mapped = DAILYMOTION_FORMAT_TAG_MAP[key];
        if (mapped) {
          pushUnique(mapped);
        }
      }
    }

    if (isLive === true) {
      pushUnique('LIVE');
    }

    return tags.length > 0 ? tags : undefined;
  }

  /**
   * Extracts pixel resolution from a Dailymotion payload ONLY when positive integer stream
   * width and height are genuinely observed. Never infers resolution from thumbnails or format tags.
   */
  public static extractDailymotionObservedResolution(payload: any): string | undefined {
    if (!payload || typeof payload !== 'object') return undefined;

    const topW = parsePositiveIntDimension(payload.width);
    const topH = parsePositiveIntDimension(payload.height);
    if (topW && topH) {
      return `${topW}x${topH}`;
    }

    // Check explicit stream entries inside `qualities` only if they provide real numeric width & height
    if (payload.qualities && typeof payload.qualities === 'object' && !Array.isArray(payload.qualities)) {
      let bestRes: string | undefined;
      let bestArea = 0;
      for (const entries of Object.values(payload.qualities)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue;
          const w = parsePositiveIntDimension((entry as any).width);
          const h = parsePositiveIntDimension((entry as any).height);
          if (w && h && w * h > bestArea) {
            bestArea = w * h;
            bestRes = `${w}x${h}`;
          }
        }
      }
      if (bestRes) return bestRes;
    }

    return undefined;
  }

  /**
   * Extracts a DiscoveredItem with genuine StandardizedCandidateMetadata from a Dailymotion
   * Public REST API search list entry.
   */
  public static extractDailymotionFromSearchItem(
    item: any,
    context: { query: string; referenceTitle?: string; discoveryRank?: number; providerId?: string; providerName?: string }
  ): DiscoveredItem | null {
    if (!item || typeof item !== 'object') return null;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
    if (!rawId || !/^[a-zA-Z0-9]+$/.test(rawId) || !rawTitle) return null;

    const canonicalUrl =
      normalizeValidHttpUrl(item.url) || PublicVideoPlatformsAdapter.buildDailymotionCanonicalUrl(rawId);

    const genericCheck = CandidateResearchEngine.isGenericPlatformTestVideo(
      `${rawTitle} ${canonicalUrl}`,
      context.referenceTitle || context.query
    );
    if (genericCheck.isGenericTest) return null;

    // Relevance evaluated on candidate title only (descriptions, tags & provenance kept strictly separate)
    const relevance = YouTubeAdapter.computeRelevanceScore(
      rawTitle,
      context.query,
      context.referenceTitle || context.query
    );
    if (relevance < 0.25) return null;

    const ownerScreenname = item['owner.screenname'] ?? item.owner?.screenname;
    const ownerUsername = item['owner.username'] ?? item.owner?.username;
    const uploader = normalizeUploader(ownerScreenname ?? ownerUsername);

    const rawOwnerUrl =
      item['owner.url'] ??
      item.owner?.url ??
      (typeof ownerUsername === 'string' && ownerUsername.trim()
        ? `https://www.dailymotion.com/${encodeURIComponent(ownerUsername.trim())}`
        : undefined);
    const uploaderUrl = normalizeValidHttpUrl(rawOwnerUrl);

    const rawVerified = item['owner.verified'] ?? item.owner?.verified;
    const uploaderVerified = typeof rawVerified === 'boolean' ? rawVerified : undefined;

    const modeStr = typeof item.mode === 'string' ? item.mode.trim().toLowerCase() : '';
    let isLive: boolean | undefined;
    if (item.onair === true || modeStr === 'live') {
      isLive = true;
    } else if (item.onair === false || modeStr === 'vod') {
      isLive = false;
    }

    const durationSec = isLive === true ? undefined : parseDurationToSeconds(item.duration);
    const observedResolution = PublicVideoPlatformsAdapter.extractDailymotionObservedResolution(item);
    const qualityTags = PublicVideoPlatformsAdapter.extractDailymotionQualityTags(item.available_formats, isLive);
    const thumbnailUrl = PublicVideoPlatformsAdapter.pickDailymotionThumbnailUrl(item);
    const dateInfo = PublicVideoPlatformsAdapter.parseDailymotionDate(item.created_time);
    const viewCount = parseNonNegativeCount(item.views_total);
    const language = typeof item.language === 'string' && item.language.trim() ? item.language.trim() : undefined;
    const tags = Array.isArray(item.tags) ? item.tags : undefined;
    const description = typeof item.description === 'string' && item.description.trim() ? item.description : undefined;

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: rawId,
      canonicalTitle: rawTitle,
      description,
      uploader,
      uploaderUrl,
      uploaderVerified,
      durationSec,
      resolution: observedResolution,
      qualityTags,
      thumbnailUrl,
      isLive,
      language,
      tags,
      publishedAt: dateInfo.publishedAt,
      publishedDateRaw: dateInfo.publishedDateRaw,
      releaseYear: dateInfo.releaseYear,
      viewCount,
      provenance: {
        providerId: context.providerId || 'adapter_public_video',
        providerName: context.providerName || 'Dailymotion',
        searchQuery: context.query,
        discoveryRank: context.discoveryRank
      }
    });

    const legacyMetadata: Record<string, any> = {
      platform: 'Dailymotion',
      providerUsed: context.providerName || 'Dailymotion',
      videoId: rawId,
      searchQuery: context.query,
      relevanceScore: relevance
    };
    if (standardizedMetadata.uploader) legacyMetadata.owner = standardizedMetadata.uploader;
    if (standardizedMetadata.uploaderUrl) legacyMetadata.uploaderUrl = standardizedMetadata.uploaderUrl;
    if (standardizedMetadata.uploaderVerified !== undefined) legacyMetadata.uploaderVerified = standardizedMetadata.uploaderVerified;
    if (standardizedMetadata.description) legacyMetadata.description = standardizedMetadata.description;
    if (standardizedMetadata.durationSec !== undefined) legacyMetadata.durationSec = standardizedMetadata.durationSec;
    if (standardizedMetadata.resolution) legacyMetadata.resolution = standardizedMetadata.resolution;
    if (standardizedMetadata.thumbnailUrl) legacyMetadata.thumbnailUrl = standardizedMetadata.thumbnailUrl;
    if (standardizedMetadata.publishedAt) legacyMetadata.publishedAt = standardizedMetadata.publishedAt;
    if (standardizedMetadata.viewCount !== undefined) legacyMetadata.viewCount = standardizedMetadata.viewCount;
    if (standardizedMetadata.language) legacyMetadata.language = standardizedMetadata.language;
    if (standardizedMetadata.tags) legacyMetadata.tags = standardizedMetadata.tags;
    if (standardizedMetadata.qualityTags) legacyMetadata.qualityTags = standardizedMetadata.qualityTags;

    return {
      url: canonicalUrl,
      title: standardizedMetadata.canonicalTitle || rawTitle,
      platform: 'Dailymotion',
      sourceCategory: 'PUBLIC_PLATFORM',
      assetKind: 'DISCOVERED_PAGE',
      suggestedType: 'HTML_PLAYER',
      domain: 'dailymotion.com',
      ...(isLive !== undefined ? { isLive } : {}),
      matchedKeywords: [context.query],
      relevanceScore: relevance,
      metadata: legacyMetadata,
      standardizedMetadata
    };
  }

  /**
   * Builds normalized StandardizedCandidateMetadata from Dailymotion player metadata
   * and optional single-video REST API response during `acquireAndProbe()`.
   * Never fabricates duration or resolution.
   */
  public static extractDailymotionProbeMetadata(
    playerMeta: any,
    restMeta: any | null,
    videoId: string
  ): {
    standardizedMetadata: StandardizedCandidateMetadata;
    pageTitle?: string;
    durationSec?: number;
    resolution?: string;
  } {
    const buildFromPayload = (payload: any): StandardizedCandidateMetadata => {
      if (!payload || typeof payload !== 'object') return {};

      const modeStr = typeof payload.mode === 'string' ? payload.mode.trim().toLowerCase() : '';
      let isLive: boolean | undefined;
      if (payload.onair === true || modeStr === 'live') {
        isLive = true;
      } else if (payload.onair === false || modeStr === 'vod') {
        isLive = false;
      }

      const ownerScreenname = payload['owner.screenname'] ?? payload.owner?.screenname;
      const ownerUsername = payload['owner.username'] ?? payload.owner?.username;
      const uploader = normalizeUploader(ownerScreenname ?? ownerUsername);
      const uploaderUrl = normalizeValidHttpUrl(
        payload['owner.url'] ??
          payload.owner?.url ??
          (typeof ownerUsername === 'string' && ownerUsername.trim()
            ? `https://www.dailymotion.com/${encodeURIComponent(ownerUsername.trim())}`
            : undefined)
      );
      const rawVerified = payload['owner.verified'] ?? payload.owner?.verified;
      const uploaderVerified = typeof rawVerified === 'boolean' ? rawVerified : undefined;

      const durationSec = isLive === true ? undefined : parseDurationToSeconds(payload.duration);
      const resolution = PublicVideoPlatformsAdapter.extractDailymotionObservedResolution(payload);
      const qualityTags = PublicVideoPlatformsAdapter.extractDailymotionQualityTags(payload.available_formats, isLive);
      const thumbnailUrl = PublicVideoPlatformsAdapter.pickDailymotionThumbnailUrl(payload);
      const dateInfo = PublicVideoPlatformsAdapter.parseDailymotionDate(payload.created_time);
      const viewCount = parseNonNegativeCount(payload.views_total);
      const language = typeof payload.language === 'string' && payload.language.trim() ? payload.language.trim() : undefined;
      const tags = Array.isArray(payload.tags) ? payload.tags : undefined;
      const description = typeof payload.description === 'string' && payload.description.trim() ? payload.description : undefined;
      const canonicalTitle = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : undefined;

      return normalizeStandardizedMetadata({
        platformVideoId: typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : videoId,
        canonicalTitle,
        description,
        uploader,
        uploaderUrl,
        uploaderVerified,
        durationSec,
        resolution,
        qualityTags,
        thumbnailUrl,
        isLive,
        language,
        tags,
        publishedAt: dateInfo.publishedAt,
        publishedDateRaw: dateInfo.publishedDateRaw,
        releaseYear: dateInfo.releaseYear,
        viewCount
      });
    };

    const playerStd = buildFromPayload(playerMeta);
    const restStd = restMeta ? buildFromPayload(restMeta) : {};
    const merged = mergeStandardizedMetadata(playerStd, restStd);

    return {
      standardizedMetadata: merged,
      pageTitle: merged.canonicalTitle,
      durationSec: merged.durationSec,
      resolution: merged.resolution
    };
  }

  // =========================================================================
  // INTERNET ARCHIVE EXTRACTION PATH (Strictly separate from Dailymotion)
  // =========================================================================

  /**
   * Extracts the Internet Archive item identifier from an archive.org/details/<id> URL.
   */
  public static extractInternetArchiveIdentifier(url: string): string | null {
    if (typeof url !== 'string' || !url.trim()) return null;
    const match = url.trim().match(/archive\.org\/details\/([^/?#]+)/i);
    if (!match || !match[1]) return null;
    try {
      const decoded = decodeURIComponent(match[1]).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      const raw = match[1].trim();
      return raw.length > 0 ? raw : null;
    }
  }

  /**
   * Builds the canonical Internet Archive item details URL.
   */
  public static buildInternetArchiveCanonicalUrl(identifier: string): string {
    return `https://archive.org/details/${encodeURIComponent(identifier)}`;
  }

  /**
   * Builds a properly encoded Internet Archive direct download URL preserving subdirectory slashes.
   */
  public static buildInternetArchiveDownloadUrl(identifier: string, fileName: string): string {
    const encodedPath = fileName
      .split('/')
      .map(seg => encodeURIComponent(seg))
      .join('/');
    return `https://archive.org/download/${encodeURIComponent(identifier)}/${encodedPath}`;
  }

  /**
   * Parses Internet Archive runtime/length values into positive seconds.
   * Correctly handles numeric seconds ("14562.82", 230), MM:SS ("03:50" -> 230),
   * HH:MM:SS ("1:42:15" -> 6135, "00:02:39" -> 159), ISO-8601 ("PT3M50S"),
   * arrays of runtime strings, and explicit English unit labels ("3 min 50 sec").
   * Never misparses "03:50" as 3 seconds and never fabricates missing durations.
   */
  public static parseInternetArchiveDurationSeconds(raw: unknown): number | undefined {
    if (raw === null || raw === undefined) return undefined;

    if (Array.isArray(raw)) {
      for (const entry of raw) {
        const parsed = PublicVideoPlatformsAdapter.parseInternetArchiveDurationSeconds(entry);
        if (parsed !== undefined) return parsed;
      }
      return undefined;
    }

    // 1. Primary path: Step 3A shared helper (numeric, MM:SS, HH:MM:SS, ISO-8601)
    const direct = parseDurationToSeconds(raw);
    if (direct !== undefined) return direct;

    // 2. Secondary path: explicit English unit labels occasionally present in IA `runtime` metadata
    if (typeof raw === 'string') {
      const cleaned = raw.trim().toLowerCase();
      if (!cleaned || cleaned.startsWith('-')) return undefined;
      const unitRegex = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g;
      let total = 0;
      let matchedAny = false;
      let m: RegExpExecArray | null;
      while ((m = unitRegex.exec(cleaned)) !== null) {
        const val = parseFloat(m[1]);
        const unit = m[2];
        if (!Number.isFinite(val) || val < 0) continue;
        matchedAny = true;
        if (unit.startsWith('h')) total += val * 3600;
        else if (unit.startsWith('m')) total += val * 60;
        else if (unit.startsWith('s')) total += val;
      }
      if (matchedAny && Number.isFinite(total) && total > 0) {
        return total;
      }
    }

    return undefined;
  }

  /**
   * Parses Internet Archive date/publicdate/year fields cleanly without inventing dates.
   */
  public static parseInternetArchiveDate(
    rawDate: unknown,
    rawPublicDate: unknown,
    rawYear: unknown
  ): {
    publishedAt?: string;
    publishedDateRaw?: string;
    releaseYear?: number;
  } {
    const dateStr = firstNonEmptyText(rawDate);
    const pubDateStr = firstNonEmptyText(rawPublicDate);
    const yearRaw = Array.isArray(rawYear) ? rawYear[0] : rawYear;

    const toUtcCandidate = (value?: string): string | undefined => {
      if (!value) return undefined;
      const trimmed = value.trim();
      // Normalize IA "YYYY-MM-DD HH:MM:SS" into deterministic UTC ISO string
      if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
        return `${trimmed.replace(/\s+/, 'T')}Z`;
      }
      return trimmed;
    };

    const primaryRaw = dateStr || pubDateStr;
    let publishedAt: string | undefined;

    if (dateStr) {
      const normalizedDate = normalizeStandardizedMetadata({ publishedAt: toUtcCandidate(dateStr) });
      publishedAt = normalizedDate.publishedAt;
    } else if (pubDateStr) {
      const normalizedPub = normalizeStandardizedMetadata({ publishedAt: toUtcCandidate(pubDateStr) });
      publishedAt = normalizedPub.publishedAt;
    }

    // Extract releaseYear: explicit `year` -> explicit 4-digit year in `date` -> `publishedAt` UTC year
    let releaseYear = normalizeStandardizedMetadata({ releaseYear: yearRaw }).releaseYear;
    if (releaseYear === undefined && dateStr) {
      const yearMatch = dateStr.match(/^(\d{4})(?:[-/\s]|$)/);
      if (yearMatch) {
        releaseYear = normalizeStandardizedMetadata({ releaseYear: yearMatch[1] }).releaseYear;
      }
    }
    if (releaseYear === undefined && publishedAt) {
      releaseYear = new Date(publishedAt).getUTCFullYear();
    }

    return {
      ...(publishedAt ? { publishedAt } : {}),
      ...(primaryRaw ? { publishedDateRaw: primaryRaw } : {}),
      ...(releaseYear !== undefined ? { releaseYear } : {})
    };
  }

  /**
   * Extracts normalized subject/tags from an Internet Archive string or string[] `subject` field.
   */
  public static extractInternetArchiveTags(rawSubject: unknown): string[] | undefined {
    const list: string[] = [];
    const pushSplit = (text: string) => {
      const segments = text.includes(';') ? text.split(';') : [text];
      for (const seg of segments) {
        const cleaned = seg.trim();
        if (cleaned) list.push(cleaned);
      }
    };

    if (typeof rawSubject === 'string') {
      pushSplit(rawSubject);
    } else if (Array.isArray(rawSubject)) {
      for (const entry of rawSubject) {
        if (typeof entry === 'string') pushSplit(entry);
      }
    }

    return list.length > 0 ? list : undefined;
  }

  /**
   * Extracts normalized language text from an Internet Archive string or string[] `language` field.
   */
  public static extractInternetArchiveLanguage(rawLanguage: unknown): string | undefined {
    if (typeof rawLanguage === 'string') {
      const trimmed = rawLanguage.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (Array.isArray(rawLanguage)) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const entry of rawLanguage) {
        if (typeof entry !== 'string') continue;
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(trimmed);
      }
      return out.length > 0 ? out.join(', ') : undefined;
    }
    return undefined;
  }

  /**
   * Filters genuine media/video format indicators from Internet Archive `format` metadata,
   * excluding archive container noise (BitTorrent, Metadata, JSON, Checksums, etc.).
   * Also detects whether a thumbnail/item tile is genuinely reported as present.
   * Never infers pixel resolution from format strings.
   */
  public static extractInternetArchiveFormatMetadata(rawFormats: unknown): {
    qualityTags?: string[];
    formatLabel?: string;
    hasThumbnail: boolean;
  } {
    const entries: string[] = [];
    if (typeof rawFormats === 'string') {
      entries.push(rawFormats);
    } else if (Array.isArray(rawFormats)) {
      for (const item of rawFormats) {
        if (typeof item === 'string' && item.trim()) entries.push(item.trim());
      }
    }

    let hasThumbnail = false;
    const qualityTags: string[] = [];

    for (const fmt of entries) {
      const lower = fmt.toLowerCase();
      if (lower === 'thumbnail' || lower === 'item tile') {
        hasThumbnail = true;
        continue;
      }
      for (const { pattern, label } of IA_MEDIA_FORMAT_PATTERNS) {
        if (pattern.test(fmt)) {
          if (!qualityTags.includes(label)) qualityTags.push(label);
          break;
        }
      }
    }

    // Prefer a clear primary video format label when observed
    const preferredOrder = ['MPEG4', 'h.264 HD', 'h.264', 'h.264 IA', 'Matroska', 'WebM', 'Ogg Video', 'QuickTime', '512Kb MPEG4'];
    let formatLabel: string | undefined;
    for (const pref of preferredOrder) {
      if (qualityTags.includes(pref)) {
        formatLabel = pref;
        break;
      }
    }
    if (!formatLabel && qualityTags.length > 0) {
      formatLabel = qualityTags[0];
    }

    return {
      qualityTags: qualityTags.length > 0 ? qualityTags : undefined,
      formatLabel,
      hasThumbnail
    };
  }

  /**
   * Extracts a DiscoveredItem with genuine StandardizedCandidateMetadata from an Internet Archive
   * Advanced Search (`advancedsearch.php`) document.
   */
  public static extractInternetArchiveFromSearchDoc(
    doc: any,
    context: { query: string; referenceTitle?: string; discoveryRank?: number; providerId?: string; providerName?: string }
  ): DiscoveredItem | null {
    if (!doc || typeof doc !== 'object') return null;
    const identifier = firstNonEmptyText(doc.identifier);
    const rawTitle = firstNonEmptyText(doc.title);
    if (!identifier || !rawTitle) return null;

    const itemUrl = PublicVideoPlatformsAdapter.buildInternetArchiveCanonicalUrl(identifier);
    const genericCheck = CandidateResearchEngine.isGenericPlatformTestVideo(
      `${rawTitle} ${itemUrl}`,
      context.referenceTitle || context.query
    );
    if (genericCheck.isGenericTest) return null;

    // Relevance evaluated on candidate title only (descriptions, tags & provenance kept strictly separate)
    const relevance = YouTubeAdapter.computeRelevanceScore(
      rawTitle,
      context.query,
      context.referenceTitle || context.query
    );
    // Preserve stronger keyword overlap threshold on Internet Archive to avoid unrelated items
    if (relevance < 0.28) return null;

    const description = joinTextValues(doc.description, '\n');
    const uploader = normalizeUploader(doc.creator ?? doc.uploader);
    const durationSec = PublicVideoPlatformsAdapter.parseInternetArchiveDurationSeconds(doc.runtime);
    const dateInfo = PublicVideoPlatformsAdapter.parseInternetArchiveDate(doc.date, doc.publicdate, doc.year);
    const tags = PublicVideoPlatformsAdapter.extractInternetArchiveTags(doc.subject);
    const language = PublicVideoPlatformsAdapter.extractInternetArchiveLanguage(doc.language);
    const formatInfo = PublicVideoPlatformsAdapter.extractInternetArchiveFormatMetadata(doc.format);
    const downloads = parseNonNegativeCount(doc.downloads);

    // Only populate thumbnail URL when Archive search metadata explicitly confirms a Thumbnail or Item Tile exists
    const thumbnailUrl = formatInfo.hasThumbnail
      ? `https://archive.org/services/img/${encodeURIComponent(identifier)}`
      : undefined;

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: identifier,
      canonicalTitle: rawTitle,
      description,
      uploader,
      durationSec,
      // resolution intentionally undefined in search docs (pixel dimensions only exist in /metadata/{id} files[])
      qualityTags: formatInfo.qualityTags,
      thumbnailUrl,
      isLive: false,
      language,
      tags,
      publishedAt: dateInfo.publishedAt,
      publishedDateRaw: dateInfo.publishedDateRaw,
      releaseYear: dateInfo.releaseYear,
      contentHints: formatInfo.formatLabel ? { formatLabel: formatInfo.formatLabel } : undefined,
      provenance: {
        providerId: context.providerId || 'adapter_public_video',
        providerName: context.providerName || 'Internet Archive',
        searchQuery: context.query,
        discoveryRank: context.discoveryRank
      }
    });

    const legacyMetadata: Record<string, any> = {
      platform: 'Internet Archive',
      providerUsed: context.providerName || 'Internet Archive',
      identifier,
      searchQuery: context.query,
      relevanceScore: relevance
    };
    if (standardizedMetadata.uploader) legacyMetadata.creator = standardizedMetadata.uploader;
    if (standardizedMetadata.description) legacyMetadata.description = standardizedMetadata.description;
    if (standardizedMetadata.durationSec !== undefined) legacyMetadata.durationSec = standardizedMetadata.durationSec;
    if (standardizedMetadata.thumbnailUrl) legacyMetadata.thumbnailUrl = standardizedMetadata.thumbnailUrl;
    if (standardizedMetadata.publishedAt) legacyMetadata.publishedAt = standardizedMetadata.publishedAt;
    if (standardizedMetadata.publishedDateRaw) legacyMetadata.publishedDateRaw = standardizedMetadata.publishedDateRaw;
    if (standardizedMetadata.releaseYear !== undefined) legacyMetadata.releaseYear = standardizedMetadata.releaseYear;
    if (standardizedMetadata.language) legacyMetadata.language = standardizedMetadata.language;
    if (standardizedMetadata.tags) legacyMetadata.tags = standardizedMetadata.tags;
    if (standardizedMetadata.qualityTags) legacyMetadata.qualityTags = standardizedMetadata.qualityTags;
    if (formatInfo.formatLabel) legacyMetadata.formatLabel = formatInfo.formatLabel;
    if (downloads !== undefined) legacyMetadata.downloads = downloads;

    return {
      url: itemUrl,
      title: standardizedMetadata.canonicalTitle || rawTitle,
      platform: 'Internet Archive',
      sourceCategory: 'PUBLIC_PLATFORM',
      assetKind: 'DISCOVERED_PAGE',
      suggestedType: 'MP4',
      domain: 'archive.org',
      isLive: false,
      matchedKeywords: [context.query],
      relevanceScore: relevance,
      metadata: legacyMetadata,
      standardizedMetadata
    };
  }

  /**
   * Builds normalized StandardizedCandidateMetadata and selects genuine observed video file
   * metrics from an Internet Archive `/metadata/{identifier}` response during `acquireAndProbe()`.
   * Fixes `parseFloat("03:50") -> 3` bug and removes hardcoded `1280x720` fallback.
   */
  public static extractInternetArchiveProbeMetadata(
    meta: any,
    identifier: string
  ): {
    standardizedMetadata: StandardizedCandidateMetadata;
    pageTitle: string;
    mp4File?: any;
    directMp4Url?: string;
    durationSec?: number;
    resolution?: string;
  } {
    const itemMeta = meta?.metadata && typeof meta.metadata === 'object' ? meta.metadata : {};
    const files: any[] = Array.isArray(meta?.files) ? meta.files : [];

    const rawTitle = firstNonEmptyText(itemMeta.title);
    const pageTitle = rawTitle || identifier;
    const description = joinTextValues(itemMeta.description, '\n');
    const uploader = normalizeUploader(itemMeta.creator ?? itemMeta.uploader);
    const dateInfo = PublicVideoPlatformsAdapter.parseInternetArchiveDate(
      itemMeta.date,
      itemMeta.publicdate,
      itemMeta.year
    );
    const tags = PublicVideoPlatformsAdapter.extractInternetArchiveTags(itemMeta.subject);
    const language = PublicVideoPlatformsAdapter.extractInternetArchiveLanguage(itemMeta.language);

    // Find playable .mp4 asset (prefer an .mp4 with observed dimensions/duration if multiple exist)
    const mp4Files = files.filter(
      (f: any) => typeof f?.name === 'string' && f.name.toLowerCase().endsWith('.mp4')
    );
    const mp4File =
      mp4Files.find(
        (f: any) =>
          parsePositiveIntDimension(f.width) &&
          parsePositiveIntDimension(f.height) &&
          PublicVideoPlatformsAdapter.parseInternetArchiveDurationSeconds(f.length) !== undefined
      ) ||
      mp4Files.find((f: any) => parsePositiveIntDimension(f.width) && parsePositiveIntDimension(f.height)) ||
      mp4Files[0];

    const directMp4Url = mp4File
      ? PublicVideoPlatformsAdapter.buildInternetArchiveDownloadUrl(identifier, mp4File.name)
      : undefined;

    // Fallback to any observed video file for duration/dimensions only when no mp4File exists
    const observedVideoFile =
      mp4File ||
      files.find(
        (f: any) =>
          typeof f?.name === 'string' && /\.(mp4|mkv|webm|ogv|mov|avi|flv|m4v)$/i.test(f.name)
      );

    // Observed pixel resolution ONLY from genuinely observed positive integer width & height
    let observedResolution: string | undefined;
    if (observedVideoFile) {
      const w = parsePositiveIntDimension(observedVideoFile.width);
      const h = parsePositiveIntDimension(observedVideoFile.height);
      if (w && h) {
        observedResolution = `${w}x${h}`;
      }
    }

    // Observed duration using full duration parser (numeric, MM:SS, HH:MM:SS, ISO-8601)
    const durationSec =
      PublicVideoPlatformsAdapter.parseInternetArchiveDurationSeconds(observedVideoFile?.length) ??
      PublicVideoPlatformsAdapter.parseInternetArchiveDurationSeconds(itemMeta.runtime);

    // Genuine observed formats from files[]
    const rawFileFormats = files
      .map((f: any) => (typeof f?.format === 'string' ? f.format.trim() : ''))
      .filter(Boolean);
    const formatInfo = PublicVideoPlatformsAdapter.extractInternetArchiveFormatMetadata(rawFileFormats);

    // Genuine observed thumbnail from files[] (prefer Item Tile / __ia_thumb.jpg, then Thumbnail)
    const itemTileFile = files.find(
      (f: any) =>
        typeof f?.name === 'string' &&
        (String(f?.format || '').toLowerCase() === 'item tile' || f.name.toLowerCase() === '__ia_thumb.jpg')
    );
    const thumbFile =
      itemTileFile ||
      files.find(
        (f: any) => typeof f?.name === 'string' && String(f?.format || '').toLowerCase() === 'thumbnail'
      );
    const thumbnailUrl = thumbFile
      ? PublicVideoPlatformsAdapter.buildInternetArchiveDownloadUrl(identifier, thumbFile.name)
      : normalizeValidHttpUrl(meta?.misc?.image);

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: identifier,
      canonicalTitle: rawTitle,
      description,
      uploader,
      durationSec,
      resolution: observedResolution,
      qualityTags: formatInfo.qualityTags,
      thumbnailUrl,
      isLive: false,
      language,
      tags,
      publishedAt: dateInfo.publishedAt,
      publishedDateRaw: dateInfo.publishedDateRaw,
      releaseYear: dateInfo.releaseYear,
      contentHints: formatInfo.formatLabel ? { formatLabel: formatInfo.formatLabel } : undefined
    });

    return {
      standardizedMetadata,
      pageTitle: standardizedMetadata.canonicalTitle || pageTitle,
      mp4File,
      directMp4Url,
      durationSec: standardizedMetadata.durationSec,
      resolution: standardizedMetadata.resolution
    };
  }

  // =========================================================================
  // MULTI-QUERY DISCOVERY (Preserves separate Dailymotion & IA execution paths)
  // =========================================================================

  public async discover(
    query: string,
    options: { maxResults?: number; referenceTitle?: string; keywordCombinations?: string[] } = {}
  ): Promise<DiscoveredItem[]> {
    const limit = options.maxResults || 8;
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      this.lastDiagnostic = {
        adapterId: this.id,
        adapterName: this.name,
        sourceCategory: this.sourceCategory,
        status: 'NO_RESULTS',
        candidatesFound: 0,
        message: 'Empty search query provided to Public Video Platforms adapter.',
        executedQueries: []
      };
      return [];
    }

    const maxQueries = limit >= 20 ? 5 : 4;
    const baseQueries = YouTubeAdapter.selectDiscoveryQueries(
      cleanQuery,
      options.keywordCombinations,
      maxQueries
    );

    // Build deduplicated Dailymotion queries (also adding parenthetical-stripped form if raw title had parens)
    const dmQueries: string[] = [];
    const seenDmQ = new Set<string>();
    const addDmQuery = (q: string) => {
      const cleaned = q.replace(/[–—]+/g, ' ').replace(/\s+/g, ' ').trim();
      const key = cleaned.toLowerCase();
      if (!key || seenDmQ.has(key) || dmQueries.length >= maxQueries) return;
      seenDmQ.add(key);
      dmQueries.push(cleaned);
    };
    for (const q of baseQueries) addDmQuery(q);
    const strippedPrimary = PublicVideoPlatformsAdapter.sanitizeInternetArchiveQuery(cleanQuery, true);
    if (strippedPrimary) addDmQuery(strippedPrimary);

    // Build deduplicated, Solr-safe Internet Archive queries (prioritizing clean parenthetical-stripped form)
    const iaQueries: string[] = [];
    const seenIaQ = new Set<string>();
    const addIaQuery = (q: string) => {
      const sanitized = PublicVideoPlatformsAdapter.sanitizeInternetArchiveQuery(q, false);
      const key = sanitized.toLowerCase();
      if (!key || seenIaQ.has(key) || iaQueries.length >= maxQueries) return;
      seenIaQ.add(key);
      iaQueries.push(sanitized);
    };
    if (strippedPrimary) addIaQuery(strippedPrimary);
    for (const q of baseQueries) {
      const stripped = PublicVideoPlatformsAdapter.sanitizeInternetArchiveQuery(q, true);
      if (stripped) addIaQuery(stripped);
      addIaQuery(q);
    }

    const dmResultsById = new Map<string, DiscoveredItem>();
    const iaResultsById = new Map<string, DiscoveredItem>();
    const dmExecuted: string[] = [];
    const iaExecuted: string[] = [];
    const subDiagnostics: string[] = [];
    let hadNetworkError = false;

    const dmLimit = Math.max(4, Math.ceil(limit * 0.6));
    const iaLimit = Math.max(4, Math.ceil(limit * 0.5));

    // 1. Dailymotion Public REST API (no API key required) — top 3–5 deduplicated queries
    let dmLastHttpError = '';
    for (const qStr of dmQueries) {
      if (dmExecuted.length >= 3 && dmResultsById.size >= dmLimit) break;
      dmExecuted.push(qStr);
      try {
        const dmUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(qStr)}&limit=${Math.min(20, Math.max(8, dmLimit))}&fields=${encodeURIComponent(DAILYMOTION_SEARCH_FIELDS)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);

        const dmRes = await fetch(dmUrl, {
          signal: controller.signal,
          headers: { 'Accept': 'application/json' }
        });
        clearTimeout(timer);

        if (dmRes.ok) {
          const dmJson: any = await dmRes.json();
          const dmList = Array.isArray(dmJson?.list) ? dmJson.list : [];

          let dmRank = 0;
          for (const item of dmList) {
            dmRank += 1;
            const extracted = PublicVideoPlatformsAdapter.extractDailymotionFromSearchItem(item, {
              query: qStr,
              referenceTitle: options.referenceTitle || cleanQuery,
              discoveryRank: dmRank,
              providerId: this.id,
              providerName: 'Dailymotion'
            });
            if (!extracted) continue;

            const idKey = extracted.standardizedMetadata?.platformVideoId || String(item.id);
            const existing = dmResultsById.get(idKey);
            if (existing) {
              mergeDiscoveredDuplicate(existing, extracted, qStr);
            } else {
              dmResultsById.set(idKey, extracted);
            }
          }
        } else {
          dmLastHttpError = `HTTP ${dmRes.status}`;
        }
      } catch (err: any) {
        hadNetworkError = true;
        dmLastHttpError = err.message || 'Network error';
      }
    }
    subDiagnostics.push(
      `Dailymotion API (${dmExecuted.length} queries): ${dmResultsById.size} relevant result(s)${dmLastHttpError && dmResultsById.size === 0 ? ` [${dmLastHttpError}]` : ''}`
    );

    // 2. Internet Archive Advanced Search API (no API key required) — top 3–5 Solr-safe deduplicated queries
    let iaLastHttpError = '';
    const iaFlParams = INTERNET_ARCHIVE_SEARCH_FIELDS.map(f => `fl[]=${encodeURIComponent(f)}`).join('&');
    for (const qStr of iaQueries) {
      if (iaExecuted.length >= 3 && iaResultsById.size >= iaLimit) break;
      iaExecuted.push(qStr);
      try {
        const iaSearchQuery = `(${qStr}) AND mediatype:(movies)`;
        const iaUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(iaSearchQuery)}&${iaFlParams}&rows=${Math.min(20, Math.max(8, iaLimit))}&page=1&output=json`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);

        const iaRes = await fetch(iaUrl, {
          signal: controller.signal,
          headers: { 'Accept': 'application/json' }
        });
        clearTimeout(timer);

        if (iaRes.ok) {
          const iaJson: any = await iaRes.json();
          const docs = Array.isArray(iaJson?.response?.docs) ? iaJson.response.docs : [];

          let iaRank = 0;
          for (const doc of docs) {
            iaRank += 1;
            const extracted = PublicVideoPlatformsAdapter.extractInternetArchiveFromSearchDoc(doc, {
              query: qStr,
              referenceTitle: options.referenceTitle || cleanQuery,
              discoveryRank: iaRank,
              providerId: this.id,
              providerName: 'Internet Archive'
            });
            if (!extracted) continue;

            const idKey = extracted.standardizedMetadata?.platformVideoId || String(doc.identifier);
            const existing = iaResultsById.get(idKey);
            if (existing) {
              mergeDiscoveredDuplicate(existing, extracted, qStr);
            } else {
              iaResultsById.set(idKey, extracted);
            }
          }
        } else {
          iaLastHttpError = `HTTP ${iaRes.status}`;
        }
      } catch (err: any) {
        hadNetworkError = true;
        iaLastHttpError = err.message || 'Network error';
      }
    }
    subDiagnostics.push(
      `Internet Archive API (${iaExecuted.length} queries): ${iaResultsById.size} relevant result(s)${iaLastHttpError && iaResultsById.size === 0 ? ` [${iaLastHttpError}]` : ''}`
    );

    // Preserve balanced results from both Dailymotion and Internet Archive up to limit
    const sortedDm = Array.from(dmResultsById.values()).sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
    const sortedIa = Array.from(iaResultsById.values()).sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
    const finalResults: DiscoveredItem[] = [];
    const maxLen = Math.max(sortedDm.length, sortedIa.length);
    for (let i = 0; i < maxLen && finalResults.length < limit; i++) {
      if (i < sortedIa.length && finalResults.length < limit) finalResults.push(sortedIa[i]);
      if (i < sortedDm.length && finalResults.length < limit) finalResults.push(sortedDm[i]);
    }

    const allExecutedQueries = Array.from(
      new Set([
        ...dmExecuted.map(q => `[Dailymotion] ${q}`),
        ...iaExecuted.map(q => `[Internet Archive] ${q}`)
      ])
    );

    this.lastDiagnostic = {
      adapterId: this.id,
      adapterName: this.name,
      sourceCategory: this.sourceCategory,
      status: finalResults.length > 0 ? 'LIVE_OK' : (hadNetworkError ? 'NETWORK_ERROR' : 'NO_RESULTS'),
      candidatesFound: finalResults.length,
      executedQueries: allExecutedQueries,
      message: subDiagnostics.join(' | ')
    };

    return finalResults;
  }

  // =========================================================================
  // PROBE & MEDIA ACQUISITION (No fabricated duration or resolution)
  // =========================================================================

  public async acquireAndProbe(targetUrl: string, options: { timeoutMs?: number } = {}): Promise<MediaAcquisitionResult> {
    const startTime = Date.now();
    const logs: string[] = [];
    const log = (msg: string) => logs.push(`[${new Date().toISOString()}] [PublicVideoAdapter] ${msg}`);

    log(`Inspecting public video platform URL: ${targetUrl}`);
    const uLower = targetUrl.toLowerCase();

    // Case 1: Dailymotion video page
    const dmId = PublicVideoPlatformsAdapter.extractDailymotionVideoId(targetUrl);
    if (dmId) {
      const canonicalDmUrl = PublicVideoPlatformsAdapter.buildDailymotionCanonicalUrl(dmId);
      const metaUrl = `https://www.dailymotion.com/player/metadata/video/${dmId}`;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
        const res = await fetch(metaUrl, { signal: controller.signal });
        clearTimeout(timer);
        const latencyMs = Date.now() - startTime;
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => { headers[k] = v; });

        if (!res.ok) {
          log(`Dailymotion player metadata returned HTTP ${res.status}. Video not found or removed.`);
          return {
            accessible: false,
            pipelineStatus: 'UNREACHABLE',
            httpStatus: res.status,
            latencyMs,
            mediaType: 'UNKNOWN',
            platform: 'Dailymotion',
            headers,
            technicalLogs: logs,
            extractionNotice: `Dailymotion returned HTTP ${res.status}.`
          };
        }

        const meta: any = await res.json();
        if (meta.error) {
          log(`Dailymotion metadata error: ${meta.error.message || 'Video unavailable'}`);
          return {
            accessible: false,
            pipelineStatus: 'UNREACHABLE',
            httpStatus: 404,
            latencyMs,
            mediaType: 'UNKNOWN',
            platform: 'Dailymotion',
            headers,
            technicalLogs: logs,
            extractionNotice: meta.error.message || 'Dailymotion video unavailable.'
          };
        }

        // Best-effort, non-blocking enrichment via public Dailymotion single-video REST endpoint
        // to capture description, views_total, owner.verified, available_formats, and onair
        let restMeta: any = null;
        try {
          const restController = new AbortController();
          const restTimer = setTimeout(() => restController.abort(), Math.min(3000, options.timeoutMs || 3000));
          const restRes = await fetch(
            `https://api.dailymotion.com/video/${dmId}?fields=${encodeURIComponent(DAILYMOTION_SEARCH_FIELDS)}`,
            { signal: restController.signal, headers: { 'Accept': 'application/json' } }
          );
          clearTimeout(restTimer);
          if (restRes.ok) {
            const parsedRest = await restRes.json().catch(() => null);
            if (parsedRest && !parsedRest.error) {
              restMeta = parsedRest;
            }
          }
        } catch {
          // Non-blocking enrichment failure degrades cleanly to player metadata
        }

        const probeMeta = PublicVideoPlatformsAdapter.extractDailymotionProbeMetadata(meta, restMeta, dmId);
        const pageTitle = probeMeta.pageTitle;
        const durationSec = probeMeta.durationSec;
        const observedResolution = probeMeta.resolution;
        const hasStdMeta = Object.keys(probeMeta.standardizedMetadata).length > 0;

        log(`Dailymotion metadata verified: HTTP 200 OK (${latencyMs}ms). Title: "${pageTitle || dmId}"`);

        if (meta.filmstrip_url || meta.thumbnails) {
          log(`Published Dailymotion keyframe strip / thumbnails available for FFmpeg perceptual dHash extraction.`);
          return {
            accessible: true,
            pipelineStatus: 'ACQUIRED',
            httpStatus: 200,
            latencyMs,
            mediaType: 'HTML_PLAYER',
            resolvedMediaUrl: canonicalDmUrl,
            pageTitle,
            platform: 'Dailymotion',
            ...(observedResolution ? { resolution: observedResolution } : {}),
            ...(durationSec !== undefined ? { durationSec } : {}),
            headers,
            technicalLogs: logs,
            extractionNotice: 'Dailymotion public video verified; keyframe strip acquired for perceptual comparison.',
            ...(hasStdMeta ? { standardizedMetadata: probeMeta.standardizedMetadata } : {})
          };
        }

        return {
          accessible: true,
          pipelineStatus: 'MEDIA_DETECTED',
          httpStatus: 200,
          latencyMs,
          mediaType: 'HTML_PLAYER',
          resolvedMediaUrl: canonicalDmUrl,
          pageTitle,
          platform: 'Dailymotion',
          ...(observedResolution ? { resolution: observedResolution } : {}),
          ...(durationSec !== undefined ? { durationSec } : {}),
          headers,
          technicalLogs: logs,
          ...(hasStdMeta ? { standardizedMetadata: probeMeta.standardizedMetadata } : {})
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startTime;
        log(`Dailymotion network probe failed: ${err.message}`);
        return {
          accessible: false,
          pipelineStatus: 'UNREACHABLE',
          httpStatus: 0,
          latencyMs,
          mediaType: 'UNKNOWN',
          platform: 'Dailymotion',
          headers: {},
          technicalLogs: logs,
          extractionNotice: `Network error probing Dailymotion: ${err.message}`
        };
      }
    }

    // Case 2: Internet Archive details page (resolve direct .mp4 via metadata API)
    const identifier = PublicVideoPlatformsAdapter.extractInternetArchiveIdentifier(targetUrl);
    if (identifier) {
      const metaUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
        const res = await fetch(metaUrl, { signal: controller.signal });
        clearTimeout(timer);
        const latencyMs = Date.now() - startTime;
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => { headers[k] = v; });

        if (!res.ok) {
          log(`Internet Archive metadata returned HTTP ${res.status}.`);
          return {
            accessible: false,
            pipelineStatus: 'UNREACHABLE',
            httpStatus: res.status,
            latencyMs,
            mediaType: 'UNKNOWN',
            platform: 'Internet Archive',
            headers,
            technicalLogs: logs
          };
        }

        const meta: any = await res.json();
        if (!meta || Object.keys(meta).length === 0 || meta.is_dark) {
          log(`Internet Archive item "${identifier}" does not exist or is dark/unavailable.`);
          return {
            accessible: false,
            pipelineStatus: 'UNREACHABLE',
            httpStatus: 404,
            latencyMs,
            mediaType: 'UNKNOWN',
            platform: 'Internet Archive',
            headers,
            technicalLogs: logs,
            extractionNotice: `Internet Archive item "${identifier}" not found.`
          };
        }

        const probeMeta = PublicVideoPlatformsAdapter.extractInternetArchiveProbeMetadata(meta, identifier);
        const hasStdMeta = Object.keys(probeMeta.standardizedMetadata).length > 0;

        if (probeMeta.mp4File && probeMeta.directMp4Url) {
          log(`Resolved direct MP4 asset in Internet Archive container: ${probeMeta.directMp4Url}`);
          return {
            accessible: true,
            pipelineStatus: 'ACQUIRED',
            httpStatus: 200,
            latencyMs,
            mediaType: 'MP4',
            resolvedMediaUrl: probeMeta.directMp4Url,
            pageTitle: probeMeta.pageTitle,
            platform: 'Internet Archive',
            ...(probeMeta.resolution ? { resolution: probeMeta.resolution } : {}),
            ...(probeMeta.durationSec !== undefined ? { durationSec: probeMeta.durationSec } : {}),
            headers,
            technicalLogs: logs,
            extractionNotice: 'Direct MP4 stream resolved from Internet Archive metadata.',
            ...(hasStdMeta ? { standardizedMetadata: probeMeta.standardizedMetadata } : {})
          };
        }

        log(`Internet Archive item verified ("${probeMeta.pageTitle}"), but no direct .mp4 file found in item container.`);
        return {
          accessible: true,
          pipelineStatus: 'REACHABLE',
          httpStatus: 200,
          latencyMs,
          mediaType: 'HTML_PLAYER',
          pageTitle: probeMeta.pageTitle,
          platform: 'Internet Archive',
          ...(probeMeta.resolution ? { resolution: probeMeta.resolution } : {}),
          ...(probeMeta.durationSec !== undefined ? { durationSec: probeMeta.durationSec } : {}),
          headers,
          technicalLogs: logs,
          extractionNotice: 'Archive page reachable, no direct MP4 file attached.',
          ...(hasStdMeta ? { standardizedMetadata: probeMeta.standardizedMetadata } : {})
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startTime;
        log(`Internet Archive probe failed: ${err.message}`);
        return {
          accessible: false,
          pipelineStatus: 'UNREACHABLE',
          httpStatus: 0,
          latencyMs,
          mediaType: 'UNKNOWN',
          platform: 'Internet Archive',
          headers: {},
          technicalLogs: logs
        };
      }
    }

    // Case 3: Generic public video URL or direct .mp4
    const isDirectMp4 = uLower.endsWith('.mp4');
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
      const res = await fetch(targetUrl, {
        method: isDirectMp4 ? 'HEAD' : 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - startTime;
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => { headers[k] = v; });

      log(`HTTP Probe completed: Status ${res.status} (${latencyMs}ms)`);

      if (!res.ok) {
        return {
          accessible: false,
          pipelineStatus: res.status === 403 ? 'BLOCKED' : 'UNREACHABLE',
          httpStatus: res.status,
          latencyMs,
          mediaType: 'UNKNOWN',
          headers,
          technicalLogs: logs,
          extractionNotice: `Target server returned HTTP ${res.status}.`
        };
      }

      if (isDirectMp4 || headers['content-type']?.includes('video/mp4')) {
        log(`Direct MP4 progressive video stream verified reachable.`);
        return {
          accessible: true,
          pipelineStatus: 'ACQUIRED',
          httpStatus: res.status,
          latencyMs,
          mediaType: 'MP4',
          resolvedMediaUrl: targetUrl,
          headers,
          technicalLogs: logs
        };
      }

      let pageTitle: string | undefined;
      if (!isDirectMp4) {
        const html = await res.text().catch(() => '');
        const tMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (tMatch) pageTitle = tMatch[1].replace(/\s+/g, ' ').trim();
      }

      return {
        accessible: true,
        pipelineStatus: 'MEDIA_DETECTED',
        httpStatus: res.status,
        latencyMs,
        mediaType: 'HTML_PLAYER',
        pageTitle,
        headers,
        technicalLogs: logs
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      log(`Network probe failed: ${err.message}`);
      return {
        accessible: false,
        pipelineStatus: 'UNREACHABLE',
        httpStatus: 0,
        latencyMs,
        mediaType: 'UNKNOWN',
        headers: {},
        technicalLogs: logs,
        extractionNotice: `Network error: ${err.message}`
      };
    }
  }
}
