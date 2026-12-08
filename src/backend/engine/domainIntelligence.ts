/**
 * SPECTRA Anti-Piracy Intelligence & Evidence Platform
 * Stage 1: Domain & Content Discovery Expansion + Persistent Domain Intelligence Registry
 */

import { ArgusDatabase } from '../db/database.js';
import {
  ReferenceItem,
  CandidateItem,
  EvidenceRecord,
  SeedSourceProbeResult,
  DomainIntelligenceRecord,
  DomainClassification,
  DomainAccessibilityStatus,
  DomainDiscoveryOrigin,
  DomainAssociatedPage,
  DomainHistoryEvent,
  ContentAwareQueryPlan,
  DomainRevisitReport
} from '../types.js';
import { CandidateResearchEngine } from './candidateResearch.js';

const COUNTRY_AND_TEAM_ALIASES: Record<string, string[]> = {
  ind: ['India', 'Team India', 'IND'],
  india: ['IND', 'India', 'Team India'],
  nz: ['New Zealand', 'Blackcaps', 'NZ'],
  'new zealand': ['NZ', 'New Zealand', 'Blackcaps'],
  aus: ['Australia', 'AUS'],
  australia: ['AUS', 'Australia'],
  eng: ['England', 'ENG'],
  england: ['ENG', 'England'],
  pak: ['Pakistan', 'PAK'],
  pakistan: ['PAK', 'Pakistan'],
  sa: ['South Africa', 'Proteas', 'SA', 'RSA'],
  'south africa': ['SA', 'RSA', 'South Africa'],
  wi: ['West Indies', 'Windies', 'WI'],
  'west indies': ['WI', 'West Indies'],
  sl: ['Sri Lanka', 'SL'],
  'sri lanka': ['SL', 'Sri Lanka'],
  ban: ['Bangladesh', 'BAN'],
  afg: ['Afghanistan', 'AFG']
};

const PUBLIC_VIDEO_DOMAINS = new Set([
  'youtube.com',
  'youtu.be',
  'dailymotion.com',
  'dai.ly',
  'vimeo.com',
  'archive.org',
  'wikimedia.org',
  'commons.wikimedia.org',
  'twitch.tv'
]);

const AUTHORIZED_OTT_DOMAINS = new Set([
  'netflix.com',
  'hotstar.com',
  'jiocinema.com',
  'sonyliv.com',
  'primevideo.com',
  'amazon.com',
  'zee5.com',
  'disneyplus.com',
  'hulu.com',
  'tv.apple.com',
  'espn.com',
  'espncricinfo.com',
  'icc-cricket.com',
  'bcci.tv',
  'willow.tv',
  'skysports.com',
  'kayosports.com.au',
  'fancode.com'
]);

const GENERAL_REFERENCE_DOMAINS = new Set([
  'wikipedia.org',
  'en.wikipedia.org',
  'imdb.com',
  'rottentomatoes.com',
  'themoviedb.org',
  'cricbuzz.com',
  'bbc.com',
  'bbc.co.uk',
  'theguardian.com',
  'reuters.com',
  'apnews.com',
  'nytimes.com',
  'washingtonpost.com',
  'forbes.com',
  'cnn.com',
  'yahoo.com',
  'ndtv.com',
  'timesofindia.indiatimes.com',
  'hindustantimes.com',
  'indianexpress.com',
  // Mainstream editorial, entertainment, and music/culture publishers
  'elle.com',
  'cosmopolitan.com',
  'deadline.com',
  'nme.com',
  'variety.com',
  'hollywoodreporter.com',
  'rollingstone.com',
  'billboard.com',
  'pitchfork.com',
  'people.com',
  'usmagazine.com',
  'ew.com',
  'vulture.com',
  'decider.com',
  'harpersbazaar.com',
  'esquire.com',
  'vanityfair.com',
  'vogue.com',
  'glamour.com',
  'gq.com',
  'eonline.com',
  'etonline.com',
  'tmz.com',
  'popcrush.com',
  'genius.com'
]);

const KNOWN_PIRACY_BRAND_TOKENS = new Set([
  'o2tvseries',
  'kickasstorrents',
  'unblockit',
  'thepiratebay',
  '1337x',
  'yts',
  'fmovies',
  '123movies',
  'soap2day',
  'putlocker',
  'crichd',
  'cricfree',
  'smartcric',
  'touchcric',
  'webcric',
  'streameast',
  'buffstreams',
  'vipbox',
  'viprow',
  'rojadirecta',
  'daddylive',
  ' Hesgoal'.trim().toLowerCase(),
  'footybite',
  'totalsportek',
  'vidssave',
  'savefrom',
  'y2mate',
  'ssyoutube',
  'vegamovies',
  'katmoviehd',
  'filmyzilla',
  'mp4moviez',
  'tamilrockers',
  'movierulz',
  'pikashow',
  'doodstream',
  'streamtape',
  'mixdrop',
  'filemoon',
  'vidplay',
  'upcloud'
]);

const EMBED_AND_STREAM_BRAND_TOKENS = new Set([
  'doodstream',
  'dood',
  'streamtape',
  'mixdrop',
  'filemoon',
  'vidplay',
  'upcloud',
  'vidsrc',
  'embed',
  'player',
  'hls',
  'cdn',
  'googlevideo',
  'akamaized',
  'cloudfront'
]);

export class DomainIntelligenceEngine {
  /**
   * Normalizes any hostname or URL into a clean lowercase domain without leading www.
   */
  public static normalizeDomain(urlOrDomain: string): string {
    const raw = (urlOrDomain || '').trim();
    if (!raw) return '';
    try {
      const parsed = raw.includes('://') ? new URL(raw) : new URL(`https://${raw}`);
      return parsed.hostname.toLowerCase().replace(/^www\d*\./, '');
    } catch {
      return raw
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^www\d*\./, '')
        .split('/')[0]
        .split(':')[0]
        .trim();
    }
  }

  /**
   * Extracts a normalized root brand token from a domain so mirrors across TLDs
   * (e.g., o2tvseries4u.com, o2tvseries.co, o2tvseries.org) cluster together.
   */
  public static extractRootBrandToken(urlOrDomain: string): string {
    const domain = this.normalizeDomain(urlOrDomain);
    if (!domain) return 'unknown';

    // Handle multi-part public suffixes (.co.uk, .com.au, .pages.dev, .blogspot.com)
    const parts = domain.split('.').filter(Boolean);
    let sld = parts[0] || domain;
    if (parts.length >= 3) {
      const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
      if (['co.uk', 'com.au', 'co.nz', 'co.in', 'org.uk', 'com.br'].includes(lastTwo)) {
        sld = parts[parts.length - 3];
      } else if (['pages.dev', 'workers.dev', 'blogspot.com', 'wordpress.com', 'github.io', 'vercel.app', 'netlify.app'].includes(lastTwo)) {
        sld = parts[parts.length - 3];
      } else if (!['www', 'm', ' watch', 'live', 'embed', 'player', 'cdn', 'video', 'en', 'commons'].includes(parts[0])) {
        sld = parts[0];
      } else {
        sld = parts[1];
      }
    }

    // Normalize common mirror suffixes/prefixes like 4u, hd, tv, 1, 2, 24, 365 when attached to known brands
    let cleaned = sld.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleaned.includes('unblckd') || cleaned.includes('unblockit')) {
      return 'unblockit';
    }
    for (const known of KNOWN_PIRACY_BRAND_TOKENS) {
      if (cleaned.startsWith(known) && cleaned.length <= known.length + 4) {
        return known;
      }
    }
    cleaned = cleaned.replace(/(?:4u|hd|official|mirror|proxy|unblock|live|free|stream|\d{1,3})$/i, '');
    return cleaned.length >= 3 ? cleaned : sld.toLowerCase();
  }

  /**
   * Checks whether a URL is safe to fetch (rejects localhost / private IP ranges).
   */
  public static isSafePublicUrl(rawUrl: string): boolean {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '0.0.0.0' ||
        host.startsWith('127.') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Builds an expanded content-aware query plan using titles, alternate names, metadata,
   * event identifiers, dates, episode numbers, and streaming/piracy terminology.
   */
  public static buildContentAwareQueryPlan(
    referenceOrInput: ReferenceItem | {
      id?: string;
      title: string;
      asset_type?: string;
      season_episode_info?: string;
      platform?: string;
      rights_holder?: string;
      notes?: string;
    },
    customKeywords?: string
  ): ContentAwareQueryPlan {
    const rawTitle = (customKeywords || referenceOrInput.title || '').trim();
    const seasonEpInfo = (referenceOrInput.season_episode_info || '').trim();
    const assetType = (referenceOrInput.asset_type || 'VOD_FEATURE').toUpperCase();
    const combinedText = `${rawTitle} ${seasonEpInfo} ${referenceOrInput.notes || ''}`.trim();

    const parsedTarget = CandidateResearchEngine.parseReferenceTargetIdentity(
      {
        title: rawTitle,
        season_episode_info: seasonEpInfo,
        asset_type: assetType
      },
      rawTitle
    );

    // Clean primary title (strip leading "LIVE:", brackets, file extensions, quality tags)
    const primaryTitle = rawTitle
      .replace(/^\[?\s*LIVE\s*[:\-—|]?\s*\]?\s*/i, '')
      .replace(/\s*[—\-|]\s*Live\s+Cricket.*$/i, '')
      .replace(/\b(240p|360p|480p|720p|1080p|2160p|4k|web-dl|webrip|mp4|mkv)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || rawTitle;

    const alternateTitles = new Set<string>();
    const eventOrEpisodeIdentifiers = new Set<string>();
    const datesAndYears = new Set<string>();
    const participantsOrEntities = new Set<string>();
    const streamingTerminology = new Set<string>();

    if (
      parsedTarget.primaryTitle &&
      parsedTarget.primaryTitle !== primaryTitle &&
      parsedTarget.primaryTitle.length >= 6 &&
      !/^live$/i.test(parsedTarget.primaryTitle.trim())
    ) {
      alternateTitles.add(parsedTarget.primaryTitle);
    }
    for (const alt of parsedTarget.alternateTitles || []) {
      const cleanedAlt = alt.replace(/^\[?\s*LIVE\s*[:\-—|]?\s*\]?\s*/i, '').trim();
      if (cleanedAlt && cleanedAlt !== primaryTitle && cleanedAlt.length >= 6 && !/^live$/i.test(cleanedAlt)) {
        alternateTitles.add(cleanedAlt);
      }
    }

    // Extract years / dates
    const yearMatches = combinedText.match(/\b(19\d{2}|20\d{2})\b/g) || [];
    for (const y of yearMatches) datesAndYears.add(y);

    // Extract ordinal event / match identifiers (e.g., "5th T20I", "1st T20", "Final", "Test", "ODI")
    const eventMatches =
      combinedText.match(/\b(\d+(?:st|nd|rd|th)\s+(?:T20I?|ODI|Test|Match)|T20I?|ODI|Final|Semi[\s-]?Final|Highlights)\b/gi) || [];
    for (const ev of eventMatches) {
      const cleanedEv = ev.replace(/\s+/g, ' ').trim();
      eventOrEpisodeIdentifiers.add(cleanedEv);
      if (/(\d+(?:st|nd|rd|th))\s+T20I/i.test(cleanedEv)) {
        eventOrEpisodeIdentifiers.add(cleanedEv.replace(/T20I/i, 'T20'));
      } else if (/(\d+(?:st|nd|rd|th))\s+T20\b/i.test(cleanedEv)) {
        eventOrEpisodeIdentifiers.add(`${cleanedEv}I`);
      }
    }

    // Extract episodic identifiers (S01E01, Season 1 Episode 1, 1x01)
    if (parsedTarget.seasonNumber && parsedTarget.episodeNumber) {
      const sPad = String(parsedTarget.seasonNumber).padStart(2, '0');
      const ePad = String(parsedTarget.episodeNumber).padStart(2, '0');
      eventOrEpisodeIdentifiers.add(`S${sPad}E${ePad}`);
      eventOrEpisodeIdentifiers.add(`Season ${parsedTarget.seasonNumber} Episode ${parsedTarget.episodeNumber}`);
      eventOrEpisodeIdentifiers.add(`${parsedTarget.seasonNumber}x${ePad}`);
      alternateTitles.add(`${parsedTarget.primaryTitle} S${sPad}E${ePad}`);
      alternateTitles.add(`${parsedTarget.primaryTitle} Season ${parsedTarget.seasonNumber} Episode ${parsedTarget.episodeNumber}`);
    } else if (seasonEpInfo) {
      eventOrEpisodeIdentifiers.add(seasonEpInfo);
    }

    // Extract sports fixtures & team aliases (e.g., "IND vs NZ" <-> "India vs New Zealand")
    const vsRegex = /\b([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+(?:vs?\.?|v)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?)\b/gi;
    let vsMatch: RegExpExecArray | null;
    while ((vsMatch = vsRegex.exec(combinedText)) !== null) {
      const sideA = vsMatch[1].replace(/^(?:LIVE|Watch|Match|Cricket)\s+/i, '').trim();
      const sideB = vsMatch[2].replace(/\s+(?:Live|5th|1st|2nd|3rd|4th|T20I?|ODI|Test|Match|Cricket).*$/i, '').trim();
      if (sideA && sideB) {
        participantsOrEntities.add(sideA);
        participantsOrEntities.add(sideB);
        const aliasesA = COUNTRY_AND_TEAM_ALIASES[sideA.toLowerCase()] || [sideA];
        const aliasesB = COUNTRY_AND_TEAM_ALIASES[sideB.toLowerCase()] || [sideB];
        for (const a of aliasesA) participantsOrEntities.add(a);
        for (const b of aliasesB) participantsOrEntities.add(b);

        const shortA = aliasesA.find(x => x.length <= 3) || sideA;
        const shortB = aliasesB.find(x => x.length <= 3) || sideB;
        const fullA = aliasesA.find(x => x.length > 3) || sideA;
        const fullB = aliasesB.find(x => x.length > 3) || sideB;

        alternateTitles.add(`${shortA} vs ${shortB}`);
        alternateTitles.add(`${fullA} vs ${fullB}`);
        const ordinalMatch = Array.from(eventOrEpisodeIdentifiers).find(e => /\d+(?:st|nd|rd|th)/i.test(e));
        if (ordinalMatch) {
          alternateTitles.add(`${shortA} vs ${shortB} ${ordinalMatch}`);
          alternateTitles.add(`${fullA} vs ${fullB} ${ordinalMatch}`);
          alternateTitles.add(`${fullA} vs ${fullB} ${ordinalMatch.replace(/T20I/i, 'T20')}`);
        }
      }
    }

    if (parsedTarget.artistOrCreator && parsedTarget.trackTitle) {
      participantsOrEntities.add(parsedTarget.artistOrCreator);
      eventOrEpisodeIdentifiers.add(parsedTarget.trackTitle);
      alternateTitles.add(`${parsedTarget.artistOrCreator} - ${parsedTarget.trackTitle}`);
    }

    // Relevant streaming & piracy terminology by content type
    const isSports =
      assetType === 'LIVE_SPORTS' ||
      parsedTarget.contentType === 'LIVE_SPORTS' ||
      /\b(vs|t20i?|cricket|match|football|premier league|ipl|ucl)\b/i.test(combinedText);

    if (isSports) {
      [
        'live stream',
        'full match replay',
        'watch online',
        'highlights',
        'live cricket streaming',
        'embed player',
        'm3u8 stream',
        'hd 1080p',
        'free stream',
        'mp4 download'
      ].forEach(t => streamingTerminology.add(t));
    } else if (parsedTarget.contentType === 'EPISODIC' || assetType === 'EPISODIC') {
      [
        'watch online',
        'full episode',
        '1080p web-dl',
        '720p webrip',
        'mp4 download',
        'free stream',
        'embed player',
        'index of mp4'
      ].forEach(t => streamingTerminology.add(t));
    } else {
      [
        'watch online',
        'full video',
        '1080p hd',
        'mp4 download',
        'free stream',
        'embed',
        'm3u8',
        'webrip'
      ].forEach(t => streamingTerminology.add(t));
    }

    // Assemble deduplicated, high-signal expanded queries
    const expandedQueries = new Set<string>();
    const addQ = (q: string) => {
      const cleaned = q.replace(/\s+/g, ' ').trim();
      if (cleaned.length >= 4 && expandedQueries.size < 20) {
        expandedQueries.add(cleaned);
      }
    };

    addQ(primaryTitle);
    for (const alt of alternateTitles) {
      addQ(alt);
    }

    const baseAnchors = [
      ...Array.from(alternateTitles).slice(0, 3),
      primaryTitle
    ].filter(Boolean);

    const primaryAnchor = baseAnchors[0] || primaryTitle;
    const secondaryAnchor = baseAnchors[1] || primaryAnchor;

    if (isSports) {
      addQ(`${primaryAnchor} live stream`);
      addQ(`${secondaryAnchor} full match`);
      addQ(`${secondaryAnchor} highlights`);
      addQ(`${primaryAnchor} watch online free`);
      addQ(`${secondaryAnchor} cricket full replay`);
      addQ(`${primaryAnchor} embed player m3u8`);
      addQ(`${secondaryAnchor} 1080p mp4`);
    } else if (parsedTarget.contentType === 'EPISODIC' && parsedTarget.seasonNumber && parsedTarget.episodeNumber) {
      const sPad = String(parsedTarget.seasonNumber).padStart(2, '0');
      const ePad = String(parsedTarget.episodeNumber).padStart(2, '0');
      addQ(`${parsedTarget.primaryTitle} S${sPad}E${ePad} watch online`);
      addQ(`${parsedTarget.primaryTitle} S${sPad}E${ePad} mp4 download`);
      addQ(`${parsedTarget.primaryTitle} Season ${parsedTarget.seasonNumber} Episode ${parsedTarget.episodeNumber} full episode`);
      addQ(`${parsedTarget.primaryTitle} S${sPad}E${ePad} 1080p webrip`);
      addQ(`${parsedTarget.primaryTitle} ${parsedTarget.seasonNumber}x${ePad} stream`);
    } else {
      for (const term of Array.from(streamingTerminology).slice(0, 6)) {
        addQ(`${primaryAnchor} ${term}`);
      }
    }

    // Also merge existing CandidateResearchEngine targeted queries
    const targeted = CandidateResearchEngine.generateTargetedQueries(
      {
        title: rawTitle,
        seasonEpisodeInfo: seasonEpInfo,
        assetType,
        customVariations: Array.from(streamingTerminology)
      },
      rawTitle,
      Array.from(streamingTerminology)
    );
    for (const tq of targeted) {
      addQ(tq);
    }

    return {
      reference_id: (referenceOrInput as ReferenceItem).id,
      primary_title: primaryTitle,
      alternate_titles: Array.from(alternateTitles),
      event_or_episode_identifiers: Array.from(eventOrEpisodeIdentifiers),
      dates_and_years: Array.from(datesAndYears),
      participants_or_entities: Array.from(participantsOrEntities),
      streaming_terminology: Array.from(streamingTerminology),
      expanded_queries: Array.from(expandedQueries)
    };
  }

  /**
   * Returns true ONLY when an evidence record has explicit human confirmation
   * of infringement. Automated classifications (such as FULL_COPY or POTENTIAL_MATCH)
   * and unreviewed PENDING records NEVER count as confirmed infringements.
   */
  public static isHumanConfirmedInfringement(
    ev: Pick<EvidenceRecord, 'review_decision' | 'match_status' | 'reviewed_by' | 'reviewed_at'>
  ): boolean {
    if (
      ev.review_decision === 'FALSE_POSITIVE' ||
      ev.review_decision === 'AUTHORIZED_LICENSEE' ||
      ev.review_decision === 'PENDING'
    ) {
      return false;
    }
    if (ev.review_decision === 'CONFIRMED') {
      return true;
    }
    // Support legacy human-reviewed records only when explicit review metadata is present
    return ev.match_status === 'CONFIRMED_INFRINGEMENT' && Boolean(ev.reviewed_by || ev.reviewed_at);
  }

  /**
   * Checks whether a media URL is actually hosted on the specified domain
   * (or one of its subdomains / canonical domain) rather than on an external third-party host.
   */
  public static isMediaHostedOnDomain(
    mediaUrl: string | undefined,
    domain: string,
    canonicalDomain?: string
  ): boolean {
    if (!mediaUrl) return false;
    const mediaHost = this.normalizeDomain(mediaUrl);
    if (!mediaHost) return false;
    const targetDomain = this.normalizeDomain(domain);
    if (!targetDomain) return false;

    if (mediaHost === targetDomain || mediaHost.endsWith(`.${targetDomain}`)) {
      return true;
    }
    if (canonicalDomain) {
      const targetCanonical = this.normalizeDomain(canonicalDomain);
      if (
        targetCanonical &&
        (mediaHost === targetCanonical || mediaHost.endsWith(`.${targetCanonical}`))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Classifies a domain based on concrete, traceable evidence.
   * Classification precedence safeguards:
   * 1. Legitimate platforms (AUTHORIZED_OTT_PLATFORM, PUBLIC_VIDEO_PLATFORM, GENERAL_WEB_DOMAIN)
   *    are evaluated BEFORE VERIFIED_UNAUTHORIZED_CONTENT so automated or individual-upload
   *    matches never misclassify legitimate platforms or editorial publishers as piracy domains.
   * 2. VERIFIED_UNAUTHORIZED_CONTENT requires explicit human-confirmed infringement AND
   *    verified direct hosting attribution on the domain itself (never automated POTENTIAL_MATCH
   *    or third-party embedded media alone).
   * 3. General domains are never classified as SUSPECTED_PIRACY_SOURCE on weak keyword matches alone.
   */
  public static classifyDomainWithEvidence(params: {
    domain: string;
    canonicalDomain?: string;
    rootBrandToken: string;
    discoveryOrigin: DomainDiscoveryOrigin;
    configuredSeedDomains: Set<string>;
    configuredSeedBrands: Set<string>;
    embeddedHostsCount: number;
    directMediaCount: number;
    candidateCount: number;
    potentialMatchCount: number;
    confirmedInfringementCount: number;
    directlyHostedConfirmedInfringementCount?: number;
    maxForensicConfidence: number;
    maxMatchedFrames: number;
    isEmbeddedHostItself?: boolean;
    associatedPages?: DomainAssociatedPage[];
  }): {
    classification: DomainClassification;
    confidence: number;
    evidence: string[];
  } {
    const domain = params.domain.toLowerCase();
    const canonical = (params.canonicalDomain || domain).toLowerCase();
    const brand = params.rootBrandToken.toLowerCase();
    const evidence: string[] = [];

    // 1. Check Authorized Commercial OTT Platforms FIRST (cannot be overwritten by candidate matches)
    if (
      AUTHORIZED_OTT_DOMAINS.has(domain) ||
      AUTHORIZED_OTT_DOMAINS.has(canonical) ||
      Array.from(AUTHORIZED_OTT_DOMAINS).some(d => domain.endsWith(`.${d}`))
    ) {
      evidence.push(`Verified official commercial OTT or sports rights-holder platform (${domain}).`);
      return {
        classification: 'AUTHORIZED_OTT_PLATFORM',
        confidence: 95,
        evidence
      };
    }

    // 2. Check Public Video Hosting & Archive Platforms BEFORE VERIFIED_UNAUTHORIZED_CONTENT
    if (
      PUBLIC_VIDEO_DOMAINS.has(domain) ||
      PUBLIC_VIDEO_DOMAINS.has(canonical) ||
      Array.from(PUBLIC_VIDEO_DOMAINS).some(d => domain.endsWith(`.${d}`))
    ) {
      evidence.push(`Public user-generated or archival video hosting platform (${domain}).`);
      if (params.candidateCount > 0) {
        evidence.push(`${params.candidateCount} candidate video page(s) discovered; requires per-video forensic verification and per-URL enforcement without reclassifying the hosting platform domain.`);
      }
      if (params.confirmedInfringementCount > 0) {
        evidence.push(`${params.confirmedInfringementCount} individual upload(s) confirmed via human review for per-URL takedown while preserving platform domain classification.`);
      }
      return {
        classification: 'PUBLIC_VIDEO_PLATFORM',
        confidence: 92,
        evidence
      };
    }

    // 3. Check General News / Editorial / Encyclopedia / Reference Domains BEFORE VERIFIED_UNAUTHORIZED_CONTENT
    if (
      GENERAL_REFERENCE_DOMAINS.has(domain) ||
      Array.from(GENERAL_REFERENCE_DOMAINS).some(d => domain.endsWith(`.${d}`))
    ) {
      evidence.push(`Editorial, news, encyclopedia, or reference publisher domain (${domain}); protected against automated piracy classification.`);
      if (params.embeddedHostsCount > 0) {
        evidence.push(`References ${params.embeddedHostsCount} external embedded/media host(s); third-party media hosting is tracked separately from editorial publisher classification.`);
      }
      return {
        classification: 'GENERAL_WEB_DOMAIN',
        confidence: 90,
        evidence
      };
    }

    // 4. Check for explicit human-confirmed infringement WITH direct hosting attribution on this domain
    const verifiedDirectHostedCount =
      params.directlyHostedConfirmedInfringementCount !== undefined
        ? params.directlyHostedConfirmedInfringementCount
        : params.directMediaCount > 0
        ? params.confirmedInfringementCount
        : 0;

    if (params.confirmedInfringementCount > 0 && verifiedDirectHostedCount > 0) {
      evidence.push(
        `Human-confirmed unauthorized infringement backed by ${verifiedDirectHostedCount} directly hosted verified evidence record(s) (${params.maxMatchedFrames} matched keyframes, ${(params.maxForensicConfidence * 100).toFixed(1)}% confidence).`
      );
      if (params.directMediaCount > 0) {
        evidence.push(`Directly hosts ${params.directMediaCount} accessible media stream/file reference(s) on ${domain}.`);
      }
      return {
        classification: 'VERIFIED_UNAUTHORIZED_CONTENT',
        confidence: Math.min(99, Math.max(85, Math.round(params.maxForensicConfidence * 100))),
        evidence
      };
    }

    // 5. Check Suspected Piracy Sources (Seed portals, mirrors of seed brands, or known piracy brands)
    const isConfiguredSeed = params.configuredSeedDomains.has(domain) || params.configuredSeedDomains.has(canonical);
    const isMirrorOfSeed = !isConfiguredSeed && params.configuredSeedBrands.has(brand);
    const isKnownPiracyBrand = KNOWN_PIRACY_BRAND_TOKENS.has(brand);
    const hasPiracyUrlPatterns = (params.associatedPages || []).some(p =>
      /\b(free[-_]?stream|watch[-_]?online|hd[-_]?stream|crichd|cricfree|webrip|1080p[-_]?download|full[-_]?match[-_]?free|o2tvseries|kickass|unblockit)\b/i.test(
        `${p.url} ${p.title}`
      )
    );

    if (isConfiguredSeed || isMirrorOfSeed || isKnownPiracyBrand || (hasPiracyUrlPatterns && params.directMediaCount > 0)) {
      if (isConfiguredSeed) {
        evidence.push(`Registered in persistent piracy/index seed registry (${domain}).`);
      }
      if (isMirrorOfSeed) {
        evidence.push(`Identified as a mirror/related domain sharing root brand token "${brand}" with configured seed source.`);
      }
      if (isKnownPiracyBrand && !isConfiguredSeed && !isMirrorOfSeed) {
        evidence.push(`Matches known unauthorized streaming/torrent index brand signature ("${brand}").`);
      }
      if (hasPiracyUrlPatterns) {
        evidence.push(`Associated candidate pages contain stream/download distribution patterns.`);
      }
      if (params.directMediaCount > 0) {
        evidence.push(`Directly exposes ${params.directMediaCount} media link(s) (.mp4 / .m3u8) hosted on ${domain}.`);
      }
      if (params.confirmedInfringementCount > 0 && verifiedDirectHostedCount === 0) {
        evidence.push(
          `${params.confirmedInfringementCount} human-confirmed record(s) reference external/third-party media or lack direct hosting attribution on ${domain}; retained as SUSPECTED_PIRACY_SOURCE.`
        );
      } else {
        evidence.push(
          `Classified as SUSPECTED_PIRACY_SOURCE (not VERIFIED_UNAUTHORIZED_CONTENT) because no human-confirmed, directly hosted infringement has been established on this domain.`
        );
      }
      return {
        classification: 'SUSPECTED_PIRACY_SOURCE',
        confidence: isConfiguredSeed || isKnownPiracyBrand ? 85 : 74,
        evidence
      };
    }

    // 6. Check Embed / Stream Infrastructure Hosts
    if (
      params.isEmbeddedHostItself ||
      params.discoveryOrigin === 'EMBED_EXTRACTION' ||
      EMBED_AND_STREAM_BRAND_TOKENS.has(brand) ||
      (params.directMediaCount > 0 && params.candidateCount > 0)
    ) {
      if (params.isEmbeddedHostItself || params.discoveryOrigin === 'EMBED_EXTRACTION') {
        evidence.push(`Discovered as an embedded video player or stream delivery host referenced via <iframe> / <video> / manifest.`);
      }
      if (params.directMediaCount > 0) {
        evidence.push(`Directly serves ${params.directMediaCount} media or manifest URL(s) on ${domain}.`);
      }
      evidence.push(`Awaiting human-confirmed forensic media verification to determine whether hosted streams contain protected reference content.`);
      return {
        classification: 'EMBED_OR_STREAM_HOST',
        confidence: 76,
        evidence
      };
    }

    // 7. Default: Unverified Candidate Domain (never classify on unreviewed matches or weak evidence alone)
    evidence.push(
      `Discovered via ${params.discoveryOrigin} with ${params.candidateCount} candidate page(s), but lacks piracy infrastructure signatures or human-confirmed, directly hosted infringement evidence.`
    );
    if (params.confirmedInfringementCount > 0 && verifiedDirectHostedCount === 0) {
      evidence.push(
        `${params.confirmedInfringementCount} confirmed record(s) reference external/third-party media or lack direct hosting attribution on ${domain}; direct hosting is not inferred.`
      );
    }
    evidence.push(
      `Held as UNVERIFIED_CANDIDATE_DOMAIN in accordance with evidence-based classification safeguards.`
    );
    return {
      classification: 'UNVERIFIED_CANDIDATE_DOMAIN',
      confidence: 55,
      evidence
    };
  }

  /**
   * Synchronizes the Persistent Domain Intelligence Registry from all existing
   * configured discovery sources, candidates, and forensic evidence records in SQLite,
   * and cross-links mirror domains sharing a root brand token or redirect chain.
   */
  public static syncRegistryFromDatabase(db: ArgusDatabase): DomainIntelligenceRecord[] {
    const nowIso = new Date().toISOString();
    const sources = db.getDiscoverySources();
    const candidates = db.getCandidates();
    const evidenceRecords = db.getEvidenceRecords();

    const configuredSeedDomains = new Set<string>();
    const configuredSeedBrands = new Set<string>();

    for (const src of sources) {
      const dom = this.normalizeDomain(src.url);
      if (dom) {
        configuredSeedDomains.add(dom);
        configuredSeedBrands.add(this.extractRootBrandToken(dom));
      }
    }

    // Map evidence by candidate domain and candidate ID
    const evidenceByDomain = new Map<string, EvidenceRecord[]>();
    for (const ev of evidenceRecords) {
      const dom = this.normalizeDomain(ev.candidate_domain || ev.candidate_url);
      if (!dom) continue;
      const list = evidenceByDomain.get(dom) || [];
      list.push(ev);
      evidenceByDomain.set(dom, list);
    }

    // Group candidates by domain and index by ID for media-host attribution checks
    const candidatesByDomain = new Map<string, CandidateItem[]>();
    const candidateById = new Map<string, CandidateItem>();
    const redirectPairs = new Map<string, string>(); // sourceDomain -> finalDomain

    for (const cand of candidates) {
      if (cand.id) {
        candidateById.set(cand.id, cand);
      }
      const dom = this.normalizeDomain(cand.domain || cand.source_url);
      if (!dom) continue;
      const list = candidatesByDomain.get(dom) || [];
      list.push(cand);
      candidatesByDomain.set(dom, list);

      if (cand.final_domain) {
        const finalDom = this.normalizeDomain(cand.final_domain);
        if (finalDom && finalDom !== dom) {
          redirectPairs.set(dom, finalDom);
          if (!candidatesByDomain.has(finalDom)) {
            candidatesByDomain.set(finalDom, []);
          }
        }
      }
      if (cand.original_url) {
        const origDom = this.normalizeDomain(cand.original_url);
        if (origDom && origDom !== dom) {
          redirectPairs.set(origDom, dom);
          if (!candidatesByDomain.has(origDom)) {
            candidatesByDomain.set(origDom, []);
          }
        }
      }
    }

    // Ensure all configured seed sources exist in the domain map
    for (const src of sources) {
      const dom = this.normalizeDomain(src.url);
      if (dom && !candidatesByDomain.has(dom)) {
        candidatesByDomain.set(dom, []);
      }
    }

    // Also include existing records already in domain_intelligence_registry
    const existingRecords = db.getAllDomainIntelligenceRecords();
    const existingByDomain = new Map<string, DomainIntelligenceRecord>();
    for (const rec of existingRecords) {
      existingByDomain.set(rec.domain, rec);
      if (!candidatesByDomain.has(rec.domain)) {
        candidatesByDomain.set(rec.domain, []);
      }
    }

    // First pass: build/merge each domain record
    const draftRecords = new Map<string, DomainIntelligenceRecord>();

    for (const [domain, domainCands] of candidatesByDomain.entries()) {
      const existing = existingByDomain.get(domain);
      const seedSrc = sources.find(s => this.normalizeDomain(s.url) === domain);
      const domainEv = evidenceByDomain.get(domain) || [];
      const rootBrand = this.extractRootBrandToken(domain);

      // Merge associated pages (deduplicated by canonical URL)
      const pagesByUrl = new Map<string, DomainAssociatedPage>();
      for (const oldPage of existing?.associated_pages || []) {
        pagesByUrl.set(oldPage.canonical_url || oldPage.url, oldPage);
      }

      let redirectTargetDomain = existing?.redirect_target_domain || redirectPairs.get(domain);

      const embeddedHostsSet = new Set<string>(existing?.embedded_hosts || []);
      const directMediaSet = new Set<string>();
      // Preserve existing direct_media_urls only when actually hosted on this domain;
      // retain external media hosts cleanly under embeddedHostsSet without attributing direct hosting.
      for (const existingMediaUrl of existing?.direct_media_urls || []) {
        if (this.isMediaHostedOnDomain(existingMediaUrl, domain, redirectTargetDomain)) {
          directMediaSet.add(existingMediaUrl);
        } else {
          const externalHost = this.normalizeDomain(existingMediaUrl);
          if (externalHost && externalHost !== domain) {
            embeddedHostsSet.add(externalHost);
          }
        }
      }
      const matchedRefIdsSet = new Set<string>(existing?.matched_reference_ids || []);

      let earliestSeen = existing?.first_discovered_at || nowIso;
      let latestSeen = existing?.last_seen_at || nowIso;
      let bestHttpStatus = existing?.last_http_status || 0;
      let bestLatencyMs = existing?.last_latency_ms || 0;
      let accessibilityStatus: DomainAccessibilityStatus = existing?.accessibility_status || 'UNKNOWN';

      if (seedSrc) {
        if (seedSrc.last_scan_status === 'COMPLETED' || seedSrc.last_scan_status === 'PARTIAL') {
          if (accessibilityStatus === 'UNKNOWN') accessibilityStatus = 'ACCESSIBLE';
        } else if (seedSrc.last_scan_status === 'RESTRICTED') {
          if (accessibilityStatus === 'UNKNOWN') accessibilityStatus = 'ACCESS_RESTRICTED';
        }
      }

      for (const cand of domainCands) {
        if (cand.discovered_at && cand.discovered_at < earliestSeen) earliestSeen = cand.discovered_at;
        if (cand.discovered_at && cand.discovered_at > latestSeen) latestSeen = cand.discovered_at;
        if (cand.reference_id) matchedRefIdsSet.add(cand.reference_id);
        if (cand.matched_content_id) matchedRefIdsSet.add(cand.matched_content_id);

        if (cand.reachability_code && cand.reachability_code > 0) {
          bestHttpStatus = cand.reachability_code;
        }
        if (cand.reachability_latency_ms && cand.reachability_latency_ms > 0) {
          bestLatencyMs = cand.reachability_latency_ms;
        }

        if (cand.final_domain && this.normalizeDomain(cand.final_domain) !== domain) {
          redirectTargetDomain = this.normalizeDomain(cand.final_domain);
          accessibilityStatus = 'REDIRECTED';
        } else if (
          cand.pipeline_status === 'REACHABLE' ||
          cand.pipeline_status === 'MEDIA_DETECTED' ||
          cand.pipeline_status === 'ACQUIRED' ||
          cand.pipeline_status === 'ANALYZED' ||
          cand.pipeline_status === 'DISCOVERED' ||
          (cand.reachability_code >= 200 && cand.reachability_code < 400)
        ) {
          if (accessibilityStatus !== 'REDIRECTED') {
            accessibilityStatus = 'ACCESSIBLE';
          }
        } else if (
          cand.pipeline_status === 'DRM_PROTECTED' ||
          cand.pipeline_status === 'REQUIRES_AUTHENTICATION' ||
          cand.pipeline_status === 'RATE_LIMITED'
        ) {
          if (accessibilityStatus === 'UNKNOWN') accessibilityStatus = 'ACCESS_RESTRICTED';
        } else if (cand.pipeline_status === 'BLOCKED') {
          if (accessibilityStatus === 'UNKNOWN') accessibilityStatus = 'BLOCKED';
        } else if (cand.pipeline_status === 'UNREACHABLE') {
          if (accessibilityStatus === 'UNKNOWN') accessibilityStatus = 'UNREACHABLE';
        }

        const directMediaForCand: string[] = [];
        const embedsForCand: string[] = [];
        const directMediaPattern = /\.(mp4|m3u8|webm|mkv|ts|mov)(\?|$)/i;
        if (cand.media_url && directMediaPattern.test(cand.media_url)) {
          // Distinguish direct hosting on this domain from third-party/external media hosts
          if (this.isMediaHostedOnDomain(cand.media_url, domain, redirectTargetDomain)) {
            directMediaSet.add(cand.media_url);
            directMediaForCand.push(cand.media_url);
          } else {
            const mediaHost = this.normalizeDomain(cand.media_url);
            if (mediaHost && mediaHost !== domain) {
              embeddedHostsSet.add(mediaHost);
            }
            embedsForCand.push(cand.media_url);
          }
        } else if (
          cand.source_url &&
          directMediaPattern.test(cand.source_url) &&
          this.isMediaHostedOnDomain(cand.source_url, domain, redirectTargetDomain)
        ) {
          directMediaSet.add(cand.source_url);
          directMediaForCand.push(cand.source_url);
        }

        if (cand.raw_headers_json) {
          try {
            const parsedHeaders = JSON.parse(cand.raw_headers_json);
            if (Array.isArray(parsedHeaders.iframeSrcs)) {
              for (const src of parsedHeaders.iframeSrcs) {
                embedsForCand.push(src);
                const embDom = this.normalizeDomain(src);
                if (embDom && embDom !== domain) embeddedHostsSet.add(embDom);
              }
            }
          } catch {}
        }

        const canonicalUrl = cand.canonical_url || cand.final_url || cand.source_url;
        const existingPage = pagesByUrl.get(canonicalUrl);
        const pageRefIds = new Set<string>(existingPage?.matched_reference_ids || []);
        if (cand.reference_id) pageRefIds.add(cand.reference_id);

        pagesByUrl.set(canonicalUrl, {
          url: cand.source_url,
          canonical_url: canonicalUrl,
          title: cand.discovered_title || existingPage?.title || cand.source_url,
          discovered_at: existingPage?.discovered_at || cand.discovered_at || nowIso,
          last_seen_at: cand.last_inspected_at || cand.discovered_at || nowIso,
          source_provider: cand.discovery_provider || existingPage?.source_provider || 'ALL_SOURCES',
          matched_reference_ids: Array.from(pageRefIds),
          embedded_players: Array.from(new Set([...(existingPage?.embedded_players || []), ...embedsForCand])),
          direct_media_urls: Array.from(new Set([...(existingPage?.direct_media_urls || []), ...directMediaForCand])),
          pipeline_status: cand.pipeline_status
        });
      }

      for (const ev of domainEv) {
        if (ev.reference_id) matchedRefIdsSet.add(ev.reference_id);
      }

      const potentialMatchCount = domainEv.filter(
        e =>
          (e.match_status === 'POTENTIAL_MATCH' || e.match_status === 'CONFIRMED_INFRINGEMENT') &&
          e.review_decision !== 'FALSE_POSITIVE' &&
          e.review_decision !== 'AUTHORIZED_LICENSEE'
      ).length;
      const confirmedInfringementRecords = domainEv.filter(e =>
        this.isHumanConfirmedInfringement(e)
      );
      const confirmedInfringementCount = confirmedInfringementRecords.length;

      // Require direct hosting attribution on this domain for confirmed infringements:
      // do not attribute third-party embedded media hosting to the referring/page domain
      // and do not invent hosting relationships when media-host attribution is unavailable.
      const directMediaFilePattern = /\.(mp4|m3u8|webm|mkv|ts|mov)(\?|$)/i;
      const directlyHostedConfirmedInfringementCount = confirmedInfringementRecords.filter(ev => {
        const cand = ev.candidate_id ? candidateById.get(ev.candidate_id) : undefined;
        if (cand?.media_url) {
          return this.isMediaHostedOnDomain(cand.media_url, domain, redirectTargetDomain);
        }
        if (cand?.source_url && directMediaFilePattern.test(cand.source_url)) {
          return this.isMediaHostedOnDomain(cand.source_url, domain, redirectTargetDomain);
        }
        if (ev.candidate_url && directMediaFilePattern.test(ev.candidate_url)) {
          return this.isMediaHostedOnDomain(ev.candidate_url, domain, redirectTargetDomain);
        }
        return false;
      }).length;

      const maxForensicConfidence = domainEv.reduce((max, e) => Math.max(max, Number(e.confidence_score || 0)), 0);
      const maxMatchedFrames = domainEv.reduce((max, e) => Math.max(max, Number(e.matched_frames_count || 0)), 0);

      const discoveryOrigin: DomainDiscoveryOrigin =
        existing?.discovery_origin ||
        (configuredSeedDomains.has(domain)
          ? 'SEED_SOURCE'
          : domainCands.some(c => c.discovery_provider === 'SEARCH_CRAWLER')
          ? 'WEB_SEARCH_EXPANSION'
          : 'CANDIDATE_INGEST');

      const associatedPages = Array.from(pagesByUrl.values()).slice(0, 100);
      const directMediaUrls = Array.from(directMediaSet).slice(0, 100);
      const embeddedHosts = Array.from(embeddedHostsSet);

      const classResult = this.classifyDomainWithEvidence({
        domain,
        canonicalDomain: redirectTargetDomain || domain,
        rootBrandToken: rootBrand,
        discoveryOrigin,
        configuredSeedDomains,
        configuredSeedBrands,
        embeddedHostsCount: embeddedHosts.length,
        directMediaCount: directMediaUrls.length,
        candidateCount: Math.max(domainCands.length, associatedPages.length),
        potentialMatchCount,
        confirmedInfringementCount,
        directlyHostedConfirmedInfringementCount,
        maxForensicConfidence,
        maxMatchedFrames,
        isEmbeddedHostItself: discoveryOrigin === 'EMBED_EXTRACTION',
        associatedPages
      });

      const history: DomainHistoryEvent[] = [...(existing?.discovery_history || [])];
      if (history.length === 0) {
        history.push({
          timestamp: earliestSeen,
          event_type: 'DISCOVERED',
          summary: `Domain ${domain} registered via ${discoveryOrigin} (${associatedPages.length} page(s), classification: ${classResult.classification}).`,
          http_status: bestHttpStatus || undefined,
          accessibility_status: accessibilityStatus
        });
      } else if (existing && existing.classification !== classResult.classification) {
        history.push({
          timestamp: nowIso,
          event_type: 'CLASSIFICATION_UPDATED',
          summary: `Classification updated from ${existing.classification} to ${classResult.classification} based on updated evidence.`,
          accessibility_status: accessibilityStatus
        });
      }

      draftRecords.set(domain, {
        domain,
        canonical_domain: redirectTargetDomain || existing?.canonical_domain || domain,
        root_brand_token: rootBrand,
        classification: classResult.classification,
        classification_confidence: classResult.confidence,
        classification_evidence: classResult.evidence,
        discovery_origin: discoveryOrigin,
        first_discovered_at: earliestSeen,
        last_seen_at: latestSeen,
        last_revisited_at: existing?.last_revisited_at,
        revisit_count: existing?.revisit_count || 0,
        accessibility_status: accessibilityStatus,
        last_http_status: bestHttpStatus,
        last_latency_ms: bestLatencyMs,
        redirect_target_domain: redirectTargetDomain,
        related_mirror_domains: existing?.related_mirror_domains || [],
        associated_pages: associatedPages,
        embedded_hosts: embeddedHosts,
        direct_media_urls: directMediaUrls,
        direct_media_count: directMediaUrls.length,
        candidate_count: Math.max(domainCands.length, associatedPages.length),
        matched_reference_ids: Array.from(matchedRefIdsSet),
        potential_match_count: potentialMatchCount,
        confirmed_infringement_count: confirmedInfringementCount,
        discovery_history: history
      });
    }

    // Second pass: Ensure any embedded host domains or redirect target domains are also registered
    for (const rec of Array.from(draftRecords.values())) {
      if (rec.redirect_target_domain && !draftRecords.has(rec.redirect_target_domain)) {
        const targetDom = rec.redirect_target_domain;
        const targetBrand = this.extractRootBrandToken(targetDom);
        // Only retain media URLs actually hosted on targetDom; never propagate source-domain
        // unreviewed matches or VERIFIED_UNAUTHORIZED_CONTENT onto a redirect target without
        // independent verified evidence attributed to targetDom itself.
        const targetDirectMediaUrls = rec.direct_media_urls.filter(u =>
          this.isMediaHostedOnDomain(u, targetDom)
        );
        const classRes = this.classifyDomainWithEvidence({
          domain: targetDom,
          canonicalDomain: targetDom,
          rootBrandToken: targetBrand,
          discoveryOrigin: 'REDIRECT_RESOLUTION',
          configuredSeedDomains,
          configuredSeedBrands,
          embeddedHostsCount: 0,
          directMediaCount: targetDirectMediaUrls.length,
          candidateCount: rec.candidate_count,
          potentialMatchCount: 0,
          confirmedInfringementCount: 0,
          directlyHostedConfirmedInfringementCount: 0,
          maxForensicConfidence: 0,
          maxMatchedFrames: 0,
          associatedPages: rec.associated_pages
        });
        draftRecords.set(targetDom, {
          domain: targetDom,
          canonical_domain: targetDom,
          root_brand_token: targetBrand,
          classification: classRes.classification,
          classification_confidence: classRes.confidence,
          classification_evidence: [
            `Resolved as active redirect destination from ${rec.domain}.`,
            ...classRes.evidence
          ],
          discovery_origin: 'REDIRECT_RESOLUTION',
          first_discovered_at: rec.first_discovered_at,
          last_seen_at: rec.last_seen_at,
          revisit_count: 0,
          accessibility_status: 'ACCESSIBLE',
          last_http_status: rec.last_http_status || 200,
          last_latency_ms: rec.last_latency_ms,
          related_mirror_domains: [rec.domain],
          associated_pages: rec.associated_pages,
          embedded_hosts: rec.embedded_hosts,
          direct_media_urls: targetDirectMediaUrls,
          direct_media_count: targetDirectMediaUrls.length,
          candidate_count: rec.candidate_count,
          matched_reference_ids: rec.matched_reference_ids,
          potential_match_count: 0,
          confirmed_infringement_count: 0,
          discovery_history: [
            {
              timestamp: nowIso,
              event_type: 'REDIRECT_DETECTED',
              summary: `Discovered as redirect target from ${rec.domain}.`,
              accessibility_status: 'ACCESSIBLE'
            }
          ]
        });
      }

      for (const embHost of rec.embedded_hosts) {
        const cleanEmb = this.normalizeDomain(embHost);
        if (!cleanEmb || draftRecords.has(cleanEmb)) continue;
        const embBrand = this.extractRootBrandToken(cleanEmb);
        const classRes = this.classifyDomainWithEvidence({
          domain: cleanEmb,
          canonicalDomain: cleanEmb,
          rootBrandToken: embBrand,
          discoveryOrigin: 'EMBED_EXTRACTION',
          configuredSeedDomains,
          configuredSeedBrands,
          embeddedHostsCount: 0,
          directMediaCount: 0,
          candidateCount: 1,
          potentialMatchCount: 0,
          confirmedInfringementCount: 0,
          maxForensicConfidence: 0,
          maxMatchedFrames: 0,
          isEmbeddedHostItself: true
        });
        draftRecords.set(cleanEmb, {
          domain: cleanEmb,
          canonical_domain: cleanEmb,
          root_brand_token: embBrand,
          classification: classRes.classification,
          classification_confidence: classRes.confidence,
          classification_evidence: [
            `Referenced as an embedded player / stream host on ${rec.domain}.`,
            ...classRes.evidence
          ],
          discovery_origin: 'EMBED_EXTRACTION',
          first_discovered_at: nowIso,
          last_seen_at: nowIso,
          revisit_count: 0,
          accessibility_status: 'ACCESSIBLE',
          last_http_status: 200,
          last_latency_ms: 0,
          related_mirror_domains: [],
          associated_pages: [],
          embedded_hosts: [],
          direct_media_urls: [],
          direct_media_count: 0,
          candidate_count: 0,
          matched_reference_ids: rec.matched_reference_ids,
          potential_match_count: 0,
          confirmed_infringement_count: 0,
          discovery_history: [
            {
              timestamp: nowIso,
              event_type: 'EMBED_DETECTED',
              summary: `Discovered as embedded player host on ${rec.domain}.`
            }
          ]
        });
      }
    }

    // Third pass: Compute mirror & related domain clusters by root_brand_token and bidirectional redirect links
    const domainsByBrand = new Map<string, Set<string>>();
    for (const rec of draftRecords.values()) {
      if (!rec.root_brand_token || rec.root_brand_token.length < 3) continue;
      const set = domainsByBrand.get(rec.root_brand_token) || new Set<string>();
      set.add(rec.domain);
      domainsByBrand.set(rec.root_brand_token, set);
    }

    // Propagate redirect mirror relationships bidirectionally
    for (const rec of draftRecords.values()) {
      if (rec.redirect_target_domain && rec.redirect_target_domain !== rec.domain) {
        const targetRec = draftRecords.get(rec.redirect_target_domain);
        if (targetRec) {
          if (!targetRec.related_mirror_domains.includes(rec.domain)) {
            targetRec.related_mirror_domains.push(rec.domain);
          }
          if (
            rec.classification === 'SUSPECTED_PIRACY_SOURCE' &&
            targetRec.classification === 'UNVERIFIED_CANDIDATE_DOMAIN'
          ) {
            targetRec.classification = 'SUSPECTED_PIRACY_SOURCE';
            targetRec.classification_confidence = 80;
            targetRec.discovery_origin = 'REDIRECT_RESOLUTION';
            targetRec.classification_evidence = [
              `Active redirect mirror destination from configured piracy seed domain ${rec.domain}.`,
              `Classified as SUSPECTED_PIRACY_SOURCE (not VERIFIED_UNAUTHORIZED_CONTENT) pending forensic media verification.`
            ];
          }
        }
      }
    }

    const persisted: DomainIntelligenceRecord[] = [];
    for (const rec of draftRecords.values()) {
      const mirrors = new Set<string>(rec.related_mirror_domains || []);
      const brandGroup = domainsByBrand.get(rec.root_brand_token);
      if (brandGroup) {
        for (const sibling of brandGroup) {
          if (sibling !== rec.domain) mirrors.add(sibling);
        }
      }
      if (rec.redirect_target_domain && rec.redirect_target_domain !== rec.domain) {
        mirrors.add(rec.redirect_target_domain);
      }
      rec.related_mirror_domains = Array.from(mirrors);
      persisted.push(db.upsertDomainIntelligenceRecord(rec));
    }

    return persisted;
  }

  /**
   * Records seed probe results directly into the Persistent Domain Intelligence Registry.
   */
  public static ingestSeedProbesIntoDomainRegistry(
    db: ArgusDatabase,
    probes: SeedSourceProbeResult[]
  ): void {
    const nowIso = new Date().toISOString();
    for (const p of probes) {
      const domain = this.normalizeDomain(p.seedUrl);
      if (!domain) continue;
      const finalDomain = this.normalizeDomain(p.finalDomain || p.finalUrl || domain);
      const existing = db.getDomainIntelligenceRecord(domain);
      const rootBrand = this.extractRootBrandToken(domain);

      const accessMap: Record<SeedSourceProbeResult['crawlStatus'], DomainAccessibilityStatus> = {
        ACCESSIBLE: 'ACCESSIBLE',
        REDIRECTED_ACCESSIBLE: 'REDIRECTED',
        ACCESS_RESTRICTED: 'ACCESS_RESTRICTED',
        BLOCKED: 'BLOCKED',
        UNREACHABLE: 'UNREACHABLE'
      };
      const mappedAccess = accessMap[p.crawlStatus] || 'UNKNOWN';

      const history: DomainHistoryEvent[] = [...(existing?.discovery_history || [])];
      history.push({
        timestamp: p.checkedAt || nowIso,
        event_type: p.redirected && finalDomain !== domain ? 'REDIRECT_DETECTED' : 'REVISITED',
        summary:
          p.redirected && finalDomain !== domain
            ? `Seed probe redirected from ${domain} to ${finalDomain} (HTTP ${p.httpStatus}, ${p.crawlStatus}).`
            : `Seed probe completed (HTTP ${p.httpStatus}, ${p.crawlStatus}, ${p.latencyMs}ms).`,
        http_status: p.httpStatus,
        accessibility_status: mappedAccess
      });

      const mirrors = new Set<string>(existing?.related_mirror_domains || []);
      if (finalDomain && finalDomain !== domain) {
        mirrors.add(finalDomain);
      }

      db.upsertDomainIntelligenceRecord({
        domain,
        canonical_domain: finalDomain || domain,
        root_brand_token: rootBrand,
        classification: existing?.classification || 'SUSPECTED_PIRACY_SOURCE',
        classification_confidence: existing?.classification_confidence || 85,
        classification_evidence: existing?.classification_evidence?.length
          ? existing.classification_evidence
          : [
              `Configured in persistent discovery seed registry (${p.seedUrl}).`,
              `Classified as SUSPECTED_PIRACY_SOURCE until forensic verification confirms unauthorized content.`
            ],
        discovery_origin: existing?.discovery_origin || 'SEED_SOURCE',
        first_discovered_at: existing?.first_discovered_at || p.checkedAt || nowIso,
        last_seen_at: p.checkedAt || nowIso,
        last_revisited_at: p.checkedAt || nowIso,
        revisit_count: (existing?.revisit_count || 0) + 1,
        accessibility_status: mappedAccess,
        last_http_status: p.httpStatus,
        last_latency_ms: p.latencyMs,
        redirect_target_domain: finalDomain !== domain ? finalDomain : existing?.redirect_target_domain,
        related_mirror_domains: Array.from(mirrors),
        associated_pages: existing?.associated_pages || [],
        embedded_hosts: existing?.embedded_hosts || [],
        direct_media_urls: existing?.direct_media_urls || [],
        direct_media_count: existing?.direct_media_count || 0,
        candidate_count: existing?.candidate_count || 0,
        matched_reference_ids: existing?.matched_reference_ids || [],
        potential_match_count: existing?.potential_match_count || 0,
        confirmed_infringement_count: existing?.confirmed_infringement_count || 0,
        discovery_history: history
      });
    }
  }

  /**
   * Inspects a live webpage URL to discover embedded players, direct media links,
   * outbound video/stream candidate pages, and potential mirror domains.
   */
  public static async inspectWebpageForDiscovery(url: string): Promise<{
    reachable: boolean;
    httpStatus: number;
    latencyMs: number;
    finalUrl: string;
    finalDomain: string;
    redirected: boolean;
    pageTitle: string;
    embeddedPlayerUrls: string[];
    embeddedHostDomains: string[];
    directMediaUrls: string[];
    discoveredPageLinks: Array<{ url: string; title: string }>;
    discoveredMirrorDomains: string[];
    accessRestrictionReason?: string;
  }> {
    const startMs = Date.now();
    const initialDomain = this.normalizeDomain(url);
    const rootBrand = this.extractRootBrandToken(initialDomain);

    if (!this.isSafePublicUrl(url)) {
      return {
        reachable: false,
        httpStatus: 0,
        latencyMs: 0,
        finalUrl: url,
        finalDomain: initialDomain,
        redirected: false,
        pageTitle: '',
        embeddedPlayerUrls: [],
        embeddedHostDomains: [],
        directMediaUrls: [],
        discoveredPageLinks: [],
        discoveredMirrorDomains: [],
        accessRestrictionReason: 'Rejected unsafe or non-public URL'
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7500);

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        }
      });
      clearTimeout(timeout);

      const latencyMs = Date.now() - startMs;
      const finalUrl = res.url || url;
      const finalDomain = this.normalizeDomain(finalUrl) || initialDomain;
      const redirected = finalDomain !== initialDomain || finalUrl.replace(/\/+$/, '') !== url.replace(/\/+$/, '');
      const contentType = (res.headers.get('content-type') || '').toLowerCase();

      // If direct media URL itself
      if (
        contentType.startsWith('video/') ||
        contentType.includes('mpegurl') ||
        /\.(mp4|m3u8|webm|mkv|mov)(\?|$)/i.test(finalUrl)
      ) {
        return {
          reachable: res.ok,
          httpStatus: res.status,
          latencyMs,
          finalUrl,
          finalDomain,
          redirected,
          pageTitle: finalUrl.split('/').pop() || finalDomain,
          embeddedPlayerUrls: [],
          embeddedHostDomains: [],
          directMediaUrls: [finalUrl],
          discoveredPageLinks: [],
          discoveredMirrorDomains: finalDomain !== initialDomain ? [finalDomain] : []
        };
      }

      const html = await res.text();
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const pageTitle = (titleMatch?.[1] || '')
        .replace(/&amp;/g, '&')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();

      const isCaptchaOrCloudflare =
        res.status === 403 ||
        res.status === 429 ||
        res.status === 503 ||
        /just a moment|cf-browser-verification|challenge-platform|captcha|access denied/i.test(pageTitle);

      const embeddedPlayerUrls = new Set<string>();
      const embeddedHostDomains = new Set<string>();
      const directMediaUrls = new Set<string>();
      const discoveredPageLinks: Array<{ url: string; title: string }> = [];
      const seenLinks = new Set<string>();
      const discoveredMirrorDomains = new Set<string>();

      if (finalDomain && finalDomain !== initialDomain) {
        discoveredMirrorDomains.add(finalDomain);
      }

      const resolveHref = (rawHref: string): string | null => {
        const cleaned = rawHref.replace(/&amp;/g, '&').trim();
        if (!cleaned || cleaned.startsWith('javascript:') || cleaned.startsWith('mailto:') || cleaned.startsWith('#')) {
          return null;
        }
        try {
          const resolved = new URL(cleaned, finalUrl).toString();
          return this.isSafePublicUrl(resolved) ? resolved : null;
        } catch {
          return null;
        }
      };

      // 1. Extract <iframe src="...">
      const iframeRegex = /<iframe[^>]+src=["']([^"']+)["'][^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = iframeRegex.exec(html)) !== null) {
        const resolved = resolveHref(m[1]);
        if (resolved) {
          embeddedPlayerUrls.add(resolved);
          const embDom = this.normalizeDomain(resolved);
          if (embDom && embDom !== finalDomain) {
            embeddedHostDomains.add(embDom);
          }
        }
      }

      // 2. Extract <video src="..."> and <source src="...">
      const mediaTagRegex = /<(?:video|source)[^>]+src=["']([^"']+)["'][^>]*>/gi;
      while ((m = mediaTagRegex.exec(html)) !== null) {
        const resolved = resolveHref(m[1]);
        if (resolved) {
          directMediaUrls.add(resolved);
        }
      }

      // 3. Extract OpenGraph video & Twitter player meta tags
      const metaVideoRegex = /<meta[^>]+(?:property|name)=["'](?:og:video(?::url|:secure_url)?|twitter:player(?::stream)?)["'][^>]+content=["']([^"']+)["'][^>]*>/gi;
      while ((m = metaVideoRegex.exec(html)) !== null) {
        const resolved = resolveHref(m[1]);
        if (resolved) {
          if (/\.(mp4|m3u8|webm|mkv|mov)(\?|$)/i.test(resolved)) {
            directMediaUrls.add(resolved);
          } else {
            embeddedPlayerUrls.add(resolved);
            const embDom = this.normalizeDomain(resolved);
            if (embDom && embDom !== finalDomain) embeddedHostDomains.add(embDom);
          }
        }
      }

      // 4. Extract inline .mp4 / .m3u8 URLs in scripts or player configs
      const inlineMediaRegex = /https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
      while ((m = inlineMediaRegex.exec(html)) !== null) {
        if (this.isSafePublicUrl(m[0])) {
          directMediaUrls.add(m[0]);
        }
      }

      // 5. Extract anchor links (<a href="...">Text</a>) for candidate content & mirror domains
      const anchorRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      while ((m = anchorRegex.exec(html)) !== null) {
        const resolved = resolveHref(m[1]);
        if (!resolved || seenLinks.has(resolved)) continue;
        seenLinks.add(resolved);

        const anchorText = m[2]
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const linkDom = this.normalizeDomain(resolved);

        if (/\.(mp4|m3u8|webm|mkv)(\?|$)/i.test(resolved)) {
          directMediaUrls.add(resolved);
        }

        // Check if link points to a mirror domain sharing the same root brand token
        if (linkDom && linkDom !== finalDomain && linkDom !== initialDomain) {
          const linkBrand = this.extractRootBrandToken(linkDom);
          if (
            (rootBrand.length >= 4 && linkBrand === rootBrand) ||
            /mirror|proxy|unblock|official\s+domain|new\s+domain/i.test(anchorText)
          ) {
            discoveredMirrorDomains.add(linkDom);
          }
        }

        if (discoveredPageLinks.length < 40 && anchorText.length >= 3) {
          discoveredPageLinks.push({
            url: resolved,
            title: anchorText.slice(0, 140)
          });
        }
      }

      return {
        reachable: res.ok && !isCaptchaOrCloudflare,
        httpStatus: res.status,
        latencyMs,
        finalUrl,
        finalDomain,
        redirected,
        pageTitle,
        embeddedPlayerUrls: Array.from(embeddedPlayerUrls),
        embeddedHostDomains: Array.from(embeddedHostDomains),
        directMediaUrls: Array.from(directMediaUrls),
        discoveredPageLinks,
        discoveredMirrorDomains: Array.from(discoveredMirrorDomains),
        accessRestrictionReason: isCaptchaOrCloudflare
          ? `HTTP ${res.status} access restriction / anti-bot challenge detected (${pageTitle || 'Restricted'})`
          : !res.ok
          ? `HTTP ${res.status}`
          : undefined
      };
    } catch (err: any) {
      clearTimeout(timeout);
      return {
        reachable: false,
        httpStatus: 0,
        latencyMs: Date.now() - startMs,
        finalUrl: url,
        finalDomain: initialDomain,
        redirected: false,
        pageTitle: '',
        embeddedPlayerUrls: [],
        embeddedHostDomains: [],
        directMediaUrls: [],
        discoveredPageLinks: [],
        discoveredMirrorDomains: [],
        accessRestrictionReason: err?.message || 'Network timeout or unreachable host'
      };
    }
  }

  /**
   * Revisits a discovered domain in the Domain Intelligence Registry to:
   * 1) Check current accessibility, HTTP status, and redirect changes.
   * 2) Inspect root and associated pages for new content, embedded players, or direct media matching registered references.
   * 3) Persist new candidates and update the Domain Intelligence Registry history.
   */
  public static async revisitDomain(
    db: ArgusDatabase,
    domainInput: string,
    options?: {
      targetReferenceId?: string;
      queryKeywords?: string;
    }
  ): Promise<DomainRevisitReport> {
    const domain = this.normalizeDomain(domainInput);
    if (!domain) {
      throw new Error('Valid domain is required for revisit');
    }

    const nowIso = new Date().toISOString();
    let existing = db.getDomainIntelligenceRecord(domain);
    if (!existing) {
      this.syncRegistryFromDatabase(db);
      existing = db.getDomainIntelligenceRecord(domain);
    }

    const previousAccessibility: DomainAccessibilityStatus = existing?.accessibility_status || 'UNKNOWN';
    const references = db.getReferences();
    const targetRef = options?.targetReferenceId
      ? references.find(r => r.id === options.targetReferenceId)
      : references[0];

    const queryPlan = targetRef
      ? this.buildContentAwareQueryPlan(targetRef, options?.queryKeywords)
      : options?.queryKeywords
      ? this.buildContentAwareQueryPlan({ title: options.queryKeywords }, options.queryKeywords)
      : null;

    // Determine URLs to probe on this domain (root URL + up to 3 associated pages)
    const urlsToProbe = new Set<string>([`https://${domain}/`]);
    for (const page of (existing?.associated_pages || []).slice(0, 3)) {
      if (page.url && this.normalizeDomain(page.url) === domain) {
        urlsToProbe.add(page.url);
      }
    }

    let pagesProbed = 0;
    let newPagesDiscovered = 0;
    let newCandidatesIngested = 0;
    let newEmbeddedPlayersFound = 0;
    let newDirectMediaFound = 0;
    const newMirrorsDetected = new Set<string>();
    let rootInspection: Awaited<ReturnType<typeof this.inspectWebpageForDiscovery>> | null = null;

    const existingPageUrls = new Set<string>(
      (existing?.associated_pages || []).map(p => p.canonical_url || p.url)
    );
    const existingMediaUrls = new Set<string>(existing?.direct_media_urls || []);
    const existingEmbedHosts = new Set<string>(existing?.embedded_hosts || []);
    const updatedPages: DomainAssociatedPage[] = [...(existing?.associated_pages || [])];

    // Prepare keyword tokens for matching newly discovered links on the revisited domain
    const matchTokens: string[] = [];
    if (queryPlan) {
      for (const term of [
        queryPlan.primary_title,
        ...queryPlan.alternate_titles,
        ...queryPlan.participants_or_entities
      ]) {
        for (const word of term.toLowerCase().split(/[^a-z0-9]+/)) {
          if (word.length >= 3 && !['live', 'the', 'and', 'for', 'with'].includes(word)) {
            matchTokens.push(word);
          }
        }
      }
    }

    for (const probeUrl of urlsToProbe) {
      const inspected = await this.inspectWebpageForDiscovery(probeUrl);
      pagesProbed++;
      if (!rootInspection) rootInspection = inspected;

      for (const mir of inspected.discoveredMirrorDomains) {
        if (mir !== domain && !(existing?.related_mirror_domains || []).includes(mir)) {
          newMirrorsDetected.add(mir);
        }
      }

      for (const embHost of inspected.embeddedHostDomains) {
        if (!existingEmbedHosts.has(embHost)) {
          existingEmbedHosts.add(embHost);
          newEmbeddedPlayersFound++;
        }
      }

      for (const mediaUrl of inspected.directMediaUrls) {
        if (this.isMediaHostedOnDomain(mediaUrl, domain, inspected.finalDomain)) {
          if (!existingMediaUrls.has(mediaUrl)) {
            existingMediaUrls.add(mediaUrl);
            newDirectMediaFound++;
          }
        } else {
          const externalMediaHost = this.normalizeDomain(mediaUrl);
          if (externalMediaHost && externalMediaHost !== domain && !existingEmbedHosts.has(externalMediaHost)) {
            existingEmbedHosts.add(externalMediaHost);
            newEmbeddedPlayersFound++;
          }
        }
      }

      // Check discovered links on the page for new content matching registered references or media patterns
      for (const link of inspected.discoveredPageLinks) {
        const linkDom = this.normalizeDomain(link.url);
        if (linkDom !== domain && linkDom !== inspected.finalDomain) continue;
        if (existingPageUrls.has(link.url)) continue;

        const lowerHaystack = `${link.title} ${link.url.replace(/\/index\.html?$/i, '')}`.toLowerCase();
        const isMediaOrEpisodePage =
          /\.(mp4|m3u8|webm)(\?|$)/i.test(link.url) ||
          /\b(s\d{1,2}e\d{1,2}|season|episode|watch|stream|live|match|t20|cricket|video|embed)\b/i.test(lowerHaystack);
        const matchesTargetTokens =
          matchTokens.length === 0 ||
          matchTokens.some(tok => {
            const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(`\\b${escaped}\\b`, 'i').test(lowerHaystack);
          });

        if (isMediaOrEpisodePage && matchesTargetTokens && newPagesDiscovered < 15) {
          const isDirectMedia = /\.(mp4|m3u8|webm)(\?|$)/i.test(link.url);
          const candId = `cand_revisit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const newCand: CandidateItem = {
            id: candId,
            reference_id: targetRef?.id,
            matched_content_id: targetRef?.id,
            source_type: 'configured_website',
            match_method: 'domain_revisit_discovery',
            source_url: link.url,
            original_url: link.url,
            final_url: link.url,
            final_domain: linkDom,
            canonical_url: link.url,
            referring_page: probeUrl,
            domain: linkDom,
            discovered_title: link.title || `${domain} — Discovered Content`,
            discovery_provider: 'SUSPECTED_PIRACY',
            source_category: 'SUSPECTED_PIRACY',
            asset_kind: isDirectMedia ? 'VERIFIED_VIDEO_ASSET' : 'DISCOVERED_PAGE',
            candidate_classification: isDirectMedia ? 'VERIFIED_VIDEO_ASSET' : 'VIDEO_ASSET',
            discovered_at: nowIso,
            pipeline_status: isDirectMedia ? 'MEDIA_DETECTED' : 'REACHABLE',
            reachability_code: inspected.httpStatus || 200,
            reachability_latency_ms: inspected.latencyMs || 0,
            media_type: /\.m3u8(\?|$)/i.test(link.url)
              ? 'HLS_M3U8'
              : /\.mp4(\?|$)/i.test(link.url)
              ? 'MP4'
              : 'HTML_PLAYER',
            media_url: isDirectMedia ? link.url : inspected.directMediaUrls[0],
            is_live_stream: /live|m3u8/i.test(lowerHaystack),
            last_inspected_at: nowIso
          };

          const researchEval = targetRef
            ? CandidateResearchEngine.evaluateCandidateAgainstTarget({
                candidate: newCand,
                reference: targetRef
              })
            : null;

          // Only associate with targetRef or ingest into candidates when identity is genuinely relevant
          const isRelevantToTarget =
            !targetRef ||
            (researchEval !== null &&
              (researchEval.identity_relationship === 'EXACT_TARGET_MATCH' ||
                researchEval.identity_relationship === 'TARGET_SERIES_OR_ARTIST_GENERIC') &&
              researchEval.research_relevance_score >= 0.40);

          if (!isRelevantToTarget) {
            continue;
          }

          existingPageUrls.add(link.url);
          newPagesDiscovered++;

          updatedPages.push({
            url: link.url,
            canonical_url: link.url,
            title: link.title || link.url,
            discovered_at: nowIso,
            last_seen_at: nowIso,
            source_provider: 'DOMAIN_REVISIT',
            matched_reference_ids: targetRef ? [targetRef.id] : [],
            embedded_players: inspected.embeddedPlayerUrls.slice(0, 5),
            direct_media_urls: isDirectMedia ? [link.url] : [],
            pipeline_status: isDirectMedia ? 'MEDIA_DETECTED' : 'REACHABLE'
          });

          const existingCands = db.getCandidates();
          const alreadyCandidate = existingCands.some(
            c => (c.canonical_url || c.source_url) === link.url
          );
          if (!alreadyCandidate) {
            if (researchEval) {
              newCand.research_relevance_score = researchEval.research_relevance_score;
              newCand.identity_relationship = researchEval.identity_relationship;
              newCand.candidate_research = researchEval;
              newCand.detected_identity_json = JSON.stringify(researchEval);
              newCand.research_stage = 'RESEARCHED';
            }
            db.upsertCandidate(newCand);
            newCandidatesIngested++;
          }
        }
      }
    }

    const currentAccessibility: DomainAccessibilityStatus = !rootInspection
      ? previousAccessibility
      : rootInspection.redirected && rootInspection.finalDomain !== domain && rootInspection.httpStatus > 0
      ? 'REDIRECTED'
      : rootInspection.reachable
      ? 'ACCESSIBLE'
      : rootInspection.httpStatus === 403 || rootInspection.httpStatus === 429 || rootInspection.httpStatus === 503
      ? 'ACCESS_RESTRICTED'
      : rootInspection.httpStatus === 451
      ? 'BLOCKED'
      : 'UNREACHABLE';

    const history: DomainHistoryEvent[] = [...(existing?.discovery_history || [])];
    history.push({
      timestamp: nowIso,
      event_type: 'REVISITED',
      summary: `Revisited ${pagesProbed} page(s) on ${domain}: status=${currentAccessibility} (HTTP ${rootInspection?.httpStatus || 0}), +${newPagesDiscovered} new page(s), +${newDirectMediaFound} direct media, +${newEmbeddedPlayersFound} embed host(s).`,
      http_status: rootInspection?.httpStatus || 0,
      accessibility_status: currentAccessibility,
      new_pages_count: newPagesDiscovered,
      new_media_count: newDirectMediaFound
    });

    const mergedMirrors = Array.from(
      new Set([...(existing?.related_mirror_domains || []), ...Array.from(newMirrorsDetected)])
    );

    const baseRecord: DomainIntelligenceRecord = {
      domain,
      canonical_domain:
        rootInspection?.finalDomain && rootInspection.finalDomain !== domain
          ? rootInspection.finalDomain
          : existing?.canonical_domain || domain,
      root_brand_token: existing?.root_brand_token || this.extractRootBrandToken(domain),
      classification: existing?.classification || 'UNVERIFIED_CANDIDATE_DOMAIN',
      classification_confidence: existing?.classification_confidence || 60,
      classification_evidence: existing?.classification_evidence || [],
      discovery_origin: existing?.discovery_origin || 'CANDIDATE_INGEST',
      first_discovered_at: existing?.first_discovered_at || nowIso,
      last_seen_at: nowIso,
      last_revisited_at: nowIso,
      revisit_count: (existing?.revisit_count || 0) + 1,
      accessibility_status: currentAccessibility,
      last_http_status: rootInspection?.httpStatus || existing?.last_http_status || 0,
      last_latency_ms: rootInspection?.latencyMs || existing?.last_latency_ms || 0,
      redirect_target_domain:
        rootInspection?.finalDomain && rootInspection.finalDomain !== domain
          ? rootInspection.finalDomain
          : existing?.redirect_target_domain,
      related_mirror_domains: mergedMirrors,
      associated_pages: updatedPages.slice(0, 100),
      embedded_hosts: Array.from(existingEmbedHosts),
      direct_media_urls: Array.from(existingMediaUrls).slice(0, 100),
      direct_media_count: existingMediaUrls.size,
      candidate_count: Math.max(existing?.candidate_count || 0, updatedPages.length),
      matched_reference_ids: Array.from(
        new Set([
          ...(existing?.matched_reference_ids || []),
          ...(targetRef ? [targetRef.id] : [])
        ])
      ),
      potential_match_count: existing?.potential_match_count || 0,
      confirmed_infringement_count: existing?.confirmed_infringement_count || 0,
      discovery_history: history
    };

    db.upsertDomainIntelligenceRecord(baseRecord);
    // Sync to cross-link any newly discovered mirrors or embed hosts
    this.syncRegistryFromDatabase(db);
    const updatedRecord = db.getDomainIntelligenceRecord(domain) || baseRecord;

    return {
      domain,
      revisited_at: nowIso,
      previous_accessibility: previousAccessibility,
      current_accessibility: currentAccessibility,
      http_status: rootInspection?.httpStatus || 0,
      latency_ms: rootInspection?.latencyMs || 0,
      redirected_to_domain:
        rootInspection?.finalDomain && rootInspection.finalDomain !== domain
          ? rootInspection.finalDomain
          : undefined,
      pages_probed: pagesProbed,
      new_pages_discovered: newPagesDiscovered,
      new_candidates_ingested: newCandidatesIngested,
      new_embedded_players_found: newEmbeddedPlayersFound,
      new_direct_media_found: newDirectMediaFound,
      new_mirrors_detected: Array.from(newMirrorsDetected),
      updated_record: updatedRecord
    };
  }
}
