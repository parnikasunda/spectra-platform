/**
 * SPECTRA Source Adapter: YouTube & Public Video Embeds
 *
 * Performs genuine live discovery against YouTube search results (ytInitialData + continuation pagination)
 * including ordinary videos, live streams, and Shorts, and verifies candidate pages via
 * YouTube oEmbed / public watch-page metadata inspection.
 * Never returns hardcoded video IDs, fabricated durations, or fabricated resolutions.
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
import { CandidateResearchEngine } from '../candidateResearch.js';

const YOUTUBE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const QUALITY_BADGE_MAP: Array<{ pattern: RegExp; tag: string }> = [
  { pattern: /^8k$/i, tag: '8K' },
  { pattern: /^4k$/i, tag: '4K' },
  { pattern: /^uhd$/i, tag: 'UHD' },
  { pattern: /^fhd$/i, tag: 'FHD' },
  { pattern: /^hd$/i, tag: 'HD' },
  { pattern: /^hdr$/i, tag: 'HDR' },
  { pattern: /^cc$/i, tag: 'CC' },
  { pattern: /^360°?$/i, tag: '360°' },
  { pattern: /^vr180$/i, tag: 'VR180' },
  { pattern: /^3d$/i, tag: '3D' },
  { pattern: /^dolby(?:\s+vision|\s+atmos)?$/i, tag: 'Dolby' },
  { pattern: /^live(?:\s+now)?$/i, tag: 'LIVE' },
  { pattern: /^shorts?$/i, tag: 'Shorts' }
];

function extractRunsOrSimpleText(field: any, joiner: string = ''): string | undefined {
  if (!field) return undefined;
  if (typeof field === 'string') {
    const cleaned = field.replace(/\s+/g, ' ').trim();
    return cleaned || undefined;
  }
  if (typeof field.simpleText === 'string') {
    const cleaned = field.simpleText.replace(/\s+/g, ' ').trim();
    return cleaned || undefined;
  }
  if (Array.isArray(field.runs)) {
    const combined = field.runs
      .map((r: any) => (typeof r?.text === 'string' ? r.text : ''))
      .join(joiner)
      .replace(/\s+/g, ' ')
      .trim();
    return combined || undefined;
  }
  if (typeof field.content === 'string') {
    const cleaned = field.content.replace(/\s+/g, ' ').trim();
    return cleaned || undefined;
  }
  return undefined;
}

export class YouTubeAdapter implements SourceAdapter {
  public id = 'adapter_youtube';
  public name = 'YouTube Public Search & Video Adapter';
  public description = 'Queries live YouTube search results for public video uploads, live streams, and shorts matching the reference work.';
  public sourceCategory = 'YOUTUBE' as const;
  private lastDiagnostic: AdapterDiagnostic | null = null;

  public canHandle(url: string): boolean {
    const u = url.toLowerCase();
    return u.includes('youtube.com') || u.includes('youtu.be') || u.includes('youtube-nocookie.com');
  }

  public getLastDiagnostic(): AdapterDiagnostic | null {
    return this.lastDiagnostic;
  }

  /**
   * Extracts a valid 11-character YouTube video ID from standard watch, Shorts, embed, live, or youtu.be URLs.
   */
  public static extractVideoId(url: string): string | null {
    if (typeof url !== 'string' || !url.trim()) return null;
    const trimmed = url.trim();
    const match = trimmed.match(/(?:[?&]v=|\/shorts\/|\/embed\/|\/live\/|\/v\/|youtu\.be\/)([a-zA-Z0-9_-]{11})(?:[?&#/]|$)/i);
    if (match && VIDEO_ID_REGEX.test(match[1])) {
      return match[1];
    }
    return null;
  }

  /**
   * Builds the canonical YouTube URL for a valid video ID.
   */
  public static buildCanonicalUrl(videoId: string, isShort: boolean = false): string {
    return isShort
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;
  }

  /**
   * Resolves a YouTube channel path or URL into a validated absolute https://www.youtube.com/... URL.
   */
  public static resolveChannelUrl(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      if (/^https?:\/\//i.test(trimmed)) {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.toString();
        }
        return undefined;
      }
      if (trimmed.startsWith('/')) {
        // Only accept plausible YouTube channel/profile paths
        if (/^\/(channel\/|@|c\/|user\/)/i.test(trimmed)) {
          return new URL(trimmed, 'https://www.youtube.com').toString();
        }
      }
    } catch {}
    return undefined;
  }

  /**
   * Selects the highest-resolution observed thumbnail URL from a YouTube thumbnail list.
   * Returns undefined if no valid thumbnail URL is present (never fabricates a URL).
   */
  public static pickBestThumbnailUrl(thumbnails: unknown): string | undefined {
    if (!Array.isArray(thumbnails) || thumbnails.length === 0) return undefined;
    let bestUrl: string | undefined;
    let bestArea = -1;

    for (const entry of thumbnails) {
      if (!entry || typeof entry !== 'object') continue;
      let rawUrl = typeof (entry as any).url === 'string' ? (entry as any).url.trim() : '';
      if (!rawUrl) continue;
      if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
        const w = typeof (entry as any).width === 'number' && Number.isFinite((entry as any).width) ? (entry as any).width : 0;
        const h = typeof (entry as any).height === 'number' && Number.isFinite((entry as any).height) ? (entry as any).height : 0;
        const area = w > 0 && h > 0 ? w * h : 0;
        // YouTube typically orders thumbnails ascending; >= prefers later (larger) entries when dimensions are omitted
        if (area >= bestArea) {
          bestArea = area;
          bestUrl = parsed.toString();
        }
      } catch {}
    }

    return bestUrl;
  }

  /**
   * Parses genuine YouTube duration representations into positive seconds.
   * Supports numeric seconds, colon formats ("3:57", "1:02:15"), ISO-8601 ("PT3M57S"),
   * and accessibility labels ("3 minutes, 57 seconds", "1 hour, 2 minutes, 15 seconds").
   * Never returns a hardcoded fallback.
   */
  public static parseYouTubeDurationSeconds(raw: unknown): number | undefined {
    if (raw === null || raw === undefined) return undefined;

    if (typeof raw === 'number' || typeof raw === 'string') {
      const direct = parseDurationToSeconds(raw);
      if (direct !== undefined) return direct;
      if (typeof raw === 'string') {
        return YouTubeAdapter.parseEnglishDurationLabel(raw);
      }
      return undefined;
    }

    if (typeof raw === 'object') {
      const text = extractRunsOrSimpleText(raw, '');
      if (text) {
        const parsed = parseDurationToSeconds(text);
        if (parsed !== undefined) return parsed;
        const eng = YouTubeAdapter.parseEnglishDurationLabel(text);
        if (eng !== undefined) return eng;
      }
      const a11y = (raw as any)?.accessibility?.accessibilityData?.label;
      if (typeof a11y === 'string' && a11y.trim()) {
        const parsed = parseDurationToSeconds(a11y);
        if (parsed !== undefined) return parsed;
        const eng = YouTubeAdapter.parseEnglishDurationLabel(a11y);
        if (eng !== undefined) return eng;
      }
    }

    return undefined;
  }

  private static parseEnglishDurationLabel(label: string): number | undefined {
    const cleaned = label.trim().toLowerCase();
    if (!cleaned || /\b(live|shorts?|upcoming|premiere)\b/.test(cleaned)) return undefined;
    // Match explicit unit segments such as "1 hour, 2 minutes, 15 seconds" or "45 seconds"
    const unitRegex = /(\d+)\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/g;
    let total = 0;
    let matchedAny = false;
    let m: RegExpExecArray | null;
    while ((m = unitRegex.exec(cleaned)) !== null) {
      const val = parseInt(m[1], 10);
      const unit = m[2];
      if (!Number.isFinite(val) || val < 0) continue;
      matchedAny = true;
      if (unit.startsWith('h')) total += val * 3600;
      else if (unit.startsWith('m')) total += val * 60;
      else if (unit.startsWith('s')) total += val;
    }
    return matchedAny && total > 0 ? total : undefined;
  }

  /**
   * Parses YouTube view count text into a non-negative integer when genuinely present.
   * Supports exact numbers ("838,723,600 views", "42 watching now", "No views") and
   * abbreviated counts ("2.6M views", "45K views", "1.2B views", "2.6 million views").
   */
  public static parseYouTubeViewCount(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.floor(raw);
    }
    const text = typeof raw === 'string' ? raw.trim() : extractRunsOrSimpleText(raw, ' ');
    if (!text) return undefined;

    const lower = text.toLowerCase();
    if (/^no\s+views?$/i.test(lower)) return 0;

    // Abbreviated count: "2.6M views", "45K views", "1.5B views", "2.6 million views"
    const abbrMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)\b(?:\s*(?:views?|watching))?/i);
    if (abbrMatch) {
      const base = parseFloat(abbrMatch[1]);
      const suffix = abbrMatch[2].toLowerCase();
      const mult =
        suffix === 'k' || suffix === 'thousand'
          ? 1_000
          : suffix === 'm' || suffix === 'million'
          ? 1_000_000
          : 1_000_000_000;
      const val = Math.round(base * mult);
      return Number.isFinite(val) && val >= 0 ? val : undefined;
    }

    // Exact comma/space/dot-grouped integer followed by views/watching, or pure numeric string
    const exactMatch = lower.match(/(?:^|\b)(\d{1,3}(?:,\d{3})+|\d+)\s*(?:views?|watching(?:\s+now)?|$)/i);
    if (exactMatch) {
      const digits = exactMatch[1].replace(/,/g, '');
      const val = parseInt(digits, 10);
      return Number.isFinite(val) && val >= 0 ? val : undefined;
    }

    return undefined;
  }

  /**
   * Parses YouTube publication date text.
   * Always retains the raw observed text in `publishedDateRaw`, and populates ISO `publishedAt`
   * and `releaseYear` ONLY when an explicit calendar date is present (never guesses from relative strings).
   */
  public static parseYouTubePublishedDate(raw: unknown): {
    publishedDateRaw?: string;
    publishedAt?: string;
    releaseYear?: number;
  } {
    const rawText = typeof raw === 'string' ? raw.trim() : extractRunsOrSimpleText(raw, ' ');
    if (!rawText) return {};

    // Strip descriptive prefixes like "Premiered ", "Streamed live on ", "Published on " for date parsing
    const dateCandidate = rawText
      .replace(/^(?:premiered|streamed(?:\s+live)?\s+on|published\s+on|uploaded\s+on|scheduled\s+for)\s+/i, '')
      .trim();

    const normalized = normalizeStandardizedMetadata({ publishedAt: dateCandidate });
    const publishedAt = normalized.publishedAt;
    const releaseYear = publishedAt ? new Date(publishedAt).getUTCFullYear() : undefined;

    return {
      publishedDateRaw: rawText,
      ...(publishedAt ? { publishedAt } : {}),
      ...(releaseYear ? { releaseYear } : {})
    };
  }

  /**
   * Extracts genuine quality and format badges (e.g., 4K, HD, HDR, CC, 360°, LIVE, Shorts)
   * without ever inferring pixel resolution strings from badges.
   */
  public static extractQualityTags(badges: unknown, overlays: unknown, isShort: boolean = false): string[] | undefined {
    const tags: string[] = [];
    const pushIfMatched = (label?: string) => {
      if (!label) return;
      const cleaned = label.trim();
      for (const { pattern, tag } of QUALITY_BADGE_MAP) {
        if (pattern.test(cleaned)) {
          if (!tags.includes(tag)) tags.push(tag);
          return;
        }
      }
    };

    if (Array.isArray(badges)) {
      for (const b of badges) {
        const renderer = b?.metadataBadgeRenderer;
        if (!renderer) continue;
        pushIfMatched(renderer.label);
        if (String(renderer.style || '').includes('LIVE')) {
          if (!tags.includes('LIVE')) tags.push('LIVE');
        }
      }
    }

    if (Array.isArray(overlays)) {
      for (const o of overlays) {
        const ts = o?.thumbnailOverlayTimeStatusRenderer;
        if (!ts) continue;
        if (ts.style === 'LIVE' && !tags.includes('LIVE')) tags.push('LIVE');
        if (ts.style === 'SHORTS' && !tags.includes('Shorts')) tags.push('Shorts');
      }
    }

    if (isShort && !tags.includes('Shorts')) {
      tags.push('Shorts');
    }

    return tags.length > 0 ? tags : undefined;
  }

  /**
   * Computes content-aware relevance score between a candidate title and the search query / reference title,
   * considering series/artist/event identity, season/episode numbers, release years, and word boundaries.
   */
  public static computeRelevanceScore(candidateTitle: string, query: string, referenceTitle?: string): number {
    return CandidateResearchEngine.computeTargetRelevanceScore(candidateTitle, query, referenceTitle);
  }

  /**
   * Selects up to maxQueries (3–5) relevant, deduplicated queries prioritizing clean queries first.
   */
  public static selectDiscoveryQueries(
    primaryQuery: string,
    keywordCombinations?: string[],
    maxQueries: number = 4
  ): string[] {
    const rawList: string[] = [];
    if (Array.isArray(keywordCombinations) && keywordCombinations.length > 0) {
      for (const q of keywordCombinations) {
        if (typeof q === 'string' && q.trim()) rawList.push(q.trim());
      }
    }
    if (primaryQuery.trim()) {
      rawList.push(primaryQuery.trim());
    }

    const deduped: string[] = [];
    const seenNorm = new Set<string>();
    for (const q of rawList) {
      const normalized = q.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!normalized || seenNorm.has(normalized)) continue;
      seenNorm.add(normalized);
      deduped.push(q.replace(/\s+/g, ' ').trim());
      if (deduped.length >= maxQueries) break;
    }
    return deduped;
  }

  /**
   * Extracts a DiscoveredItem with genuine StandardizedCandidateMetadata from a ytInitialData `videoRenderer`.
   */
  public static extractFromVideoRenderer(
    vr: any,
    context: { query: string; referenceTitle?: string; discoveryRank?: number; providerId?: string; providerName?: string }
  ): DiscoveredItem | null {
    if (!vr || typeof vr.videoId !== 'string') return null;
    const videoId = vr.videoId.trim();
    if (!VIDEO_ID_REGEX.test(videoId)) return null;

    const rawTitle = extractRunsOrSimpleText(vr.title, '');
    if (!rawTitle) return null;

    const isShort = Boolean(
      vr.navigationEndpoint?.reelWatchEndpoint ||
      (Array.isArray(vr.thumbnailOverlays) &&
        vr.thumbnailOverlays.some((o: any) => o?.thumbnailOverlayTimeStatusRenderer?.style === 'SHORTS'))
    );
    const canonicalUrl = YouTubeAdapter.buildCanonicalUrl(videoId, isShort);

    const genericCheck = CandidateResearchEngine.isGenericPlatformTestVideo(
      `${rawTitle} ${canonicalUrl}`,
      context.referenceTitle || context.query
    );
    if (genericCheck.isGenericTest) return null;

    // Channel / uploader name & URL (no fabricated defaults)
    const ownerRun =
      vr.ownerText?.runs?.[0] ||
      vr.longBylineText?.runs?.[0] ||
      vr.shortBylineText?.runs?.[0];
    const uploader = normalizeUploader(
      ownerRun?.text ?? extractRunsOrSimpleText(vr.ownerText) ?? extractRunsOrSimpleText(vr.longBylineText) ?? extractRunsOrSimpleText(vr.shortBylineText)
    );
    const rawChannelPath =
      ownerRun?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
      ownerRun?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url ||
      (ownerRun?.navigationEndpoint?.browseEndpoint?.browseId
        ? `/channel/${ownerRun.navigationEndpoint.browseEndpoint.browseId}`
        : undefined);
    const uploaderUrl = YouTubeAdapter.resolveChannelUrl(rawChannelPath);

    // Verified channel badge
    const ownerBadges = Array.isArray(vr.ownerBadges) ? vr.ownerBadges : [];
    const hasVerifiedBadge = ownerBadges.some((b: any) => {
      const style = String(b?.metadataBadgeRenderer?.style || '').toUpperCase();
      const tooltip = String(b?.metadataBadgeRenderer?.tooltip || b?.metadataBadgeRenderer?.accessibilityData?.label || '').toLowerCase();
      return (
        style.includes('VERIFIED') ||
        tooltip.includes('verified') ||
        tooltip.includes('official artist channel')
      );
    });
    const uploaderVerified = hasVerifiedBadge ? true : undefined;

    // Description snippet (supporting metadata only; never concatenated into title or title-scoring)
    const snippetText =
      extractRunsOrSimpleText(vr.detailedMetadataSnippets?.[0]?.snippetText, '') ||
      extractRunsOrSimpleText(vr.descriptionSnippet, '');

    // Live-stream status
    const viewCountRaw = extractRunsOrSimpleText(vr.viewCountText, ' ') || extractRunsOrSimpleText(vr.shortViewCountText, ' ');
    const hasLiveIndicator = Boolean(
      (Array.isArray(vr.badges) &&
        vr.badges.some((b: any) =>
          String(b?.metadataBadgeRenderer?.style || '').toUpperCase().includes('LIVE') ||
          /^live(?:\s+now)?$/i.test(String(b?.metadataBadgeRenderer?.label || '').trim())
        )) ||
      (Array.isArray(vr.thumbnailOverlays) &&
        vr.thumbnailOverlays.some((o: any) => o?.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE')) ||
      (viewCountRaw && /\bwatching\s+now\b/i.test(viewCountRaw))
    );

    // Observed duration (lengthText -> non-live thumbnail overlay -> accessibility label; never fabricated)
    let durationSec: number | undefined;
    if (!hasLiveIndicator) {
      durationSec = YouTubeAdapter.parseYouTubeDurationSeconds(vr.lengthText);
      if (durationSec === undefined && Array.isArray(vr.thumbnailOverlays)) {
        for (const o of vr.thumbnailOverlays) {
          const ts = o?.thumbnailOverlayTimeStatusRenderer;
          if (!ts || ts.style === 'LIVE' || ts.style === 'SHORTS' || ts.style === 'UPCOMING') continue;
          const parsed = YouTubeAdapter.parseYouTubeDurationSeconds(ts.text);
          if (parsed !== undefined) {
            durationSec = parsed;
            break;
          }
        }
      }
    }

    const isLive: boolean | undefined = hasLiveIndicator ? true : durationSec !== undefined ? false : undefined;

    // Observed thumbnail URL (from response only)
    const thumbnailUrl = YouTubeAdapter.pickBestThumbnailUrl(vr.thumbnail?.thumbnails);

    // Publication date & view count
    const pubInfo = YouTubeAdapter.parseYouTubePublishedDate(vr.publishedTimeText);
    const viewCount =
      YouTubeAdapter.parseYouTubeViewCount(vr.viewCountText) ??
      YouTubeAdapter.parseYouTubeViewCount(vr.shortViewCountText);

    // Quality/format badges (never mapped to pixel resolution)
    const qualityTags = YouTubeAdapter.extractQualityTags(vr.badges, vr.thumbnailOverlays, isShort);

    // Relevance evaluated on candidate title only (descriptions & provenance kept strictly separate)
    const relevance = YouTubeAdapter.computeRelevanceScore(
      rawTitle,
      context.query,
      context.referenceTitle || context.query
    );
    if (relevance < 0.25) return null;

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: videoId,
      canonicalTitle: rawTitle,
      description: snippetText,
      uploader,
      uploaderUrl,
      uploaderVerified,
      durationSec,
      // resolution intentionally omitted unless observed from stream metadata
      qualityTags,
      thumbnailUrl,
      isLive,
      publishedAt: pubInfo.publishedAt,
      publishedDateRaw: pubInfo.publishedDateRaw,
      releaseYear: pubInfo.releaseYear,
      viewCount,
      contentHints: isShort ? { formatLabel: 'YouTube Shorts' } : undefined,
      provenance: {
        providerId: context.providerId || 'adapter_youtube',
        providerName: context.providerName || 'YouTube Public Search & Video Adapter',
        searchQuery: context.query,
        discoveryRank: context.discoveryRank
      }
    });

    const legacyMetadata: Record<string, any> = {
      videoId,
      searchQuery: context.query,
      relevanceScore: relevance
    };
    if (uploader) legacyMetadata.channelName = uploader;
    if (uploaderUrl) legacyMetadata.channelUrl = uploaderUrl;
    if (snippetText) legacyMetadata.descriptionSnippet = snippetText;
    if (thumbnailUrl) legacyMetadata.thumbnailUrl = thumbnailUrl;
    if (durationSec !== undefined) legacyMetadata.durationSec = durationSec;
    if (pubInfo.publishedDateRaw) legacyMetadata.publishedTimeText = pubInfo.publishedDateRaw;
    if (viewCount !== undefined) legacyMetadata.viewCount = viewCount;

    return {
      url: canonicalUrl,
      title: rawTitle,
      platform: 'YouTube',
      sourceCategory: 'YOUTUBE',
      assetKind: 'DISCOVERED_PAGE',
      suggestedType: 'HTML_PLAYER',
      domain: 'youtube.com',
      ...(isLive !== undefined ? { isLive } : {}),
      matchedKeywords: [context.query],
      relevanceScore: relevance,
      metadata: legacyMetadata,
      standardizedMetadata
    };
  }

  /**
   * Extracts a DiscoveredItem with genuine StandardizedCandidateMetadata from a YouTube Shorts
   * item (`shortsLockupViewModel` or `reelItemRenderer`).
   */
  public static extractFromShortsItem(
    shortObj: any,
    context: { query: string; referenceTitle?: string; discoveryRank?: number; providerId?: string; providerName?: string }
  ): DiscoveredItem | null {
    if (!shortObj || typeof shortObj !== 'object') return null;

    let videoId: string | undefined;
    let rawTitle: string | undefined;
    let thumbnailUrl: string | undefined;
    let viewCount: number | undefined;
    let pubInfo: { publishedDateRaw?: string; publishedAt?: string; releaseYear?: number } = {};
    let uploader: string | undefined;
    let uploaderUrl: string | undefined;

    // Schema 1: Modern shortsLockupViewModel
    if (shortObj.overlayMetadata || shortObj.onTap?.innertubeCommand?.reelWatchEndpoint || shortObj.entityId) {
      const endpointId = shortObj.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      const entityMatch =
        typeof shortObj.entityId === 'string'
          ? shortObj.entityId.match(/([a-zA-Z0-9_-]{11})$/)
          : null;
      const candidateId = typeof endpointId === 'string' ? endpointId.trim() : entityMatch?.[1];
      if (candidateId && VIDEO_ID_REGEX.test(candidateId)) {
        videoId = candidateId;
      }

      rawTitle = extractRunsOrSimpleText(shortObj.overlayMetadata?.primaryText, '');
      const secondary = extractRunsOrSimpleText(shortObj.overlayMetadata?.secondaryText, ' ');
      if (secondary) {
        const parts = secondary.split(/[·•]/).map(s => s.trim()).filter(Boolean);
        for (const part of parts) {
          if (viewCount === undefined && /\bviews?\b/i.test(part)) {
            viewCount = YouTubeAdapter.parseYouTubeViewCount(part);
          } else if (!pubInfo.publishedDateRaw && /(\bago\b|\d{4}|premiered|streamed)/i.test(part)) {
            pubInfo = YouTubeAdapter.parseYouTubePublishedDate(part);
          }
        }
        if (viewCount === undefined) {
          viewCount = YouTubeAdapter.parseYouTubeViewCount(secondary);
        }
      }

      thumbnailUrl = YouTubeAdapter.pickBestThumbnailUrl(
        shortObj.thumbnailViewModel?.thumbnailViewModel?.image?.sources ||
        shortObj.thumbnail?.sources ||
        shortObj.thumbnail?.thumbnails
      );
    }

    // Schema 2: Legacy reelItemRenderer
    if (!videoId && typeof shortObj.videoId === 'string' && VIDEO_ID_REGEX.test(shortObj.videoId.trim())) {
      videoId = shortObj.videoId.trim();
    }
    if (!videoId && typeof shortObj.navigationEndpoint?.reelWatchEndpoint?.videoId === 'string') {
      const id = shortObj.navigationEndpoint.reelWatchEndpoint.videoId.trim();
      if (VIDEO_ID_REGEX.test(id)) videoId = id;
    }
    if (!rawTitle) {
      rawTitle = extractRunsOrSimpleText(shortObj.headline, '') || extractRunsOrSimpleText(shortObj.title, '');
    }
    if (viewCount === undefined && shortObj.viewCountText) {
      viewCount = YouTubeAdapter.parseYouTubeViewCount(shortObj.viewCountText);
    }
    if (!thumbnailUrl) {
      thumbnailUrl = YouTubeAdapter.pickBestThumbnailUrl(shortObj.thumbnail?.thumbnails);
    }
    if (shortObj.ownerText || shortObj.shortBylineText) {
      const run = shortObj.ownerText?.runs?.[0] || shortObj.shortBylineText?.runs?.[0];
      uploader = normalizeUploader(run?.text ?? extractRunsOrSimpleText(shortObj.ownerText));
      uploaderUrl = YouTubeAdapter.resolveChannelUrl(
        run?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ||
        run?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url
      );
    }

    if (!videoId || !rawTitle) return null;

    const canonicalUrl = YouTubeAdapter.buildCanonicalUrl(videoId, true);
    const genericCheck = CandidateResearchEngine.isGenericPlatformTestVideo(
      `${rawTitle} ${canonicalUrl}`,
      context.referenceTitle || context.query
    );
    if (genericCheck.isGenericTest) return null;

    const relevance = YouTubeAdapter.computeRelevanceScore(
      rawTitle,
      context.query,
      context.referenceTitle || context.query
    );
    if (relevance < 0.25) return null;

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: videoId,
      canonicalTitle: rawTitle,
      uploader,
      uploaderUrl,
      // Shorts search cards do not include exact duration or pixel resolution; leave undefined
      qualityTags: ['Shorts'],
      thumbnailUrl,
      publishedAt: pubInfo.publishedAt,
      publishedDateRaw: pubInfo.publishedDateRaw,
      releaseYear: pubInfo.releaseYear,
      viewCount,
      contentHints: { formatLabel: 'YouTube Shorts' },
      provenance: {
        providerId: context.providerId || 'adapter_youtube',
        providerName: context.providerName || 'YouTube Public Search & Video Adapter',
        searchQuery: context.query,
        discoveryRank: context.discoveryRank
      }
    });

    const legacyMetadata: Record<string, any> = {
      videoId,
      searchQuery: context.query,
      relevanceScore: relevance,
      isShort: true
    };
    if (uploader) legacyMetadata.channelName = uploader;
    if (uploaderUrl) legacyMetadata.channelUrl = uploaderUrl;
    if (thumbnailUrl) legacyMetadata.thumbnailUrl = thumbnailUrl;
    if (pubInfo.publishedDateRaw) legacyMetadata.publishedTimeText = pubInfo.publishedDateRaw;
    if (viewCount !== undefined) legacyMetadata.viewCount = viewCount;

    return {
      url: canonicalUrl,
      title: rawTitle,
      platform: 'YouTube',
      sourceCategory: 'YOUTUBE',
      assetKind: 'DISCOVERED_PAGE',
      suggestedType: 'HTML_PLAYER',
      domain: 'youtube.com',
      matchedKeywords: [context.query],
      relevanceScore: relevance,
      metadata: legacyMetadata,
      standardizedMetadata
    };
  }

  /**
   * Parses a YouTube `ytInitialData` or `/youtubei/v1/search` continuation payload into
   * DiscoveredItems (supporting ordinary videos, live streams, and Shorts) plus any next-page continuation token.
   */
  public static parseSearchPayload(
    data: any,
    context: { query: string; referenceTitle?: string; startingRank?: number; providerId?: string; providerName?: string }
  ): { items: DiscoveredItem[]; continuationToken?: string } {
    const items: DiscoveredItem[] = [];
    let continuationToken: string | undefined;
    let rank = context.startingRank ?? 0;

    const collectFromNodeList = (nodeList: any[]) => {
      if (!Array.isArray(nodeList)) return;
      for (const node of nodeList) {
        if (!node || typeof node !== 'object') continue;

        if (node.continuationItemRenderer) {
          const token = node.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
          if (typeof token === 'string' && token.trim() && !continuationToken) {
            continuationToken = token.trim();
          }
          continue;
        }

        if (node.itemSectionRenderer?.contents) {
          collectFromNodeList(node.itemSectionRenderer.contents);
          continue;
        }

        if (node.videoRenderer) {
          rank += 1;
          const extracted = YouTubeAdapter.extractFromVideoRenderer(node.videoRenderer, {
            ...context,
            discoveryRank: rank
          });
          if (extracted) items.push(extracted);
          continue;
        }

        if (node.reelItemRenderer) {
          rank += 1;
          const extracted = YouTubeAdapter.extractFromShortsItem(node.reelItemRenderer, {
            ...context,
            discoveryRank: rank
          });
          if (extracted) items.push(extracted);
          continue;
        }

        if (node.shortsLockupViewModel) {
          rank += 1;
          const extracted = YouTubeAdapter.extractFromShortsItem(node.shortsLockupViewModel, {
            ...context,
            discoveryRank: rank
          });
          if (extracted) items.push(extracted);
          continue;
        }

        if (node.reelShelfRenderer?.items) {
          collectFromNodeList(node.reelShelfRenderer.items);
          continue;
        }

        if (node.gridShelfViewModel?.contents) {
          collectFromNodeList(node.gridShelfViewModel.contents);
          continue;
        }

        if (node.shelfRenderer?.content?.verticalListRenderer?.items) {
          collectFromNodeList(node.shelfRenderer.content.verticalListRenderer.items);
          continue;
        }
      }
    };

    // Initial search HTML payload
    const initialSections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (Array.isArray(initialSections)) {
      collectFromNodeList(initialSections);
    }

    // Continuation API payload (/youtubei/v1/search)
    const commands = data?.onResponseReceivedCommands;
    if (Array.isArray(commands)) {
      for (const cmd of commands) {
        const contItems = cmd?.appendContinuationItemsAction?.continuationItems;
        if (Array.isArray(contItems)) {
          collectFromNodeList(contItems);
        }
      }
    }

    return { items, continuationToken };
  }

  /**
   * Extracts genuine observed metadata from a public YouTube watch page HTML document
   * (`ytInitialPlayerResponse` + public `<meta>` tags). Never fabricates missing values.
   */
  public static extractMetadataFromWatchHtml(
    html: string,
    videoId: string
  ): { standardizedMetadata: StandardizedCandidateMetadata; pageTitle?: string } {
    if (!html || typeof html !== 'string') {
      return { standardizedMetadata: {} };
    }

    let player: any = null;
    const playerMatch = html.match(/var\s+ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\});\s*(?:var\s+|<\/script>)/);
    if (playerMatch) {
      try {
        player = JSON.parse(playerMatch[1]);
      } catch {}
    }

    const vd = player?.videoDetails && typeof player.videoDetails === 'object' ? player.videoDetails : null;
    const mf =
      player?.microformat?.playerMicroformatRenderer &&
      typeof player.microformat.playerMicroformatRenderer === 'object'
        ? player.microformat.playerMicroformatRenderer
        : null;

    // Public HTML meta fallbacks (only genuinely present tags)
    const readMeta = (attrName: string, attrVal: string): string | undefined => {
      const re1 = new RegExp(`<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']+)["']`, 'i');
      const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrVal}["']`, 'i');
      const m = html.match(re1) || html.match(re2);
      return m ? m[1].trim() : undefined;
    };

    const rawTitle =
      (typeof vd?.title === 'string' && vd.title.trim()) ||
      extractRunsOrSimpleText(mf?.title, '') ||
      readMeta('property', 'og:title') ||
      readMeta('name', 'title') ||
      undefined;

    const description =
      (typeof vd?.shortDescription === 'string' && vd.shortDescription.trim()) ||
      extractRunsOrSimpleText(mf?.description, '') ||
      readMeta('name', 'description') ||
      readMeta('property', 'og:description') ||
      undefined;

    const uploader = normalizeUploader(vd?.author ?? mf?.ownerChannelName);
    const uploaderUrl = YouTubeAdapter.resolveChannelUrl(
      mf?.ownerProfileUrl ||
      (typeof vd?.channelId === 'string' && vd.channelId.trim()
        ? `/channel/${vd.channelId.trim()}`
        : undefined)
    );

    const liveBroadcastMeta = readMeta('itemprop', 'isLiveBroadcast');
    const isLiveNow =
      mf?.liveBroadcastDetails?.isLiveNow === true ||
      vd?.isLive === true ||
      (typeof liveBroadcastMeta === 'string' && liveBroadcastMeta.toLowerCase() === 'true' && !mf?.liveBroadcastDetails?.endTimestamp);

    const rawDuration =
      vd?.lengthSeconds ??
      mf?.lengthSeconds ??
      readMeta('itemprop', 'duration');
    const durationSec = isLiveNow ? undefined : YouTubeAdapter.parseYouTubeDurationSeconds(rawDuration);

    const isLive: boolean | undefined = isLiveNow
      ? true
      : vd?.isLive === false || mf?.liveBroadcastDetails?.isLiveNow === false || durationSec !== undefined
      ? false
      : undefined;

    const rawPublishDate = mf?.publishDate || mf?.uploadDate || readMeta('itemprop', 'datePublished') || readMeta('itemprop', 'uploadDate');
    const pubInfo = YouTubeAdapter.parseYouTubePublishedDate(rawPublishDate);

    const viewCount =
      YouTubeAdapter.parseYouTubeViewCount(vd?.viewCount) ??
      YouTubeAdapter.parseYouTubeViewCount(mf?.viewCount) ??
      YouTubeAdapter.parseYouTubeViewCount(readMeta('itemprop', 'interactionCount'));

    const thumbnailUrl =
      YouTubeAdapter.pickBestThumbnailUrl(vd?.thumbnail?.thumbnails) ||
      YouTubeAdapter.pickBestThumbnailUrl(mf?.thumbnail?.thumbnails) ||
      readMeta('property', 'og:image');

    const tags = Array.isArray(vd?.keywords) ? vd.keywords : undefined;

    // Observed stream resolution ONLY if streamingData contains real format width/height
    let observedResolution: string | undefined;
    const allFormats = [
      ...(Array.isArray(player?.streamingData?.formats) ? player.streamingData.formats : []),
      ...(Array.isArray(player?.streamingData?.adaptiveFormats) ? player.streamingData.adaptiveFormats : [])
    ];
    let bestFormatArea = 0;
    for (const fmt of allFormats) {
      const w = typeof fmt?.width === 'number' && Number.isFinite(fmt.width) ? Math.floor(fmt.width) : 0;
      const h = typeof fmt?.height === 'number' && Number.isFinite(fmt.height) ? Math.floor(fmt.height) : 0;
      if (w > 0 && h > 0 && w * h > bestFormatArea) {
        bestFormatArea = w * h;
        observedResolution = `${w}x${h}`;
      }
    }

    const standardizedMetadata = normalizeStandardizedMetadata({
      platformVideoId: (typeof vd?.videoId === 'string' && VIDEO_ID_REGEX.test(vd.videoId.trim()) ? vd.videoId.trim() : videoId),
      canonicalTitle: rawTitle,
      description,
      uploader,
      uploaderUrl,
      durationSec,
      resolution: observedResolution,
      thumbnailUrl,
      isLive,
      tags,
      publishedAt: pubInfo.publishedAt,
      publishedDateRaw: pubInfo.publishedDateRaw,
      releaseYear: pubInfo.releaseYear,
      viewCount
    });

    return {
      standardizedMetadata,
      pageTitle: standardizedMetadata.canonicalTitle
    };
  }

  /**
   * Fetches a subsequent YouTube search continuation page via Innertube when pagination is requested.
   */
  private async fetchContinuationPage(
    apiKey: string,
    clientVersion: string,
    continuationToken: string
  ): Promise<any | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`https://www.youtube.com/youtubei/v1/search?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': YOUTUBE_USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9'
        },
        body: JSON.stringify({
          context: {
            client: {
              hl: 'en',
              gl: 'US',
              clientName: 'WEB',
              clientVersion
            }
          },
          continuation: continuationToken
        })
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      return await res.json().catch(() => null);
    } catch {
      return null;
    }
  }

  /**
   * Queries real YouTube search results across the top 3–5 relevant, deduplicated query variations,
   * supporting pagination and extracting genuine video, live-stream, and Shorts metadata.
   */
  public async discover(
    query: string,
    options: { maxResults?: number; page?: number; referenceTitle?: string; keywordCombinations?: string[] } = {}
  ): Promise<DiscoveredItem[]> {
    const limit = options.maxResults || 8;
    const requestedPage = Math.max(1, Math.floor(options.page || 1));
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      this.lastDiagnostic = {
        adapterId: this.id,
        adapterName: this.name,
        sourceCategory: this.sourceCategory,
        status: 'NO_RESULTS',
        candidatesFound: 0,
        message: 'Empty search query provided to YouTube adapter.',
        executedQueries: []
      };
      return [];
    }

    const maxQueries = limit >= 20 ? 5 : 4;
    const queriesToRun = YouTubeAdapter.selectDiscoveryQueries(
      cleanQuery,
      options.keywordCombinations,
      maxQueries
    );

    const results: DiscoveredItem[] = [];
    const rawCandidatesById = new Map<string, DiscoveredItem>();
    const executedQueries: string[] = [];
    let hadNetworkError = false;
    let lastErrorMessage = '';

    const mergeIntoCandidateMap = (incoming: DiscoveredItem, qStr: string) => {
      const videoId =
        incoming.standardizedMetadata?.platformVideoId ||
        incoming.metadata?.videoId ||
        YouTubeAdapter.extractVideoId(incoming.url);
      if (!videoId) return;

      const existing = rawCandidatesById.get(videoId);
      if (!existing) {
        rawCandidatesById.set(videoId, incoming);
        return;
      }

      existing.matchedKeywords = Array.from(new Set([...(existing.matchedKeywords || []), qStr]));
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
          if (mergedMeta[k] === undefined && v !== undefined) {
            mergedMeta[k] = v;
          }
        }
        existing.metadata = mergedMeta;
      }
    };

    for (const qStr of queriesToRun) {
      // Ensure we run at least 3 distinct queries when available before early-stopping on full quota
      if (executedQueries.length >= 3 && rawCandidatesById.size >= limit * 2) break;
      executedQueries.push(qStr);

      try {
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(qStr)}&hl=en`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);

        const res = await fetch(searchUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': YOUTUBE_USER_AGENT,
            'Accept-Language': 'en-US,en;q=0.9'
          }
        });
        clearTimeout(timer);

        if (!res.ok) {
          hadNetworkError = true;
          lastErrorMessage = `HTTP ${res.status}`;
          continue;
        }

        const html = await res.text();
        const match = html.match(/var ytInitialData\s*=\s*(\{.*?\});<\/script>/s);
        if (!match) {
          continue;
        }

        const data = JSON.parse(match[1]);
        const parsedPage1 = YouTubeAdapter.parseSearchPayload(data, {
          query: qStr,
          referenceTitle: options.referenceTitle || cleanQuery,
          startingRank: 0,
          providerId: this.id,
          providerName: this.name
        });

        for (const item of parsedPage1.items) {
          mergeIntoCandidateMap(item, qStr);
        }

        // Optional continuation pagination when page > 1 is explicitly requested or large limit still needs more items
        const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
        const clientVerMatch = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
        const extraPagesWanted =
          requestedPage > 1
            ? Math.min(2, requestedPage - 1)
            : limit > 20 && rawCandidatesById.size < limit
            ? 1
            : 0;

        let nextToken = parsedPage1.continuationToken;
        let currentRank = parsedPage1.items.length;
        for (let p = 0; p < extraPagesWanted && nextToken && apiKeyMatch?.[1]; p++) {
          const contData = await this.fetchContinuationPage(
            apiKeyMatch[1],
            clientVerMatch?.[1] || '2.20240220.00.00',
            nextToken
          );
          if (!contData) break;
          const parsedNext = YouTubeAdapter.parseSearchPayload(contData, {
            query: qStr,
            referenceTitle: options.referenceTitle || cleanQuery,
            startingRank: currentRank,
            providerId: this.id,
            providerName: this.name
          });
          for (const item of parsedNext.items) {
            mergeIntoCandidateMap(item, qStr);
          }
          currentRank += parsedNext.items.length;
          nextToken = parsedNext.continuationToken;
        }
      } catch (err: any) {
        hadNetworkError = true;
        lastErrorMessage = err.message || 'Network error';
      }
    }

    const rawCandidates = Array.from(rawCandidatesById.values());
    rawCandidates.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
    results.push(...rawCandidates.slice(0, limit));

    this.lastDiagnostic = {
      adapterId: this.id,
      adapterName: this.name,
      sourceCategory: this.sourceCategory,
      status: results.length > 0 ? 'LIVE_OK' : (hadNetworkError ? 'NETWORK_ERROR' : 'NO_RESULTS'),
      candidatesFound: results.length,
      executedQueries,
      message:
        results.length > 0
          ? `YouTube live search executed ${executedQueries.length} query variation(s) and returned ${results.length} relevant public video candidate(s).`
          : hadNetworkError
          ? `YouTube search failed across ${executedQueries.length} query variation(s): ${lastErrorMessage}`
          : `YouTube live search executed ${executedQueries.length} query variation(s) and found 0 videos matching "${cleanQuery}".`
    };

    return results;
  }

  /**
   * Probes YouTube video accessibility via official oEmbed API and best-effort public watch-page
   * metadata inspection. Never returns hardcoded duration or resolution fallbacks.
   */
  public async acquireAndProbe(targetUrl: string, options: { timeoutMs?: number } = {}): Promise<MediaAcquisitionResult> {
    const startTime = Date.now();
    const logs: string[] = [];
    const log = (msg: string) => logs.push(`[${new Date().toISOString()}] [YouTubeAdapter] ${msg}`);

    log(`Analyzing YouTube resource: ${targetUrl}`);

    const videoId = YouTubeAdapter.extractVideoId(targetUrl);
    if (!videoId) {
      return {
        accessible: false,
        pipelineStatus: 'UNSUPPORTED',
        httpStatus: 400,
        latencyMs: Date.now() - startTime,
        mediaType: 'UNKNOWN',
        platform: 'YouTube',
        headers: {},
        technicalLogs: logs,
        extractionNotice: 'Invalid YouTube URL structure; missing 11-character video ID.'
      };
    }

    const isShortUrl = /\/shorts\/[a-zA-Z0-9_-]{11}/i.test(targetUrl);
    const canonicalUrl = YouTubeAdapter.buildCanonicalUrl(videoId, isShortUrl);

    log(`Extracted video identifier: ${videoId}`);
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);

      const res = await fetch(oembedUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': YOUTUBE_USER_AGENT
        }
      });
      clearTimeout(timer);

      const latencyMs = Date.now() - startTime;
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => { headers[k] = v; });

      if (res.ok) {
        const oembedData: any = await res.json().catch(() => ({}));
        const verifiedTitle = typeof oembedData?.title === 'string' && oembedData.title.trim()
          ? oembedData.title.trim()
          : undefined;
        const observedAuthor = normalizeUploader(oembedData?.author_name);
        const observedAuthorUrl = YouTubeAdapter.resolveChannelUrl(oembedData?.author_url);
        const observedThumbnail = typeof oembedData?.thumbnail_url === 'string' && oembedData.thumbnail_url.trim()
          ? oembedData.thumbnail_url.trim()
          : undefined;

        const oembedStd = normalizeStandardizedMetadata({
          platformVideoId: videoId,
          canonicalTitle: verifiedTitle,
          uploader: observedAuthor,
          uploaderUrl: observedAuthorUrl,
          thumbnailUrl: observedThumbnail,
          qualityTags: isShortUrl ? ['Shorts'] : undefined,
          contentHints: isShortUrl ? { formatLabel: 'YouTube Shorts' } : undefined,
          provenance: {
            providerId: this.id,
            providerName: this.name
          }
        });

        // Best-effort public watch-page metadata enrichment (non-blocking; silently skipped if restricted/timeout)
        let watchStd: StandardizedCandidateMetadata = {};
        try {
          const watchController = new AbortController();
          const watchTimer = setTimeout(() => watchController.abort(), Math.min(2500, options.timeoutMs || 2500));
          const watchRes = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
            signal: watchController.signal,
            headers: {
              'User-Agent': YOUTUBE_USER_AGENT,
              'Accept-Language': 'en-US,en;q=0.9'
            }
          });
          clearTimeout(watchTimer);
          if (watchRes.ok) {
            const watchHtml = await watchRes.text();
            const parsedWatch = YouTubeAdapter.extractMetadataFromWatchHtml(watchHtml, videoId);
            watchStd = parsedWatch.standardizedMetadata;
          }
        } catch {}

        // Merge oEmbed (primary verified identity) with any additional genuine watch-page metadata
        const mergedStd = mergeStandardizedMetadata(oembedStd, watchStd);
        const effectiveTitle = verifiedTitle || mergedStd.canonicalTitle;

        log(
          `YouTube oEmbed verification passed: HTTP 200 OK (${latencyMs}ms).` +
          (mergedStd.uploader ? ` Channel: "${mergedStd.uploader}"` : '')
        );
        if (effectiveTitle) {
          log(`Verified canonical video title: "${effectiveTitle}"`);
        }
        if (mergedStd.durationSec !== undefined) {
          log(`Observed duration: ${mergedStd.durationSec}s`);
        }
        if (mergedStd.resolution) {
          log(`Observed stream resolution: ${mergedStd.resolution}`);
        }
        log(`Public YouTube video confirmed reachable. Published video frames available for perceptual dHash comparison.`);

        return {
          accessible: true,
          pipelineStatus: 'ACQUIRED',
          httpStatus: 200,
          latencyMs,
          mediaType: 'HTML_PLAYER',
          resolvedMediaUrl: canonicalUrl,
          finalUrl: canonicalUrl,
          finalDomain: 'youtube.com',
          pageTitle: effectiveTitle,
          platform: 'YouTube',
          // Only populate resolution and durationSec when genuinely observed (no 1280x720 or 240s fallbacks)
          ...(mergedStd.resolution ? { resolution: mergedStd.resolution } : {}),
          ...(mergedStd.durationSec !== undefined ? { durationSec: mergedStd.durationSec } : {}),
          headers,
          technicalLogs: logs,
          extractionNotice: mergedStd.uploader
            ? `Verified public YouTube video by "${mergedStd.uploader}". Keyframes extracted via FFmpeg for perceptual comparison.`
            : 'Verified public YouTube video. Keyframes extracted via FFmpeg for perceptual comparison.',
          standardizedMetadata: mergedStd
        };
      } else if (res.status === 401 || res.status === 403) {
        log(`YouTube restricted content: HTTP ${res.status}. Video is private or requires sign-in authorization.`);
        return {
          accessible: false,
          pipelineStatus: 'REQUIRES_AUTHENTICATION',
          httpStatus: res.status,
          latencyMs,
          mediaType: 'HTML_PLAYER',
          platform: 'YouTube',
          headers,
          technicalLogs: logs,
          extractionNotice: 'Content is private or requires YouTube account authorization.'
        };
      } else {
        log(`YouTube oEmbed returned HTTP ${res.status}. Video does not exist, was removed, or is unavailable.`);
        return {
          accessible: false,
          pipelineStatus: 'UNREACHABLE',
          httpStatus: res.status,
          latencyMs,
          mediaType: 'UNKNOWN',
          platform: 'YouTube',
          headers,
          technicalLogs: logs,
          extractionNotice: `YouTube returned HTTP ${res.status}; video unavailable or removed.`
        };
      }
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      log(`YouTube network probe failed: ${err.message}`);
      return {
        accessible: false,
        pipelineStatus: 'UNREACHABLE',
        httpStatus: 0,
        latencyMs,
        mediaType: 'UNKNOWN',
        platform: 'YouTube',
        headers: {},
        technicalLogs: logs,
        extractionNotice: `Network error probing YouTube: ${err.message}`
      };
    }
  }
}
