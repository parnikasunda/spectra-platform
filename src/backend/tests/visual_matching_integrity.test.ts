/**
 * SPECTRA Phase A1, Priority 2 — Visual Matching Integrity Regression Tests
 *
 * Tests temporal coherence, multi-segment compilation preservation, scattered collision
 * rejection, repeated reference-frame collision rejection, backwards/non-monotonic timestamp
 * rejection, confidence formula calibration (no artificial 10-frame cap), static-preview /
 * filmstrip protection, cropped/resized video preservation, and short genuine clip preservation.
 *
 * Strictly isolated: never reads from or modifies data/argus.db.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { CandidateItem, FrameFingerprint, ReferenceItem } from '../types.js';

const LIVE_DB_PATH = path.resolve(process.cwd(), 'data', 'argus.db');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `spectra_p2_visual_${process.pid}_`));
process.env.SPECTRA_DB_PATH = path.join(TEMP_DIR, 'visual_test.db');
process.env.SPECTRA_THUMBNAILS_DIR = path.join(TEMP_DIR, 'thumbnails');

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

/**
 * Deterministically generates a high-entropy 64-bit hex perceptual hash (well-balanced popcount ~32)
 * so synthetic test frames never accidentally collide or trigger low-entropy guards.
 */
function makeDistinctHash(seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest();
  // Ensure balanced popcount (avoid <=4 or >=60 low-entropy guard)
  let hex = digest.subarray(0, 8).toString('hex');
  const val = BigInt(`0x${hex}`);
  let bits = 0;
  for (let b = 0n; b < 64n; b++) {
    if ((val >> b) & 1n) bits++;
  }
  if (bits < 16 || bits > 48) {
    // XOR with balanced alternating mask
    hex = (val ^ 0xa5a55a5aa5a55a5an).toString(16).padStart(16, '0');
  }
  return hex;
}

/**
 * Flips exactly `numBits` deterministic bits in a 64-bit hex hash to simulate controlled Hamming distance.
 */
function flipBits(hex: string, numBits: number, startBit = 0): string {
  let val = BigInt(`0x${hex.padStart(16, '0')}`);
  for (let i = 0; i < numBits; i++) {
    val ^= 1n << BigInt((startBit + i * 3) % 64);
  }
  return val.toString(16).padStart(16, '0');
}

function makeRefSequence(count: number, intervalSec = 2, prefix = 'ref_scene'): FrameFingerprint[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}_${idx}`,
    reference_id: 'ref_visual_test',
    timestamp_sec: idx * intervalSec,
    frame_index: idx,
    phash_hex: makeDistinctHash(`${prefix}_phash_${idx}`),
    vhash_hex: makeDistinctHash(`${prefix}_vhash_${idx}`),
    crop_phash_hex: makeDistinctHash(`${prefix}_crop_${idx}`),
    avg_luminance: 120,
    created_at: ''
  }));
}

function makeTestReference(title = 'Taylor Swift - Patient Zero', durationSec = 200): ReferenceItem {
  return {
    id: 'ref_visual_test',
    title,
    asset_type: 'VOD_FEATURE',
    rights_holder: 'Test Rights Label',
    source_type: 'UPLOAD',
    duration_sec: durationSec,
    resolution: '1920x1080',
    fps: 24,
    codec: 'h264',
    provenance_sha256: '0'.repeat(64),
    fingerprint_count: 100,
    status: 'FINGERPRINTED',
    created_at: new Date().toISOString()
  };
}

function makeTestCandidate(overrides: Partial<CandidateItem> = {}): CandidateItem {
  const now = new Date().toISOString();
  return {
    id: overrides.id || 'cand_visual_test',
    reference_id: 'ref_visual_test',
    source_url: overrides.source_url || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    domain: overrides.domain || 'youtube.com',
    platform: overrides.platform || 'YouTube',
    discovered_title: overrides.discovered_title || 'Taylor Swift - Patient Zero (Official Music Video)',
    discovery_provider: overrides.discovery_provider || 'YOUTUBE_PUBLIC',
    discovered_at: now,
    pipeline_status: 'ANALYZED',
    reachability_code: 200,
    reachability_latency_ms: 85,
    media_type: overrides.media_type || 'HTML_PLAYER',
    media_url: overrides.media_url,
    media_duration_sec: overrides.media_duration_sec,
    file_path: overrides.file_path,
    is_live_stream: false
  };
}

async function runTests() {
  const { FingerprintEngine } = await import('../engine/fingerprint.js');

  try {
    console.log('\n====================================================================');
    console.log('  PHASE A1 PRIORITY 2 — VISUAL MATCHING INTEGRITY REGRESSION SUITE');
    console.log('====================================================================\n');

    const ref60 = makeRefSequence(60, 2, 'master60'); // 120s reference @ 2s interval
    const ref100 = makeRefSequence(100, 2, 'master100'); // 200s reference @ 2s interval

    // ------------------------------------------------------------------
    // Test 1: Genuine full-copy match with coherent temporal progression
    // ------------------------------------------------------------------
    console.log('[Test 1] Genuine Full-Copy Match with Coherent Temporal Progression');
    const fullCopyCand: FrameFingerprint[] = ref60.slice(0, 20).map((rf, idx) => ({
      id: `fc_${idx}`,
      timestamp_sec: idx * 2,
      frame_index: idx,
      phash_hex: flipBits(rf.phash_hex, idx % 3), // 0-2 bits re-encode variance
      vhash_hex: flipBits(rf.vhash_hex!, idx % 2),
      crop_phash_hex: flipBits(rf.crop_phash_hex!, idx % 2),
      avg_luminance: 120,
      created_at: ''
    }));
    const fullCopyRes = FingerprintEngine.compareFingerprintSequences(fullCopyCand, ref60.slice(0, 20), {
      referenceDurationSec: 40,
      candidateDurationSec: 40
    });
    assert(
      fullCopyRes.matchStatus === 'POTENTIAL_MATCH' &&
        fullCopyRes.matchClassification === 'FULL_COPY' &&
        fullCopyRes.confidenceScore >= 0.85 &&
        fullCopyRes.matchedFramesCount === 20 &&
        fullCopyRes.coverageMetrics.unique_reference_frames_matched === 20 &&
        fullCopyRes.coverageMetrics.unique_candidate_frames_matched === 20 &&
        fullCopyRes.coverageMetrics.is_single_frame_coincidence === false,
      '1.1: Full copy matches as FULL_COPY with high confidence and 20/20 distinct coherent frames',
      `status=${fullCopyRes.matchStatus}, class=${fullCopyRes.matchClassification}, conf=${fullCopyRes.confidenceScore}, matched=${fullCopyRes.matchedFramesCount}`
    );

    // ------------------------------------------------------------------
    // Test 2: Genuine partial clip with a different starting offset
    // ------------------------------------------------------------------
    console.log('\n[Test 2] Genuine Partial Clip with Different Starting Offset');
    // Candidate has 4 unrelated intro frames (0..6s), 8 matching frames from ref[15..22] (30..44s) at cand (8..22s, offset -22s), and 3 unrelated outro frames
    const partialCand: FrameFingerprint[] = [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `pc_intro_${i}`,
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: makeDistinctHash(`pc_intro_${i}`),
        avg_luminance: 110,
        created_at: ''
      })),
      ...ref60.slice(15, 23).map((rf, i) => ({
        id: `pc_mid_${i}`,
        timestamp_sec: (4 + i) * 2,
        frame_index: 4 + i,
        phash_hex: flipBits(rf.phash_hex, 2),
        avg_luminance: 120,
        created_at: ''
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `pc_outro_${i}`,
        timestamp_sec: (12 + i) * 2,
        frame_index: 12 + i,
        phash_hex: makeDistinctHash(`pc_outro_${i}`),
        avg_luminance: 105,
        created_at: ''
      }))
    ];
    const partialRes = FingerprintEngine.compareFingerprintSequences(partialCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 30
    });
    assert(
      partialRes.matchStatus === 'POTENTIAL_MATCH' &&
        partialRes.matchClassification === 'PARTIAL_REUSE' &&
        Math.abs(partialRes.temporalOffsetSec - -22) <= 1.0 &&
        partialRes.matchedFramesCount === 8 &&
        partialRes.coverageMetrics.unique_reference_frames_matched === 8,
      '2.1: Partial shifted clip (offset -22s) detected accurately as PARTIAL_REUSE with 8 coherent frames',
      `status=${partialRes.matchStatus}, class=${partialRes.matchClassification}, offset=${partialRes.temporalOffsetSec}, matched=${partialRes.matchedFramesCount}, conf=${partialRes.confidenceScore}`
    );

    // ------------------------------------------------------------------
    // Test 3: Multiple genuine matching segments at different offsets (edited compilation)
    //         + verify scattered noise collisions are NOT pulled into the match
    // ------------------------------------------------------------------
    console.log('\n[Test 3] Multi-Segment Edited Compilation + Scattered Collision Immunity');
    const compilationCand: FrameFingerprint[] = [
      // Segment 1: cand [0..6s] matches ref[25..28] (50..56s) -> offset -50s (4 frames)
      ...ref60.slice(25, 29).map((rf, i) => ({
        id: `comp_s1_${i}`,
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: flipBits(rf.phash_hex, 1),
        avg_luminance: 120,
        created_at: ''
      })),
      // Unrelated filler + 1 scattered random collision at cand 10s -> ref[55] (110s), offset -100s
      {
        id: 'comp_fill_4',
        timestamp_sec: 8,
        frame_index: 4,
        phash_hex: makeDistinctHash('comp_unrelated_a'),
        avg_luminance: 100,
        created_at: ''
      },
      {
        id: 'comp_scat_5',
        timestamp_sec: 10,
        frame_index: 5,
        phash_hex: flipBits(ref60[55].phash_hex, 3), // isolated scattered collision!
        avg_luminance: 120,
        created_at: ''
      },
      {
        id: 'comp_fill_6',
        timestamp_sec: 12,
        frame_index: 6,
        phash_hex: makeDistinctHash('comp_unrelated_b'),
        avg_luminance: 100,
        created_at: ''
      },
      // Segment 2: cand [14..20s] matches ref[5..8] (10..16s) -> offset +4s (4 frames)
      ...ref60.slice(5, 9).map((rf, i) => ({
        id: `comp_s2_${i}`,
        timestamp_sec: (7 + i) * 2,
        frame_index: 7 + i,
        phash_hex: flipBits(rf.phash_hex, 2),
        avg_luminance: 120,
        created_at: ''
      })),
      // Another isolated scattered collision at cand 22s -> ref[42] (84s), offset -62s
      {
        id: 'comp_scat_11',
        timestamp_sec: 22,
        frame_index: 11,
        phash_hex: flipBits(ref60[42].phash_hex, 2),
        avg_luminance: 120,
        created_at: ''
      }
    ];
    const compRes = FingerprintEngine.compareFingerprintSequences(compilationCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 24
    });
    assert(
      compRes.matchStatus === 'POTENTIAL_MATCH' &&
        compRes.matchClassification === 'EDITED_CLIP' &&
        compRes.coverageMetrics.is_reordered_or_edited === true &&
        compRes.coverageMetrics.matched_segments.length === 2 &&
        compRes.matchedFramesCount === 8 &&
        compRes.coverageMetrics.unique_reference_frames_matched === 8,
      '3.1: Edited compilation detects BOTH genuine 4-frame segments at distinct offsets (-50s and +4s) while excluding both scattered 1-frame noise collisions',
      `status=${compRes.matchStatus}, class=${compRes.matchClassification}, segs=${compRes.coverageMetrics.matched_segments.length}, matched=${compRes.matchedFramesCount}, conf=${compRes.confidenceScore}`
    );

    // ------------------------------------------------------------------
    // Test 4: Repeated collisions against ONE reference frame
    // ------------------------------------------------------------------
    console.log('\n[Test 4] Repeated Collisions Against One Reference Frame');
    // 4a. Slightly varying candidate frames (3 bits apart from each other, all within 4 bits of ref60[10])
    //     so they cannot rely only on static-identical-frame suppression (candDeltaDist > 1).
    const singleRefTarget = ref60[10];
    const repeatedOneRefCand: FrameFingerprint[] = Array.from({ length: 6 }, (_, i) => ({
      id: `rep1_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(singleRefTarget.phash_hex, 2, i * 7), // distinct cand hashes, all within 2 bits of ref[10]
      avg_luminance: 120,
      created_at: ''
    }));
    const repeatedOneRefRes = FingerprintEngine.compareFingerprintSequences(repeatedOneRefCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 12
    });
    assert(
      repeatedOneRefRes.matchStatus === 'NO_MATCH' &&
        repeatedOneRefRes.coverageMetrics.unique_reference_frames_matched === 1 &&
        repeatedOneRefRes.coverageMetrics.is_single_frame_coincidence === true &&
        repeatedOneRefRes.confidenceScore <= 0.35,
      '4.1: Six candidate frames colliding against one single reference frame are rejected as NO_MATCH (unique_ref=1, is_single_frame_coincidence=true)',
      `status=${repeatedOneRefRes.matchStatus}, uniqueRef=${repeatedOneRefRes.coverageMetrics.unique_reference_frames_matched}, conf=${repeatedOneRefRes.confidenceScore}`
    );

    // ------------------------------------------------------------------
    // Test 5: Scattered random frame collisions
    // ------------------------------------------------------------------
    console.log('\n[Test 5] Scattered Random Frame Collisions');
    // 5a. Five tight-distance (dist=2..4) collisions at completely unrelated arbitrary offsets
    const scatteredIndices = [
      { candIdx: 0, refIdx: 7, flips: 2 },   // offset -14s
      { candIdx: 3, refIdx: 41, flips: 3 },  // offset -76s
      { candIdx: 6, refIdx: 12, flips: 2 },  // offset -12s
      { candIdx: 10, refIdx: 53, flips: 4 }, // offset -86s
      { candIdx: 14, refIdx: 2, flips: 3 }   // offset +24s
    ];
    const scatteredCand: FrameFingerprint[] = Array.from({ length: 20 }, (_, i) => {
      const hit = scatteredIndices.find(s => s.candIdx === i);
      return {
        id: `scat_${i}`,
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: hit
          ? flipBits(ref60[hit.refIdx].phash_hex, hit.flips)
          : makeDistinctHash(`scat_unrelated_${i}`),
        avg_luminance: 120,
        created_at: ''
      };
    });
    const scatteredRes = FingerprintEngine.compareFingerprintSequences(scatteredCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 40
    });
    assert(
      scatteredRes.matchStatus === 'NO_MATCH' &&
        scatteredRes.coverageMetrics.is_single_frame_coincidence === true &&
        scatteredRes.matchedFramesCount <= 1 &&
        scatteredRes.confidenceScore <= 0.35,
      '5.1: Five tight-distance scattered random collisions at arbitrary offsets are rejected as NO_MATCH',
      `status=${scatteredRes.matchStatus}, matched=${scatteredRes.matchedFramesCount}, conf=${scatteredRes.confidenceScore}`
    );

    // 5b. Scattered collisions must NOT replace a coherent 3-frame cluster
    const coherentPlusScatteredCand: FrameFingerprint[] = Array.from({ length: 15 }, (_, i) => {
      if (i >= 2 && i <= 4) {
        // Coherent 3-frame cluster: cand [4, 6, 8s] -> ref [10, 12, 14s] (offset -6s)
        return {
          id: `cs_${i}`,
          timestamp_sec: i * 2,
          frame_index: i,
          phash_hex: flipBits(ref60[5 + (i - 2)].phash_hex, 2),
          avg_luminance: 120,
          created_at: ''
        };
      }
      // 4 scattered collisions at arbitrary unrelated offsets
      const scatterMap: Record<number, number> = { 0: 30, 7: 45, 10: 55, 13: 20 };
      if (scatterMap[i] !== undefined) {
        return {
          id: `cs_${i}`,
          timestamp_sec: i * 2,
          frame_index: i,
          phash_hex: flipBits(ref60[scatterMap[i]].phash_hex, 1),
          avg_luminance: 120,
          created_at: ''
        };
      }
      return {
        id: `cs_${i}`,
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: makeDistinctHash(`cs_noise_${i}`),
        avg_luminance: 115,
        created_at: ''
      };
    });
    const csRes = FingerprintEngine.compareFingerprintSequences(coherentPlusScatteredCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 30
    });
    assert(
      csRes.matchedFramesCount === 3 &&
        Math.abs(csRes.temporalOffsetSec - -6) <= 1.0 &&
        csRes.coverageMetrics.matched_segments.length === 1,
      '5.2: Four scattered collisions do NOT replace or pollute a stronger 3-frame coherent cluster at offset -6s',
      `matched=${csRes.matchedFramesCount}, offset=${csRes.temporalOffsetSec}, segs=${csRes.coverageMetrics.matched_segments.length}`
    );

    // ------------------------------------------------------------------
    // Test 6: Backwards or non-monotonic timestamps
    // ------------------------------------------------------------------
    console.log('\n[Test 6] Backwards & Non-Monotonic Timestamps');
    // 6a. Reversed timeline: cand [0, 2, 4, 6, 8s] matches ref [20, 18, 16, 14, 12s]
    const backwardsCand: FrameFingerprint[] = [10, 9, 8, 7, 6].map((refIdx, i) => ({
      id: `back_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(ref60[refIdx].phash_hex, 1),
      avg_luminance: 120,
      created_at: ''
    }));
    const backwardsRes = FingerprintEngine.compareFingerprintSequences(backwardsCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 10
    });
    assert(
      backwardsRes.matchStatus === 'NO_MATCH' &&
        backwardsRes.coverageMetrics.is_single_frame_coincidence === true &&
        backwardsRes.matchedFramesCount <= 1,
      '6.1: Strictly backwards reference progression is rejected as NO_MATCH',
      `status=${backwardsRes.matchStatus}, matched=${backwardsRes.matchedFramesCount}, conf=${backwardsRes.confidenceScore}`
    );

    // 6b. Pure non-monotonic zigzagging timestamps: cand [0, 2, 4, 6s] -> ref [10, 4, 18, 2s] (no forward coherent offset pair)
    const zigzagCand: FrameFingerprint[] = [5, 2, 9, 1].map((refIdx, i) => ({
      id: `zig_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(ref60[refIdx].phash_hex, 1),
      avg_luminance: 120,
      created_at: ''
    }));
    const zigzagRes = FingerprintEngine.compareFingerprintSequences(zigzagCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 8
    });
    assert(
      zigzagRes.matchStatus === 'NO_MATCH' &&
        zigzagRes.coverageMetrics.is_single_frame_coincidence === true &&
        zigzagRes.matchedFramesCount <= 1,
      '6.2a: Pure non-monotonic zigzagging timestamps are rejected as NO_MATCH (is_single_frame_coincidence=true)',
      `status=${zigzagRes.matchStatus}, matched=${zigzagRes.matchedFramesCount}, conf=${zigzagRes.confidenceScore}`
    );

    // 6b-2. Interleaved zigzagging timestamps where 2 non-adjacent frames accidentally share offset -10s: still rejected as NO_MATCH
    const interleavedZigzagCand: FrameFingerprint[] = [5, 2, 7, 3].map((refIdx, i) => ({
      id: `izig_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(ref60[refIdx].phash_hex, 1),
      avg_luminance: 120,
      created_at: ''
    }));
    const interleavedZigzagRes = FingerprintEngine.compareFingerprintSequences(interleavedZigzagCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 8
    });
    assert(
      interleavedZigzagRes.matchStatus === 'NO_MATCH' && interleavedZigzagRes.confidenceScore < 0.45,
      '6.2b: Interleaved non-monotonic zigzagging timestamps remain rejected as NO_MATCH',
      `status=${interleavedZigzagRes.matchStatus}, matched=${interleavedZigzagRes.matchedFramesCount}, conf=${interleavedZigzagRes.confidenceScore}`
    );

    // 6c. Zero-progression identical timestamps across candidate frames
    const flatTsCand: FrameFingerprint[] = ref60.slice(0, 4).map((rf, i) => ({
      id: `flat_${i}`,
      timestamp_sec: 0,
      frame_index: i,
      phash_hex: rf.phash_hex,
      avg_luminance: 120,
      created_at: ''
    }));
    const flatTsRes = FingerprintEngine.compareFingerprintSequences(flatTsCand, ref60);
    assert(
      flatTsRes.matchStatus === 'NO_MATCH' &&
        flatTsRes.coverageMetrics.is_single_frame_coincidence === true,
      '6.3: Non-advancing identical candidate timestamps (all 0s) are rejected as NO_MATCH',
      `status=${flatTsRes.matchStatus}, matched=${flatTsRes.matchedFramesCount}`
    );

    // ------------------------------------------------------------------
    // Test 7: Sparse static thumbnails and filmstrip previews (including 5–8 thumbnails!)
    // ------------------------------------------------------------------
    console.log('\n[Test 7] Static Thumbnails & Filmstrip Preview Protection');
    const refObj = makeTestReference();

    // 7a. YouTube HTML_PLAYER with 6 static preview thumbnails (previously bypassed <= 4 threshold!)
    const ytSixThumbs: FrameFingerprint[] = ref100.slice(0, 6).map((rf, i) => ({
      id: `yt_thumb_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(rf.phash_hex, 1),
      avg_luminance: 120,
      thumbnail_url: `/thumbnails/thumb_yt_${i}.jpg`,
      created_at: '',
      frame_source_kind: 'STATIC_PREVIEW_IMAGE'
    } as FrameFingerprint));

    const ytHtmlCandidate = makeTestCandidate({
      id: 'cand_yt_6_thumbs',
      source_url: 'https://www.youtube.com/watch?v=abcDEF12345',
      domain: 'youtube.com',
      platform: 'YouTube',
      media_type: 'HTML_PLAYER',
      media_duration_sec: 215
    });

    const ytSourceClass = FingerprintEngine.classifyCandidateFrameEvidenceSource({
      candidate: ytHtmlCandidate,
      candidateFps: ytSixThumbs,
      candidateDurationSec: 215
    });
    const ytSeqComp = FingerprintEngine.compareFingerprintSequences(ytSixThumbs, ref100, {
      referenceDurationSec: 200,
      candidateDurationSec: 215
    });
    const ytMetaAssess = FingerprintEngine.assessMetadataAndContext({
      candidate: ytHtmlCandidate,
      reference: refObj,
      verifiedPageTitle: ytHtmlCandidate.discovered_title,
      candidateFps: ytSixThumbs,
      referenceFps: ref100,
      visualSimilarityScore: ytSeqComp.visualSimilarityScore,
      matchedFramesCount: 6,
      minHammingDist: 1,
      confidenceScore: 0.92 // even if caller passed high raw confidence, static preview MUST NOT reach MATCH_FOUND
    });
    assert(
      ytSourceClass.isStaticPreviewOnly === true &&
        ytSeqComp.matchStatus === 'NO_MATCH' &&
        ytSeqComp.matchClassification === 'UNCERTAIN_MATCH' &&
        ytSeqComp.confidenceScore <= 0.42 &&
        ytMetaAssess.overallAssessment === 'POSSIBLE_MATCH' &&
        ytMetaAssess.metadataSignals.length > 0,
      '7.1: Six YouTube static thumbnails (bypassed old <=4 guard) cannot confirm MATCH_FOUND or FULL_COPY, while preserving metadata & preview evidence as POSSIBLE_MATCH',
      `static=${ytSourceClass.isStaticPreviewOnly}, seqStatus=${ytSeqComp.matchStatus}, seqClass=${ytSeqComp.matchClassification}, seqConf=${ytSeqComp.confidenceScore}, overall=${ytMetaAssess.overallAssessment}`
    );

    // 7b. Dailymotion HTML_PLAYER with 6 untagged filmstrip frames (testing structural HTML_PLAYER detection even without frame_source_kind!)
    const dmSixTilesUntagged: FrameFingerprint[] = ref100.slice(10, 16).map((rf, i) => ({
      id: `dm_tile_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(rf.phash_hex, 1),
      avg_luminance: 120,
      created_at: ''
    }));
    const dmCandidate = makeTestCandidate({
      id: 'cand_dm_filmstrip',
      source_url: 'https://www.dailymotion.com/video/x8abcde',
      domain: 'dailymotion.com',
      platform: 'Dailymotion',
      media_type: 'HTML_PLAYER',
      media_duration_sec: 210
    });
    const dmSourceClass = FingerprintEngine.classifyCandidateFrameEvidenceSource({
      candidate: dmCandidate,
      candidateFps: dmSixTilesUntagged,
      candidateDurationSec: 210
    });
    const dmMetaAssess = FingerprintEngine.assessMetadataAndContext({
      candidate: dmCandidate,
      reference: refObj,
      verifiedPageTitle: dmCandidate.discovered_title,
      candidateFps: dmSixTilesUntagged,
      referenceFps: ref100,
      visualSimilarityScore: 0.98,
      matchedFramesCount: 6,
      minHammingDist: 1,
      confidenceScore: 0.90
    });
    assert(
      dmSourceClass.isStaticPreviewOnly === true &&
        dmSourceClass.sourceKind === 'FILMSTRIP_TILE' &&
        dmMetaAssess.overallAssessment === 'POSSIBLE_MATCH',
      '7.2: Dailymotion 6-tile filmstrip on HTML_PLAYER (even without frame tags) is structurally detected as FILMSTRIP_TILE and held at POSSIBLE_MATCH (never MATCH_FOUND)',
      `static=${dmSourceClass.isStaticPreviewOnly}, kind=${dmSourceClass.sourceKind}, overall=${dmMetaAssess.overallAssessment}`
    );

    // 7c. Real decoded MP4 candidate with 6 frames IS recognized as DECODED_VIDEO_FRAME (not static preview)
    const realMp4Cand = makeTestCandidate({
      id: 'cand_real_mp4',
      source_url: 'https://pirate-host.example/streams/clip.mp4',
      media_url: 'https://pirate-host.example/streams/clip.mp4',
      domain: 'pirate-host.example',
      platform: 'Direct MP4',
      media_type: 'MP4',
      media_duration_sec: 12
    });
    const realMp4Class = FingerprintEngine.classifyCandidateFrameEvidenceSource({
      candidate: realMp4Cand,
      candidateFps: dmSixTilesUntagged,
      candidateDurationSec: 12
    });
    assert(
      realMp4Class.isStaticPreviewOnly === false && realMp4Class.sourceKind === 'DECODED_VIDEO_FRAME',
      '7.3: Genuine direct MP4 stream with 6 temporally sampled frames is recognized as DECODED_VIDEO_FRAME',
      `static=${realMp4Class.isStaticPreviewOnly}, kind=${realMp4Class.sourceKind}`
    );

    // ------------------------------------------------------------------
    // Test 8: Genuine match with cropped / resized frames
    // ------------------------------------------------------------------
    console.log('\n[Test 8] Genuine Match with Cropped & Resized Frames');
    // 8a. Synthetic crop-invariant hash check: full-frame phash differs drastically (>24 bits) due to border/crop,
    //     while center-crop hash matches within 2-3 bits across 6 coherent forward frames
    const croppedCand: FrameFingerprint[] = ref60.slice(10, 16).map((rf, i) => ({
      id: `crop_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: makeDistinctHash(`heavily_letterboxed_outer_${i}`), // outer frame totally different
      crop_phash_hex: flipBits(rf.crop_phash_hex!, 2), // center crop matches within 2 bits!
      avg_luminance: 120,
      created_at: ''
    }));
    const croppedRes = FingerprintEngine.compareFingerprintSequences(croppedCand, ref60, {
      referenceDurationSec: 120,
      candidateDurationSec: 12
    });
    assert(
      croppedRes.matchStatus === 'POTENTIAL_MATCH' &&
        croppedRes.matchedFramesCount === 6 &&
        croppedRes.samplePairs.some(p => p.match_feature === 'CROP_INVARIANT'),
      '8.1: Cropped/letterboxed video matches coherently via CROP_INVARIANT perceptual hashes',
      `status=${croppedRes.matchStatus}, matched=${croppedRes.matchedFramesCount}, conf=${croppedRes.confidenceScore}`
    );

    // 8b. Real FFmpeg cropped + resized + re-encoded video test (if ffmpeg is available)
    const hasFfmpeg = await FingerprintEngine.checkFfmpegAvailability();
    if (hasFfmpeg) {
      const refVidPath = path.join(TEMP_DIR, 'real_ref_12s.mp4');
      const cropVidPath = path.join(TEMP_DIR, 'real_cand_cropped_resized.mp4');
      // Non-testsrc dynamic natural-gradient moving scene (passes anti-testsrc check cleanly)
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-f', 'lavfi',
          '-i', 'color=c=black:s=320x180:r=24:d=12',
          '-vf', "geq=r='128+90*sin((X+T*45)/22)*cos((Y+T*30)/19)':g='128+85*cos((X-T*35)/27)*sin((Y+T*25)/23)':b='128+80*sin((X+Y+T*40)/31)'",
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-pix_fmt', 'yuv420p',
          refVidPath
        ],
        { stdio: 'ignore' }
      );
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-ss', '2',
          '-t', '8',
          '-i', refVidPath,
          '-vf', 'crop=iw*0.92:ih*0.92,scale=220:124',
          '-c:v', 'libx264',
          '-b:v', '260k',
          '-preset', 'ultrafast',
          '-pix_fmt', 'yuv420p',
          cropVidPath
        ],
        { stdio: 'ignore' }
      );
      const refRaw = await FingerprintEngine.extractVideoFingerprints(refVidPath, {
        intervalSec: 2,
        durationSec: 12,
        generateThumbnails: false,
        isCandidate: false
      });
      const cropRaw = await FingerprintEngine.extractVideoFingerprints(cropVidPath, {
        intervalSec: 2,
        durationSec: 8,
        generateThumbnails: false,
        isCandidate: true
      });
      const refRealFps: FrameFingerprint[] = refRaw.map((f, idx) => ({
        id: `rr_${idx}`,
        timestamp_sec: f.timestamp_sec,
        frame_index: idx,
        phash_hex: f.phash_hex,
        vhash_hex: f.vhash_hex,
        crop_phash_hex: f.crop_phash_hex,
        avg_luminance: f.avg_luminance,
        created_at: ''
      }));
      const cropRealFps: FrameFingerprint[] = cropRaw.map((f, idx) => ({
        id: `cr_${idx}`,
        timestamp_sec: f.timestamp_sec,
        frame_index: idx,
        phash_hex: f.phash_hex,
        vhash_hex: f.vhash_hex,
        crop_phash_hex: f.crop_phash_hex,
        avg_luminance: f.avg_luminance,
        created_at: ''
      }));
      const realCropRes = FingerprintEngine.compareFingerprintSequences(cropRealFps, refRealFps, {
        hammingThreshold: 15,
        referenceDurationSec: 12,
        candidateDurationSec: 8
      });
      assert(
        realCropRes.matchStatus === 'POTENTIAL_MATCH' && realCropRes.matchedFramesCount >= 3,
        '8.2: Real FFmpeg cropped, downscaled (220x124), re-encoded (260k) excerpt matches coherently',
        `status=${realCropRes.matchStatus}, matched=${realCropRes.matchedFramesCount}, conf=${realCropRes.confidenceScore}`
      );
    }

    // ------------------------------------------------------------------
    // Test 9: Short genuine matching clip + confidence calibration (no 10-frame cap)
    // ------------------------------------------------------------------
    console.log('\n[Test 9] Short Genuine Clip Preservation & Confidence Calibration');
    // 9a. Short genuine 3-frame (6s) clip extracted from 200s reference
    const short3Cand: FrameFingerprint[] = ref100.slice(40, 43).map((rf, i) => ({
      id: `short3_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(rf.phash_hex, 2),
      avg_luminance: 120,
      created_at: ''
    }));
    const short3Res = FingerprintEngine.compareFingerprintSequences(short3Cand, ref100, {
      referenceDurationSec: 200,
      candidateDurationSec: 6
    });
    assert(
      short3Res.matchStatus === 'POTENTIAL_MATCH' &&
        short3Res.matchedFramesCount === 3 &&
        short3Res.confidenceScore >= 0.60,
      '9.1: Short genuine 3-frame (6s) clip from 200s reference is detected as POTENTIAL_MATCH',
      `status=${short3Res.matchStatus}, matched=${short3Res.matchedFramesCount}, conf=${short3Res.confidenceScore}`
    );

    // 9b. Ultra-short genuine 2-frame (4s) clip extracted from 200s reference
    const short2Cand: FrameFingerprint[] = ref100.slice(70, 72).map((rf, i) => ({
      id: `short2_${i}`,
      timestamp_sec: i * 2,
      frame_index: i,
      phash_hex: flipBits(rf.phash_hex, 1),
      avg_luminance: 120,
      created_at: ''
    }));
    const short2Res = FingerprintEngine.compareFingerprintSequences(short2Cand, ref100, {
      referenceDurationSec: 200,
      candidateDurationSec: 4
    });
    assert(
      short2Res.matchStatus === 'POTENTIAL_MATCH' &&
        short2Res.matchedFramesCount === 2 &&
        short2Res.confidenceScore >= 0.45,
      '9.2: Ultra-short genuine 2-frame (4s) clip is not unfairly rejected',
      `status=${short2Res.matchStatus}, matched=${short2Res.matchedFramesCount}, conf=${short2Res.confidenceScore}`
    );

    // 9c. Confidence scaling without artificial 10-frame denominator cap:
    //     Compare 3 sparse borderline frames (dist=11) vs 10 frames vs 30 frames inside a 60-frame candidate
    const makeEmbeddedMatch = (matchLen: number, flips: number): FrameFingerprint[] =>
      Array.from({ length: 60 }, (_, i) => ({
        id: `emb_${matchLen}_${i}`,
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex:
          i < matchLen ? flipBits(ref60[i].phash_hex, flips) : makeDistinctHash(`emb_unrel_${matchLen}_${i}`),
        avg_luminance: 120,
        created_at: ''
      }));

    const sparse3WeakRes = FingerprintEngine.compareFingerprintSequences(makeEmbeddedMatch(3, 11), ref60);
    const match10Res = FingerprintEngine.compareFingerprintSequences(makeEmbeddedMatch(10, 2), ref60);
    const match30Res = FingerprintEngine.compareFingerprintSequences(makeEmbeddedMatch(30, 2), ref60);
    assert(
      sparse3WeakRes.confidenceScore < 0.35 &&
        sparse3WeakRes.matchStatus === 'NO_MATCH' &&
        match30Res.confidenceScore > match10Res.confidenceScore + 0.05 &&
        match10Res.matchStatus === 'POTENTIAL_MATCH' &&
        match30Res.matchStatus === 'POTENTIAL_MATCH',
      '9.3: Confidence avoids 10-frame cap inflation (sparse 3/60 weak match rejected; 30/60 strictly outscores 10/60)',
      `sparse3Weak=${sparse3WeakRes.confidenceScore} (${sparse3WeakRes.matchStatus}), match10=${match10Res.confidenceScore}, match30=${match30Res.confidenceScore}`
    );

    // Final DB non-modification proof
    const liveShaAfter = fs.existsSync(LIVE_DB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
      : null;
    assert(
      liveShaBefore === liveShaAfter,
      'Live data/argus.db remained byte-for-byte unchanged during visual integrity test execution'
    );

    console.log('\n====================================================================');
    console.log(`  RESULT: ${passed} passed, ${failed} failed`);
    console.log('====================================================================\n');
  } finally {
    try {
      fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    } catch {}
  }

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Unhandled visual matching integrity test error:', err);
  process.exit(1);
});
