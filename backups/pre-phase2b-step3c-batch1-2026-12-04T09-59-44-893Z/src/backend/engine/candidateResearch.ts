/**
 * SPECTRA Anti-Piracy Intelligence & Evidence Platform
 * Deep Candidate Research, Multi-Content Identity Resolution & Target Relevance Ranking Engine
 *
 * Evaluates candidates against the COMPLETE registered reference target across all content types:
 * - Episodic TV / Series (series title, season, episode number, episode title, naming aliases)
 * - Movies / VOD Features (title, release year, edition, full feature vs trailer/clip)
 * - Live Sports (participating teams, fixture/match number, competition/tournament, live/replay)
 * - Music Videos (artist/creator, track title, official video vs cover/remix/different song)
 * - General Video Assets
 *
 * Strictly separates Research Relevance Score (target identity correlation) from
 * Forensic Match Confidence (perceptual frame/audio comparison).
 */

import path from 'node:path';
import {
  CandidateDetectedIdentity,
  CandidateItem,
  CandidateResearchEvaluation,
  IdentityRelationship,
  ReferenceItem
} from '../types.js';
import {
  StandardizedCandidateMetadata,
  normalizeStandardizedMetadata
} from './adapters/types.js';

export type RelevancePriorityTier =
  | 'TIER_1_HIGH_PRIORITY_REUPLOAD'
  | 'TIER_2_RELEVANT_UNCERTAIN'
  | 'TIER_3_RELATED_CONTENT'
  | 'TIER_4_IRRELEVANT_CONFLICTING';

export interface ReferenceTargetIdentity {
  referenceId?: string;
  contentType: 'EPISODIC' | 'MOVIE' | 'LIVE_SPORTS' | 'MUSIC_VIDEO' | 'GENERAL';
  assetType?: string;
  rawTitle: string;
  primaryTitle: string;
  normalizedPrimaryTitle: string;
  subTitleOrEpisodeTitle?: string;
  normalizedSubTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeCode?: string;
  episodeAliases: string[];
  artistOrCreator?: string;
  trackTitle?: string;
  participants: string[];
  fixtureOrFormat?: string;
  competition?: string;
  releaseYear?: number;
  rightsHolder?: string;
  platform?: string;
  coreTitleTokens: string[];
  subTitleTokens: string[];
  alternateTitles: string[];
  identitySummary: string;
}

interface WebpageResearchMetadata {
  fetchedAt: number;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  canonicalUrl?: string;
  jsonLdTitle?: string;
  jsonLdSeriesName?: string;
  jsonLdSeasonNumber?: number;
  jsonLdEpisodeNumber?: number;
  jsonLdReleaseYear?: number;
  breadcrumbText?: string;
  discoveredIdentifiers: string[];
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'live', 'stream', 'streaming',
  'video', 'full', 'watch', 'online', 'free', 'official', 'youtube', 'mp4', 'm3u8',
  'webm', 'mkv', 'hd', '4k', '1080p', '720p', '480p', '2160p', 'web', 'dl', 'webrip',
  'bluray', 'hdtv', 'x264', 'x265', 'hevc', 'aac', 'download', 'index', 'html', 'php',
  'com', 'org', 'net', 'tv', 'episode', 'season', 'series', 'movie', 'music', 'clip',
  'o2tvseries', 'o2tvseries4u', 'upl'
]);

const GENERIC_CLIP_OR_NOISE_PATTERNS = [
  /\b(interview|cast\s+interview|behind\s+the\s+scenes|bloopers|gag\s+reel|outtakes)\b/i,
  /\b(funny\s+moments|best\s+moments|top\s+\d+|compilation|montage|mashup|fan\s+edit)\b/i,
  /\b(reaction|review|explained|ending\s+explained|breakdown|recap|promo|teaser|preview|trailer)\b/i,
  /\b(shorts|tiktok|reels|soundtrack|lyrics|lyric\s+video|karaoke|instrumental|cover)\b/i
];

const SPORTS_TEAMS_DICTIONARY: Array<{ canonical: string; aliases: string[] }> = [
  { canonical: 'India', aliases: ['india', 'ind', 'bcci', 'team india'] },
  { canonical: 'New Zealand', aliases: ['new zealand', 'nz', 'blackcaps', 'kiwis'] },
  { canonical: 'Australia', aliases: ['australia', 'aus'] },
  { canonical: 'England', aliases: ['england', 'eng'] },
  { canonical: 'Pakistan', aliases: ['pakistan', 'pak'] },
  { canonical: 'South Africa', aliases: ['south africa', 'sa', 'rsa', 'proteas'] },
  { canonical: 'Sri Lanka', aliases: ['sri lanka', 'sl'] },
  { canonical: 'West Indies', aliases: ['west indies', 'wi', 'windies'] },
  { canonical: 'Arsenal FC', aliases: ['arsenal', 'ars', 'arsenal fc'] },
  { canonical: 'FC Bayern Munich', aliases: ['bayern', 'bayern munich', 'fcb', 'munchen', 'fc bayern'] },
  { canonical: 'Real Madrid', aliases: ['real madrid', 'rma'] },
  { canonical: 'Barcelona', aliases: ['barcelona', 'barca'] },
  { canonical: 'Manchester City', aliases: ['manchester city', 'man city', 'mci'] },
  { canonical: 'Liverpool', aliases: ['liverpool', 'lfc', 'liverpool fc'] },
  { canonical: 'Manchester United', aliases: ['manchester united', 'man utd', 'mun'] },
  { canonical: 'Chelsea', aliases: ['chelsea', 'che'] }
];

export class CandidateResearchEngine {
  private static webpageCache = new Map<string, WebpageResearchMetadata>();
  private static readonly MAX_CACHE_ENTRIES = 250;
  private static readonly CACHE_TTL_MS = 10 * 60 * 1000;
  private static lastFetchTimestampMs = 0;
  private static readonly MIN_FETCH_INTERVAL_MS = 75;

  private static readonly GENERIC_PLATFORM_TEST_VIDEOS: Array<{
    label: string;
    patterns: RegExp[];
    targetAllowRegex: RegExp;
  }> = [
    {
      label: 'YouTube generic test video ("Me at the zoo" / jNQXAC9IVRw)',
      patterns: [/\bme\s+at\s+the\s+zoo\b/i, /\bjnqxac9ivrw\b/i],
      targetAllowRegex: /\bme\s+at\s+the\s+zoo\b|\bjnqxac9ivrw\b/i
    },
    {
      label: 'Vimeo generic demo video ("The New Vimeo Player" / vimeo.com/76979871)',
      patterns: [/\bthe\s+new\s+vimeo\s+player\b/i, /vimeo\.com\/76979871\b/i],
      targetAllowRegex: /\bthe\s+new\s+vimeo\s+player\b|\b76979871\b/i
    },
    {
      label: 'Wikimedia Commons generic sample clip ("Cat lapping water off ground in slow motion")',
      patterns: [/\bcat[\s_]+lapping[\s_]+water[\s_]+off[\s_]+ground\b/i],
      targetAllowRegex: /\bcat[\s_]+lapping[\s_]+water\b/i
    },
    {
      label: 'Internet Archive generic test clip ("point-opinion : Center for Accessible Technology in Sign")',
      patterns: [/\bpoint-opinionasl\b/i, /\bcenter\s+for\s+accessible\s+technology\s+in\s+sign\b/i],
      targetAllowRegex: /\bpoint-opinion\b|\baccessible\s+technology\s+in\s+sign\b/i
    },
    {
      label: 'Dailymotion unrelated news clip ("Zelenskyy Calls for European Involvement" / xbs9dle)',
      patterns: [/dailymotion\.com\/video\/xbs9dle\b/i, /\bzelenskyy\s+calls\s+for\s+european\s+involvement\b/i],
      targetAllowRegex: /\bzelenskyy\b|\bxbs9dle\b/i
    },
    {
      label: 'Open-source generic test video ("Big Buck Bunny" / "Tears of Steel" / "Elephants Dream")',
      patterns: [
        /\bbig[\s_]+buck[\s_]+bunny\b/i,
        /\btears[\s_]+of[\s_]+steel\b/i,
        /\belephants[\s_]+dream\b/i,
        /\bforbigger(?:blazes|escapes|fun|joyrides|meltdowns)\b/i
      ],
      targetAllowRegex: /\bbig\s+buck\s+bunny\b|\btears\s+of\s+steel\b|\belephants\s+dream\b|\bforbigger/i
    }
  ];

  /**
   * Detects generic platform test/sample videos ("Me at the zoo", "The New Vimeo Player",
   * Wikimedia cat sample, Internet Archive sign-language test clip, Big Buck Bunny, etc.)
   * so they are rejected when evaluating candidates for an unrelated investigation target.
   */
  public static isGenericPlatformTestVideo(
    candidateTitleAndUrl: string,
    targetReferenceTitleOrQuery?: string
  ): { isGenericTest: boolean; matchedFixture?: string; reason?: string } {
    if (!candidateTitleAndUrl) return { isGenericTest: false };
    const targetText = (targetReferenceTitleOrQuery || '').trim();
    for (const entry of this.GENERIC_PLATFORM_TEST_VIDEOS) {
      if (entry.patterns.some(rx => rx.test(candidateTitleAndUrl))) {
        if (targetText && entry.targetAllowRegex.test(targetText)) {
          return { isGenericTest: false };
        }
        return {
          isGenericTest: true,
          matchedFixture: entry.label,
          reason: `Rejected generic platform test/sample video (${entry.label}) with no relationship to target investigation "${targetText || 'Registered Target'}".`
        };
      }
    }
    return { isGenericTest: false };
  }

  /**
   * Extracts season and episode numbers from any title, URL, filename, or metadata text.
   * Supports S01E01, S1E1, S01.E01, Season 1 Episode 1, Season-01/Episode-01, 1x01, Ep 1, etc.
   */
  public static extractSeasonEpisode(text: string): {
    seasonNumber?: number;
    episodeNumber?: number;
    episodeCode?: string;
    matchedRaw?: string;
  } {
    if (!text) return {};
    const decoded = (() => {
      try {
        return decodeURIComponent(text);
      } catch {
        return text;
      }
    })();

    // 1. Standard S01E01 / S1E1 / S01.E01 / S01_E01 / S01-E01 / S01 E01
    const seCompact = decoded.match(/\bS(\d{1,2})[\s._-]*E(\d{1,3})\b/i);
    if (seCompact) {
      const s = parseInt(seCompact[1], 10);
      const e = parseInt(seCompact[2], 10);
      if (s > 0 && s <= 60 && e >= 0 && e <= 500) {
        return {
          seasonNumber: s,
          episodeNumber: e,
          episodeCode: `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`,
          matchedRaw: seCompact[0]
        };
      }
    }

    // 2. URL path or verbose Season-01/Episode-01 or Season 1 Episode 1
    const sePathOrVerbose = decoded.match(/\bSeason[\s._/-]*(\d{1,2})(?:[\s._/|,-]+|\/index\.html\s*)Episode[\s._/-]*(\d{1,3})\b/i);
    if (sePathOrVerbose) {
      const s = parseInt(sePathOrVerbose[1], 10);
      const e = parseInt(sePathOrVerbose[2], 10);
      if (s > 0 && s <= 60 && e >= 0 && e <= 500) {
        return {
          seasonNumber: s,
          episodeNumber: e,
          episodeCode: `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`,
          matchedRaw: sePathOrVerbose[0]
        };
      }
    }

    // 3. 1x01 / 01x01 convention (avoiding resolutions like 1920x1080 or 320x180)
    const xMatch = decoded.match(/\b(\d{1,2})x(\d{2,3})\b/i);
    if (xMatch) {
      const s = parseInt(xMatch[1], 10);
      const e = parseInt(xMatch[2], 10);
      if (s > 0 && s <= 35 && e > 0 && e <= 99 && s !== 16 && e !== 9) {
        return {
          seasonNumber: s,
          episodeNumber: e,
          episodeCode: `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`,
          matchedRaw: xMatch[0]
        };
      }
    }

    // 4. Separate Season X and Episode Y anywhere in the same string
    const sOnly = decoded.match(/\bSeason[\s._/-]*(\d{1,2})\b/i) || decoded.match(/\bS(\d{1,2})\b(?!\s*E\d)/i);
    const eOnly =
      decoded.match(/\bEpisode[\s._/-]*(\d{1,3})\b/i) ||
      decoded.match(/\bEp\.?[\s._-]*(\d{1,3})\b/i) ||
      decoded.match(/\bE(\d{2,3})\b/i);

    const seasonNumber = sOnly ? parseInt(sOnly[1], 10) : undefined;
    const episodeNumber = eOnly ? parseInt(eOnly[1], 10) : undefined;

    if (seasonNumber !== undefined && episodeNumber !== undefined && seasonNumber > 0 && seasonNumber <= 60 && episodeNumber <= 500) {
      return {
        seasonNumber,
        episodeNumber,
        episodeCode: `S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`
      };
    }

    return {
      seasonNumber: seasonNumber && seasonNumber > 0 && seasonNumber <= 60 ? seasonNumber : undefined,
      episodeNumber: episodeNumber !== undefined && episodeNumber >= 0 && episodeNumber <= 500 ? episodeNumber : undefined
    };
  }

  /**
   * Normalizes a title phrase for clean comparison (stripping upload prefixes, file extensions, S01E01 tags, domain tags).
   */
  public static cleanWorkTitlePhrase(raw: string): string {
    if (!raw) return '';
    let cleaned = raw
      // Strip upload hash prefix like upl_1793160894057_fddb48ae-
      .replace(/\bupl_\d+_[a-f0-9]+[-_]/gi, ' ')
      // Strip file extensions
      .replace(/\.(mp4|mkv|mov|webm|avi|m3u8|mpd|html|php|jpg|png)\b/gi, ' ')
      // Strip domain watermarks like (O2TvSeries.Com) or [O2TvSeries4u.com]
      .replace(/[\[(]?\b(?:o2tvseries(?:4u)?|hdmp4mania|netnaija|fzmovies|yts|rarbg)(?:\.[a-z]{2,4})?\b[\])]?/gi, ' ')
      // Strip season/episode codes
      .replace(/\bS\d{1,2}[\s._-]*E\d{1,3}\b/gi, ' ')
      .replace(/\bSeason[\s._/-]*\d{1,2}(?:[\s._/-]*Episode[\s._/-]*\d{1,3})?\b/gi, ' ')
      .replace(/\bEpisode[\s._/-]*\d{1,3}\b/gi, ' ')
      .replace(/\b\d{1,2}x\d{2,3}\b/gi, ' ')
      // Strip quality/format tags
      .replace(/\b(official\s+music\s+video|official\s+video|official\s+audio|full\s+episode|full\s+movie|full\s+match|live\s+stream|1080p|720p|480p|2160p|4k|hd|web[-_]?dl|webrip|bluray|hdtv|x264|x265|hevc|mp4|3gp|download)\b/gi, ' ')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    cleaned = cleaned.replace(/^[-–—:|()[\]\s]+|[-–—:|()[\]\s]+$/g, '').trim();
    return cleaned;
  }

  public static tokenizeMeaningful(text: string): string[] {
    if (!text) return [];
    return Array.from(
      new Set(
        text
          .toLowerCase()
          .replace(/[^\w\s]/g, ' ')
          .split(/\s+/)
          .map(t => t.trim())
          .filter(t => t.length >= 2 && !STOP_WORDS.has(t) && !/^\d+$/.test(t))
      )
    );
  }

  private static detectTeams(text: string): string[] {
    const lower = text.toLowerCase();
    const matched: string[] = [];
    for (const entry of SPORTS_TEAMS_DICTIONARY) {
      const found = entry.aliases.some(alias => {
        const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
      });
      if (found) matched.push(entry.canonical);
    }
    return matched;
  }

  private static detectSportsFixture(text: string): string | undefined {
    const patterns = [
      /\b(\d+(?:st|nd|rd|th)\s+t20i?)\b/i,
      /\b(\d+(?:st|nd|rd|th)\s+odi)\b/i,
      /\b(\d+(?:st|nd|rd|th)\s+test)\b/i,
      /\b(quarter[- ]?final|semi[- ]?final|grand\s+final|final)\b/i,
      /\b(matchday\s*\d+|game\s*\d+)\b/i,
      /\b(t20i?|odi)\b/i
    ];
    for (const rx of patterns) {
      const m = text.match(rx);
      if (m && m[1]) {
        return m[1].toUpperCase().replace(/\s+/g, ' ').replace(/\bT20\b/, 'T20I');
      }
    }
    return undefined;
  }

  private static detectCompetition(text: string): string | undefined {
    if (/champions\s+league|\bucl\b/i.test(text)) return 'UEFA Champions League';
    if (/tour\s+of\s+new\s+zealand|ind\s*v(?:s)?\s*nz|india\s*v(?:s)?\s*new\s+zealand/i.test(text)) {
      return 'India vs New Zealand Series';
    }
    if (/\bipl\b|indian\s+premier\s+league/i.test(text)) return 'Indian Premier League';
    if (/world\s+cup/i.test(text)) return 'World Cup';
    if (/premier\s+league|\bepl\b/i.test(text)) return 'Premier League';
    return undefined;
  }

  private static extractReleaseYear(text: string): number | undefined {
    const m = text.match(/\b(19[7-9]\d|20[0-2]\d)\b/);
    if (m) {
      return parseInt(m[1], 10);
    }
    return undefined;
  }

  /**
   * Parses the complete registered reference metadata into a structured ReferenceTargetIdentity.
   */
  public static parseReferenceTargetIdentity(
    reference?:
      | ReferenceItem
      | {
          id?: string;
          title?: string;
          season_episode_info?: string;
          asset_type?: string;
          rights_holder?: string;
          platform?: string;
          notes?: string;
          source_url?: string;
          media_url?: string;
          file_path?: string;
        }
      | null,
    fallbackQuery?: string
  ): ReferenceTargetIdentity & { fixtureLabel?: string } {
    const refObj = reference || { title: fallbackQuery || '' };
    const rawTitle = (refObj.title || fallbackQuery || '').trim();
    const fileBasename = refObj.file_path ? path.basename(refObj.file_path) : '';
    const combinedMetadataText = [
      rawTitle,
      refObj.season_episode_info || '',
      refObj.notes || '',
      refObj.source_url || '',
      refObj.media_url || '',
      fileBasename.replace(/_/g, ' '),
      fallbackQuery || ''
    ]
      .filter(Boolean)
      .join(' ');

    // 1. Check Season / Episode across title, season_episode_info, notes, source_url, and uploaded filename
    const se = this.extractSeasonEpisode(combinedMetadataText);

    // 2. Check Sports Teams / Fixture
    const participants = this.detectTeams(combinedMetadataText);
    const fixtureOrFormat = this.detectSportsFixture(combinedMetadataText);
    const competition = this.detectCompetition(combinedMetadataText);

    // 3. Check Release / Event Year
    let releaseYear = this.extractReleaseYear(`${rawTitle} ${refObj.season_episode_info || ''} ${refObj.notes || ''}`);
    if (!releaseYear && (refObj as any).created_at && (refObj.asset_type === 'LIVE_SPORTS' || /\b(vs\.?|t20i?|odi|test)\b/i.test(rawTitle))) {
      releaseYear = this.extractReleaseYear(String((refObj as any).created_at));
    }

    // 4. Strip leading broadcast status prefixes (e.g. "LIVE:", "WATCH:", "BREAKING:") before splitting on —, –, |, or :
    const rawTitleWithoutStatusPrefix = rawTitle
      .replace(/^(?:🔴\s*)?(?:live(?:\s+stream|\s+now|\s+broadcast)?|breaking|watch(?:\s+live)?|stream|official|exclusive|replay|highlights|full\s+match)\s*:\s*/i, '')
      .trim();

    const GENERIC_STATUS_PART_WORDS = new Set([
      'live', 'watch', 'stream', 'streaming', 'official', 'exclusive', 'replay', 'highlights', 'breaking', 'video', 'broadcast'
    ]);

    const titleParts = (rawTitleWithoutStatusPrefix || rawTitle)
      .split(/\s*(?:—|–|\||:)\s*|\s+-\s+/)
      .map(s => this.cleanWorkTitlePhrase(s))
      .filter(s => Boolean(s) && !GENERIC_STATUS_PART_WORDS.has(s.toLowerCase()));

    const isCommercialOrTrailerAsset =
      refObj.asset_type === 'COMMERCIAL' || refObj.asset_type === 'TRAILER';

    const hasExplicitMusicHint =
      /music\s+video|official\s+audio|vevo|records|song|single/i.test(combinedMetadataText) ||
      (refObj.asset_type as string) === 'MUSIC_VIDEO';

    const isSportsHint =
      refObj.asset_type === 'LIVE_SPORTS' ||
      participants.length >= 2 ||
      /\b(vs\.?|v\.|matchday|t20i?|odi|champions\s+league|world\s+cup)\b/i.test(rawTitle);

    const isEpisodicHint =
      refObj.asset_type === 'EPISODIC' ||
      (refObj.asset_type as string) === 'EPISODIC_TV' ||
      se.seasonNumber !== undefined ||
      se.episodeNumber !== undefined;

    const isMusicHint =
      !isCommercialOrTrailerAsset &&
      (hasExplicitMusicHint ||
        (titleParts.length === 2 &&
          !se.seasonNumber &&
          !se.episodeNumber &&
          participants.length === 0 &&
          !releaseYear &&
          !rawTitle.includes(':') &&
          refObj.asset_type !== 'LIVE_SPORTS' &&
          !/\b(season|episode|feature|release|movie|film|trailer|commercial|vs)\b/i.test(rawTitle)));

    let contentType: ReferenceTargetIdentity['contentType'] = 'GENERAL';
    if (isSportsHint) {
      contentType = 'LIVE_SPORTS';
    } else if (isEpisodicHint) {
      contentType = 'EPISODIC';
    } else if (isMusicHint) {
      contentType = 'MUSIC_VIDEO';
    } else if (
      !isCommercialOrTrailerAsset &&
      (refObj.asset_type === 'VOD_FEATURE' || /\b(movie|feature|film)\b/i.test(combinedMetadataText) || releaseYear)
    ) {
      contentType = 'MOVIE';
    }

    const stripReleaseYearTag = (value: string): string =>
      value
        .replace(/[\[(]\s*(?:19[7-9]\d|20[0-2]\d)\s*[\])]/g, ' ')
        .replace(/\(\s*(?:19[7-9]\d|20[0-2]\d)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[-–—:|()[\]\s]+|[-–—:|()[\]\s]+$/g, '')
        .trim();

    let primaryTitle = this.cleanWorkTitlePhrase(titleParts[0] || rawTitleWithoutStatusPrefix || rawTitle) || rawTitle;
    if (contentType === 'MOVIE') {
      // Preserve colon-subtitled movie titles (e.g. "Dune: Part Two (2024)") instead of truncating at ':'
      const movieBase = stripReleaseYearTag(this.cleanWorkTitlePhrase(rawTitleWithoutStatusPrefix || rawTitle));
      if (movieBase) primaryTitle = movieBase;
    } else if (contentType === 'GENERAL' && isCommercialOrTrailerAsset) {
      const assetBase = stripReleaseYearTag(this.cleanWorkTitlePhrase(rawTitleWithoutStatusPrefix || rawTitle));
      if (assetBase) primaryTitle = assetBase;
    }
    if (contentType === 'LIVE_SPORTS' && participants.length >= 2 && GENERIC_STATUS_PART_WORDS.has(primaryTitle.toLowerCase())) {
      primaryTitle = `${participants.join(' vs ')}${fixtureOrFormat ? ` ${fixtureOrFormat}` : ''}`;
    }
    let subTitleOrEpisodeTitle: string | undefined =
      contentType === 'MOVIE' || isCommercialOrTrailerAsset
        ? undefined
        : titleParts.length > 1
        ? titleParts.slice(1).join(' ')
        : undefined;
    let artistOrCreator: string | undefined;
    let trackTitle: string | undefined;

    if (contentType === 'EPISODIC' && se.matchedRaw && rawTitle.toLowerCase().includes(se.matchedRaw.toLowerCase())) {
      const idx = rawTitle.toLowerCase().indexOf(se.matchedRaw.toLowerCase());
      const beforeSe = this.cleanWorkTitlePhrase(rawTitle.slice(0, idx));
      const afterSe = this.cleanWorkTitlePhrase(rawTitle.slice(idx + se.matchedRaw.length));
      if (beforeSe) {
        primaryTitle = beforeSe;
        if (afterSe && !subTitleOrEpisodeTitle) {
          subTitleOrEpisodeTitle = afterSe;
        }
      }
    }

    if (contentType === 'MUSIC_VIDEO' && titleParts.length >= 2) {
      artistOrCreator = titleParts[0];
      trackTitle = titleParts.slice(1).join(' ');
      primaryTitle = artistOrCreator;
      subTitleOrEpisodeTitle = trackTitle;
    } else if (contentType === 'EPISODIC') {
      // Check if season_episode_info has an episode title (e.g. "S01E01 - Pilot" or "Pilot")
      if (!subTitleOrEpisodeTitle && refObj.season_episode_info) {
        const cleanedEpTitle = this.cleanWorkTitlePhrase(refObj.season_episode_info);
        if (cleanedEpTitle && cleanedEpTitle.toLowerCase() !== primaryTitle.toLowerCase()) {
          subTitleOrEpisodeTitle = cleanedEpTitle;
        }
      }
      // For S01E01, "Pilot" is a standard canonical episode title alias if none was explicitly provided
      if (!subTitleOrEpisodeTitle && se.seasonNumber === 1 && se.episodeNumber === 1) {
        subTitleOrEpisodeTitle = 'Pilot';
      }
    }

    const episodeAliases: string[] = [];
    if (se.seasonNumber !== undefined && se.episodeNumber !== undefined) {
      const sPad = String(se.seasonNumber).padStart(2, '0');
      const ePad = String(se.episodeNumber).padStart(2, '0');
      episodeAliases.push(
        `S${sPad}E${ePad}`,
        `S${se.seasonNumber}E${se.episodeNumber}`,
        `${se.seasonNumber}x${ePad}`,
        `Season ${se.seasonNumber} Episode ${se.episodeNumber}`,
        `Season ${sPad} Episode ${ePad}`,
        `Season-${sPad}/Episode-${ePad}`,
        `Season-${se.seasonNumber}/Episode-${se.episodeNumber}`
      );
      if (subTitleOrEpisodeTitle) {
        episodeAliases.push(subTitleOrEpisodeTitle);
      }
    }

    const alternateTitles: string[] = [rawTitle, primaryTitle];
    if (subTitleOrEpisodeTitle) {
      alternateTitles.push(`${primaryTitle} ${subTitleOrEpisodeTitle}`);
    }
    if (se.episodeCode) {
      alternateTitles.push(`${primaryTitle} ${se.episodeCode}`);
    }

    const coreTitleTokens = this.tokenizeMeaningful(primaryTitle);
    const subTitleTokens = subTitleOrEpisodeTitle ? this.tokenizeMeaningful(subTitleOrEpisodeTitle) : [];

    let identitySummary = primaryTitle;
    if (contentType === 'EPISODIC') {
      identitySummary = `${primaryTitle}${se.episodeCode ? ` ${se.episodeCode}` : ''}${subTitleOrEpisodeTitle ? ` ("${subTitleOrEpisodeTitle}")` : ''}`;
    } else if (contentType === 'MUSIC_VIDEO') {
      identitySummary = `${artistOrCreator || primaryTitle}${trackTitle ? ` — "${trackTitle}"` : ''} (Music Video)`;
    } else if (contentType === 'LIVE_SPORTS') {
      identitySummary = `${participants.length >= 2 ? participants.join(' vs ') : primaryTitle}${fixtureOrFormat ? ` (${fixtureOrFormat})` : ''}${competition ? ` • ${competition}` : ''}`;
    } else if (contentType === 'MOVIE') {
      identitySummary = `${primaryTitle}${releaseYear ? ` (${releaseYear})` : ''} (Feature)`;
    }

    return {
      referenceId: refObj.id,
      contentType,
      assetType: refObj.asset_type,
      rawTitle,
      primaryTitle,
      normalizedPrimaryTitle: primaryTitle.toLowerCase(),
      subTitleOrEpisodeTitle,
      normalizedSubTitle: subTitleOrEpisodeTitle?.toLowerCase(),
      seasonNumber: se.seasonNumber,
      episodeNumber: se.episodeNumber,
      episodeCode: se.episodeCode,
      episodeAliases,
      artistOrCreator,
      trackTitle,
      participants,
      fixtureOrFormat,
      fixtureLabel: fixtureOrFormat,
      competition,
      releaseYear,
      rightsHolder: refObj.rights_holder,
      platform: refObj.platform,
      coreTitleTokens,
      subTitleTokens,
      alternateTitles: Array.from(new Set(alternateTitles.filter(Boolean))),
      identitySummary
    };
  }

  /**
   * Generates targeted query variations for a reference work using its complete identity metadata.
   */
  public static generateTargetedQueries(
    targetOrOptions:
      | ReferenceTargetIdentity
      | {
          reference?: ReferenceItem | null;
          title?: string;
          queryKeywords?: string;
          seasonEpisodeInfo?: string;
          assetType?: string;
          customVariations?: string[];
        },
    userKeywords?: string,
    customVariations?: string[]
  ): string[] {
    let target: ReferenceTargetIdentity;
    let effectiveUserKeywords = userKeywords;
    let effectiveCustomVariations = customVariations;

    if ('contentType' in targetOrOptions && 'primaryTitle' in targetOrOptions) {
      target = targetOrOptions;
    } else {
      const opts = targetOrOptions;
      effectiveUserKeywords = effectiveUserKeywords ?? opts.queryKeywords;
      effectiveCustomVariations = effectiveCustomVariations ?? opts.customVariations;
      if (opts.reference) {
        target = this.parseReferenceTargetIdentity(
          {
            ...opts.reference,
            season_episode_info: opts.seasonEpisodeInfo || opts.reference.season_episode_info
          },
          opts.queryKeywords
        );
      } else {
        target = this.parseReferenceTargetIdentity(
          {
            title: opts.title || opts.queryKeywords || '',
            season_episode_info: opts.seasonEpisodeInfo,
            asset_type: opts.assetType
          },
          opts.queryKeywords
        );
      }
    }

    const queries: string[] = [];
    const base = target.primaryTitle || target.rawTitle || effectiveUserKeywords || '';

    // Determine canonical base phrase used when appending quality/format modifiers
    // so music videos NEVER drop the track title and episodic/sports retain key identifiers.
    let modifierBase = base;

    if (target.contentType === 'EPISODIC') {
      if (target.episodeCode) {
        modifierBase = `${base} ${target.episodeCode}`;
        queries.push(`${base} ${target.episodeCode}`);
        if (target.subTitleOrEpisodeTitle) {
          queries.push(`${base} ${target.episodeCode} ${target.subTitleOrEpisodeTitle}`);
        }
        if (target.seasonNumber !== undefined && target.episodeNumber !== undefined) {
          queries.push(`${base} Season ${target.seasonNumber} Episode ${target.episodeNumber}`);
          queries.push(`${base} ${target.seasonNumber}x${String(target.episodeNumber).padStart(2, '0')}`);
        }
        queries.push(`${base} ${target.episodeCode} full episode`);
        queries.push(`${base} ${target.episodeCode} mp4`);
      }
      if (target.subTitleOrEpisodeTitle) {
        queries.push(`${base} ${target.subTitleOrEpisodeTitle}`);
      }
      queries.push(base);
    } else if (target.contentType === 'MUSIC_VIDEO') {
      const artist = (target.artistOrCreator || base).trim();
      const track = (target.trackTitle || target.subTitleOrEpisodeTitle || '').trim();
      if (track) {
        modifierBase = `${artist} ${track}`.trim();
        queries.push(`${artist} ${track}`);
        queries.push(`${artist} ${track} official music video`);
        queries.push(`${artist} ${track} full video`);
        queries.push(`${artist} ${track} lyrics`);
        queries.push(`${artist} ${track} HD`);
      } else {
        modifierBase = target.rawTitle.replace(/[()[\]—–|]+/g, ' ').replace(/\s+/g, ' ').trim() || base;
        queries.push(modifierBase);
        queries.push(target.rawTitle);
      }
    } else if (target.contentType === 'LIVE_SPORTS') {
      if (target.participants.length >= 2) {
        const matchup = `${target.participants[0]} vs ${target.participants[1]}`;
        modifierBase = target.fixtureOrFormat ? `${matchup} ${target.fixtureOrFormat}` : matchup;
        if (target.fixtureOrFormat) {
          queries.push(`${matchup} ${target.fixtureOrFormat}`);
          queries.push(`${matchup} ${target.fixtureOrFormat} live stream`);
        }
        if (target.competition) {
          queries.push(`${matchup} ${target.competition}`);
        }
        queries.push(`${matchup} full match`);
      }
      queries.push(target.rawTitle);
    } else if (target.contentType === 'MOVIE') {
      if (target.releaseYear) {
        modifierBase = `${base} ${target.releaseYear}`;
        queries.push(`${base} ${target.releaseYear}`);
        queries.push(`${base} ${target.releaseYear} full movie`);
        queries.push(`${base} ${target.releaseYear} 1080p`);
      }
      queries.push(`${base} full movie`);
      queries.push(target.rawTitle);
    } else {
      queries.push(target.rawTitle);
      if (base !== target.rawTitle) queries.push(base);
    }

    // Include raw user keywords cleanly; for MUSIC_VIDEO keep the clean artist+track query first
    // so downstream search engines aren't over-constrained by dashes/parentheses on query #1.
    if (effectiveUserKeywords && effectiveUserKeywords.trim()) {
      const trimmedUserKw = effectiveUserKeywords.trim();
      if (target.contentType === 'MUSIC_VIDEO' && queries.length > 0) {
        queries.push(trimmedUserKw);
      } else {
        queries.unshift(trimmedUserKw);
      }
    }

    // Filter custom modifiers by content type so irrelevant modifiers (e.g. FULL MATCH / S01E01
    // for a music video, or SEASON/EPISODE for live sports) are not appended blindly.
    const allowedModifiersByType: Record<ReferenceTargetIdentity['contentType'], Set<string>> = {
      MUSIC_VIDEO: new Set(['HD', '1080P', '4K', '2160P', 'OFFICIAL VIDEO', 'LYRICS', 'AUDIO', 'FULL VIDEO', 'REUPLOAD', 'MV']),
      LIVE_SPORTS: new Set(['LIVE', 'LIVE STREAM', 'FULL MATCH', 'HD', '1080P', '4K', '2160P', 'HIGHLIGHTS', 'REPLAY']),
      EPISODIC: new Set(['S01E01', 'SEASON', 'EPISODE', 'WEB-DL', 'WEBRIP', '1080P', 'HD', '4K', '2160P']),
      MOVIE: new Set(['FULL MOVIE', '1080P', '4K', '2160P', 'WEB-DL', 'WEBRIP', 'HD']),
      GENERAL: new Set(['HD', '1080P', '4K', '2160P', 'WEB-DL', 'WEBRIP', 'FULL MOVIE', 'LIVE', 'LIVE STREAM'])
    };
    const allowedSet = allowedModifiersByType[target.contentType] || allowedModifiersByType.GENERAL;

    if (effectiveCustomVariations && effectiveCustomVariations.length > 0) {
      for (const v of effectiveCustomVariations) {
        if (!v || !v.trim()) continue;
        const vUpper = v.trim().toUpperCase();
        // Allow content-compatible standard modifiers or explicit user-entered custom modifiers not in the irrelevant buckets
        const isKnownStandardMod = [
          'HD', '1080P', '4K', '2160P', 'WEB-DL', 'WEBRIP',
          'LIVE', 'LIVE STREAM', 'FULL MATCH', 'FULL MOVIE',
          'SEASON', 'EPISODE', 'S01E01'
        ].includes(vUpper);
        if (isKnownStandardMod && !allowedSet.has(vUpper)) continue;

        const mod = vUpper === 'S01E01' && target.episodeCode ? target.episodeCode : v.trim();
        // Avoid duplicating episodeCode if modifierBase already contains it
        const baseForMod =
          target.contentType === 'EPISODIC' && target.episodeCode && (mod === target.episodeCode || vUpper === 'SEASON' || vUpper === 'EPISODE')
            ? base
            : modifierBase;
        queries.push(`${baseForMod} ${mod}`);
      }
    }

    return Array.from(
      new Set(
        queries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map(q => q.replace(/\s+/g, ' ').trim())
          .filter(Boolean)
      )
    );
  }

  /**
   * Optionally fetches and caches accessible HTML metadata (OpenGraph, JSON-LD, meta description, breadcrumbs)
   * for deeper candidate research with strict caching and rate limiting.
   */
  public static async fetchWebpageResearchMetadata(
    url: string,
    optionsOrTimeout: { timeoutMs?: number; skipNetwork?: boolean } | number = {}
  ): Promise<(WebpageResearchMetadata & { structuredMetadata?: Record<string, any> }) | null> {
    const options =
      typeof optionsOrTimeout === 'number'
        ? { timeoutMs: optionsOrTimeout }
        : optionsOrTimeout;
    if (!url || options.skipNetwork) return null;
    const normUrl = url.trim();
    if (!/^https?:\/\//i.test(normUrl)) return null;
    if (/\.(mp4|m3u8|webm|mkv|mov|avi|ts)(\?|$)/i.test(normUrl)) return null;

    const cached = this.webpageCache.get(normUrl);
    if (cached && Date.now() - cached.fetchedAt < this.CACHE_TTL_MS) {
      return cached;
    }

    // Rate limiting guard
    const elapsed = Date.now() - this.lastFetchTimestampMs;
    if (elapsed < this.MIN_FETCH_INTERVAL_MS) {
      await new Promise(r => setTimeout(r, this.MIN_FETCH_INTERVAL_MS - elapsed));
    }
    this.lastFetchTimestampMs = Date.now();

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs || 3500);
      const res = await fetch(normUrl, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'
        }
      });
      clearTimeout(timer);

      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('text/html') && !ct.includes('application/xhtml')) return null;

      const html = (await res.text()).slice(0, 120000);
      const meta = this.parseHtmlResearchSignals(html);

      if (this.webpageCache.size >= this.MAX_CACHE_ENTRIES) {
        const oldestKey = this.webpageCache.keys().next().value;
        if (oldestKey) this.webpageCache.delete(oldestKey);
      }
      this.webpageCache.set(normUrl, meta);
      return meta;
    } catch {
      return null;
    }
  }

  public static parseHtmlResearchSignals(html: string): WebpageResearchMetadata {
    const decodeEntities = (s: string) =>
      s
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/\s+/g, ' ')
        .trim();

    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = titleMatch ? decodeEntities(titleMatch[1]) : undefined;

    const ogTitleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const ogTitle = ogTitleMatch ? decodeEntities(ogTitleMatch[1]) : undefined;

    const descMatch =
      html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:og:)?description["']/i);
    const description = descMatch ? decodeEntities(descMatch[1]) : undefined;

    const canonMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
    const canonicalUrl = canonMatch ? canonMatch[1].trim() : undefined;

    let jsonLdTitle: string | undefined;
    let jsonLdSeriesName: string | undefined;
    let jsonLdSeasonNumber: number | undefined;
    let jsonLdEpisodeNumber: number | undefined;
    let jsonLdReleaseYear: number | undefined;
    const discoveredIdentifiers: string[] = [];

    const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const m of ldMatches) {
      try {
        const parsed = JSON.parse(m[1].trim());
        const nodes = Array.isArray(parsed) ? parsed : parsed['@graph'] ? parsed['@graph'] : [parsed];
        for (const node of nodes) {
          if (!node || typeof node !== 'object') continue;
          if (node.name && !jsonLdTitle) jsonLdTitle = String(node.name).trim();
          if (node.headline && !jsonLdTitle) jsonLdTitle = String(node.headline).trim();
          if (node.partOfSeries?.name) jsonLdSeriesName = String(node.partOfSeries.name).trim();
          if (node.partOfSeason?.seasonNumber !== undefined) {
            const sn = parseInt(String(node.partOfSeason.seasonNumber), 10);
            if (!Number.isNaN(sn)) jsonLdSeasonNumber = sn;
          }
          if (node.episodeNumber !== undefined) {
            const en = parseInt(String(node.episodeNumber), 10);
            if (!Number.isNaN(en)) jsonLdEpisodeNumber = en;
          }
          if (node.datePublished || node.uploadDate) {
            const yr = this.extractReleaseYear(String(node.datePublished || node.uploadDate));
            if (yr) jsonLdReleaseYear = yr;
          }
          if (node['@id']) discoveredIdentifiers.push(String(node['@id']));
        }
      } catch {}
    }

    // Extract IMDb ID or YouTube/Dailymotion IDs if present on page
    const imdbMatches = html.match(/\btt\d{7,8}\b/gi);
    if (imdbMatches) {
      for (const id of imdbMatches.slice(0, 3)) {
        if (!discoveredIdentifiers.includes(id)) discoveredIdentifiers.push(id);
      }
    }

    return {
      fetchedAt: Date.now(),
      pageTitle,
      ogTitle,
      description,
      canonicalUrl,
      jsonLdTitle,
      jsonLdSeriesName,
      jsonLdSeasonNumber,
      jsonLdEpisodeNumber,
      jsonLdReleaseYear,
      discoveredIdentifiers
    };
  }

  /**
   * Matches an artist or track title phrase against candidate title/URL text with
   * punctuation- and spacing-normalization (e.g. "Taylor-Swift" ≈ "Taylor Swift",
   * "PatientZero" ≈ "Patient Zero", "Taylor_Swift" ≈ "Taylor Swift", "Patient.Zero" ≈ "Patient Zero").
   * Guards against short substring false positives by requiring token boundaries for short phrases
   * and restricting space-collapsed matching to multi-word phrases.
   */
  private static matchesNormalizedPhrase(haystack: string, phrase: string): boolean {
    if (!haystack || !phrase) return false;
    const normalizeSeparators = (value: string): string =>
      value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

    const normalizeNoApostrophes = (value: string): string =>
      value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/['’‘`]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

    const normPhrase = normalizeSeparators(phrase);
    if (normPhrase.length < 2) return false;

    const normHaystack = normalizeSeparators(haystack);
    if (!normHaystack) return false;

    const paddedHaystack = ` ${normHaystack} `;
    if (normPhrase.length < 4) {
      if (paddedHaystack.includes(` ${normPhrase} `)) return true;
    } else if (normHaystack.includes(normPhrase)) {
      return true;
    }

    // Apostrophe-folded check (e.g. "Don't Start Now" <-> "Dont Start Now")
    const noAposPhrase = normalizeNoApostrophes(phrase);
    if (noAposPhrase && noAposPhrase !== normPhrase) {
      const noAposHaystack = normalizeNoApostrophes(haystack);
      if (noAposPhrase.length < 4) {
        if (` ${noAposHaystack} `.includes(` ${noAposPhrase} `)) return true;
      } else if (noAposHaystack.includes(noAposPhrase)) {
        return true;
      }
    }

    // Space-collapsed matching for multi-word phrases (e.g. "PatientZero", "TaylorSwift")
    const phraseTokens = normPhrase.split(' ').filter(Boolean);
    if (phraseTokens.length >= 2) {
      const compactPhrase = phraseTokens.join('');
      if (compactPhrase.length >= 4 && paddedHaystack.includes(` ${compactPhrase} `)) {
        return true;
      }
      if (compactPhrase.length >= 6) {
        const compactHaystack = normHaystack.replace(/\s+/g, '');
        if (compactHaystack.includes(compactPhrase)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Maps a research relevance score and identity relationship onto the universal
   * Four-Tier Prioritisation Architecture:
   * - TIER 1 (0.78–0.99): High-Priority Potential Reuploads
   * - TIER 2 (0.52–0.77): Relevant / Uncertain (remains eligible for forensic verification)
   * - TIER 3 (0.28–0.51): Related Content (demoted, not automatically deleted)
   * - TIER 4 (0.01–0.27): Irrelevant / Conflicting
   */
  public static classifyPriorityTier(
    score: number,
    relationship?: IdentityRelationship
  ): RelevancePriorityTier {
    if (
      relationship === 'UNRELATED_CONTENT' ||
      relationship === 'DIFFERENT_EPISODE_OR_ITEM' ||
      score < 0.28
    ) {
      return 'TIER_4_IRRELEVANT_CONFLICTING';
    }
    if (score >= 0.78) {
      return 'TIER_1_HIGH_PRIORITY_REUPLOAD';
    }
    if (score >= 0.52) {
      return 'TIER_2_RELEVANT_UNCERTAIN';
    }
    return 'TIER_3_RELATED_CONTENT';
  }

  /**
   * Extracts a normalized movie sequel/part index (e.g. "Part Two" -> 2, "Part 1" -> 1)
   * to prevent different installments of a franchise from receiving exact-target scores.
   */
  private static extractSequelPartNumber(text: string): number | undefined {
    if (!text) return undefined;
    const wordMap: Record<string, number> = {
      one: 1, i: 1, two: 2, ii: 2, three: 3, iii: 3, four: 4, iv: 4, five: 5, v: 5
    };
    const m = text.match(/\b(?:part|chapter|vol(?:ume)?\.?)\s+(1|2|3|4|5|one|two|three|four|five|i|ii|iii|iv|v)\b/i);
    if (!m || !m[1]) return undefined;
    const raw = m[1].toLowerCase();
    return wordMap[raw] ?? parseInt(raw, 10);
  }

  /**
   * Applies duration as a soft signal only (never a rigid cutoff).
   * Close duration boosts confidence slightly; shortened, partial, or looped durations
   * apply a bounded soft adjustment without pushing potentially genuine copies below minFloor.
   */
  private static applySoftDurationSignal(params: {
    score: number;
    candDurationSec?: number | null;
    refDurationSec?: number | null;
    supportingEvidence: string[];
    missingMetadata: string[];
    minFloor: number;
    maxCap?: number;
  }): number {
    const { candDurationSec, refDurationSec, supportingEvidence, missingMetadata, minFloor, maxCap = 0.99 } = params;
    let next = params.score;
    if (!candDurationSec || !refDurationSec || candDurationSec <= 0 || refDurationSec < 30) {
      return next;
    }
    const ratio = candDurationSec / refDurationSec;
    if (ratio >= 0.75 && ratio <= 1.25) {
      supportingEvidence.push(
        `Duration (${Math.round(candDurationSec)}s) closely aligns with reference master (${Math.round(refDurationSec)}s).`
      );
      next = Math.min(maxCap, next + 0.02);
    } else if (candDurationSec < 30 && refDurationSec >= 120) {
      missingMetadata.push(
        `Short duration (${Math.round(candDurationSec)}s vs ${Math.round(refDurationSec)}s reference); may be a preview or clipped excerpt.`
      );
      next = Math.max(minFloor, next - 0.08);
    } else if (ratio < 0.75) {
      missingMetadata.push(
        `Shortened/partial duration (${Math.round(candDurationSec)}s vs ${Math.round(refDurationSec)}s reference); retained for forensic verification.`
      );
      next = Math.max(minFloor, next - 0.04);
    } else if (ratio > 2.5) {
      missingMetadata.push(
        `Extended/looped duration (${Math.round(candDurationSec)}s vs ${Math.round(refDurationSec)}s reference); retained for forensic verification.`
      );
      next = Math.max(minFloor, next - 0.06);
    }
    return next;
  }

  /**
   * Shared, content-agnostic signal extraction used by each content-type evaluation branch
   * to distinguish direct reuploads, altered/partial copies, and derivative/editorial content.
   */
  private static extractSharedContentSignals(params: {
    candTitleRaw: string;
    titleAndUrlText: string;
    urlSignals: string;
    targetRawTitle: string;
    candidate: Partial<CandidateItem>;
  }) {
    const { candTitleRaw, titleAndUrlText, urlSignals, targetRawTitle, candidate } = params;

    const hasDirectVideoAsset = Boolean(
      (candidate.media_url && /\.(mp4|m3u8|webm|mkv|mov|mpd)(\?|$)/i.test(candidate.media_url)) ||
        candidate.candidate_classification === 'VERIFIED_VIDEO_ASSET' ||
        candidate.candidate_classification === 'VIDEO_ASSET'
    );

    const hasQualityOrReuploadTag =
      /\b(4k|2160p|1080p|720p|60\s*fps|60fps|hd|uhd|remaster(?:ed)?|upscaled?|reupload|re-upload|mirror|full\s+video|full\s+movie|full\s+episode|full\s+match|full\s+game|full\s+replay|complete\s+episode|uncut|unblocked|direct\s+stream|web[-_ ]?dl|webrip|bluray|blu-ray|bdrip|hdrip|hdtv|high\s+definition|director'?s?\s+cut|extended\s+edition|expanded\s+edition)\b/i.test(
        candTitleRaw
      );

    const hasSubtitleOrTranslationTag =
      /\b(sub\s*(?:esp(?:añol|anol)?|eng|en|pt|fr|de|it|tr|ar|id|vi|th|ru|jp|kr|zh)|subtitulad[oa]|subtitled|subtitles|español|espanol|traducid[oa]|tradução|traducao|terjemahan|lirik|dubbed|doblado|vf|vostfr|multi[- ]?audio|dual[- ]?audio|eng\s*sub)\b/i.test(
        candTitleRaw
      ) || /한글자막|자막|가사해석|中文字幕|中文歌詞|字幕|日本語字幕|歌詞|перевод|озвучка/i.test(candTitleRaw);

    // Piracy-evasion & partial/altered copy cues (Tier 2 — must remain eligible for forensic verification)
    const hasAlteredOrPartialCopyTag =
      /\b(mirrored|mirror\s+flip|flipped|cropped|resized|pitched|pitch\s+shifted|cut\s+version|short\s+version|shortened|edited\s+version|part\s*\d+|pt\.?\s*\d+|\(clean\)|\[clean\]|clean\s+version|1\s*hour|one\s*hour|loop)\b/i.test(
        candTitleRaw
      );

    // Music-specific audio/lyric variants that can still contain master audio/video (Tier 2, never auto-rejected)
    const hasMusicLyricOrAudioVariantTag =
      /\b(lyrics?|lyric\s+video|lirik|slowed|reverb|sped\s*up|speed\s*up|nightcore|8d\s+audio|bass\s+boosted|remix|mashup|audio\s+only|karaoke|rewind)\b/i.test(
        candTitleRaw
      ) || /中文歌詞|歌詞/i.test(candTitleRaw);

    const hasExplicitOfficialVideoCue =
      /\b(official\s+music\s+video|official\s+video|video\s+oficial|music\s+video)\b/i.test(candTitleRaw) ||
      /(?:^|[\s[\](|/-])mv(?:$|[\s[\])|/-]|中文字幕|한글)/i.test(candTitleRaw);

    // Music-specific derivative performances & tutorials (Tier 3 unless instrument is in target title)
    const instrumentMatch = candTitleRaw.match(
      /\b(piano|guitar|violin|ukulele|cello|saxophone|flute|drum|drums|acoustic)\b/i
    );
    const hasUnmatchedInstrumentCue = Boolean(
      instrumentMatch &&
        !new RegExp(`\\b${instrumentMatch[1]}\\b`, 'i').test(targetRawTitle) &&
        !hasExplicitOfficialVideoCue
    );

    const hasMusicDerivativePerformanceTag =
      (hasUnmatchedInstrumentCue ||
        (/\b(cover|chords|tabs|playthrough|tutorial|how\s+to\s+play|lesson|fingerstyle|instrumental|parody|spoof|acapella|a\s+cappella)\b/i.test(
          candTitleRaw
        ) &&
          !/\b(cover|instrumental|parody)\b/i.test(targetRawTitle))) &&
      !/\b(official\s+music\s+video|official\s+video|video\s+oficial)\b/i.test(candTitleRaw);

    // Universal commentary / reaction / review / listicle / editorial / gossip cues (Tier 3)
    const hasReactionReviewBreakdownTag =
      /\b(reaction|reacts?\s+to|reacting\s+to|review|reviews|recap|explained|ending\s+explained|breakdown|analysis|episode\s+discussion|discussion|commentary|easter\s+eggs?|things\s+you\s+missed|top\s+\d+|listicle|pitch\s+meeting|theory|theories|podcast|interview|cast\s+interview|press\s+tour|bloopers|gag\s+reel|outtakes)\b/i.test(
        candTitleRaw
      );

    const hasBehindTheScenesTag = /\b(behind\s+the\s+scenes|making\s+of)\b/i.test(candTitleRaw);
    const hasBundledPrimaryVideoWithBonus =
      hasBehindTheScenesTag &&
      (/\b(official\s+video|official\s+music\s+video|full\s+movie|full\s+episode|expanded\s+edition|extended\s+edition)\b/i.test(
        candTitleRaw
      ) ||
        /\b(1080p|2160p|4k)\b/i.test(candTitleRaw));

    const hasEditorialNewsHeadlineTag =
      /\b(surprises?\s+with|sings?\s+about|drops?\s+new\s+single|unveils?|announces?|loved\s+being|visited\b.*\bset|left\b.*\bblown\s+away|everything\s+we\s+know|what\s+we\s+know|at\s+(?:the\s+)?vmas?|award\s+show|red\s+carpet|talks?\s+about|opens?\s+up\s+about|reveals?\s+(?:meaning|secrets|details))\b/i.test(
        candTitleRaw
      ) ||
      /\b(dévoile|devoile|lança|lanca|anticipa|prepara|das\s+wissen\s+wir|nouveau\s+titre|novo\s+single|nuovo\s+singolo|nuevo\s+sencillo|estrena|adelanto|avance)\b/i.test(
        candTitleRaw
      );

    // Trailers / Teasers / Previews / Promos (Tier 3 unless target itself is a TRAILER/COMMERCIAL)
    const hasPromoOrTrailerTag =
      /\b(trailer|teaser|preview|promo|promotional|sneak\s+peek|first\s+look)\b/i.test(candTitleRaw);

    // Clip / scene / compilation cues
    const hasClipOrCompilationTag =
      /\b(funny\s+moments|best\s+moments|best\s+scenes|compilation|montage|fan\s+edit|deleted\s+scenes?|clip|shorts|tiktok|reels)\b/i.test(
        candTitleRaw
      );

    // Live sports domain signals
    const hasSportsPreviewOrAnalysisTag =
      /\b(match\s+preview|pre[- ]?match|post[- ]?match|match\s+analysis|tactical\s+analysis|press\s+conference|match\s+prediction|dream11|fantasy\s+tips|playing\s+11|line[- ]?up|team\s+news|injury\s+update|post[- ]?game|pre[- ]?game)\b/i.test(
        candTitleRaw
      );

    const hasSportsCommentaryOrWatchAlongTag =
      /\b(watch\s*along|fan\s*chat|commentary\s+only|audio\s+commentary|live\s+commentary|radio\s+commentary|cric\s*talks|score\s+update|live\s+score\s+update)\b/i.test(
        candTitleRaw
      ) || (/\bcommentary\b/i.test(candTitleRaw) && !/\b(full\s+match|full\s+game|live\s+stream|replay|broadcast|hd\s+stream)\b/i.test(candTitleRaw));

    const hasSportsHighlightsOnlyTag =
      /\b(highlights|extended\s+highlights|mini\s+match|best\s+of|goals\s+and\s+highlights|key\s+moments|short\s+replay|condensed\s+game)\b/i.test(
        candTitleRaw
      ) && !/\b(full\s+match|full\s+game|full\s+replay|live\s+stream)\b/i.test(candTitleRaw);

    const hasSportsAltFeedOrPartialTag =
      /\b(delayed\s+broadcast|alt(?:ernate)?\s+feed|multi[- ]?lang|(?:hindi|spanish|arabic|french|tamil|telugu)\s+(?:commentary|feed|audio)|partial\s+match|1st\s+innings|2nd\s+innings|first\s+half|second\s+half|mirrored|cropped|flipped)\b/i.test(
        candTitleRaw
      );

    const hasSportsLiveOrFullBroadcastTag =
      Boolean(candidate.is_live_stream) ||
      /\b(live\s+stream|live\s+match|live\s+broadcast|full\s+match|full\s+game|full\s+replay|watch\s+live|hd\s+stream|mirror|broadcast)\b/i.test(
        candTitleRaw
      ) ||
      /\.m3u8\b/i.test(urlSignals);

    return {
      hasDirectVideoAsset,
      hasQualityOrReuploadTag,
      hasSubtitleOrTranslationTag,
      hasAlteredOrPartialCopyTag,
      hasMusicLyricOrAudioVariantTag,
      hasExplicitOfficialVideoCue,
      hasMusicDerivativePerformanceTag,
      hasReactionReviewBreakdownTag,
      hasBehindTheScenesTag,
      hasBundledPrimaryVideoWithBonus,
      hasEditorialNewsHeadlineTag,
      hasPromoOrTrailerTag,
      hasClipOrCompilationTag,
      hasSportsPreviewOrAnalysisTag,
      hasSportsCommentaryOrWatchAlongTag,
      hasSportsHighlightsOnlyTag,
      hasSportsAltFeedOrPartialTag,
      hasSportsLiveOrFullBroadcastTag
    };
  }

  /**
   * Evaluates a candidate against the complete registered reference target,
   * extracting its detected content identity, supporting evidence, contradictory evidence,
   * missing metadata, research relevance score, and ranking explanation.
   */
  public static evaluateCandidateAgainstTarget(params: {
    candidate: Partial<CandidateItem> & { source_url: string; discovered_title: string; domain?: string };
    reference?: ReferenceItem | null;
    targetIdentity?: ReferenceTargetIdentity | null;
    fallbackQuery?: string;
    verifiedPageTitle?: string;
    pageDescription?: string;
    structuredMetadata?: Record<string, any>;
    webpageMetadata?: WebpageResearchMetadata | null;
    standardizedMetadata?: StandardizedCandidateMetadata | null;
  }): CandidateResearchEvaluation {
    const { reference, verifiedPageTitle } = params;
    // Normalize optional standardizedMetadata while strictly excluding discovery provenance
    // (searchQuery, providerName, seedSource, discoveryRank, etc.) from all scoring signals.
    const stdMeta = params.standardizedMetadata
      ? normalizeStandardizedMetadata(params.standardizedMetadata)
      : null;

    const candidate: Partial<CandidateItem> & { source_url: string; discovered_title: string; domain?: string } =
      stdMeta && (
        (params.candidate.media_duration_sec === undefined && stdMeta.durationSec !== undefined) ||
        (params.candidate.is_live_stream === undefined && stdMeta.isLive !== undefined)
      )
        ? {
            ...params.candidate,
            media_duration_sec: params.candidate.media_duration_sec ?? stdMeta.durationSec,
            is_live_stream: params.candidate.is_live_stream ?? stdMeta.isLive
          }
        : params.candidate;

    const effectivePageDescription = params.pageDescription || stdMeta?.description;
    const effectiveStructuredMetadata: Record<string, any> | undefined =
      params.structuredMetadata || stdMeta
        ? {
            ...(stdMeta?.canonicalTitle ? { name: stdMeta.canonicalTitle } : {}),
            ...(stdMeta?.uploader ? { uploader: stdMeta.uploader } : {}),
            ...(stdMeta?.contentHints?.seriesTitle ? { partOfSeries: stdMeta.contentHints.seriesTitle } : {}),
            ...(stdMeta?.contentHints?.seasonNumber !== undefined ? { seasonNumber: stdMeta.contentHints.seasonNumber } : {}),
            ...(stdMeta?.contentHints?.episodeNumber !== undefined ? { episodeNumber: stdMeta.contentHints.episodeNumber } : {}),
            ...(stdMeta?.releaseYear !== undefined ? { releaseYear: stdMeta.releaseYear } : {}),
            ...(params.structuredMetadata || {})
          }
        : undefined;

    const hasStdWebpageFields = Boolean(
      effectivePageDescription ||
      effectiveStructuredMetadata?.name ||
      effectiveStructuredMetadata?.headline ||
      effectiveStructuredMetadata?.partOfSeries ||
      effectiveStructuredMetadata?.seasonNumber !== undefined ||
      effectiveStructuredMetadata?.episodeNumber !== undefined ||
      effectiveStructuredMetadata?.releaseYear !== undefined
    );

    const webpageMetadata: WebpageResearchMetadata | null =
      params.webpageMetadata ||
      (hasStdWebpageFields
        ? {
            fetchedAt: Date.now(),
            description: effectivePageDescription,
            jsonLdTitle: effectiveStructuredMetadata?.name || effectiveStructuredMetadata?.headline,
            jsonLdSeriesName: effectiveStructuredMetadata?.partOfSeries,
            jsonLdSeasonNumber: effectiveStructuredMetadata?.seasonNumber,
            jsonLdEpisodeNumber: effectiveStructuredMetadata?.episodeNumber,
            jsonLdReleaseYear: effectiveStructuredMetadata?.releaseYear,
            discoveredIdentifiers: []
          }
        : null);

    const target =
      params.targetIdentity ||
      (reference || params.fallbackQuery
        ? this.parseReferenceTargetIdentity(reference, params.fallbackQuery)
        : null);

    const candTitleRaw = (
      verifiedPageTitle ||
      webpageMetadata?.ogTitle ||
      webpageMetadata?.pageTitle ||
      candidate.discovered_title ||
      ''
    ).trim();

    // Exclude candidate.referring_page and standardizedMetadata.provenance from scoring signals
    // (search query URLs/labels must never inflate candidate identity or relevance;
    // referring_page is preserved in corroboratingSources).
    const urlSignals = [
      candidate.source_url,
      candidate.final_url,
      candidate.media_url,
      candidate.original_url,
      webpageMetadata?.canonicalUrl
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(' ');

    const fullCandidateText = [
      candTitleRaw,
      candidate.discovered_title || '',
      webpageMetadata?.jsonLdTitle || '',
      webpageMetadata?.jsonLdSeriesName || '',
      webpageMetadata?.description || '',
      urlSignals.replace(/[-_/]/g, ' ')
    ]
      .filter(Boolean)
      .join(' ');

    const descriptionText = (webpageMetadata?.description || effectivePageDescription || '').trim();
    const channelOrUploaderText = [
      effectiveStructuredMetadata?.author,
      effectiveStructuredMetadata?.channelName,
      effectiveStructuredMetadata?.uploader,
      (candidate as any).uploader,
      (candidate as any).channel
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(' ');
    const supportingMetadataText = [descriptionText, channelOrUploaderText].filter(Boolean).join(' ');

    const candLower = fullCandidateText.toLowerCase();
    const titleAndUrlText = `${candTitleRaw} ${candidate.discovered_title || ''} ${urlSignals.replace(/[-_/]/g, ' ')}`;
    const titleAndUrlLower = titleAndUrlText.toLowerCase();

    // 1. Detect candidate's own content identity
    const candSE = this.extractSeasonEpisode(titleAndUrlText);
    if (candSE.seasonNumber === undefined && webpageMetadata?.jsonLdSeasonNumber !== undefined) {
      candSE.seasonNumber = webpageMetadata.jsonLdSeasonNumber;
    }
    if (candSE.episodeNumber === undefined && webpageMetadata?.jsonLdEpisodeNumber !== undefined) {
      candSE.episodeNumber = webpageMetadata.jsonLdEpisodeNumber;
    }
    if (candSE.seasonNumber !== undefined && candSE.episodeNumber !== undefined && !candSE.episodeCode) {
      candSE.episodeCode = `S${String(candSE.seasonNumber).padStart(2, '0')}E${String(candSE.episodeNumber).padStart(2, '0')}`;
    }

    const candTeams = this.detectTeams(titleAndUrlText);
    const candFixture = this.detectSportsFixture(titleAndUrlText);
    const candCompetition = this.detectCompetition(titleAndUrlText);
    const candYear =
      webpageMetadata?.jsonLdReleaseYear ||
      this.extractReleaseYear(candTitleRaw) ||
      this.extractReleaseYear(candidate.discovered_title || '') ||
      this.extractReleaseYear(urlSignals);
    const isGenericClip = GENERIC_CLIP_OR_NOISE_PATTERNS.some(rx => rx.test(candTitleRaw));
    const isSportsTextArticleOrScorecard =
      /\b(live-score|live-cricket-score(?:s|card)?|scorecard|when-and-where-to-watch|when-where-how-to-watch|where-to-watch|live-streaming-info|check-easy-ways-to-watch)\b/i.test(
        titleAndUrlText
      ) ||
      /\b(sports\.ndtv\.com|cricbuzz\.com|espncricinfo\.com|outlookindia\.com|newsx\.com|india\.com\/sports|sportstar\.thehindu\.com)\b/i.test(
        urlSignals
      );
    const isArticleOrImage =
      candidate.candidate_classification === 'ARTICLE' ||
      candidate.candidate_classification === 'IMAGE' ||
      candidate.asset_kind === 'ARTICLE' ||
      candidate.asset_kind === 'IMAGE' ||
      isSportsTextArticleOrScorecard;

    const candSplitParts = candTitleRaw
      .split(/\s*(?:—|–|\||:)\s*|\s+-\s+/)
      .map(s => this.cleanWorkTitlePhrase(s))
      .filter(Boolean);

    const detectedWorkTitle =
      webpageMetadata?.jsonLdSeriesName ||
      this.cleanWorkTitlePhrase(candSplitParts[0] || candTitleRaw) ||
      undefined;
    const detectedSubTitle =
      candSplitParts.length > 1 ? candSplitParts.slice(1).join(' ') : undefined;

    let detectedContentType: CandidateDetectedIdentity['detected_content_type'] = 'GENERAL';
    if (isArticleOrImage) {
      detectedContentType = 'ARTICLE_OR_NEWS';
    } else if (candTeams.length >= 2 || candFixture || candCompetition) {
      detectedContentType = 'LIVE_SPORTS';
    } else if (candSE.seasonNumber !== undefined || candSE.episodeNumber !== undefined) {
      detectedContentType = 'EPISODIC';
    } else if (isGenericClip) {
      detectedContentType = 'CLIP_OR_COMPILATION';
    } else if (/official\s+music\s+video|official\s+audio|music\s+video|lyric/i.test(candTitleRaw)) {
      detectedContentType = 'MUSIC_VIDEO';
    } else if (candYear || /\b(full\s+movie|feature\s+film|web-dl|bluray)\b/i.test(titleAndUrlText)) {
      detectedContentType = 'MOVIE';
    }

    let detectedIdentitySummary = detectedWorkTitle || candTitleRaw || candidate.domain || 'Unknown Candidate';
    if (candSE.episodeCode) {
      detectedIdentitySummary = `${detectedWorkTitle || candTitleRaw} • ${candSE.episodeCode}${detectedSubTitle && detectedSubTitle.toLowerCase() !== (detectedWorkTitle || '').toLowerCase() ? ` ("${detectedSubTitle}")` : ''}`;
    } else if (candTeams.length >= 2) {
      detectedIdentitySummary = `${candTeams.join(' vs ')}${candFixture ? ` • ${candFixture}` : ''}${candCompetition ? ` (${candCompetition})` : ''}`;
    } else if (isGenericClip) {
      detectedIdentitySummary = `${candTitleRaw} (Clip / Compilation / Commentary)`;
    }

    const detectedIdentity: CandidateDetectedIdentity = {
      detected_content_type: detectedContentType,
      detected_work_title: detectedWorkTitle,
      detected_subtitle_or_episode_title: detectedSubTitle,
      detected_season: candSE.seasonNumber,
      detected_episode: candSE.episodeNumber,
      detected_episode_code: candSE.episodeCode,
      detected_artist: detectedContentType === 'MUSIC_VIDEO' ? candSplitParts[0] : undefined,
      detected_track: detectedContentType === 'MUSIC_VIDEO' ? candSplitParts[1] : undefined,
      detected_participants: candTeams.length > 0 ? candTeams : undefined,
      detected_fixture: candFixture,
      detected_competition: candCompetition,
      detected_year: candYear,
      is_generic_compilation_or_clip: isGenericClip,
      identity_summary: detectedIdentitySummary
    };

    const corroboratingSources = Array.from(
      new Set(
        [
          candidate.source_url,
          candidate.media_url,
          candidate.referring_page,
          ...(candidate.discovery_provenance?.source_urls || []),
          ...(candidate.discovery_provenance?.media_urls || [])
        ].filter((v): v is string => Boolean(v && v.trim() && v.startsWith('http')))
      )
    );

    const discoveredIdentifiers = Array.from(
      new Set([
        ...(candSE.episodeCode ? [candSE.episodeCode] : []),
        ...(webpageMetadata?.discoveredIdentifiers || [])
      ])
    );

    if (!target) {
      return {
        target_identity_summary: 'Unlinked Reference',
        detected_identity: detectedIdentity,
        identity_relationship: 'INSUFFICIENT_METADATA',
        research_relevance_score: 0.4,
        supporting_evidence: ['Candidate discovered via ad-hoc inspection without a linked target reference.'],
        contradictory_evidence: [],
        missing_metadata: ['No target reference linked for identity comparison.'],
        ranking_explanation: 'Candidate is unlinked to a specific reference work; ranked by discovery status.',
        corroborating_sources: corroboratingSources,
        discovered_identifiers: discoveredIdentifiers,
        research_status: 'INCOMPLETE_METADATA',
        researched_at: new Date().toISOString()
      };
    }

    const supportingEvidence: string[] = [];
    const contradictoryEvidence: string[] = [];
    const missingMetadata: string[] = [];

    // Check if candidate has virtually no title metadata (e.g., raw stream URL or generic manifest filename)
    const isOpaqueStream =
      !candTitleRaw ||
      /^https?:\/\//i.test(candTitleRaw) ||
      /^(index|master|playlist|stream|video|chunklist|manifest|live)\.(m3u8|mp4|mpd|ts|webm)$/i.test(candTitleRaw);

    // Check primary title phrase match & token match with word boundaries
    const hasWord = (haystack: string, word: string): boolean => {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(haystack);
    };

    const normalizedTargetPhrase = target.normalizedPrimaryTitle;
    const exactPrimaryPhraseInTitleOrUrl =
      normalizedTargetPhrase.length >= 3 &&
      (titleAndUrlLower.includes(normalizedTargetPhrase) ||
        titleAndUrlLower.replace(/[-_.]/g, ' ').includes(normalizedTargetPhrase) ||
        this.matchesNormalizedPhrase(titleAndUrlText, target.primaryTitle));

    const matchedCoreTokens = target.coreTitleTokens.filter(t => hasWord(titleAndUrlLower, t));
    const coreTokenRatio =
      target.coreTitleTokens.length > 0 ? matchedCoreTokens.length / target.coreTitleTokens.length : 0;

    // A primary work match requires either the normalized primary title phrase OR all core tokens (for multi-word titles)
    const matchesPrimaryWork =
      exactPrimaryPhraseInTitleOrUrl ||
      (target.coreTitleTokens.length >= 2 ? coreTokenRatio >= 0.99 : coreTokenRatio >= 0.75);

    const partialPrimaryOverlap = !matchesPrimaryWork && coreTokenRatio >= 0.5;

    const sharedSignals = this.extractSharedContentSignals({
      candTitleRaw,
      titleAndUrlText,
      urlSignals,
      targetRawTitle: target.rawTitle,
      candidate
    });

    const isReferenceTrailer = target.assetType === 'TRAILER' || /\btrailer\b/i.test(target.rawTitle);
    const isReferenceCommercial = target.assetType === 'COMMERCIAL';

    let identityRelationship: IdentityRelationship = 'UNRELATED_CONTENT';
    let score = 0.05;

    const genericTestCheck = this.isGenericPlatformTestVideo(
      titleAndUrlText,
      `${target.rawTitle} ${target.primaryTitle} ${params.fallbackQuery || ''}`
    );

    // ------------------------------------------------------------------
    // Content-Type-Specific Four-Tier Identity & Relevance Evaluation
    // TIER 1 (0.78–0.99): High-Priority Potential Reuploads
    // TIER 2 (0.52–0.77): Relevant / Uncertain (eligible for forensic verification)
    // TIER 3 (0.28–0.51): Related Content (demoted, not deleted)
    // TIER 4 (0.01–0.27): Irrelevant / Conflicting
    // ------------------------------------------------------------------
    if (genericTestCheck.isGenericTest) {
      identityRelationship = 'UNRELATED_CONTENT';
      score = 0.01;
      contradictoryEvidence.push(
        genericTestCheck.reason ||
          `Candidate is a generic platform test/sample video unrelated to "${target.identitySummary}".`
      );
    } else if (isOpaqueStream && !matchesPrimaryWork && candSE.episodeCode === undefined && candTeams.length === 0) {
      identityRelationship = 'INSUFFICIENT_METADATA';
      score = 0.34;
      missingMetadata.push('Candidate URL/stream does not expose a descriptive program title or episode identifier.');
    } else if (target.contentType === 'EPISODIC') {
      // 1. Evaluate Series Title (with punctuation/spacing normalization + supporting description fallback)
      const hasTargetSE = target.seasonNumber !== undefined && target.episodeNumber !== undefined;
      const hasCandSE = candSE.seasonNumber !== undefined || candSE.episodeNumber !== undefined;
      const seasonMatches = hasTargetSE && candSE.seasonNumber === target.seasonNumber;
      const episodeMatches = hasTargetSE && candSE.episodeNumber === target.episodeNumber;

      const matchesEpisodeSubtitle =
        Boolean(target.subTitleOrEpisodeTitle && target.subTitleOrEpisodeTitle.length >= 4) &&
        (hasWord(titleAndUrlLower, target.normalizedSubTitle!) ||
          this.matchesNormalizedPhrase(titleAndUrlText, target.subTitleOrEpisodeTitle!));

      const supportingConfirmsSeries =
        Boolean(supportingMetadataText) &&
        this.matchesNormalizedPhrase(supportingMetadataText, target.primaryTitle);
      const supportingSE = supportingMetadataText ? this.extractSeasonEpisode(supportingMetadataText) : {};
      const supportingConfirmsExactSE =
        hasTargetSE &&
        supportingSE.seasonNumber === target.seasonNumber &&
        supportingSE.episodeNumber === target.episodeNumber;

      const isEpisodicDerivativeOrPromo =
        (sharedSignals.hasPromoOrTrailerTag && !isReferenceTrailer) ||
        sharedSignals.hasReactionReviewBreakdownTag ||
        (sharedSignals.hasBehindTheScenesTag && !sharedSignals.hasBundledPrimaryVideoWithBonus);

      const isEpisodicAlteredOrPartial =
        sharedSignals.hasAlteredOrPartialCopyTag || sharedSignals.hasClipOrCompilationTag;

      if (matchesPrimaryWork) {
        supportingEvidence.push(`Matches target series title "${target.primaryTitle}".`);
      } else if (supportingConfirmsSeries && ((seasonMatches && episodeMatches) || matchesEpisodeSubtitle)) {
        supportingEvidence.push(
          `Candidate title abbreviates/omits series title, but episode identifier and supporting description/channel corroborate "${target.primaryTitle}".`
        );
      } else if (partialPrimaryOverlap) {
        contradictoryEvidence.push(
          `Partial keyword overlap (${matchedCoreTokens.join(', ')}) without matching the complete series title "${target.primaryTitle}".`
        );
      } else {
        contradictoryEvidence.push(
          `Candidate title "${detectedWorkTitle || candTitleRaw}" does not match target series "${target.primaryTitle}".`
        );
      }

      if (!matchesPrimaryWork) {
        if (supportingConfirmsSeries && ((seasonMatches && episodeMatches) || matchesEpisodeSubtitle) && !isEpisodicDerivativeOrPromo) {
          // Tier 2 false-negative protection: abbreviated/translated series title with exact episode cue + supporting metadata
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = seasonMatches && episodeMatches ? 0.66 : 0.58;
          missingMetadata.push(`Full series title "${target.primaryTitle}" not explicitly present in candidate title.`);
        } else {
          // Tier 4: Different show altogether (even if it shares S01E01!)
          identityRelationship = 'UNRELATED_CONTENT';
          score = partialPrimaryOverlap ? 0.12 : 0.04;
          if (candSE.episodeCode && candSE.episodeCode === target.episodeCode) {
            contradictoryEvidence.push(
              `Candidate shares episode code ${candSE.episodeCode} but belongs to a different series ("${detectedWorkTitle || candTitleRaw}").`
            );
          }
        }
      } else if (hasTargetSE) {
        if (seasonMatches && episodeMatches) {
          supportingEvidence.push(
            `Matches exact target season and episode: ${target.episodeCode} (Season ${target.seasonNumber}, Episode ${target.episodeNumber}).`
          );
          if (isEpisodicDerivativeOrPromo) {
            // Tier 3: Trailer, promo, recap, review, reaction, or episode discussion
            identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
            score = sharedSignals.hasPromoOrTrailerTag ? 0.44 : 0.40;
            contradictoryEvidence.push(
              'Candidate is a trailer, promo, recap, review, reaction, or discussion rather than the full episode.'
            );
          } else if (isEpisodicAlteredOrPartial) {
            // Tier 2: Partial, cut, mirrored, cropped, or edited episode copy (eligible for forensic verification)
            identityRelationship = 'EXACT_TARGET_MATCH';
            score = 0.70;
            if (matchesEpisodeSubtitle) {
              supportingEvidence.push(`Matches episode title "${target.subTitleOrEpisodeTitle}".`);
              score += 0.03;
            }
            if (sharedSignals.hasDirectVideoAsset) {
              score += 0.02;
            }
            missingMetadata.push('Candidate appears to be a partial, altered, mirrored, or edited episode copy; prioritized in Tier 2 for forensic verification.');
            score = Math.min(0.77, score);
          } else {
            // Tier 1: Exact full episode copy (including different resolutions, subtitled, dubbed, mirrors)
            identityRelationship = 'EXACT_TARGET_MATCH';
            score = 0.90;
            if (/\/season-0*\d+\/episode-0*\d+/i.test(urlSignals) || /s0*\d+e0*\d+/i.test(urlSignals)) {
              supportingEvidence.push('URL path / media filename independently corroborates the target season and episode.');
              score += 0.04;
            }
            if (matchesEpisodeSubtitle) {
              supportingEvidence.push(`Matches episode title "${target.subTitleOrEpisodeTitle}".`);
              score += 0.03;
            }
            if (sharedSignals.hasDirectVideoAsset) {
              supportingEvidence.push('Candidate exposes a direct or downloadable video asset reference.');
              score += 0.02;
            }
            if (sharedSignals.hasSubtitleOrTranslationTag) {
              supportingEvidence.push('Subtitled or localized episode reupload indicator detected.');
            }
            score = this.applySoftDurationSignal({
              score,
              candDurationSec: candidate.media_duration_sec,
              refDurationSec: reference?.duration_sec,
              supportingEvidence,
              missingMetadata,
              minFloor: 0.68
            });
          }
        } else if (hasCandSE && (!seasonMatches || !episodeMatches)) {
          // Tier 4: Contradictory Season or Episode of the same series
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.22;
          const observedCode =
            candSE.episodeCode ||
            `${candSE.seasonNumber !== undefined ? `Season ${candSE.seasonNumber} ` : ''}${candSE.episodeNumber !== undefined ? `Episode ${candSE.episodeNumber}` : ''}`.trim();
          contradictoryEvidence.push(
            `Candidate identifies ${observedCode}, which contradicts the registered target episode ${target.episodeCode} (Season ${target.seasonNumber}, Episode ${target.episodeNumber}).`
          );
        } else if (matchesEpisodeSubtitle && !isEpisodicDerivativeOrPromo) {
          supportingEvidence.push(
            `Matches series "${target.primaryTitle}" and episode title "${target.subTitleOrEpisodeTitle}".`
          );
          missingMetadata.push(`Numeric season/episode code (${target.episodeCode}) not explicitly stated in title.`);
          if (isEpisodicAlteredOrPartial) {
            // Tier 2: Altered/partial episode matched by series + episode title
            identityRelationship = 'EXACT_TARGET_MATCH';
            score = 0.68;
          } else {
            // Tier 1: Series + exact episode title without numeric S/E tag
            identityRelationship = 'EXACT_TARGET_MATCH';
            score = 0.84;
            if (sharedSignals.hasQualityOrReuploadTag || sharedSignals.hasDirectVideoAsset) {
              score += 0.03;
            }
          }
        } else if (supportingConfirmsExactSE && !isEpisodicDerivativeOrPromo) {
          // Tier 2: Series matched in title, exact S/E corroborated by supporting description/JSON-LD
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.64;
          supportingEvidence.push(
            `Supporting description/metadata corroborates target episode ${target.episodeCode}.`
          );
          missingMetadata.push(`Episode code (${target.episodeCode}) omitted from candidate title.`);
        } else {
          // Series match without episode specificity
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          missingMetadata.push(
            `Candidate mentions series "${target.primaryTitle}" generally but does not specify target episode ${target.episodeCode}.`
          );
          if (isEpisodicDerivativeOrPromo || sharedSignals.hasClipOrCompilationTag || isGenericClip) {
            // Tier 3: Generic series clips, funny moments, trailers, reviews, compilations
            score = 0.44;
            contradictoryEvidence.push(
              'Candidate appears to be a generic series clip, trailer, recap, or compilation rather than the target episode.'
            );
          } else if (sharedSignals.hasQualityOrReuploadTag || sharedSignals.hasSubtitleOrTranslationTag || sharedSignals.hasAlteredOrPartialCopyTag) {
            // Tier 2: Series reupload missing episode code (false-negative protection)
            score = 0.58;
            supportingEvidence.push('Candidate includes full-episode/reupload/subtitled indicators despite missing season/episode code.');
          } else {
            // Tier 2 low: Generic series index/video page retained for inspection
            score = 0.54;
          }
        }
      } else {
        // Target is episodic without a specific S/E number
        if (isEpisodicDerivativeOrPromo || sharedSignals.hasClipOrCompilationTag || isGenericClip) {
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.44;
          contradictoryEvidence.push('Candidate is a clip, trailer, recap, or compilation rather than a full episode.');
        } else if (isEpisodicAlteredOrPartial) {
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.68;
        } else {
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.82;
        }
      }
    } else if (target.contentType === 'MUSIC_VIDEO') {
      const artist = (target.artistOrCreator || target.primaryTitle).trim();
      const track = (target.trackTitle || target.subTitleOrEpisodeTitle || '').trim();
      const hasArtist = artist.length >= 2 && this.matchesNormalizedPhrase(titleAndUrlText, artist);
      const hasTrack = track.length >= 2 && this.matchesNormalizedPhrase(titleAndUrlText, track);

      const supportingHasArtist =
        artist.length >= 2 && Boolean(supportingMetadataText) && this.matchesNormalizedPhrase(supportingMetadataText, artist);
      const supportingHasTrack =
        track.length >= 2 && Boolean(supportingMetadataText) && this.matchesNormalizedPhrase(supportingMetadataText, track);

      const isMusicEditorialOrPromo =
        (sharedSignals.hasPromoOrTrailerTag && !isReferenceTrailer) ||
        sharedSignals.hasReactionReviewBreakdownTag ||
        sharedSignals.hasEditorialNewsHeadlineTag ||
        (sharedSignals.hasBehindTheScenesTag && !sharedSignals.hasBundledPrimaryVideoWithBonus);

      if (hasArtist && hasTrack) {
        supportingEvidence.push(
          `Matches artist "${target.artistOrCreator || target.primaryTitle}" and track "${target.trackTitle || target.subTitleOrEpisodeTitle}".`
        );

        if (sharedSignals.hasMusicDerivativePerformanceTag) {
          // Tier 3: Piano/guitar covers, tutorials, playthroughs, chords/tabs, parodies, instrumentals
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.40;
          contradictoryEvidence.push(
            'Candidate is a derivative performance, cover, instrumental, playthrough, or tutorial rather than the original music video.'
          );
        } else if (isMusicEditorialOrPromo && !sharedSignals.hasBundledPrimaryVideoWithBonus) {
          // Tier 3: Reactions, interviews, news, teasers, listicles, promotional commentary
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = sharedSignals.hasPromoOrTrailerTag ? 0.38 : sharedSignals.hasEditorialNewsHeadlineTag ? 0.36 : 0.42;
          contradictoryEvidence.push(
            'Candidate is editorial news, a teaser, reaction, interview, review, or listicle rather than a direct music video reupload.'
          );
        } else if (
          (sharedSignals.hasAlteredOrPartialCopyTag || sharedSignals.hasMusicLyricOrAudioVariantTag) &&
          !(sharedSignals.hasExplicitOfficialVideoCue && !sharedSignals.hasAlteredOrPartialCopyTag && !/\b(slowed|reverb|sped\s*up|nightcore|remix|karaoke|mashup|1\s*hour|one\s*hour|loop)\b/i.test(candTitleRaw))
        ) {
          // Tier 2: Altered, mirrored, cropped, cut/shortened, lyrics, slowed, reverb, sped-up, remix, karaoke, or looped copies
          // Remains EXACT_TARGET_MATCH in Tier 2 (0.58–0.76) so genuine piracy variants are NEVER rejected before forensic verification.
          identityRelationship = 'EXACT_TARGET_MATCH';
          const isHeavilyTransformedAudio = /\b(slowed|reverb|sped\s*up|speed\s*up|nightcore|8d\s+audio|remix|mashup|karaoke|1\s*hour|one\s*hour|loop)\b/i.test(
            candTitleRaw
          );
          score = isHeavilyTransformedAudio ? 0.62 : 0.72;
          if (sharedSignals.hasExplicitOfficialVideoCue) {
            supportingEvidence.push('Includes explicit music video / official video cue alongside variant/cut tag.');
            score += 0.04;
          }
          if (sharedSignals.hasSubtitleOrTranslationTag) {
            supportingEvidence.push('Includes translated/subtitled copy cue.');
            score += 0.02;
          }
          if (sharedSignals.hasDirectVideoAsset) {
            score += 0.01;
          }
          missingMetadata.push(
            'Candidate indicates an altered, partial, mirrored, lyric, or audio-modified variant; retained in Tier 2 for forensic verification.'
          );
          score = this.applySoftDurationSignal({
            score: Math.min(0.77, score),
            candDurationSec: candidate.media_duration_sec,
            refDurationSec: reference?.duration_sec,
            supportingEvidence,
            missingMetadata,
            minFloor: 0.54,
            maxCap: 0.77
          });
        } else {
          // Tier 1: Direct original/reupload, 4K/60FPS/Remaster, translated/subtitled official MV, broadcast mirror
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.89;
          if (sharedSignals.hasExplicitOfficialVideoCue) {
            supportingEvidence.push('Identified as Official Music Video / MV.');
            score += 0.05;
          }
          if (sharedSignals.hasQualityOrReuploadTag) {
            supportingEvidence.push('Contains high-definition, remaster, 60FPS, or reupload indicator.');
            score += 0.02;
          }
          if (sharedSignals.hasSubtitleOrTranslationTag) {
            supportingEvidence.push('Subtitled or translated music video copy detected.');
            score += 0.01;
          }
          if (sharedSignals.hasDirectVideoAsset) {
            score += 0.01;
          }
          if (sharedSignals.hasBundledPrimaryVideoWithBonus) {
            supportingEvidence.push('Bundled official video with bonus/expanded edition content.');
            score = Math.min(score, 0.88);
          }
          score = this.applySoftDurationSignal({
            score,
            candDurationSec: candidate.media_duration_sec,
            refDurationSec: reference?.duration_sec,
            supportingEvidence,
            missingMetadata,
            minFloor: 0.78
          });
        }
      } else if (hasArtist && !hasTrack) {
        if (
          supportingHasTrack &&
          !isMusicEditorialOrPromo &&
          !sharedSignals.hasMusicDerivativePerformanceTag &&
          !(candSplitParts.length >= 2 && candSplitParts[1].length >= 3 && !/\b(video|official|music|new|mv|hd|4k|sub|full|reupload|exclusive)\b/i.test(candSplitParts[1]))
        ) {
          // Tier 2: Artist in title + track corroborated by supporting description/channel (e.g. translated/obfuscated title)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.62;
          supportingEvidence.push(`Matches artist "${artist}" and supporting metadata references track "${track}".`);
          missingMetadata.push(`Track title "${track}" not explicitly stated in candidate title.`);
        } else if (candSplitParts.length >= 2 && !this.matchesNormalizedPhrase(candSplitParts[1], track)) {
          // Tier 4: Same artist, clearly a different song
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.24;
          contradictoryEvidence.push(
            `Matches artist "${target.artistOrCreator || target.primaryTitle}" but identifies a different track ("${candSplitParts.slice(1).join(' ')}" vs target "${target.trackTitle}").`
          );
        } else {
          // Tier 3: Generic artist mention without target track
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.44;
          missingMetadata.push(
            `Mentions artist "${target.artistOrCreator || target.primaryTitle}" without specifying target track "${target.trackTitle}".`
          );
        }
      } else if (!hasArtist && hasTrack && track.split(/\s+/).length >= 2) {
        supportingEvidence.push(`Matches track title "${target.trackTitle}".`);
        missingMetadata.push(`Artist "${target.artistOrCreator}" not confirmed in candidate title.`);
        if (sharedSignals.hasMusicDerivativePerformanceTag || isMusicEditorialOrPromo) {
          // Tier 3: Derivative/editorial mentioning track only
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.36;
          contradictoryEvidence.push('Candidate appears to be derivative or editorial content mentioning track without artist confirmation.');
        } else if (supportingHasArtist) {
          // Tier 2: Track in title + artist corroborated by description/channel
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.66;
          supportingEvidence.push(`Supporting description/channel corroborates artist "${artist}".`);
        } else if (sharedSignals.hasExplicitOfficialVideoCue || sharedSignals.hasQualityOrReuploadTag || sharedSignals.hasAlteredOrPartialCopyTag || sharedSignals.hasSubtitleOrTranslationTag) {
          // Tier 2: Missing artist in title (e.g. "Patient Zero (Official MV 4K)" or mirrored/subtitled copy)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.58;
        } else {
          // Tier 3: Track-only match without artist or video-copy context
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.42;
        }
      } else {
        // Tier 4: Unrelated content (descriptions alone can NEVER establish a music video match)
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.05;
        contradictoryEvidence.push(
          `Candidate does not match artist "${target.artistOrCreator || target.primaryTitle}" or track "${target.trackTitle || target.rawTitle}".`
        );
      }
    } else if (target.contentType === 'LIVE_SPORTS') {
      const matchedTeams = target.participants.filter(t => candTeams.includes(t));
      const hasExtraContradictoryTeam = candTeams.some(t => target.participants.length > 0 && !target.participants.includes(t));
      const supportingTeams = supportingMetadataText ? this.detectTeams(supportingMetadataText) : [];
      const supportingFixture = supportingMetadataText ? this.detectSportsFixture(supportingMetadataText) : undefined;
      const hasConflictingYear = Boolean(
        target.releaseYear &&
        candYear &&
        candYear !== target.releaseYear
      );
      const isGenericFixtureOnly =
        Boolean(target.fixtureOrFormat && /^\d+(?:ST|ND|RD|TH)\s+/i.test(target.fixtureOrFormat)) &&
        Boolean(!candFixture || !/^\d+(?:ST|ND|RD|TH)\s+/i.test(candFixture));
      const hasConflictingFixture = Boolean(
        target.fixtureOrFormat &&
        candFixture &&
        !isGenericFixtureOnly &&
        target.fixtureOrFormat !== candFixture
      );

      if (target.participants.length >= 2 && matchedTeams.length === target.participants.length && !hasExtraContradictoryTeam) {
        supportingEvidence.push(`Matches participating teams: ${target.participants.join(' vs ')}.`);

        if (hasConflictingYear) {
          // Tier 4: Different broadcast year
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.22;
          contradictoryEvidence.push(
            `Candidate event year (${candYear}) contradicts registered target broadcast year (${target.releaseYear}).`
          );
        } else if (hasConflictingFixture) {
          // Tier 4: Different fixture (e.g. 2nd ODI vs 1st T20I)
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.26;
          contradictoryEvidence.push(
            `Candidate fixture (${candFixture}) contradicts target fixture (${target.fixtureOrFormat}).`
          );
        } else if (isSportsTextArticleOrScorecard) {
          // Tier 3: Scorecards, news articles, "where to watch" guides
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.32;
          supportingEvidence.push(`References ${target.fixtureOrFormat || 'target fixture'} in editorial/scorecard context.`);
          contradictoryEvidence.push(
            'Candidate is a text news article, live-score page, or "when and where to watch" guide rather than an unauthorized video stream.'
          );
        } else if (sharedSignals.hasSportsPreviewOrAnalysisTag || (sharedSignals.hasPromoOrTrailerTag && !isReferenceTrailer) || sharedSignals.hasReactionReviewBreakdownTag) {
          // Tier 3: Match previews, post-match analysis, tactical breakdowns, predictions, reactions
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.38;
          contradictoryEvidence.push(
            'Candidate is a match preview, post-match analysis, prediction, or reaction rather than the match broadcast.'
          );
        } else if (sharedSignals.hasSportsCommentaryOrWatchAlongTag) {
          // Tier 3: Commentary-only / watch-along / fan-chat discussions (demoted, not deleted)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.46;
          supportingEvidence.push(`References ${candFixture || target.fixtureOrFormat || 'target matchup'} in commentary/watch-along context.`);
          contradictoryEvidence.push(
            'Candidate indicates commentary-only, watch-along, or fan-chat coverage rather than a direct broadcast stream.'
          );
        } else if (sharedSignals.hasSportsHighlightsOnlyTag) {
          // Tier 3 (high): Highlights / shortened highlights compilation (demoted below live streams, full replays, and partial recordings)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = isGenericFixtureOnly ? 0.42 : 0.49;
          supportingEvidence.push(`Matches participating teams${candFixture ? ` and ${candFixture}` : ''} highlights context.`);
          missingMetadata.push('Candidate is a highlights compilation rather than the full match broadcast; demoted to Tier 3.');
        } else if (isGenericFixtureOnly) {
          // Missing specific fixture number (e.g. "India vs New Zealand Live Stream HD")
          missingMetadata.push(
            `Specific fixture (${target.fixtureOrFormat}) not specified in candidate title/URL.`
          );
          if (supportingFixture && supportingFixture === target.fixtureOrFormat) {
            // Tier 2: Supporting description confirms the exact fixture!
            identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
            score = 0.66;
            supportingEvidence.push(`Supporting metadata corroborates exact fixture (${target.fixtureOrFormat}).`);
          } else if (sharedSignals.hasSportsLiveOrFullBroadcastTag || sharedSignals.hasSportsAltFeedOrPartialTag) {
            // Tier 2: Active live stream / full-match replay missing fixture number (false-negative protection)
            identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
            score = 0.60;
            supportingEvidence.push('Candidate exhibits live broadcast or full-match replay cues despite missing fixture number.');
          } else {
            // Tier 3: Generic series mention without fixture or broadcast cues
            identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
            score = 0.46;
          }
        } else if (sharedSignals.hasSportsAltFeedOrPartialTag || sharedSignals.hasAlteredOrPartialCopyTag) {
          // Tier 2: Delayed broadcast, different commentary/language feed, partial recording (1st half/innings), or mirrored/cropped stream
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.72;
          if (target.fixtureOrFormat && candFixture === target.fixtureOrFormat) {
            supportingEvidence.push(`Matches exact fixture format: ${candFixture}.`);
            score += 0.03;
          }
          missingMetadata.push('Candidate indicates an alternate-language feed, delayed broadcast, or partial/altered recording; prioritized in Tier 2 for forensic verification.');
          score = Math.min(0.77, score);
        } else {
          // Tier 1: Exact match live stream, full-match replay, or broadcast mirror
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.90;
          if (target.fixtureOrFormat && candFixture === target.fixtureOrFormat) {
            supportingEvidence.push(`Matches exact fixture format: ${candFixture}.`);
            score += 0.05;
          }
          if (target.releaseYear && candYear === target.releaseYear) {
            supportingEvidence.push(`Matches broadcast year: ${candYear}.`);
            score += 0.02;
          }
          if (target.competition && candCompetition === target.competition) {
            supportingEvidence.push(`Matches competition: ${candCompetition}.`);
            score += 0.02;
          }
          if (sharedSignals.hasSportsLiveOrFullBroadcastTag) {
            supportingEvidence.push('Identified as live broadcast, full-match replay, or direct stream.');
            score = Math.min(0.99, score + 0.02);
          }
        }
      } else if (matchedTeams.length === 1 && hasExtraContradictoryTeam) {
        // Tier 4: Different matchup involving one of the teams (e.g. IND vs AUS)
        identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
        score = 0.18;
        contradictoryEvidence.push(
          `Candidate matchup (${candTeams.join(' vs ')}) contradicts target matchup (${target.participants.join(' vs ')}).`
        );
      } else if (matchedTeams.length === 1) {
        const supportingCompletesMatchup =
          target.participants.length >= 2 &&
          target.participants.every(t => candTeams.includes(t) || supportingTeams.includes(t)) &&
          !hasConflictingFixture &&
          !hasConflictingYear;
        if (supportingCompletesMatchup && sharedSignals.hasSportsLiveOrFullBroadcastTag && !sharedSignals.hasSportsPreviewOrAnalysisTag) {
          // Tier 2: Abbreviated title with one team + live stream cue + supporting description confirming full matchup
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.58;
          supportingEvidence.push(`Supporting metadata corroborates second participating team for ${target.participants.join(' vs ')}.`);
          missingMetadata.push('Second participating team omitted from candidate title.');
        } else {
          // Tier 4: Mentions only one team without target matchup
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.20;
          contradictoryEvidence.push(
            `Candidate mentions only ${matchedTeams[0]} and does not match the required ${target.participants.join(' vs ')} fixture.`
          );
        }
      } else if (
        target.participants.length >= 2 &&
        candTeams.length === 0 &&
        target.participants.every(t => supportingTeams.includes(t)) &&
        ((target.fixtureOrFormat && candFixture === target.fixtureOrFormat) || (target.competition && candCompetition === target.competition)) &&
        sharedSignals.hasSportsLiveOrFullBroadcastTag &&
        !hasConflictingFixture &&
        !hasConflictingYear
      ) {
        // Tier 2: Obfuscated/abbreviated stream title (e.g. "5th T20I Live HD Stream") with teams corroborated in description
        identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
        score = 0.58;
        supportingEvidence.push(`Fixture/competition matched in title and teams (${target.participants.join(' vs ')}) corroborated by supporting metadata.`);
        missingMetadata.push('Team names omitted or abbreviated in candidate title.');
      } else if (target.participants.length === 0 && matchesPrimaryWork) {
        if (sharedSignals.hasSportsPreviewOrAnalysisTag || sharedSignals.hasSportsCommentaryOrWatchAlongTag || sharedSignals.hasSportsHighlightsOnlyTag) {
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.44;
        } else {
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.85;
          supportingEvidence.push(`Matches event title "${target.primaryTitle}".`);
        }
      } else {
        // Tier 4: Unrelated content
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.04;
        contradictoryEvidence.push(
          `Candidate content ("${detectedWorkTitle || candTitleRaw}") does not match participating teams (${target.participants.join(' vs ')}) or fixture (${target.fixtureOrFormat || target.identitySummary}).`
        );
      }
    } else if (target.contentType === 'MOVIE') {
      const targetPartNum = this.extractSequelPartNumber(target.primaryTitle);
      const candPartNum = this.extractSequelPartNumber(titleAndUrlText);
      const hasConflictingSequelPart = Boolean(targetPartNum && candPartNum && targetPartNum !== candPartNum);
      const supportingConfirmsTitle =
        Boolean(supportingMetadataText) && this.matchesNormalizedPhrase(supportingMetadataText, target.primaryTitle);

      const isMoviePromoOrDerivative =
        (sharedSignals.hasPromoOrTrailerTag && !isReferenceTrailer) ||
        sharedSignals.hasReactionReviewBreakdownTag ||
        sharedSignals.hasClipOrCompilationTag ||
        (sharedSignals.hasBehindTheScenesTag && !sharedSignals.hasBundledPrimaryVideoWithBonus);

      if (matchesPrimaryWork) {
        supportingEvidence.push(`Matches target movie title "${target.primaryTitle}".`);
        if (target.releaseYear && candYear && Math.abs(target.releaseYear - candYear) > 1) {
          // Tier 4: Conflicting release year (different movie/remake)
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.26;
          contradictoryEvidence.push(
            `Candidate release year (${candYear}) contradicts target release year (${target.releaseYear}).`
          );
        } else if (hasConflictingSequelPart) {
          // Tier 4: Different installment/part of the same franchise
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.24;
          contradictoryEvidence.push(
            `Candidate identifies Part ${candPartNum}, which contradicts target installment Part ${targetPartNum}.`
          );
        } else if (isMoviePromoOrDerivative) {
          // Tier 3: Trailers, teasers, reviews, reactions, clips, breakdowns (demoted, not deleted)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = sharedSignals.hasPromoOrTrailerTag ? 0.44 : 0.40;
          contradictoryEvidence.push(
            'Candidate is a trailer, teaser, review, reaction, or promotional clip rather than the full feature film.'
          );
        } else if (sharedSignals.hasAlteredOrPartialCopyTag) {
          // Tier 2: Partial, cut, mirrored, cropped, resized, or multi-part movie reupload
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.70;
          if (target.releaseYear && candYear === target.releaseYear) {
            supportingEvidence.push(`Matches release year (${target.releaseYear}).`);
            score += 0.04;
          }
          missingMetadata.push('Candidate appears to be a partial, mirrored, cropped, or edited movie copy; retained in Tier 2 for forensic verification.');
          score = Math.min(0.77, score);
        } else if (
          target.releaseYear &&
          !candYear &&
          !sharedSignals.hasQualityOrReuploadTag &&
          !sharedSignals.hasSubtitleOrTranslationTag &&
          !sharedSignals.hasDirectVideoAsset
        ) {
          // Tier 2: Movie title match with missing release year and no full-movie/encoding cues
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.74;
          missingMetadata.push(`Release year (${target.releaseYear}) and full-feature encoding cues not specified in candidate metadata.`);
        } else {
          // Tier 1: Full-movie copy (including different resolutions, remastered, dubbed, subtitled, WEB-DL/BluRay)
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.90;
          if (target.releaseYear && candYear === target.releaseYear) {
            supportingEvidence.push(`Matches release year (${target.releaseYear}).`);
            score += 0.05;
          } else if (target.releaseYear && !candYear) {
            missingMetadata.push(`Release year (${target.releaseYear}) not specified in candidate metadata.`);
            score = 0.84;
          }
          if (sharedSignals.hasQualityOrReuploadTag) {
            supportingEvidence.push('Contains full-movie, resolution, encoding, or edition indicator.');
            score = Math.min(0.99, score + 0.02);
          }
          if (sharedSignals.hasSubtitleOrTranslationTag) {
            supportingEvidence.push('Dubbed or subtitled movie copy detected.');
          }
          if (sharedSignals.hasDirectVideoAsset) {
            score = Math.min(0.99, score + 0.02);
          }
          score = this.applySoftDurationSignal({
            score,
            candDurationSec: candidate.media_duration_sec,
            refDurationSec: reference?.duration_sec,
            supportingEvidence,
            missingMetadata,
            minFloor: 0.68
          });
        }
      } else if (
        supportingConfirmsTitle &&
        !isMoviePromoOrDerivative &&
        !hasConflictingSequelPart &&
        (!target.releaseYear || !candYear || Math.abs(target.releaseYear - candYear) <= 1) &&
        ((target.releaseYear && candYear === target.releaseYear) || sharedSignals.hasQualityOrReuploadTag || sharedSignals.hasSubtitleOrTranslationTag)
      ) {
        // Tier 2: Translated/modified movie title corroborated by supporting description + year/copy cues (never Tier 1!)
        identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
        score = 0.60;
        supportingEvidence.push(`Supporting description/metadata corroborates target movie "${target.primaryTitle}".`);
        missingMetadata.push('Original movie title modified or translated in candidate title.');
      } else if (partialPrimaryOverlap && hasConflictingSequelPart) {
        // Tier 4: Different installment/part of the same franchise (e.g. Part One vs Part Two)
        identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
        score = 0.24;
        contradictoryEvidence.push(
          `Candidate identifies Part ${candPartNum}, which contradicts target installment Part ${targetPartNum} of "${target.primaryTitle}".`
        );
      } else if (partialPrimaryOverlap) {
        // Tier 4: Different film with partial word overlap
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.12;
        contradictoryEvidence.push(
          `Candidate only shares partial word overlap (${matchedCoreTokens.join(', ')}) with "${target.primaryTitle}".`
        );
      } else {
        // Tier 4: Unrelated film
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.04;
        contradictoryEvidence.push(
          `Candidate title "${detectedWorkTitle || candTitleRaw}" is unrelated to target "${target.primaryTitle}".`
        );
      }
    } else {
      // GENERAL / COMMERCIAL / TRAILER and other supported audiovisual references
      const isGeneralDerivative =
        sharedSignals.hasReactionReviewBreakdownTag ||
        (sharedSignals.hasPromoOrTrailerTag && !isReferenceTrailer && !isReferenceCommercial) ||
        (sharedSignals.hasBehindTheScenesTag && !sharedSignals.hasBundledPrimaryVideoWithBonus);

      if (matchesPrimaryWork) {
        supportingEvidence.push(`Matches target work title "${target.primaryTitle}".`);
        if (target.releaseYear && candYear && Math.abs(target.releaseYear - candYear) > 1) {
          identityRelationship = 'DIFFERENT_EPISODE_OR_ITEM';
          score = 0.26;
          contradictoryEvidence.push(
            `Candidate release year (${candYear}) contradicts target release year (${target.releaseYear}).`
          );
        } else if (isGeneralDerivative) {
          // Tier 3: Commentary, review, reaction, behind-the-scenes (preserves trailer/commercial references!)
          identityRelationship = 'TARGET_SERIES_OR_ARTIST_GENERIC';
          score = 0.44;
          contradictoryEvidence.push('Candidate is a reaction, review, commentary, or derivative clip rather than the target video.');
        } else if (sharedSignals.hasAlteredOrPartialCopyTag) {
          // Tier 2: Partial, mirrored, cropped, or edited copy
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.70;
          missingMetadata.push('Candidate indicates an altered or partial copy; retained in Tier 2 for forensic verification.');
        } else {
          // Tier 1: Direct match for GENERAL / COMMERCIAL / TRAILER
          identityRelationship = 'EXACT_TARGET_MATCH';
          score = 0.88;
          if (target.releaseYear && candYear === target.releaseYear) {
            supportingEvidence.push(`Matches year (${target.releaseYear}).`);
            score += 0.05;
          }
          if (sharedSignals.hasQualityOrReuploadTag || sharedSignals.hasDirectVideoAsset) {
            score = Math.min(0.97, score + 0.03);
          }
          score = this.applySoftDurationSignal({
            score,
            candDurationSec: candidate.media_duration_sec,
            refDurationSec: reference?.duration_sec,
            supportingEvidence,
            missingMetadata,
            minFloor: 0.68
          });
        }
      } else if (partialPrimaryOverlap) {
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.12;
        contradictoryEvidence.push(
          `Candidate only shares partial word overlap (${matchedCoreTokens.join(', ')}) with "${target.primaryTitle}".`
        );
      } else {
        identityRelationship = 'UNRELATED_CONTENT';
        score = 0.04;
        contradictoryEvidence.push(
          `Candidate title "${detectedWorkTitle || candTitleRaw}" is unrelated to target "${target.primaryTitle}".`
        );
      }
    }

    // Penalize non-video articles or static images so they rank below actual video candidates
    if (isArticleOrImage) {
      contradictoryEvidence.push(`Candidate is classified as ${candidate.candidate_classification || candidate.asset_kind} (no video stream).`);
      score = Math.min(score, 0.35);
    }

    const clampedScore = Number(Math.max(0.01, Math.min(0.99, score)).toFixed(2));
    const priorityTier = this.classifyPriorityTier(clampedScore, identityRelationship);

    let researchStatus: CandidateResearchEvaluation['research_status'] = 'COMPLETE';
    if (identityRelationship === 'UNRELATED_CONTENT') {
      researchStatus = 'REJECTED_UNRELATED';
    } else if (identityRelationship === 'DIFFERENT_EPISODE_OR_ITEM') {
      researchStatus = 'CONFLICTING_IDENTITY';
    } else if (identityRelationship === 'INSUFFICIENT_METADATA' || missingMetadata.length > 0) {
      researchStatus = 'INCOMPLETE_METADATA';
    }

    const pct = Math.round(clampedScore * 100);
    const tierLabelMap: Record<RelevancePriorityTier, string> = {
      TIER_1_HIGH_PRIORITY_REUPLOAD: 'Tier 1 — High-Priority Reupload',
      TIER_2_RELEVANT_UNCERTAIN: 'Tier 2 — Relevant / Uncertain',
      TIER_3_RELATED_CONTENT: 'Tier 3 — Related Content',
      TIER_4_IRRELEVANT_CONFLICTING: 'Tier 4 — Irrelevant / Conflicting'
    };
    const tierLabel = tierLabelMap[priorityTier];

    let rankingExplanation = '';
    if (priorityTier === 'TIER_1_HIGH_PRIORITY_REUPLOAD') {
      rankingExplanation = `${tierLabel} (${pct}% research relevance): Credibly identifies exact target "${target.identitySummary}" (${supportingEvidence.slice(0, 2).join(' ')})`;
    } else if (priorityTier === 'TIER_2_RELEVANT_UNCERTAIN') {
      rankingExplanation = `${tierLabel} (${pct}% research relevance): Potentially relevant or modified copy of "${target.identitySummary}" — retained for forensic verification (${missingMetadata[0] || supportingEvidence[0] || 'requires perceptual confirmation'}).`;
    } else if (priorityTier === 'TIER_3_RELATED_CONTENT') {
      rankingExplanation = `${tierLabel} (${pct}% research relevance): Related to "${target.primaryTitle}" but lower reupload likelihood (${contradictoryEvidence[0] || missingMetadata[0] || 'derivative or generic mention'}).`;
    } else if (identityRelationship === 'DIFFERENT_EPISODE_OR_ITEM') {
      rankingExplanation = `${tierLabel} (${pct}% research relevance): ${contradictoryEvidence[0] || 'Identifies a different episode, track, movie, or fixture than the registered target.'}`;
    } else {
      rankingExplanation = `${tierLabel} (${pct}% research relevance): ${contradictoryEvidence[0] || 'Candidate content appears unrelated to the registered target.'}`;
    }

    return {
      target_reference_id: target.referenceId,
      target_identity_summary: target.identitySummary,
      detected_identity: detectedIdentity,
      identity_relationship: identityRelationship,
      research_relevance_score: clampedScore,
      supporting_evidence: supportingEvidence,
      contradictory_evidence: contradictoryEvidence,
      missing_metadata: missingMetadata,
      ranking_explanation: rankingExplanation,
      corroborating_sources: corroboratingSources,
      discovered_identifiers: discoveredIdentifiers,
      research_status: researchStatus,
      researched_at: new Date().toISOString()
    };
  }

  /**
   * Computes a multi-factor relevance score (0.00 - 0.99) for adapter discovery filtering & ranking.
   * Replaces naive bag-of-words token overlap so exact target matches rank highest and contradictory
   * episodes or unrelated works are penalized.
   */
  public static computeTargetRelevanceScore(
    candidateTitleAndUrl: string,
    query: string,
    reference?: ReferenceItem | { title: string; season_episode_info?: string; asset_type?: string } | string
  ): number {
    const refObj =
      typeof reference === 'string'
        ? { title: reference || query }
        : reference || { title: query };
    const target = this.parseReferenceTargetIdentity({
      title: refObj.title || query,
      season_episode_info: (refObj as any).season_episode_info || query
    });
    const isUrlInput = /^https?:\/\//i.test((candidateTitleAndUrl || '').trim());
    const evalResult = this.evaluateCandidateAgainstTarget({
      candidate: {
        source_url: isUrlInput ? candidateTitleAndUrl : '',
        discovered_title: candidateTitleAndUrl
      },
      targetIdentity: target
    });
    return evalResult.research_relevance_score;
  }

  /**
   * Ranks a list of CandidateItems by justified relevance to the complete registered target,
   * keeping research relevance separate from forensic match confidence.
   */
  public static rankCandidates(
    candidates: CandidateItem[],
    referencesById?: Map<string, ReferenceItem>
  ): CandidateItem[] {
    const relationshipPriority: Record<IdentityRelationship, number> = {
      EXACT_TARGET_MATCH: 5,
      TARGET_SERIES_OR_ARTIST_GENERIC: 4,
      INSUFFICIENT_METADATA: 3,
      DIFFERENT_EPISODE_OR_ITEM: 2,
      UNRELATED_CONTENT: 1
    };

    const tierPriority: Record<RelevancePriorityTier, number> = {
      TIER_1_HIGH_PRIORITY_REUPLOAD: 4,
      TIER_2_RELEVANT_UNCERTAIN: 3,
      TIER_3_RELATED_CONTENT: 2,
      TIER_4_IRRELEVANT_CONFLICTING: 1
    };

    return [...candidates].sort((a, b) => {
      // 1. Confirmed forensic + non-contradictory identity match first
      const aConfirmed =
        a.overall_assessment === 'MATCH_FOUND' &&
        a.acquisition_status === 'VERIFIED_PERCEPTUAL_MATCH' &&
        a.identity_relationship !== 'UNRELATED_CONTENT' &&
        a.identity_relationship !== 'DIFFERENT_EPISODE_OR_ITEM'
          ? 1
          : 0;
      const bConfirmed =
        b.overall_assessment === 'MATCH_FOUND' &&
        b.acquisition_status === 'VERIFIED_PERCEPTUAL_MATCH' &&
        b.identity_relationship !== 'UNRELATED_CONTENT' &&
        b.identity_relationship !== 'DIFFERENT_EPISODE_OR_ITEM'
          ? 1
          : 0;
      if (aConfirmed !== bConfirmed) return bConfirmed - aConfirmed;

      // 2. Shared Four-Tier Priority Band (Tier 1 > Tier 2 > Tier 3 > Tier 4)
      const aScore = a.research_relevance_score ?? a.metadata_relevance_score ?? 0;
      const bScore = b.research_relevance_score ?? b.metadata_relevance_score ?? 0;
      const aTier = tierPriority[this.classifyPriorityTier(aScore, a.identity_relationship)];
      const bTier = tierPriority[this.classifyPriorityTier(bScore, b.identity_relationship)];
      if (aTier !== bTier) return bTier - aTier;

      // 3. Identity relationship priority within the same tier
      const aRelTier = relationshipPriority[a.identity_relationship || 'INSUFFICIENT_METADATA'] || 3;
      const bRelTier = relationshipPriority[b.identity_relationship || 'INSUFFICIENT_METADATA'] || 3;
      if (aRelTier !== bRelTier) return bRelTier - aRelTier;

      // 4. Research relevance score descending
      if (Math.abs(bScore - aScore) >= 0.02) return bScore - aScore;

      // 5. Prefer verified/direct video assets over general webpages
      const aVideo = a.media_url || a.candidate_classification === 'VERIFIED_VIDEO_ASSET' || a.candidate_classification === 'VIDEO_ASSET' ? 1 : 0;
      const bVideo = b.media_url || b.candidate_classification === 'VERIFIED_VIDEO_ASSET' || b.candidate_classification === 'VIDEO_ASSET' ? 1 : 0;
      if (aVideo !== bVideo) return bVideo - aVideo;

      // 6. Fallback to visual similarity score if analyzed
      const aVis = a.visual_similarity_score ?? 0;
      const bVis = b.visual_similarity_score ?? 0;
      if (Math.abs(bVis - aVis) >= 0.02) return bVis - aVis;

      return (b.discovered_at || '').localeCompare(a.discovered_at || '');
    });
  }
}
