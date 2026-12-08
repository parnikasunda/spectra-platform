/**
 * SPECTRA Phase A1, Priority 1 — Domain Classification Safeguards Regression Tests
 *
 * Runs strictly against an isolated temporary SQLite database in os.tmpdir().
 * Never reads from or writes to data/argus.db.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { CandidateItem, EvidenceRecord, ReferenceItem, DomainIntelligenceRecord } from '../types.js';

const LIVE_DB_PATH = path.resolve(process.cwd(), 'data', 'argus.db');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `spectra_p1_safeguards_${process.pid}_`));
const TEMP_DB_PATH = path.join(TEMP_DIR, 'safeguards_test.db');
const TEMP_THUMBS_DIR = path.join(TEMP_DIR, 'thumbnails');

process.env.SPECTRA_DB_PATH = TEMP_DB_PATH;
process.env.SPECTRA_THUMBNAILS_DIR = TEMP_THUMBS_DIR;

const liveShaBefore = fs.existsSync(LIVE_DB_PATH)
  ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
  : null;

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    console.log(`  ✓ PASS: ${label}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

function makeReference(id: string, title: string): ReferenceItem {
  const now = new Date().toISOString();
  return {
    id,
    title,
    asset_type: 'VOD_FEATURE',
    rights_holder: 'Universal Rights Test Label',
    source_type: 'UPLOAD',
    duration_sec: 210,
    resolution: '1920x1080',
    fps: 24,
    codec: 'h264',
    provenance_sha256: '0'.repeat(64),
    fingerprint_count: 100,
    status: 'FINGERPRINTED',
    created_at: now
  };
}

function makeCandidate(overrides: Partial<CandidateItem> & { id: string; domain: string; source_url: string }): CandidateItem {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    reference_id: overrides.reference_id || 'ref_test_1',
    matched_content_id: overrides.matched_content_id || 'ref_test_1',
    source_type: overrides.source_type || 'web_search',
    match_method: overrides.match_method || 'search_result',
    source_url: overrides.source_url,
    original_url: overrides.original_url || overrides.source_url,
    final_url: overrides.final_url || overrides.source_url,
    final_domain: overrides.final_domain || overrides.domain,
    canonical_url: overrides.canonical_url || overrides.source_url,
    domain: overrides.domain,
    discovered_title: overrides.discovered_title || 'Sample Candidate Title',
    discovery_provider: overrides.discovery_provider || 'SEARCH_CRAWLER',
    discovered_at: overrides.discovered_at || now,
    pipeline_status: overrides.pipeline_status || 'ANALYZED',
    reachability_code: overrides.reachability_code ?? 200,
    reachability_latency_ms: overrides.reachability_latency_ms ?? 120,
    media_type: overrides.media_type || 'HTML_PLAYER',
    media_url: overrides.media_url,
    is_live_stream: overrides.is_live_stream ?? false,
    last_inspected_at: overrides.last_inspected_at || now
  };
}

function makeEvidence(
  overrides: Partial<EvidenceRecord> & {
    id: string;
    candidate_id: string;
    candidate_domain: string;
    candidate_url: string;
  }
): EvidenceRecord {
  const now = new Date().toISOString();
  return {
    id: overrides.id,
    candidate_id: overrides.candidate_id,
    reference_id: overrides.reference_id || 'ref_test_1',
    candidate_url: overrides.candidate_url,
    candidate_domain: overrides.candidate_domain,
    candidate_title: overrides.candidate_title || 'Sample Evidence',
    reference_title: overrides.reference_title || 'Reference Music Video',
    rights_holder: overrides.rights_holder || 'Universal Rights Test Label',
    match_status: overrides.match_status || 'POTENTIAL_MATCH',
    match_classification: overrides.match_classification,
    confidence_score: overrides.confidence_score ?? 0.91,
    min_hamming_dist: overrides.min_hamming_dist ?? 2,
    avg_hamming_dist: overrides.avg_hamming_dist ?? 3.5,
    matched_frames_count: overrides.matched_frames_count ?? 18,
    total_compared_frames: overrides.total_compared_frames ?? 25,
    temporal_offset_sec: overrides.temporal_offset_sec ?? 0,
    sample_pairs: overrides.sample_pairs || [],
    chain_of_custody_sha256: overrides.chain_of_custody_sha256 || '0'.repeat(64),
    review_decision: overrides.review_decision || 'PENDING',
    reviewed_by: overrides.reviewed_by,
    reviewed_at: overrides.reviewed_at,
    review_notes: overrides.review_notes,
    created_at: overrides.created_at || now
  };
}

async function runTests() {
  const { ArgusDatabase } = await import('../db/database.js');
  const { DomainIntelligenceEngine } = await import('../engine/domainIntelligence.js');

  const db = new ArgusDatabase(TEMP_DB_PATH);

  try {
    console.log('\n====================================================================');
    console.log('  PHASE A1 PRIORITY 1 — DOMAIN CLASSIFICATION SAFEGUARDS TEST SUITE');
    console.log(`  Isolated Temp DB: ${db.getDbFilePath()}`);
    console.log('====================================================================\n');

    // ------------------------------------------------------------------
    // 1. Direct classifyDomainWithEvidence() unit checks
    // ------------------------------------------------------------------
    console.log('[Group 1] Classification Precedence & Human-Confirmation Rules');

    const emptySeeds = new Set<string>();

    // 1.1 Editorial publishers stay GENERAL_WEB_DOMAIN even with high-confidence or confirmed records
    for (const editorialDomain of ['elle.com', 'cosmopolitan.com', 'deadline.com', 'nme.com', 'www.elle.com']) {
      const normalized = DomainIntelligenceEngine.normalizeDomain(editorialDomain);
      const res = DomainIntelligenceEngine.classifyDomainWithEvidence({
        domain: normalized,
        canonicalDomain: normalized,
        rootBrandToken: DomainIntelligenceEngine.extractRootBrandToken(normalized),
        discoveryOrigin: 'WEB_SEARCH_EXPANSION',
        configuredSeedDomains: emptySeeds,
        configuredSeedBrands: emptySeeds,
        embeddedHostsCount: 1,
        directMediaCount: 0,
        candidateCount: 3,
        potentialMatchCount: 3,
        confirmedInfringementCount: 1,
        directlyHostedConfirmedInfringementCount: 0,
        maxForensicConfidence: 0.96,
        maxMatchedFrames: 40
      });
      assert(
        res.classification === 'GENERAL_WEB_DOMAIN',
        `${normalized} remains GENERAL_WEB_DOMAIN regardless of candidate/match counts`,
        `Got ${res.classification}`
      );
    }

    // 1.2 Public video platforms stay PUBLIC_VIDEO_PLATFORM even with high-confidence or confirmed individual uploads
    for (const pubDomain of ['youtube.com', 'archive.org', 'dailymotion.com', 'vimeo.com']) {
      const res = DomainIntelligenceEngine.classifyDomainWithEvidence({
        domain: pubDomain,
        canonicalDomain: pubDomain,
        rootBrandToken: DomainIntelligenceEngine.extractRootBrandToken(pubDomain),
        discoveryOrigin: 'CANDIDATE_INGEST',
        configuredSeedDomains: emptySeeds,
        configuredSeedBrands: emptySeeds,
        embeddedHostsCount: 0,
        directMediaCount: 2,
        candidateCount: 10,
        potentialMatchCount: 5,
        confirmedInfringementCount: 2,
        directlyHostedConfirmedInfringementCount: 2,
        maxForensicConfidence: 0.98,
        maxMatchedFrames: 60
      });
      assert(
        res.classification === 'PUBLIC_VIDEO_PLATFORM',
        `${pubDomain} remains PUBLIC_VIDEO_PLATFORM even with confirmed individual uploads`,
        `Got ${res.classification}`
      );
    }

    // 1.3 Authorized OTT stays AUTHORIZED_OTT_PLATFORM
    const ottRes = DomainIntelligenceEngine.classifyDomainWithEvidence({
      domain: 'netflix.com',
      canonicalDomain: 'netflix.com',
      rootBrandToken: 'netflix',
      discoveryOrigin: 'CANDIDATE_INGEST',
      configuredSeedDomains: emptySeeds,
      configuredSeedBrands: emptySeeds,
      embeddedHostsCount: 0,
      directMediaCount: 1,
      candidateCount: 1,
      potentialMatchCount: 1,
      confirmedInfringementCount: 1,
      directlyHostedConfirmedInfringementCount: 1,
      maxForensicConfidence: 0.99,
      maxMatchedFrames: 50
    });
    assert(
      ottRes.classification === 'AUTHORIZED_OTT_PLATFORM',
      'netflix.com remains AUTHORIZED_OTT_PLATFORM',
      `Got ${ottRes.classification}`
    );

    // 1.4 Unreviewed high-confidence POTENTIAL_MATCH does NOT promote unknown domain to VERIFIED_UNAUTHORIZED_CONTENT
    const unreviewedPotRes = DomainIntelligenceEngine.classifyDomainWithEvidence({
      domain: 'random-blog.example',
      canonicalDomain: 'random-blog.example',
      rootBrandToken: 'randomblog',
      discoveryOrigin: 'WEB_SEARCH_EXPANSION',
      configuredSeedDomains: emptySeeds,
      configuredSeedBrands: emptySeeds,
      embeddedHostsCount: 0,
      directMediaCount: 0,
      candidateCount: 2,
      potentialMatchCount: 2,
      confirmedInfringementCount: 0,
      directlyHostedConfirmedInfringementCount: 0,
      maxForensicConfidence: 0.97,
      maxMatchedFrames: 45
    });
    assert(
      unreviewedPotRes.classification === 'UNVERIFIED_CANDIDATE_DOMAIN',
      'High-confidence unreviewed POTENTIAL_MATCH does NOT promote unknown domain to VERIFIED_UNAUTHORIZED_CONTENT',
      `Got ${unreviewedPotRes.classification}`
    );

    // 1.5 Helper checks for isHumanConfirmedInfringement
    assert(
      DomainIntelligenceEngine.isHumanConfirmedInfringement({
        review_decision: 'PENDING',
        match_status: 'POTENTIAL_MATCH'
      }) === false,
      'PENDING + POTENTIAL_MATCH is NOT human-confirmed'
    );
    assert(
      DomainIntelligenceEngine.isHumanConfirmedInfringement({
        review_decision: 'PENDING',
        match_status: 'CONFIRMED_INFRINGEMENT'
      }) === false,
      'PENDING + CONFIRMED_INFRINGEMENT (unreviewed) is NOT human-confirmed'
    );
    assert(
      DomainIntelligenceEngine.isHumanConfirmedInfringement({
        review_decision: 'FALSE_POSITIVE',
        match_status: 'FALSE_POSITIVE'
      }) === false,
      'FALSE_POSITIVE is NOT human-confirmed'
    );
    assert(
      DomainIntelligenceEngine.isHumanConfirmedInfringement({
        review_decision: 'AUTHORIZED_LICENSEE',
        match_status: 'AUTHORIZED_LICENSEE'
      }) === false,
      'AUTHORIZED_LICENSEE is NOT human-confirmed'
    );
    assert(
      DomainIntelligenceEngine.isHumanConfirmedInfringement({
        review_decision: 'CONFIRMED',
        match_status: 'CONFIRMED_INFRINGEMENT',
        reviewed_by: 'Lead Analyst'
      }) === true,
      'CONFIRMED review decision IS human-confirmed'
    );

    // ------------------------------------------------------------------
    // 2. End-to-End syncRegistryFromDatabase() Integration Safeguards
    // ------------------------------------------------------------------
    console.log('\n[Group 2] End-to-End syncRegistryFromDatabase() Safeguards');

    db.upsertReference(makeReference('ref_test_1', 'Taylor Swift - Patient Zero'));

    // Seed a pre-existing legacy misclassified elle.com record to verify non-destructive healing
    const legacyElleRecord: DomainIntelligenceRecord = {
      domain: 'elle.com',
      canonical_domain: 'elle.com',
      root_brand_token: 'elle',
      classification: 'VERIFIED_UNAUTHORIZED_CONTENT',
      classification_confidence: 95,
      classification_evidence: ['Legacy automated match'],
      discovery_origin: 'WEB_SEARCH_EXPANSION',
      first_discovered_at: '2026-01-01T00:00:00.000Z',
      last_seen_at: '2026-01-02T00:00:00.000Z',
      revisit_count: 3,
      accessibility_status: 'ACCESSIBLE',
      last_http_status: 200,
      last_latency_ms: 150,
      related_mirror_domains: [],
      associated_pages: [
        {
          url: 'https://www.elle.com/culture/music/a123/article',
          canonical_url: 'https://www.elle.com/culture/music/a123/article',
          title: 'Editorial Article on Elle',
          discovered_at: '2026-01-01T00:00:00.000Z',
          last_seen_at: '2026-01-02T00:00:00.000Z',
          source_provider: 'SEARCH_CRAWLER',
          matched_reference_ids: ['ref_test_1'],
          embedded_players: [],
          direct_media_urls: [],
          pipeline_status: 'ANALYZED'
        }
      ],
      embedded_hosts: [],
      // Legacy misattribution: third-party Hearst stream URL previously stored in elle.com direct_media_urls
      direct_media_urls: ['https://mos-streaming.hearst.io/editorial/clip-123.mp4'],
      direct_media_count: 1,
      candidate_count: 1,
      matched_reference_ids: ['ref_test_1'],
      potential_match_count: 1,
      confirmed_infringement_count: 1,
      discovery_history: [
        {
          timestamp: '2026-01-01T00:00:00.000Z',
          event_type: 'DISCOVERED',
          summary: 'Initial discovery of elle.com'
        }
      ]
    };
    db.upsertDomainIntelligenceRecord(legacyElleRecord);

    // Scenario A: elle.com & cosmopolitan.com embedding third-party mos-streaming.hearst.io MP4 with unreviewed FULL_COPY
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_elle_1',
        domain: 'elle.com',
        source_url: 'https://www.elle.com/culture/music/a123/article',
        media_url: 'https://mos-streaming.hearst.io/editorial/clip-123.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_elle_1',
        candidate_id: 'cand_elle_1',
        candidate_domain: 'elle.com',
        candidate_url: 'https://www.elle.com/culture/music/a123/article',
        match_status: 'POTENTIAL_MATCH',
        match_classification: 'FULL_COPY',
        confidence_score: 0.94,
        matched_frames_count: 24,
        review_decision: 'PENDING'
      })
    );

    db.upsertCandidate(
      makeCandidate({
        id: 'cand_cosmo_1',
        domain: 'cosmopolitan.com',
        source_url: 'https://www.cosmopolitan.com/entertainment/music/a456/story',
        media_url: 'https://mos-streaming.hearst.io/editorial/cosmo-456.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_cosmo_1',
        candidate_id: 'cand_cosmo_1',
        candidate_domain: 'cosmopolitan.com',
        candidate_url: 'https://www.cosmopolitan.com/entertainment/music/a456/story',
        match_status: 'POTENTIAL_MATCH',
        match_classification: 'FULL_COPY',
        confidence_score: 0.92,
        matched_frames_count: 20,
        review_decision: 'PENDING'
      })
    );

    // Scenario B: youtube.com and archive.org with high-confidence unreviewed FULL_COPY & confirmed individual upload
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_yt_1',
        domain: 'youtube.com',
        source_url: 'https://www.youtube.com/watch?v=abc12345678',
        media_url: 'https://www.youtube.com/watch?v=abc12345678'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_yt_1',
        candidate_id: 'cand_yt_1',
        candidate_domain: 'youtube.com',
        candidate_url: 'https://www.youtube.com/watch?v=abc12345678',
        match_status: 'CONFIRMED_INFRINGEMENT',
        match_classification: 'FULL_COPY',
        confidence_score: 0.98,
        matched_frames_count: 50,
        review_decision: 'CONFIRMED',
        reviewed_by: 'Analyst A',
        reviewed_at: new Date().toISOString()
      })
    );

    db.upsertCandidate(
      makeCandidate({
        id: 'cand_archive_1',
        domain: 'archive.org',
        source_url: 'https://archive.org/details/sample-clip',
        media_url: 'https://archive.org/download/sample-clip/video.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_archive_1',
        candidate_id: 'cand_archive_1',
        candidate_domain: 'archive.org',
        candidate_url: 'https://archive.org/details/sample-clip',
        match_status: 'POTENTIAL_MATCH',
        match_classification: 'FULL_COPY',
        confidence_score: 0.95,
        matched_frames_count: 35,
        review_decision: 'PENDING'
      })
    );

    // Scenario C: Unreviewed FULL_COPY on an unknown directly hosting domain -> MUST NOT be confirmed or VERIFIED_UNAUTHORIZED_CONTENT
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_unreviewed_fullcopy',
        domain: 'unreviewed-host.example',
        source_url: 'https://unreviewed-host.example/watch/1',
        media_url: 'https://unreviewed-host.example/streams/video.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_unreviewed_fullcopy',
        candidate_id: 'cand_unreviewed_fullcopy',
        candidate_domain: 'unreviewed-host.example',
        candidate_url: 'https://unreviewed-host.example/watch/1',
        match_status: 'POTENTIAL_MATCH',
        match_classification: 'FULL_COPY',
        confidence_score: 0.96,
        matched_frames_count: 42,
        review_decision: 'PENDING'
      })
    );

    // Scenario D: Eligible domain with human-confirmed match ONLY on third-party embedded media (NOT directly hosted)
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_thirdparty_embed',
        domain: 'aggregator-site.example',
        source_url: 'https://aggregator-site.example/post/video-embed',
        media_url: 'https://cdn.external-media-host.example/streams/clip.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_thirdparty_embed',
        candidate_id: 'cand_thirdparty_embed',
        candidate_domain: 'aggregator-site.example',
        candidate_url: 'https://aggregator-site.example/post/video-embed',
        match_status: 'CONFIRMED_INFRINGEMENT',
        match_classification: 'FULL_COPY',
        confidence_score: 0.94,
        matched_frames_count: 30,
        review_decision: 'CONFIRMED',
        reviewed_by: 'Analyst B',
        reviewed_at: new Date().toISOString()
      })
    );

    // Scenario E: Eligible domain with human-confirmed match where media_url attribution is absent (HTML page only)
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_no_media_attr',
        domain: 'unattributed-page.example',
        source_url: 'https://unattributed-page.example/article/video'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_no_media_attr',
        candidate_id: 'cand_no_media_attr',
        candidate_domain: 'unattributed-page.example',
        candidate_url: 'https://unattributed-page.example/article/video',
        match_status: 'CONFIRMED_INFRINGEMENT',
        confidence_score: 0.93,
        matched_frames_count: 25,
        review_decision: 'CONFIRMED',
        reviewed_by: 'Analyst B',
        reviewed_at: new Date().toISOString()
      })
    );

    // Scenario F: Eligible, directly hosting domain with explicit human-confirmed infringement -> MUST become VERIFIED_UNAUTHORIZED_CONTENT
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_verified_pirate',
        domain: 'rogue-streams.example',
        source_url: 'https://rogue-streams.example/watch/patient-zero',
        media_url: 'https://cdn.rogue-streams.example/files/patient-zero-1080p.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_verified_pirate',
        candidate_id: 'cand_verified_pirate',
        candidate_domain: 'rogue-streams.example',
        candidate_url: 'https://rogue-streams.example/watch/patient-zero',
        match_status: 'CONFIRMED_INFRINGEMENT',
        match_classification: 'FULL_COPY',
        confidence_score: 0.97,
        matched_frames_count: 48,
        review_decision: 'CONFIRMED',
        reviewed_by: 'Senior Investigator',
        reviewed_at: new Date().toISOString()
      })
    );

    // Scenario G: Redirect source with unreviewed match redirecting to an uninspected target domain
    // Also test redirect source with a confirmed match redirecting to an uninspected target domain:
    // neither should propagate VERIFIED_UNAUTHORIZED_CONTENT to the redirect target without evidence on the target.
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_redir_unreviewed',
        domain: 'short-redir.example',
        source_url: 'https://short-redir.example/go/1',
        final_url: 'https://landing-target.example/page/1',
        final_domain: 'landing-target.example',
        media_url: 'https://short-redir.example/stream/test.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_redir_unreviewed',
        candidate_id: 'cand_redir_unreviewed',
        candidate_domain: 'short-redir.example',
        candidate_url: 'https://short-redir.example/go/1',
        match_status: 'POTENTIAL_MATCH',
        match_classification: 'FULL_COPY',
        confidence_score: 0.95,
        matched_frames_count: 30,
        review_decision: 'PENDING'
      })
    );

    // Pre-seed a redirect record whose redirect_target_domain is not yet in candidatesByDomain
    db.upsertDomainIntelligenceRecord({
      domain: 'confirmed-source-redir.example',
      canonical_domain: 'fresh-redirect-target.example',
      root_brand_token: 'confirmedsourceredir',
      classification: 'VERIFIED_UNAUTHORIZED_CONTENT',
      classification_confidence: 95,
      classification_evidence: ['Directly confirmed on source'],
      discovery_origin: 'CANDIDATE_INGEST',
      first_discovered_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
      revisit_count: 0,
      accessibility_status: 'REDIRECTED',
      last_http_status: 302,
      last_latency_ms: 80,
      redirect_target_domain: 'fresh-redirect-target.example',
      related_mirror_domains: [],
      associated_pages: [],
      embedded_hosts: [],
      direct_media_urls: ['https://confirmed-source-redir.example/video.mp4'],
      direct_media_count: 1,
      candidate_count: 1,
      matched_reference_ids: ['ref_test_1'],
      potential_match_count: 1,
      confirmed_infringement_count: 1,
      discovery_history: []
    });
    db.upsertCandidate(
      makeCandidate({
        id: 'cand_confirmed_source_redir',
        domain: 'confirmed-source-redir.example',
        source_url: 'https://confirmed-source-redir.example/watch/1',
        media_url: 'https://confirmed-source-redir.example/video.mp4'
      })
    );
    db.insertEvidenceRecord(
      makeEvidence({
        id: 'ev_confirmed_source_redir',
        candidate_id: 'cand_confirmed_source_redir',
        candidate_domain: 'confirmed-source-redir.example',
        candidate_url: 'https://confirmed-source-redir.example/watch/1',
        match_status: 'CONFIRMED_INFRINGEMENT',
        confidence_score: 0.95,
        matched_frames_count: 32,
        review_decision: 'CONFIRMED',
        reviewed_by: 'Senior Investigator',
        reviewed_at: new Date().toISOString()
      })
    );

    // Run syncRegistryFromDatabase
    DomainIntelligenceEngine.syncRegistryFromDatabase(db);

    const elleRec = db.getDomainIntelligenceRecord('elle.com');
    const cosmoRec = db.getDomainIntelligenceRecord('cosmopolitan.com');
    const ytRec = db.getDomainIntelligenceRecord('youtube.com');
    const archiveRec = db.getDomainIntelligenceRecord('archive.org');
    const unreviewedHostRec = db.getDomainIntelligenceRecord('unreviewed-host.example');
    const aggregatorRec = db.getDomainIntelligenceRecord('aggregator-site.example');
    const unattributedRec = db.getDomainIntelligenceRecord('unattributed-page.example');
    const pirateRec = db.getDomainIntelligenceRecord('rogue-streams.example');
    const landingTargetRec = db.getDomainIntelligenceRecord('landing-target.example');
    const freshRedirTargetRec = db.getDomainIntelligenceRecord('fresh-redirect-target.example');

    // Assertions for Scenario A (elle.com & cosmopolitan.com + non-destructive preservation + hosting attribution)
    assert(
      elleRec?.classification === 'GENERAL_WEB_DOMAIN',
      'elle.com is classified as GENERAL_WEB_DOMAIN after sync',
      `Got ${elleRec?.classification}`
    );
    assert(
      elleRec?.confirmed_infringement_count === 0,
      'elle.com unreviewed FULL_COPY does NOT increment confirmed_infringement_count',
      `Got ${elleRec?.confirmed_infringement_count}`
    );
    assert(
      (elleRec?.direct_media_count ?? -1) === 0,
      'elle.com does NOT count third-party mos-streaming.hearst.io MP4 as directly hosted media',
      `Got direct_media_count=${elleRec?.direct_media_count}`
    );
    assert(
      Boolean(elleRec?.embedded_hosts.includes('mos-streaming.hearst.io')),
      'elle.com preserves third-party media host mos-streaming.hearst.io under embedded_hosts',
      `Got embedded_hosts=${JSON.stringify(elleRec?.embedded_hosts)}`
    );
    assert(
      elleRec?.revisit_count === 3 && (elleRec?.discovery_history.length ?? 0) >= 2,
      'elle.com non-destructively preserves existing revisit_count and appends CLASSIFICATION_UPDATED history',
      `revisit_count=${elleRec?.revisit_count}, history_len=${elleRec?.discovery_history.length}`
    );

    assert(
      cosmoRec?.classification === 'GENERAL_WEB_DOMAIN',
      'cosmopolitan.com is classified as GENERAL_WEB_DOMAIN after sync',
      `Got ${cosmoRec?.classification}`
    );
    assert(
      cosmoRec?.confirmed_infringement_count === 0 && (cosmoRec?.direct_media_count ?? -1) === 0,
      'cosmopolitan.com has 0 confirmed infringements and 0 directly hosted media (external Hearst host separated)',
      `confirmed=${cosmoRec?.confirmed_infringement_count}, direct=${cosmoRec?.direct_media_count}`
    );
    assert(
      Boolean(cosmoRec?.embedded_hosts.includes('mos-streaming.hearst.io')),
      'cosmopolitan.com preserves mos-streaming.hearst.io under embedded_hosts'
    );

    // Assertions for Scenario B (youtube.com & archive.org)
    assert(
      ytRec?.classification === 'PUBLIC_VIDEO_PLATFORM',
      'youtube.com remains PUBLIC_VIDEO_PLATFORM even with a human-confirmed individual upload',
      `Got ${ytRec?.classification}`
    );
    assert(
      ytRec?.confirmed_infringement_count === 1,
      'youtube.com still accurately records confirmed_infringement_count=1 for per-URL tracking',
      `Got ${ytRec?.confirmed_infringement_count}`
    );
    assert(
      archiveRec?.classification === 'PUBLIC_VIDEO_PLATFORM',
      'archive.org remains PUBLIC_VIDEO_PLATFORM even with unreviewed FULL_COPY match',
      `Got ${archiveRec?.classification}`
    );
    assert(
      archiveRec?.confirmed_infringement_count === 0,
      'archive.org unreviewed FULL_COPY yields confirmed_infringement_count=0',
      `Got ${archiveRec?.confirmed_infringement_count}`
    );

    // Assertions for Scenario C (unreviewed FULL_COPY on unknown directly hosting domain)
    assert(
      unreviewedHostRec?.confirmed_infringement_count === 0,
      'Unreviewed FULL_COPY on unknown domain yields confirmed_infringement_count=0',
      `Got ${unreviewedHostRec?.confirmed_infringement_count}`
    );
    assert(
      unreviewedHostRec?.classification !== 'VERIFIED_UNAUTHORIZED_CONTENT',
      'Unreviewed FULL_COPY + high-confidence POTENTIAL_MATCH does NOT classify domain as VERIFIED_UNAUTHORIZED_CONTENT',
      `Got ${unreviewedHostRec?.classification}`
    );

    // Assertions for Scenario D (third-party embedded media hosting attribution)
    assert(
      aggregatorRec?.classification !== 'VERIFIED_UNAUTHORIZED_CONTENT',
      'Domain embedding third-party media (cdn.external-media-host.example) is NOT classified as VERIFIED_UNAUTHORIZED_CONTENT',
      `Got ${aggregatorRec?.classification}`
    );
    assert(
      (aggregatorRec?.direct_media_count ?? -1) === 0 &&
        Boolean(aggregatorRec?.embedded_hosts.includes('cdn.external-media-host.example')),
      'Third-party media host is separated into embedded_hosts instead of direct_media_urls',
      `direct=${aggregatorRec?.direct_media_count}, embedded=${JSON.stringify(aggregatorRec?.embedded_hosts)}`
    );

    // Assertions for Scenario E (missing media-host attribution — do not invent hosting)
    assert(
      unattributedRec?.classification !== 'VERIFIED_UNAUTHORIZED_CONTENT',
      'Domain without direct media-host attribution does NOT get inferred into VERIFIED_UNAUTHORIZED_CONTENT',
      `Got ${unattributedRec?.classification}`
    );

    // Assertions for Scenario F (eligible directly hosting domain with human-confirmed infringement)
    assert(
      pirateRec?.classification === 'VERIFIED_UNAUTHORIZED_CONTENT',
      'Human-confirmed infringement on eligible directly hosting domain (rogue-streams.example) DOES classify as VERIFIED_UNAUTHORIZED_CONTENT',
      `Got ${pirateRec?.classification}`
    );
    assert(
      pirateRec?.confirmed_infringement_count === 1 && pirateRec?.direct_media_count === 1,
      'rogue-streams.example preserves confirmed_infringement_count=1 and direct_media_count=1 (subdomain cdn.rogue-streams.example recognized)',
      `confirmed=${pirateRec?.confirmed_infringement_count}, direct=${pirateRec?.direct_media_count}`
    );

    // Assertions for Scenario G (redirect target non-inheritance)
    assert(
      landingTargetRec?.classification !== 'VERIFIED_UNAUTHORIZED_CONTENT' &&
        (landingTargetRec?.confirmed_infringement_count ?? -1) === 0,
      'Redirect target (landing-target.example) does NOT inherit VERIFIED_UNAUTHORIZED_CONTENT from unreviewed match',
      `classification=${landingTargetRec?.classification}, confirmed=${landingTargetRec?.confirmed_infringement_count}`
    );
    assert(
      freshRedirTargetRec?.classification !== 'VERIFIED_UNAUTHORIZED_CONTENT' &&
        (freshRedirTargetRec?.confirmed_infringement_count ?? -1) === 0 &&
        (freshRedirTargetRec?.potential_match_count ?? -1) === 0,
      'Uninspected redirect target (fresh-redirect-target.example) does NOT inherit VERIFIED_UNAUTHORIZED_CONTENT or source match counts',
      `classification=${freshRedirTargetRec?.classification}, confirmed=${freshRedirTargetRec?.confirmed_infringement_count}, potential=${freshRedirTargetRec?.potential_match_count}`
    );

    // Verify live data/argus.db was completely untouched
    const liveShaAfter = fs.existsSync(LIVE_DB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
      : null;
    assert(
      liveShaBefore === liveShaAfter,
      'Live data/argus.db remained byte-for-byte unchanged during test execution'
    );

    console.log('\n====================================================================');
    console.log(`  RESULT: ${passed} passed, ${failed} failed`);
    console.log('====================================================================\n');
  } finally {
    try {
      db.close();
    } catch {}
    try {
      fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    } catch {}
  }

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
