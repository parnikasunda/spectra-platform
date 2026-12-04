/**
 * SPECTRA Source Adapter Framework — Central Registry & Multi-Source Orchestrator
 */

import {
  SourceAdapter,
  DiscoveredItem,
  AdapterDiagnostic,
  StandardizedCandidateMetadata,
  normalizeStandardizedMetadata,
  mergeStandardizedMetadata
} from './types.js';
import { YouTubeAdapter } from './youtube.js';
import { StreamingServicesAdapter } from './streaming.js';
import { PublicVideoPlatformsAdapter } from './public_video.js';
import { O2TvSeriesAdapter } from './o2tvseries.js';
import { SuspectedPiracyAdapter } from './suspected_piracy.js';
import { WebCrawlerAdapter } from './web_crawler.js';
import { DiscoveryProvider } from '../../types.js';
import { SourceAdapterRegistry } from '../sourceAdapters.js';
import { SearchCoverageEngine } from '../searchCoverage.js';

export * from './types.js';
export { YouTubeAdapter } from './youtube.js';
export { StreamingServicesAdapter } from './streaming.js';
export { PublicVideoPlatformsAdapter } from './public_video.js';
export { O2TvSeriesAdapter } from './o2tvseries.js';
export { SuspectedPiracyAdapter } from './suspected_piracy.js';
export { WebCrawlerAdapter } from './web_crawler.js';

export class AdapterRegistry {
  private static o2tvAdapter = new O2TvSeriesAdapter();

  private static adapters: SourceAdapter[] = [
    new YouTubeAdapter(),
    new StreamingServicesAdapter(),
    new PublicVideoPlatformsAdapter(),
    AdapterRegistry.o2tvAdapter,
    new SuspectedPiracyAdapter(),
    new WebCrawlerAdapter() // Fallback
  ];

  private static lastRunDiagnostics: AdapterDiagnostic[] = [];

  public static getO2TvSeriesAdapter(): O2TvSeriesAdapter {
    return this.o2tvAdapter;
  }

  /**
   * Returns all active source adapters
   */
  public static getAllAdapters(): SourceAdapter[] {
    return this.adapters;
  }

  /**
   * Returns diagnostics from the most recent discovery sweep
   */
  public static getLastRunDiagnostics(): AdapterDiagnostic[] {
    return this.lastRunDiagnostics;
  }

  /**
   * Resolves the most appropriate adapter for a given target URL
   */
  public static getAdapterForUrl(url: string): SourceAdapter {
    for (const adapter of this.adapters) {
      if (adapter.canHandle(url)) {
        return adapter;
      }
    }
    return this.adapters[this.adapters.length - 1]; // WebCrawlerAdapter fallback
  }

  /**
   * Executes coordinated multi-source candidate discovery across real live endpoints:
   * - YouTube Public Search (ytInitialData + oEmbed)
   * - Public Video Platforms (Dailymotion REST API + Internet Archive Search API)
   * - Commercial Streaming Services (Live web search across Netflix / Hotstar / SonyLIV / Prime)
   * - O2TvSeries4u Persistent Discovery Source (https://o2tvseries4u.com/ catalog, pagination, episode & MP4 links)
   * - Suspected Piracy & Stream Indexers (Live web search & seed portals)
   * - General Web Search Crawler (DuckDuckGo HTML / Google Custom Search API)
   *
   * Never fabricates URLs. Records honest per-adapter diagnostics.
   */
  public static async executeMultiSourceDiscovery(
    query: string,
    options: {
      provider?: DiscoveryProvider;
      maxTotalCandidates?: number;
      referenceTitle?: string;
      targetReferenceId?: string;
      keywordCombinations?: string[];
      seedSources?: string[];
      o2tvEnabled?: boolean;
      o2tvBaseUrlOverride?: string;
    } = {}
  ): Promise<DiscoveredItem[]> {
    const provider = options.provider || 'ALL_SOURCES';
    const targetCount = Math.max(1, Math.min(1000, options.maxTotalCandidates || 250));
    const allDiscovered: DiscoveredItem[] = [];
    const diagnostics: AdapterDiagnostic[] = [];

    let selectedAdapters = this.adapters;

    if (provider === 'YOUTUBE_PUBLIC') {
      selectedAdapters = this.adapters.filter(a => a instanceof YouTubeAdapter);
    } else if (provider === 'STREAMING_SERVICES') {
      selectedAdapters = this.adapters.filter(a => a instanceof StreamingServicesAdapter);
    } else if (provider === 'SUSPECTED_PIRACY' || provider === 'STREAM_INDEXER' || provider === 'SPORTS_DIRECTORY' || provider === 'IPTV_PROBER') {
      selectedAdapters = this.adapters.filter(
        a => a instanceof O2TvSeriesAdapter || a instanceof SuspectedPiracyAdapter || a instanceof WebCrawlerAdapter
      );
    } else if (provider === 'PUBLIC_PLATFORMS') {
      selectedAdapters = this.adapters.filter(a => a instanceof PublicVideoPlatformsAdapter);
    } else if (provider === 'SEARCH_CRAWLER') {
      selectedAdapters = this.adapters.filter(a => a instanceof WebCrawlerAdapter);
    }

    if (options.o2tvEnabled === false) {
      selectedAdapters = selectedAdapters.filter(a => !(a instanceof O2TvSeriesAdapter));
    }

    // Filter out adapters disabled by investigator in SourceAdapterRegistry / SearchCoverageEngine (when running ALL_SOURCES)
    if (provider === 'ALL_SOURCES') {
      selectedAdapters = selectedAdapters.filter(a => {
        if (a instanceof YouTubeAdapter) return SourceAdapterRegistry.isAdapterEnabled('adapter_youtube');
        if (a instanceof StreamingServicesAdapter) return SourceAdapterRegistry.isAdapterEnabled('adapter_authorized_ott');
        if (a instanceof PublicVideoPlatformsAdapter) {
          return (
            SourceAdapterRegistry.isAdapterEnabled('adapter_dailymotion') ||
            SourceAdapterRegistry.isAdapterEnabled('adapter_public_video_platform')
          );
        }
        if (a instanceof O2TvSeriesAdapter || a instanceof SuspectedPiracyAdapter) {
          return SearchCoverageEngine.isEcosystemEnabled('configured_piracy_sources');
        }
        if (a instanceof WebCrawlerAdapter) {
          return SearchCoverageEngine.isEcosystemEnabled('web_search_crawler');
        }
        return true;
      });
    }

    for (const adapter of selectedAdapters) {
      if (!adapter.discover) continue;

      try {
        const perAdapterTarget =
          selectedAdapters.length === 1
            ? targetCount
            : Math.max(8, Math.ceil(targetCount / selectedAdapters.length) + 4);

        const items =
          adapter instanceof O2TvSeriesAdapter
            ? await adapter.discover(query, {
                maxResults: perAdapterTarget,
                referenceTitle: options.referenceTitle,
                targetReferenceId: options.targetReferenceId,
                keywordCombinations: options.keywordCombinations,
                baseUrlOverride: options.o2tvBaseUrlOverride
              })
            : await adapter.discover(query, {
                maxResults: perAdapterTarget,
                referenceTitle: options.referenceTitle,
                keywordCombinations: options.keywordCombinations,
                seedSources: options.seedSources
              });

        for (const it of items) {
          if (!it.originalUrl) it.originalUrl = it.url;
          if (!it.matchedKeywords || it.matchedKeywords.length === 0) {
            it.matchedKeywords = [query];
          }
          if (!it.referringPage) {
            it.referringPage = `${adapter.name}`;
          }
          if (!it.crawlStatus) {
            it.crawlStatus = 'DISCOVERED';
          }
          if (!it.sourceType) {
            it.sourceType = it.metadata?.seedSource ? 'configured_website' : 'title_search';
          }
          if (!it.matchMethod) {
            it.matchMethod = it.mediaUrl ? 'title_match, direct_media_link' : 'title_match';
          }
          if (!it.matchedContentId && options.targetReferenceId) {
            it.matchedContentId = options.targetReferenceId;
          }
          if (!it.candidateClassification) {
            it.candidateClassification =
              it.assetKind === 'VERIFIED_VIDEO_ASSET'
                ? 'VERIFIED_VIDEO_ASSET'
                : it.suggestedType === 'HLS_M3U8' || it.suggestedType === 'MP4' || it.suggestedType === 'WEBM'
                ? 'VIDEO_ASSET'
                : 'GENERAL_WEBPAGE';
          }
          const resolvedStd = AdapterRegistry.extractStandardizedMetadataFromItem(it, {
            providerId: adapter.id,
            providerName: adapter.name
          });
          if (Object.keys(resolvedStd).length > 0) {
            it.standardizedMetadata = resolvedStd;
          }
        }
        allDiscovered.push(...items);

        if (adapter.getLastDiagnostic) {
          const diag = adapter.getLastDiagnostic();
          if (diag) diagnostics.push(diag);
        }
      } catch (err: any) {
        console.warn(`[AdapterRegistry] Discovery error in ${adapter.name}:`, err.message);
        diagnostics.push({
          adapterId: adapter.id,
          adapterName: adapter.name,
          sourceCategory: adapter.sourceCategory,
          status: 'NETWORK_ERROR',
          candidatesFound: 0,
          message: `Adapter execution failed: ${err.message}`
        });
      }
    }

    this.lastRunDiagnostics = diagnostics;

    // Deduplicate by (normalized source_url + normalized media_url) so distinct video assets on the same webpage remain separate
    const unique = AdapterRegistry.deduplicateDiscoveredItems(allDiscovered);

    unique.sort((a, b) => {
      const aDirect = a.assetKind === 'VERIFIED_VIDEO_ASSET' || Boolean(a.mediaUrl) ? 1 : 0;
      const bDirect = b.assetKind === 'VERIFIED_VIDEO_ASSET' || Boolean(b.mediaUrl) ? 1 : 0;
      const aRel = a.relevanceScore ?? 0.5;
      const bRel = b.relevanceScore ?? 0.5;
      if (Math.abs(bRel - aRel) >= 0.08) return bRel - aRel;
      if (aDirect !== bDirect) return bDirect - aDirect;
      return bRel - aRel;
    });

    return unique.slice(0, targetCount);
  }

  /**
   * Builds a normalized StandardizedCandidateMetadata view from a DiscoveredItem,
   * preserving any explicit item.standardizedMetadata and lifting fields that existing
   * adapters already return in item.metadata — without fabricating missing values.
   */
  public static extractStandardizedMetadataFromItem(
    item: DiscoveredItem,
    providerContext?: { providerId?: string; providerName?: string }
  ): StandardizedCandidateMetadata {
    const m = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};

    const parseDigits = (val: unknown): number | undefined => {
      if (typeof val === 'number' && Number.isFinite(val)) return Math.floor(val);
      if (typeof val === 'string') {
        const match = val.match(/\d+/);
        if (match) return parseInt(match[0], 10);
      }
      return undefined;
    };

    const rawHints: Record<string, any> = {};
    if (m.seriesTitle) rawHints.seriesTitle = m.seriesTitle;
    const seasonNum = parseDigits(m.seasonNumber ?? m.seasonLabel);
    if (seasonNum !== undefined) rawHints.seasonNumber = seasonNum;
    const episodeNum = parseDigits(m.episodeNumber ?? m.episodeLabel);
    if (episodeNum !== undefined) rawHints.episodeNumber = episodeNum;
    if (m.episodeLabel) rawHints.episodeLabel = m.episodeLabel;
    if (m.downloadLinkLabel || m.formatLabel) rawHints.formatLabel = m.formatLabel || m.downloadLinkLabel;

    const rawProv: Record<string, any> = {};
    if (providerContext?.providerId) rawProv.providerId = providerContext.providerId;
    if (m.providerUsed || providerContext?.providerName) {
      rawProv.providerName = m.providerUsed || providerContext?.providerName;
    }
    if (m.searchQuery) rawProv.searchQuery = m.searchQuery;
    if (m.seedSource) rawProv.seedSource = m.seedSource;
    if (m.configuredSource) rawProv.configuredSource = m.configuredSource;
    if (typeof m.redirected === 'boolean') rawProv.redirected = m.redirected;
    if (m.embeddedIframeSrc) rawProv.embedIframeSrc = m.embeddedIframeSrc;

    const liftedLegacy = normalizeStandardizedMetadata({
      platformVideoId: m.videoId ?? m.identifier,
      description: m.description ?? m.descriptionSnippet,
      uploader: m.uploader ?? m.channelName ?? m.owner ?? m.creator ?? m.author,
      uploaderUrl: m.uploaderUrl ?? m.channelUrl,
      uploaderVerified: m.uploaderVerified,
      durationSec: m.durationSec ?? m.duration,
      resolution: m.resolution,
      qualityTags: m.qualityTags,
      thumbnailUrl: m.thumbnailUrl,
      isLive: typeof item.isLive === 'boolean' ? item.isLive : undefined,
      language: m.language,
      tags: m.tags,
      publishedAt: m.publishedAt ?? m.createdTime,
      publishedDateRaw: m.publishedDateRaw ?? m.publishedTimeText,
      releaseYear: m.releaseYear ?? m.year,
      viewCount: m.viewCount,
      contentHints: Object.keys(rawHints).length > 0 ? rawHints : undefined,
      provenance: Object.keys(rawProv).length > 0 ? rawProv : undefined
    });

    if (item.standardizedMetadata) {
      // Explicit standardizedMetadata takes precedence as primary; legacy fields fill gaps only
      return mergeStandardizedMetadata(item.standardizedMetadata, liftedLegacy);
    }
    return liftedLegacy;
  }

  /**
   * Deduplicates discovered items by normalized source_url and media_url:
   * - Two items with the same source_url and different non-empty media_urls stay separate
   *   (preserving distinct video assets on the same webpage).
   * - Two items with the same source_url where at least one lacks a media_url (or both share
   *   the same media_url) merge conservatively so richer provider metadata is never discarded.
   */
  public static deduplicateDiscoveredItems(items: DiscoveredItem[]): DiscoveredItem[] {
    const byExactKey = new Map<string, DiscoveredItem>();
    const byUrlNoMedia = new Map<string, DiscoveredItem>();
    const byUrlAny = new Map<string, DiscoveredItem>();
    const unique: DiscoveredItem[] = [];

    for (const rawItem of items) {
      const item: DiscoveredItem = { ...rawItem };
      const resolvedStd = AdapterRegistry.extractStandardizedMetadataFromItem(item);
      if (Object.keys(resolvedStd).length > 0) {
        item.standardizedMetadata = resolvedStd;
      }

      const normUrl = item.url.toLowerCase().trim();
      const normMedia = (item.mediaUrl || '').toLowerCase().trim();
      const dedupKey = `${normUrl}||${normMedia}`;

      let existing = byExactKey.get(dedupKey);
      if (!existing && normMedia) {
        existing = byUrlNoMedia.get(normUrl);
      } else if (!existing && !normMedia) {
        existing = byUrlAny.get(normUrl);
      }

      if (!existing) {
        byExactKey.set(dedupKey, item);
        if (!normMedia) {
          byUrlNoMedia.set(normUrl, item);
        }
        if (!byUrlAny.has(normUrl)) {
          byUrlAny.set(normUrl, item);
        }
        unique.push(item);
      } else {
        existing.matchedKeywords = Array.from(
          new Set([...(existing.matchedKeywords || []), ...(item.matchedKeywords || [])])
        );
        if ((item.relevanceScore ?? 0) > (existing.relevanceScore ?? 0)) {
          existing.relevanceScore = item.relevanceScore;
        }
        if (item.sourceType) {
          existing.sourceType = existing.sourceType
            ? existing.sourceType.includes(item.sourceType)
              ? existing.sourceType
              : `${existing.sourceType}, ${item.sourceType}`
            : item.sourceType;
        }
        if (item.matchMethod) {
          existing.matchMethod = existing.matchMethod
            ? existing.matchMethod.includes(item.matchMethod)
              ? existing.matchMethod
              : `${existing.matchMethod}, ${item.matchMethod}`
            : item.matchMethod;
        }
        if (item.referringPage) {
          existing.referringPage = existing.referringPage
            ? existing.referringPage.includes(item.referringPage)
              ? existing.referringPage
              : `${existing.referringPage}, ${item.referringPage}`
            : item.referringPage;
        }
        if (!existing.mediaUrl && item.mediaUrl) {
          existing.mediaUrl = item.mediaUrl;
          byUrlNoMedia.delete(normUrl);
          byExactKey.set(`${normUrl}||${normMedia}`, existing);
        }
        if (!existing.finalUrl && item.finalUrl) {
          existing.finalUrl = item.finalUrl;
        }
        if (!existing.finalDomain && item.finalDomain) {
          existing.finalDomain = item.finalDomain;
        }
        if (item.isLive === true) {
          existing.isLive = true;
        } else if (existing.isLive === undefined && item.isLive === false) {
          existing.isLive = false;
        }
        if ((!existing.title || /^https?:\/\//i.test(existing.title.trim())) && item.title && !/^https?:\/\//i.test(item.title.trim())) {
          existing.title = item.title;
        }
        if (existing.standardizedMetadata || item.standardizedMetadata) {
          const mergedStd = mergeStandardizedMetadata(existing.standardizedMetadata, item.standardizedMetadata);
          if (Object.keys(mergedStd).length > 0) {
            existing.standardizedMetadata = mergedStd;
          }
        }
        if (item.metadata) {
          const mergedLegacy: Record<string, any> = { ...(existing.metadata || {}) };
          for (const [k, v] of Object.entries(item.metadata)) {
            const cur = mergedLegacy[k];
            const curEmpty = cur === undefined || cur === null || (typeof cur === 'string' && cur.trim() === '');
            const incomingValid = v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
            if (curEmpty && incomingValid) {
              mergedLegacy[k] = v;
            }
          }
          existing.metadata = mergedLegacy;
        }
      }
    }

    return unique;
  }
}
