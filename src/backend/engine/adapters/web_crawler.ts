/**
 * SPECTRA Source Adapter: Generic Web Crawler & Arbitrary Public Websites
 *
 * Uses Google Custom Search JSON API (when GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX are configured)
 * or live DuckDuckGo HTML Search to discover genuine, verifiable public web URLs.
 * Never fabricates domains or slug-based URLs, and never defaults failed HTTP probes to 200 OK.
 */

import { SourceAdapter, DiscoveredItem, MediaAcquisitionResult, AdapterDiagnostic } from './types.js';
import { YouTubeAdapter } from './youtube.js';
import { CandidateResearchEngine } from '../candidateResearch.js';

export class WebCrawlerAdapter implements SourceAdapter {
  public id = 'adapter_web_crawler';
  public name = 'General Web Search Crawler (DuckDuckGo / Google CSE)';
  public description = 'Queries live search engine indexes for public web pages, articles, and video player embeds matching the reference content.';
  public sourceCategory = 'OTHER' as const;
  private lastDiagnostic: AdapterDiagnostic | null = null;

  public canHandle(_url: string): boolean {
    return true; // Fallback handler for any arbitrary URL
  }

  public getLastDiagnostic(): AdapterDiagnostic | null {
    return this.lastDiagnostic;
  }

  /**
   * Detects anti-bot, CAPTCHA, or rate-limit challenge responses from HTML search endpoints.
   */
  public static detectSearchBlockStatus(
    httpStatus: number,
    html: string
  ): { status: 'BLOCKED' | 'RATE_LIMITED'; reason: string } | null {
    const lower = html.toLowerCase();
    const hasRateLimitCue =
      httpStatus === 429 ||
      /too many requests|rate[- ]?limit|slow down|temporarily blocked/i.test(lower);
    if (hasRateLimitCue) {
      return {
        status: 'RATE_LIMITED',
        reason: `HTTP ${httpStatus} rate-limit response from upstream search provider`
      };
    }

    const hasBotChallengeCue =
      httpStatus === 202 ||
      httpStatus === 403 ||
      /anomaly-modal|anomaly\.js|bots use duckduckgo|cc=botnet|captcha|verify you are human|challenge-form|cf-turnstile|unusual traffic/i.test(
        lower
      );
    if (hasBotChallengeCue) {
      return {
        status: 'BLOCKED',
        reason:
          httpStatus === 202
            ? 'HTTP 202 anti-bot/CAPTCHA challenge returned by DuckDuckGo HTML endpoint'
            : `HTTP ${httpStatus} anti-bot/CAPTCHA challenge returned by upstream search provider`
      };
    }

    return null;
  }

  /**
   * Executes a live search query via configured Google Custom Search JSON API
   * (GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX) or DuckDuckGo HTML endpoint.
   * Explicitly distinguishes BLOCKED / RATE_LIMITED responses from genuine NO_RESULTS.
   */
  public static async searchLiveWeb(
    searchQuery: string,
    maxResults: number = 8
  ): Promise<{
    items: { url: string; title: string; domain: string }[];
    providerUsed: string;
    status: 'LIVE_OK' | 'NO_RESULTS' | 'BLOCKED' | 'RATE_LIMITED' | 'NETWORK_ERROR';
    httpStatus?: number;
    error?: string;
  }> {
    const googleKey = process.env.GOOGLE_SEARCH_API_KEY?.trim();
    const googleCx = process.env.GOOGLE_SEARCH_CX?.trim();
    let cseFailureNote: string | undefined;
    let cseFailureStatus: 'BLOCKED' | 'RATE_LIMITED' | 'NETWORK_ERROR' | undefined;
    let cseHttpStatus: number | undefined;

    // 1. Try existing supported configurable provider: Google Custom Search JSON API
    if (googleKey && googleCx) {
      try {
        const cseUrl = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(googleKey)}&cx=${encodeURIComponent(googleCx)}&q=${encodeURIComponent(searchQuery)}&num=${Math.min(10, maxResults)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        const res = await fetch(cseUrl, { signal: controller.signal });
        clearTimeout(timer);

        if (res.ok) {
          const json: any = await res.json();
          const items = (json.items || [])
            .filter((it: any) => it?.link && it?.title)
            .map((it: any) => {
              let domain = 'unknown';
              try {
                domain = new URL(it.link).hostname.replace(/^www\./, '').toLowerCase();
              } catch {}
              return { url: String(it.link), title: String(it.title).trim(), domain };
            });
          return {
            items,
            providerUsed: 'Google Custom Search API',
            status: items.length > 0 ? 'LIVE_OK' : 'NO_RESULTS',
            httpStatus: res.status
          };
        }

        cseHttpStatus = res.status;
        if (res.status === 429) {
          cseFailureStatus = 'RATE_LIMITED';
          cseFailureNote = 'Google Custom Search API returned HTTP 429 (quota/rate limit exceeded)';
        } else if (res.status === 403) {
          cseFailureStatus = 'BLOCKED';
          cseFailureNote = 'Google Custom Search API returned HTTP 403 (access/key rejected)';
        } else {
          cseFailureStatus = 'NETWORK_ERROR';
          cseFailureNote = `Google Custom Search API returned HTTP ${res.status}`;
        }
      } catch (err: any) {
        cseFailureStatus = 'NETWORK_ERROR';
        cseFailureNote = `Google Custom Search API request failed: ${err.message}`;
      }
    }

    // 2. Live DuckDuckGo HTML Search (no-key fallback)
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(searchQuery)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(ddgUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      });
      clearTimeout(timer);

      const html = await res.text();

      if (!res.ok) {
        const blockCheck = WebCrawlerAdapter.detectSearchBlockStatus(res.status, html);
        const status = blockCheck ? blockCheck.status : 'NETWORK_ERROR';
        const errMsg = blockCheck ? blockCheck.reason : `HTTP ${res.status}`;
        return {
          items: [],
          providerUsed: 'DuckDuckGo HTML Search',
          status,
          httpStatus: res.status,
          error: cseFailureNote ? `${cseFailureNote}; fallback ${errMsg}` : errMsg
        };
      }

      const regex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const items: { url: string; title: string; domain: string }[] = [];
      const seen = new Set<string>();
      let match: RegExpExecArray | null;

      while ((match = regex.exec(html)) !== null) {
        let href = match[1].trim();
        const uddgMatch = href.match(/[?&]uddg=([^&]+)/);
        if (uddgMatch) {
          try {
            href = decodeURIComponent(uddgMatch[1]);
          } catch {}
        }
        if (!href.startsWith('http://') && !href.startsWith('https://')) continue;
        // Skip DuckDuckGo internal ad/redirect links
        if (href.includes('duckduckgo.com/y.js') || href.includes('ad_domain')) continue;

        const rawTitle = match[2]
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"')
          .replace(/&#x27;/g, "'")
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/\s+/g, ' ')
          .trim();

        if (!rawTitle) continue;

        const norm = href.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);

        let domain = 'unknown';
        try {
          domain = new URL(href).hostname.replace(/^www\./, '').toLowerCase();
        } catch {
          continue;
        }

        items.push({ url: href, title: rawTitle, domain });
        if (items.length >= maxResults) break;
      }

      // CRITICAL: HTTP 202 is treated as res.ok=true by Fetch API, and DuckDuckGo returns
      // HTTP 202 with an anomaly/CAPTCHA page and zero result__a anchors. Never misreport as NO_RESULTS!
      if (items.length === 0) {
        const blockCheck = WebCrawlerAdapter.detectSearchBlockStatus(res.status, html);
        if (blockCheck) {
          return {
            items: [],
            providerUsed: 'DuckDuckGo HTML Search',
            status: blockCheck.status,
            httpStatus: res.status,
            error: cseFailureNote ? `${cseFailureNote}; fallback ${blockCheck.reason}` : blockCheck.reason
          };
        }
      }

      return {
        items,
        providerUsed: 'DuckDuckGo Live Web Search',
        status: items.length > 0 ? 'LIVE_OK' : 'NO_RESULTS',
        httpStatus: res.status
      };
    } catch (err: any) {
      return {
        items: [],
        providerUsed: cseFailureNote ? 'Google Custom Search API / DuckDuckGo HTML Search' : 'DuckDuckGo Live Web Search',
        status: cseFailureStatus || 'NETWORK_ERROR',
        httpStatus: cseHttpStatus,
        error: cseFailureNote ? `${cseFailureNote}; fallback network error: ${err.message}` : err.message
      };
    }
  }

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
        executedQueries: [],
        message: 'Empty search query.'
      };
      return [];
    }

    const targetIdentity = CandidateResearchEngine.parseReferenceTargetIdentity(
      { title: options.referenceTitle || cleanQuery },
      cleanQuery
    );
    const baseQueries = YouTubeAdapter.selectDiscoveryQueries(
      cleanQuery,
      options.keywordCombinations,
      3
    );
    const queriesToRun = Array.from(
      new Set(
        targetIdentity.contentType === 'LIVE_SPORTS'
          ? [`${baseQueries[0] || cleanQuery} watch live stream video`, ...baseQueries]
          : baseQueries
      )
    ).slice(0, 3);

    const results: DiscoveredItem[] = [];
    const seenUrls = new Set<string>();
    const executedQueries: string[] = [];
    let lastProviderUsed = 'DuckDuckGo Live Web Search';
    let lastSearchStatus: 'LIVE_OK' | 'NO_RESULTS' | 'BLOCKED' | 'RATE_LIMITED' | 'NETWORK_ERROR' = 'NO_RESULTS';
    let lastHttpStatus: number | undefined;
    let lastError: string | undefined;

    for (const qStr of queriesToRun) {
      if (results.length >= limit) break;
      executedQueries.push(qStr);
      const searchResult = await WebCrawlerAdapter.searchLiveWeb(qStr, limit * 2);
      lastProviderUsed = searchResult.providerUsed;
      lastSearchStatus = searchResult.status;
      lastHttpStatus = searchResult.httpStatus;
      if (searchResult.error) lastError = searchResult.error;

      // Stop issuing additional queries immediately if upstream search engine is blocking or rate-limiting us
      if (searchResult.status === 'BLOCKED' || searchResult.status === 'RATE_LIMITED') {
        break;
      }

      for (const item of searchResult.items) {
        const genericCheck = CandidateResearchEngine.isGenericPlatformTestVideo(
          `${item.title} ${item.url}`,
          options.referenceTitle || cleanQuery
        );
        if (genericCheck.isGenericTest) continue;

        const relevance = YouTubeAdapter.computeRelevanceScore(
          item.title,
          qStr,
          options.referenceTitle || cleanQuery
        );
        if (relevance < 0.25) continue;

        const uLower = item.url.toLowerCase();
        if (seenUrls.has(uLower)) continue;
        seenUrls.add(uLower);

        const isDirectHls = uLower.endsWith('.m3u8');
        const isDirectMp4 = uLower.endsWith('.mp4') || uLower.endsWith('.webm');
        const isImage = /\.(jpg|jpeg|png|webp|gif|bmp)(\?|$)/i.test(uLower);
        const isArticle =
          /\/(news|article|articles|blog|review|reviews|recap|story|press)\b/i.test(uLower) ||
          /\b(review|recap|news|explained|preview|report)\b/i.test(item.title.toLowerCase());

        const candidateClassification = isDirectHls || isDirectMp4
          ? 'VIDEO_ASSET'
          : isImage
          ? 'IMAGE'
          : isArticle
          ? 'ARTICLE'
          : 'GENERAL_WEBPAGE';

        const assetKind = isDirectHls || isDirectMp4
          ? 'VERIFIED_VIDEO_ASSET'
          : isImage
          ? 'IMAGE'
          : isArticle
          ? 'ARTICLE'
          : 'DISCOVERED_PAGE';

        results.push({
          url: item.url,
          originalUrl: item.url,
          finalUrl: item.url,
          finalDomain: item.domain,
          referringPage: `${searchResult.providerUsed} (Query: "${qStr}")`,
          matchedKeywords: [qStr],
          crawlStatus: 'DISCOVERED',
          candidateClassification,
          title: item.title,
          platform: item.domain,
          sourceCategory: isDirectHls || isDirectMp4 ? 'DIRECT_STREAM' : 'OTHER',
          assetKind,
          suggestedType: isDirectHls ? 'HLS_M3U8' : (isDirectMp4 ? 'MP4' : 'HTML_PLAYER'),
          domain: item.domain,
          isLive: isDirectHls,
          relevanceScore: relevance,
          metadata: {
            searchQuery: qStr,
            providerUsed: searchResult.providerUsed,
            relevanceScore: relevance
          }
        });

        if (results.length >= limit) break;
      }
    }

    const hasGoogleCse = Boolean(process.env.GOOGLE_SEARCH_API_KEY?.trim() && process.env.GOOGLE_SEARCH_CX?.trim());
    let finalStatus: AdapterDiagnostic['status'];
    if (results.length > 0) {
      finalStatus = 'LIVE_OK';
    } else if (lastSearchStatus === 'BLOCKED' || lastSearchStatus === 'RATE_LIMITED') {
      finalStatus = lastSearchStatus;
    } else if (lastSearchStatus === 'NETWORK_ERROR' || lastError) {
      finalStatus = 'NETWORK_ERROR';
    } else {
      finalStatus = 'NO_RESULTS';
    }

    const cseHint =
      (finalStatus === 'BLOCKED' || finalStatus === 'RATE_LIMITED') && !hasGoogleCse
        ? ' Configure existing GOOGLE_SEARCH_API_KEY & GOOGLE_SEARCH_CX to enable Google Custom Search JSON API.'
        : '';

    this.lastDiagnostic = {
      adapterId: this.id,
      adapterName: this.name,
      sourceCategory: this.sourceCategory,
      status: finalStatus,
      candidatesFound: results.length,
      requiresCredentials: (finalStatus === 'BLOCKED' || finalStatus === 'RATE_LIMITED') && !hasGoogleCse,
      executedQueries,
      httpStatus: lastHttpStatus,
      providerUsed: lastProviderUsed,
      message:
        results.length > 0
          ? `${lastProviderUsed}: searched ${executedQueries.length} query variation(s), discovered ${results.length} relevant web page(s).`
          : finalStatus === 'BLOCKED' || finalStatus === 'RATE_LIMITED'
          ? `${lastProviderUsed} ${finalStatus}: ${lastError || `HTTP ${lastHttpStatus || 'unknown'}`}.${cseHint}`
          : lastError
          ? `${lastProviderUsed} error: ${lastError}`
          : `${lastProviderUsed}: searched ${executedQueries.length} query variation(s), discovered 0 relevant web page(s).`
    };

    return results;
  }

  public async acquireAndProbe(targetUrl: string, options: { timeoutMs?: number } = {}): Promise<MediaAcquisitionResult> {
    const startTime = Date.now();
    const logs: string[] = [];
    const log = (msg: string) => logs.push(`[${new Date().toISOString()}] [WebCrawlerAdapter] ${msg}`);

    log(`Probing web target: ${targetUrl}`);
    const uLower = targetUrl.toLowerCase();

    const isDirectHls = uLower.includes('.m3u8');
    const isDirectMp4 = uLower.includes('.mp4');

    let domain = 'web';
    try {
      domain = new URL(targetUrl).hostname.replace(/^www\./, '').toLowerCase();
    } catch {}

    // Compliance safeguard: Never automatically download torrent payloads or execute untrusted files
    if (
      uLower.startsWith('magnet:') ||
      /\.(torrent|exe|msi|apk|dmg|bat|sh|scr)(\?|$)/i.test(uLower)
    ) {
      log(`[Compliance Safeguard] Target is a torrent payload or untrusted executable (${targetUrl}). Automatic download or execution is strictly prohibited.`);
      return {
        accessible: false,
        pipelineStatus: 'UNSUPPORTED',
        httpStatus: 0,
        latencyMs: Date.now() - startTime,
        mediaType: 'UNKNOWN',
        finalUrl: targetUrl,
        finalDomain: domain,
        redirected: false,
        crawlStatus: 'TORRENT_PAYLOAD_SKIPPED',
        candidateClassification: 'GENERAL_WEBPAGE',
        platform: domain,
        headers: {},
        technicalLogs: logs,
        extractionNotice: 'Torrent payload / untrusted binary skipped per security compliance policy.'
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs || 5000);
      const res = await fetch(targetUrl, {
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        signal: controller.signal
      });
      clearTimeout(timer);

      const httpStatus = res.status;
      const latencyMs = Date.now() - startTime;
      const finalUrl = res.url || targetUrl;
      let finalDomain = domain;
      try {
        finalDomain = new URL(finalUrl).hostname.replace(/^www\./, '').toLowerCase();
      } catch {}
      const redirected = Boolean(res.redirected || finalUrl.replace(/\/$/, '').toLowerCase() !== targetUrl.replace(/\/$/, '').toLowerCase());

      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => { headers[k] = v; });

      log(
        `Web target returned HTTP ${httpStatus} (${latencyMs}ms)${redirected ? ` [Redirected -> ${finalUrl} (${finalDomain})]` : ''}`
      );

      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 451) {
        log(`Target returned HTTP ${httpStatus} (Forbidden / Anti-bot or Auth wall). Respecting access restriction.`);
        return {
          accessible: false,
          pipelineStatus: 'BLOCKED',
          httpStatus,
          latencyMs,
          mediaType: 'UNKNOWN',
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: httpStatus === 401 || httpStatus === 451 ? 'ACCESS_RESTRICTED' : 'BLOCKED',
          candidateClassification: 'GENERAL_WEBPAGE',
          platform: finalDomain,
          headers,
          technicalLogs: logs,
          extractionNotice: `Target server returned HTTP ${httpStatus} (Access Blocked).`
        };
      }

      if (httpStatus >= 400) {
        log(`HTTP status ${httpStatus} indicates resource is offline or not found.`);
        return {
          accessible: false,
          pipelineStatus: 'UNREACHABLE',
          httpStatus,
          latencyMs,
          mediaType: 'UNKNOWN',
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: 'UNREACHABLE',
          candidateClassification: 'GENERAL_WEBPAGE',
          platform: finalDomain,
          headers,
          technicalLogs: logs,
          extractionNotice: `Target server returned HTTP ${httpStatus}.`
        };
      }

      const contentType = (headers['content-type'] || '').toLowerCase();

      if (contentType.startsWith('image/')) {
        log(`Target resolved to static image asset (${contentType}), not a video stream.`);
        return {
          accessible: true,
          pipelineStatus: 'REACHABLE',
          httpStatus,
          latencyMs,
          mediaType: 'UNKNOWN',
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
          candidateClassification: 'IMAGE',
          platform: finalDomain,
          headers,
          technicalLogs: logs,
          extractionNotice: 'Static image asset (not a video asset).'
        };
      }

      if (isDirectHls || contentType.includes('mpegurl')) {
        const bodyText = await res.text().catch(() => '');
        if (bodyText.includes('#EXT-X-KEY') && (bodyText.includes('SAMPLE-AES') || bodyText.includes('skd://') || bodyText.includes('widevine'))) {
          log(`Detected encrypted HLS manifest (#EXT-X-KEY DRM).`);
          return {
            accessible: false,
            pipelineStatus: 'DRM_PROTECTED',
            httpStatus,
            latencyMs,
            mediaType: 'HLS_M3U8',
            finalUrl,
            finalDomain,
            redirected,
            crawlStatus: 'ACCESS_RESTRICTED',
            candidateClassification: 'VIDEO_ASSET',
            platform: finalDomain,
            drmScheme: 'SAMPLE-AES / FairPlay / Widevine',
            headers,
            technicalLogs: logs,
            extractionNotice: 'Encrypted HLS manifest; DRM circumvention is prohibited.'
          };
        }
        log(`Verified unencrypted HLS stream manifest (.m3u8).`);
        return {
          accessible: true,
          pipelineStatus: 'ACQUIRED',
          httpStatus,
          latencyMs,
          mediaType: 'HLS_M3U8',
          resolvedMediaUrl: finalUrl,
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
          candidateClassification: 'VERIFIED_VIDEO_ASSET',
          platform: finalDomain,
          headers,
          technicalLogs: logs
        };
      }

      if (isDirectMp4 || contentType.includes('video/mp4') || contentType.includes('video/webm')) {
        log(`Verified direct progressive video file (${contentType || 'MP4'}).`);
        return {
          accessible: true,
          pipelineStatus: 'ACQUIRED',
          httpStatus,
          latencyMs,
          mediaType: 'MP4',
          resolvedMediaUrl: finalUrl,
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
          candidateClassification: 'VERIFIED_VIDEO_ASSET',
          platform: finalDomain,
          headers,
          technicalLogs: logs
        };
      }

      // Parse HTML page to inspect actual title and check for embedded video / stream links
      const html = await res.text().catch(() => '');
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const pageTitle = titleMatch
        ? titleMatch[1]
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/\s+/g, ' ')
            .trim()
        : undefined;

      if (pageTitle) {
        log(`Verified HTML page title: "${pageTitle}"`);
      }

      // Check if HTML embeds a direct .m3u8 or .mp4 stream URL
      const embeddedStreamMatch = html.match(/https?:\/\/[^"'\\\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/i);
      const hasVideoTagOrIframe = /<(?:video|iframe|embed)\b/i.test(html);

      if (embeddedStreamMatch) {
        const streamUrl = embeddedStreamMatch[0];
        log(`Detected embedded media stream URL in HTML: ${streamUrl}`);
        return {
          accessible: true,
          pipelineStatus: 'ACQUIRED',
          httpStatus,
          latencyMs,
          mediaType: streamUrl.toLowerCase().includes('.m3u8') ? 'HLS_M3U8' : 'MP4',
          resolvedMediaUrl: streamUrl,
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
          candidateClassification: 'VERIFIED_VIDEO_ASSET',
          pageTitle,
          platform: finalDomain,
          headers,
          technicalLogs: logs,
          extractionNotice: `Extracted direct media stream (${streamUrl}) from HTML page.`
        };
      }

      if (hasVideoTagOrIframe) {
        log(`HTML page is reachable and contains an embedded player (<video>/<iframe>), but no direct unencrypted raw stream URL was exposed.`);
        return {
          accessible: true,
          pipelineStatus: 'MEDIA_DETECTED',
          httpStatus,
          latencyMs,
          mediaType: 'HTML_PLAYER',
          finalUrl,
          finalDomain,
          redirected,
          crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
          candidateClassification: 'VIDEO_ASSET',
          pageTitle,
          platform: finalDomain,
          headers,
          technicalLogs: logs,
          extractionNotice: 'Reachable web page with embedded player container; unverified without direct stream extraction.'
        };
      }

      const isArticlePage =
        /<article\b/i.test(html) ||
        /property=["']og:type["']\s+content=["']article["']/i.test(html) ||
        /\/(news|article|blog|review)\b/i.test(finalUrl);

      log(`HTML web page is reachable (HTTP 200), classified as ${isArticlePage ? 'ARTICLE' : 'GENERAL_WEBPAGE'} (no direct video stream).`);
      return {
        accessible: true,
        pipelineStatus: 'REACHABLE',
        httpStatus,
        latencyMs,
        mediaType: 'UNKNOWN',
        finalUrl,
        finalDomain,
        redirected,
        crawlStatus: redirected ? 'REDIRECTED_ACCESSIBLE' : 'CRAWLED_OK',
        candidateClassification: isArticlePage ? 'ARTICLE' : 'GENERAL_WEBPAGE',
        pageTitle,
        platform: finalDomain,
        headers,
        technicalLogs: logs,
        extractionNotice: 'Web page is reachable (HTTP 200) and references the topic, but contains no direct video stream.'
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      log(`Network probe failed (host unreachable or DNS error): ${err.message}`);
      return {
        accessible: false,
        pipelineStatus: 'UNREACHABLE',
        httpStatus: 0,
        latencyMs,
        mediaType: 'UNKNOWN',
        finalUrl: targetUrl,
        finalDomain: domain,
        redirected: false,
        crawlStatus: 'UNREACHABLE',
        candidateClassification: 'GENERAL_WEBPAGE',
        platform: domain,
        headers: {},
        technicalLogs: logs,
        extractionNotice: `Target host unreachable: ${err.message}`
      };
    }
  }
}
