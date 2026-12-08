/**
 * SPECTRA Phase A1, Priority 3C — Multimodal Temporal Alignment & Audio Override Safeguards Tests
 *
 * Strictly isolated regression suite covering all 10 Priority 3C scenarios:
 *  1. Genuine aligned visual and audio full-copy match
 *  2. Genuine shifted partial excerpt with aligned offsets
 *  3. Genuine edited compilation with multiple valid offset pairs (including mismatched primary segments)
 *  4. Contradictory visual/audio offsets (never MULTIMODAL, 0 bonus, diagnostic warning, independent verdict)
 *  5. Weak visual evidence NOT pushed over 0.45 threshold by multimodal bonus
 *  6. Strong independent visual-only match (unrelated audio)
 *  7. Strong independent audio-only match when video is genuinely unavailable
 *  8. Weak audio evidence blocked from overriding contradictory decoded video (vs allowed when video unavailable)
 *  9. Identity conflict with an apparent audio match (both contradictory video & unavailable video)
 * 10. Missing audio without penalising a valid visual match
 *
 * Strictly isolated: never writes to data/argus.db.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { AudioFingerprint, CandidateItem, FrameFingerprint, ReferenceItem } from '../types.js';

const LIVE_DB_PATH = path.resolve(process.cwd(), 'data', 'argus.db');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `spectra_p3c_mm_${process.pid}_`));
process.env.SPECTRA_DB_PATH = path.join(TEMP_DIR, 'multimodal_test.db');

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

function makeDistinctHash(seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest();
  let hex = digest.subarray(0, 8).toString('hex');
  const val = BigInt(`0x${hex}`);
  let bits = 0;
  for (let b = 0n; b < 64n; b++) {
    if ((val >> b) & 1n) bits++;
  }
  if (bits < 22 || bits > 42) {
    hex = (val ^ 0xa5a55a5aa5a55a5an).toString(16).padStart(16, '0');
  }
  return hex;
}

function flipBits(hex: string, numBits: number, startBit = 0): string {
  let val = BigInt(`0x${hex.padStart(16, '0')}`);
  for (let i = 0; i < numBits; i++) {
    val ^= 1n << BigInt((startBit + i * 5) % 64);
  }
  return val.toString(16).padStart(16, '0');
}

function makeRefFrames(count: number, stepSec = 2, prefix = 'ref_v'): FrameFingerprint[] {
  return Array.from({ length: count }, (_, idx) => {
    const h = makeDistinctHash(`${prefix}_frame_${idx}`);
    return {
      id: `${prefix}_${idx}`,
      reference_id: 'ref_mm_test',
      timestamp_sec: idx * stepSec,
      frame_index: idx,
      phash_hex: h,
      crop_phash_hex: h,
      avg_luminance: 120,
      created_at: ''
    };
  });
}

function makeCandFrame(
  frameIndex: number,
  timestampSec: number,
  phashHex: string
): FrameFingerprint {
  return {
    id: `cand_v_${frameIndex}`,
    candidate_id: 'cand_mm_test',
    timestamp_sec: timestampSec,
    frame_index: frameIndex,
    phash_hex: phashHex,
    crop_phash_hex: phashHex,
    avg_luminance: 120,
    thumbnail_path: `/thumbnails/cand_mm_frame_${frameIndex}.jpg`,
    created_at: ''
  };
}

function makeRefAudio(count: number, segDur = 2, prefix = 'ref_a'): AudioFingerprint[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}_${idx}`,
    reference_id: 'ref_mm_test',
    timestamp_sec: idx * segDur,
    frame_index: idx,
    segment_duration_sec: segDur,
    audio_phash_hex: makeDistinctHash(`${prefix}_audio_${idx}`),
    rms_energy: 2600,
    spectral_peaks: 95,
    audio_codec: 'aac',
    sample_rate: 8000,
    created_at: ''
  }));
}

function makeCandAudio(
  frameIndex: number,
  timestampSec: number,
  hashHex: string,
  segDur = 2
): AudioFingerprint {
  return {
    id: `cand_a_${frameIndex}`,
    candidate_id: 'cand_mm_test',
    timestamp_sec: timestampSec,
    frame_index: frameIndex,
    segment_duration_sec: segDur,
    audio_phash_hex: hashHex,
    rms_energy: 2500,
    spectral_peaks: 90,
    audio_codec: 'aac',
    sample_rate: 8000,
    created_at: ''
  };
}

function makeReference(): ReferenceItem {
  return {
    id: 'ref_mm_test',
    title: 'Taylor Swift - Patient Zero',
    rights_holder: 'Republic Records',
    asset_type: 'VOD_FEATURE',
    duration_sec: 120,
    resolution: '1920x1080',
    fps: 24,
    codec: 'h264',
    source_type: 'UPLOAD',
    platform: 'Official Master',
    source_url: 'https://master.example/patient-zero.mp4',
    status: 'FINGERPRINTED',
    provenance_sha256: '0000000000000000000000000000000000000000000000000000000000000000',
    fingerprint_count: 60,
    created_at: new Date().toISOString()
  };
}

function makeCandidate(overrides: Partial<CandidateItem> = {}): CandidateItem {
  return {
    id: 'cand_mm_test',
    reference_id: 'ref_mm_test',
    source_url: 'https://streams.example/watch/patient-zero-full.mp4',
    domain: 'streams.example',
    platform: 'Direct Stream',
    discovered_title: 'Taylor Swift - Patient Zero Official Video',
    discovery_provider: 'PUBLIC_PLATFORMS',
    discovered_at: new Date().toISOString(),
    reachability_code: 200,
    reachability_latency_ms: 120,
    media_type: 'MP4',
    media_duration_sec: 120,
    is_live_stream: false,
    pipeline_status: 'ANALYZED',
    acquisition_status: 'ACQUIRED',
    ...overrides
  };
}

async function runTests() {
  const { FingerprintEngine } = await import('../engine/fingerprint.js');
  const reference = makeReference();
  const refV60 = makeRefFrames(60, 2, 'p3c_ref_v');
  const refA60 = makeRefAudio(60, 2, 'p3c_ref_a');

  console.log('\n====================================================================');
  console.log('  PHASE A1 PRIORITY 3C — MULTIMODAL ALIGNMENT & AUDIO OVERRIDE SUITE');
  console.log('====================================================================');

  try {
    // ------------------------------------------------------------------
    // TEST 1: Genuine aligned visual and audio full-copy match
    // ------------------------------------------------------------------
    console.log('\n[Test 1] Genuine aligned visual and audio full-copy match');
    {
      const refV25 = refV60.slice(0, 25);
      const refA25 = refA60.slice(0, 25);
      const candV = refV25.map((r, i) => makeCandFrame(i, r.timestamp_sec, flipBits(r.phash_hex, i % 3, i)));
      const candA = refA25.map((r, i) => makeCandAudio(i, r.timestamp_sec, flipBits(r.audio_phash_hex, i % 3, i)));

      const comp = FingerprintEngine.compareFingerprintSequences(candV, refV25, {
        referenceDurationSec: 50,
        candidateDurationSec: 50,
        candidateAudioFps: candA,
        referenceAudioFps: refA25,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 50 }),
        reference,
        candidateFps: candV,
        referenceFps: refV25,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      assert(
        comp.matchStatus === 'POTENTIAL_MATCH' &&
          comp.matchClassification === 'FULL_COPY' &&
          comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
          comp.audioMatch?.multimodal_alignment_status === 'ALIGNED' &&
          comp.audioMatch?.multimodal_bonus_applied === 0.08 &&
          comp.audioMatch?.visual_only_is_match === true &&
          !comp.audioMatch?.multimodal_alignment_warning &&
          comp.confidenceScore >= 0.95 &&
          assess.overallAssessment === 'MATCH_FOUND',
        '1.1: Full aligned copy earns MULTIMODAL, ALIGNED, +0.08 bonus, FULL_COPY, and MATCH_FOUND',
        `status=${comp.matchStatus}, cls=${comp.matchClassification}, mod=${comp.audioMatch?.verification_modality}, align=${comp.audioMatch?.multimodal_alignment_status}, bonus=${comp.audioMatch?.multimodal_bonus_applied}, conf=${comp.confidenceScore}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 2: Genuine shifted partial excerpt with aligned offsets
    // ------------------------------------------------------------------
    console.log('\n[Test 2] Genuine shifted partial excerpt with aligned offsets');
    {
      // Candidate (16s, 8 frames) matches ref [30s..44s] -> offset = -30s (audio slightly jittered by +2s -> offset -28s, within 6s tolerance)
      const candV = Array.from({ length: 8 }, (_, i) =>
        makeCandFrame(i, i * 2, flipBits(refV60[15 + i].phash_hex, 2, i))
      );
      const candA = Array.from({ length: 8 }, (_, i) =>
        makeCandAudio(i, i * 2 + 2, flipBits(refA60[15 + i].audio_phash_hex, 2, i))
      );

      const comp = FingerprintEngine.compareFingerprintSequences(candV, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 16,
        candidateAudioFps: candA,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 16 }),
        reference,
        candidateFps: candV,
        referenceFps: refV60,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      const rawVis = comp.audioMatch?.visual_only_confidence_score ?? 0;
      assert(
        comp.matchStatus === 'POTENTIAL_MATCH' &&
          comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
          comp.audioMatch?.multimodal_alignment_status === 'ALIGNED' &&
          comp.audioMatch?.multimodal_bonus_applied === 0.08 &&
          rawVis >= 0.45 &&
          comp.confidenceScore >= Number(Math.min(0.99, rawVis + 0.08).toFixed(4)) &&
          Math.abs(comp.temporalOffsetSec - -30) <= 1 &&
          assess.overallAssessment === 'MATCH_FOUND',
        '2.1: Shifted partial excerpt (visual -30s, audio -28s, diff 2s <= 6s) aligns as MULTIMODAL with +0.08 bonus',
        `mod=${comp.audioMatch?.verification_modality}, align=${comp.audioMatch?.multimodal_alignment_status}, rawVis=${rawVis}, conf=${comp.confidenceScore}, vOff=${comp.temporalOffsetSec}, aOff=${comp.audioMatch?.best_temporal_offset_sec}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 3: Genuine edited compilation with multiple valid offset pairs
    // ------------------------------------------------------------------
    console.log('\n[Test 3] Genuine edited compilation with multiple valid offset pairs');
    {
      // Segment 1: cand [0..10s] -> ref [60..70s] (offset -60s): 6 visual frames, 4 audio segments
      // Gap: cand [12..22s] unrelated filler
      // Segment 2: cand [24..34s] -> ref [10..20s] (offset +14s): 4 visual frames, 6 audio segments
      // Note: Primary visual segment is Seg 1 (-60s), while primary audio segment is Seg 2 (+14s)!
      // Segment-level pairing must align BOTH pairs without collapsing them into one offset cluster.
      const candV: FrameFingerprint[] = [
        ...Array.from({ length: 6 }, (_, i) =>
          makeCandFrame(i, i * 2, flipBits(refV60[30 + i].phash_hex, 2, i))
        ),
        ...Array.from({ length: 6 }, (_, i) =>
          makeCandFrame(6 + i, (6 + i) * 2, makeDistinctHash(`p3c_comp_vgap_${i}`))
        ),
        ...Array.from({ length: 4 }, (_, i) =>
          makeCandFrame(12 + i, (12 + i) * 2, flipBits(refV60[5 + i].phash_hex, 2, i + 10))
        )
      ];
      const candA: AudioFingerprint[] = [
        ...Array.from({ length: 4 }, (_, i) =>
          makeCandAudio(i, i * 2, flipBits(refA60[30 + i].audio_phash_hex, 2, i))
        ),
        ...Array.from({ length: 8 }, (_, i) =>
          makeCandAudio(4 + i, (4 + i) * 2, makeDistinctHash(`p3c_comp_agap_${i}`))
        ),
        ...Array.from({ length: 6 }, (_, i) =>
          makeCandAudio(12 + i, (12 + i) * 2, flipBits(refA60[5 + i].audio_phash_hex, 2, i + 20))
        )
      ];

      const comp = FingerprintEngine.compareFingerprintSequences(candV, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 36,
        candidateAudioFps: candA,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 36 }),
        reference,
        candidateFps: candV,
        referenceFps: refV60,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      const alignedPairs = comp.audioMatch?.multimodal_aligned_segment_pairs || [];
      assert(
        comp.matchStatus === 'POTENTIAL_MATCH' &&
          comp.matchClassification === 'EDITED_CLIP' &&
          comp.coverageMetrics.matched_segments.length === 2 &&
          (comp.audioMatch?.matched_audio_segments?.length ?? 0) === 2 &&
          comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
          comp.audioMatch?.multimodal_alignment_status === 'ALIGNED' &&
          alignedPairs.length === 2 &&
          comp.audioMatch?.multimodal_bonus_applied === 0.08 &&
          assess.overallAssessment === 'MATCH_FOUND',
        '3.1: Multi-segment edited compilation aligns BOTH distinct offset pairs (-60s & +14s) even when primary visual/audio segments differ',
        `cls=${comp.matchClassification}, vSegs=${comp.coverageMetrics.matched_segments.length}, aSegs=${comp.audioMatch?.matched_audio_segments?.length}, aligned=${alignedPairs.length}, mod=${comp.audioMatch?.verification_modality}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 4: Contradictory visual/audio offsets
    // ------------------------------------------------------------------
    console.log('\n[Test 4] Contradictory visual/audio offsets');
    {
      // 4.1: Visual matches cand [0..18s] -> ref [0..18s] (offset 0s), Audio matches cand [0..18s] -> ref [60..78s] (offset -60s)
      const candV = Array.from({ length: 10 }, (_, i) =>
        makeCandFrame(i, i * 2, flipBits(refV60[i].phash_hex, 2, i))
      );
      const candA = Array.from({ length: 10 }, (_, i) =>
        makeCandAudio(i, i * 2, flipBits(refA60[30 + i].audio_phash_hex, 2, i))
      );

      const comp = FingerprintEngine.compareFingerprintSequences(candV, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 20,
        candidateAudioFps: candA,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 20 }),
        reference,
        candidateFps: candV,
        referenceFps: refV60,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      const rawVis = comp.audioMatch?.visual_only_confidence_score ?? -1;
      assert(
        comp.audioMatch?.verification_modality !== 'MULTIMODAL' &&
          comp.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
          comp.audioMatch?.multimodal_alignment_status === 'OFFSET_CONFLICT' &&
          comp.audioMatch?.multimodal_bonus_applied === 0 &&
          comp.confidenceScore === rawVis &&
          Boolean(comp.audioMatch?.multimodal_alignment_warning) &&
          assess.uncertaintyReasons.some(r => /alignment conflict/i.test(r)) &&
          assess.overallAssessment === 'MATCH_FOUND',
        '4.1: Divergent visual (0s) vs audio (-60s) offsets are NEVER labelled MULTIMODAL, receive 0 bonus, record alignment conflict warning, and score purely from independent visual evidence',
        `mod=${comp.audioMatch?.verification_modality}, align=${comp.audioMatch?.multimodal_alignment_status}, bonus=${comp.audioMatch?.multimodal_bonus_applied}, conf=${comp.confidenceScore}, rawVis=${rawVis}, assess=${assess.overallAssessment}`
      );

      // 4.2: Unrelated distant segments at the same nominal offset (visual at 0..10s, audio at 90..100s in a 120s clip) must NOT be forced into one alignment pair
      const candVDistant: FrameFingerprint[] = Array.from({ length: 60 }, (_, i) =>
        i < 6
          ? makeCandFrame(i, i * 2, flipBits(refV60[i].phash_hex, 2, i))
          : makeCandFrame(i, i * 2, makeDistinctHash(`p3c_dist_v_${i}`))
      );
      const candADistant: AudioFingerprint[] = Array.from({ length: 60 }, (_, i) =>
        i >= 45 && i < 51
          ? makeCandAudio(i, i * 2, flipBits(refA60[i].audio_phash_hex, 2, i))
          : makeCandAudio(i, i * 2, makeDistinctHash(`p3c_dist_a_${i}`))
      );
      const compDistant = FingerprintEngine.compareFingerprintSequences(candVDistant, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 120,
        candidateAudioFps: candADistant,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      assert(
        compDistant.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
          compDistant.audioMatch?.multimodal_alignment_status === 'OFFSET_CONFLICT' &&
          compDistant.audioMatch?.multimodal_bonus_applied === 0,
        '4.2: Non-overlapping distant visual [0..10s] and audio [90..100s] segments are NOT forced into a single MULTIMODAL alignment cluster',
        `mod=${compDistant.audioMatch?.verification_modality}, align=${compDistant.audioMatch?.multimodal_alignment_status}, bonus=${compDistant.audioMatch?.multimodal_bonus_applied}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 5: Weak visual evidence NOT elevated by a multimodal bonus
    // ------------------------------------------------------------------
    console.log('\n[Test 5] Weak visual evidence NOT elevated by a multimodal bonus');
    {
      // Construct a 60-frame candidate where 5 frames match at offset 0s with moderate distance (7 bits)
      // so rawVisualConfidence lands in the exact danger zone [0.38, 0.449] where the old +0.08 bonus
      // would have pushed it over the 0.45 visual-only threshold!
      // Pair with an aligned 4-segment audio match at offset 0s (conf ~0.40, below indisputable override).
      const candVWeak: FrameFingerprint[] = Array.from({ length: 60 }, (_, i) =>
        i >= 10 && i < 15
          ? makeCandFrame(i, i * 2, flipBits(refV60[i].phash_hex, 7, i))
          : makeCandFrame(i, i * 2, makeDistinctHash(`p3c_weakv_${i}`))
      );
      const candAMod: AudioFingerprint[] = Array.from({ length: 60 }, (_, i) =>
        i >= 10 && i < 14
          ? makeCandAudio(i, i * 2, flipBits(refA60[i].audio_phash_hex, 5, i))
          : makeCandAudio(i, i * 2, makeDistinctHash(`p3c_mod_a_${i}`))
      );

      const comp = FingerprintEngine.compareFingerprintSequences(candVWeak, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 120,
        candidateAudioFps: candAMod,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 120 }),
        reference,
        candidateFps: candVWeak,
        referenceFps: refV60,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      const rawVis = comp.audioMatch?.visual_only_confidence_score ?? -1;
      assert(
        rawVis >= 0.38 &&
          rawVis < 0.45 &&
          rawVis + 0.08 >= 0.45 &&
          comp.audioMatch?.visual_only_is_match === false &&
          comp.audioMatch?.multimodal_bonus_applied === 0 &&
          comp.audioMatch?.verification_modality !== 'MULTIMODAL' &&
          comp.confidenceScore === rawVis &&
          comp.matchStatus === 'NO_MATCH' &&
          assess.overallAssessment !== 'MATCH_FOUND',
        '5.1: Weak visual evidence in [0.38, 0.45) is evaluated BEFORE bonus, receives 0 multimodal bonus, and is NOT elevated over 0.45 or labelled MULTIMODAL',
        `rawVis=${rawVis}, visIsMatch=${comp.audioMatch?.visual_only_is_match}, bonus=${comp.audioMatch?.multimodal_bonus_applied}, mod=${comp.audioMatch?.verification_modality}, conf=${comp.confidenceScore}, status=${comp.matchStatus}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 6: Strong independent visual-only match
    // ------------------------------------------------------------------
    console.log('\n[Test 6] Strong independent visual-only match (unrelated audio)');
    {
      const refV20 = refV60.slice(0, 20);
      const refA20 = refA60.slice(0, 20);
      const candV = refV20.map((r, i) => makeCandFrame(i, r.timestamp_sec, flipBits(r.phash_hex, 2, i)));
      const candAUnrelated = Array.from({ length: 20 }, (_, i) =>
        makeCandAudio(i, i * 2, makeDistinctHash(`p3c_unrelated_audio_${i}`))
      );

      const comp = FingerprintEngine.compareFingerprintSequences(candV, refV20, {
        referenceDurationSec: 40,
        candidateDurationSec: 40,
        candidateAudioFps: candAUnrelated,
        referenceAudioFps: refA20,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 40 }),
        reference,
        candidateFps: candV,
        referenceFps: refV20,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      assert(
        comp.matchStatus === 'POTENTIAL_MATCH' &&
          comp.audioMatch?.audio_match_status === 'NO_MATCH' &&
          comp.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
          comp.audioMatch?.multimodal_alignment_status === 'VISUAL_ONLY' &&
          comp.audioMatch?.multimodal_bonus_applied === 0 &&
          comp.confidenceScore >= 0.85 &&
          assess.overallAssessment === 'MATCH_FOUND',
        '6.1: Strong independent visual match succeeds as VISUAL_ONLY even when audio track does not match',
        `status=${comp.matchStatus}, aStatus=${comp.audioMatch?.audio_match_status}, mod=${comp.audioMatch?.verification_modality}, conf=${comp.confidenceScore}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 7: Strong independent audio-only match when video is unavailable
    // ------------------------------------------------------------------
    console.log('\n[Test 7] Strong independent audio-only match when video is unavailable');
    {
      const candA = Array.from({ length: 10 }, (_, i) =>
        makeCandAudio(i, i * 2, flipBits(refA60[10 + i].audio_phash_hex, 2, i))
      );

      const comp = FingerprintEngine.compareFingerprintSequences([], refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 20,
        candidateAudioFps: candA,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 20 }),
        reference,
        candidateFps: [],
        referenceFps: refV60,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      assert(
        comp.matchStatus === 'POTENTIAL_MATCH' &&
          comp.audioMatch?.audio_match_status === 'MATCHED' &&
          comp.audioMatch?.verification_modality === 'AUDIO_ONLY' &&
          comp.audioMatch?.multimodal_alignment_status === 'AUDIO_ONLY' &&
          comp.confidenceScore >= 0.65 &&
          Math.abs(comp.temporalOffsetSec - -20) <= 1 &&
          assess.overallAssessment === 'MATCH_FOUND',
        '7.1: Strong coherent audio match with unavailable video (0 cand frames) is preserved as AUDIO_ONLY / MATCH_FOUND',
        `status=${comp.matchStatus}, mod=${comp.audioMatch?.verification_modality}, conf=${comp.confidenceScore}, offset=${comp.temporalOffsetSec}, assess=${assess.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 8: Weak audio attempting to override contradictory visual evidence
    //         (and contrast with unavailable video)
    // ------------------------------------------------------------------
    console.log('\n[Test 8] Weak/borderline audio blocked against contradictory decoded video');
    {
      // 3-segment tight audio clip (6s, conf ~0.58) — sufficient when video is genuinely unavailable,
      // but MUST NOT override 20 contradictory decoded video frames!
      const candABorderline = Array.from({ length: 3 }, (_, i) =>
        makeCandAudio(i, i * 2, flipBits(refA60[10 + i].audio_phash_hex, 2, i))
      );
      const candVContradictory = Array.from({ length: 20 }, (_, i) =>
        makeCandFrame(i, i * 2, makeDistinctHash(`p3c_contradictory_v_${i}`))
      );

      // 8.1: Contradictory decoded video present -> BLOCKED
      const compContradictory = FingerprintEngine.compareFingerprintSequences(candVContradictory, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 40,
        candidateAudioFps: candABorderline,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assessContradictory = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 40 }),
        reference,
        candidateFps: candVContradictory,
        referenceFps: refV60,
        visualSimilarityScore: compContradictory.visualSimilarityScore,
        matchedFramesCount: compContradictory.matchedFramesCount,
        minHammingDist: compContradictory.minHammingDist,
        confidenceScore: compContradictory.confidenceScore,
        audioMatch: compContradictory.audioMatch
      });

      assert(
        compContradictory.matchStatus === 'NO_MATCH' &&
          compContradictory.confidenceScore === 0 &&
          compContradictory.audioMatch?.verification_modality === 'NONE' &&
          Boolean(compContradictory.audioMatch?.multimodal_alignment_warning) &&
          assessContradictory.overallAssessment === 'NO_MATCH_FOUND',
        '8.1: 3-segment audio (conf ~0.58) is BLOCKED from overriding 20 contradictory decoded video frames (NO_MATCH / NO_MATCH_FOUND)',
        `status=${compContradictory.matchStatus}, conf=${compContradictory.confidenceScore}, aConf=${compContradictory.audioMatch?.audio_confidence_score}, mod=${compContradictory.audioMatch?.verification_modality}, assess=${assessContradictory.overallAssessment}`
      );

      // 8.2: Exact same 3-segment audio when video is genuinely unavailable -> ALLOWED
      const compUnavailable = FingerprintEngine.compareFingerprintSequences([], refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 6,
        candidateAudioFps: candABorderline,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assessUnavailable = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 6 }),
        reference,
        candidateFps: [],
        referenceFps: refV60,
        visualSimilarityScore: compUnavailable.visualSimilarityScore,
        matchedFramesCount: compUnavailable.matchedFramesCount,
        minHammingDist: compUnavailable.minHammingDist,
        confidenceScore: compUnavailable.confidenceScore,
        audioMatch: compUnavailable.audioMatch
      });

      assert(
        compUnavailable.matchStatus === 'POTENTIAL_MATCH' &&
          compUnavailable.audioMatch?.verification_modality === 'AUDIO_ONLY' &&
          assessUnavailable.overallAssessment === 'MATCH_FOUND',
        '8.2: Exact same 3-segment audio IS accepted as AUDIO_ONLY / MATCH_FOUND when video is genuinely unavailable (clear distinction)',
        `status=${compUnavailable.matchStatus}, mod=${compUnavailable.audioMatch?.verification_modality}, conf=${compUnavailable.confidenceScore}, assess=${assessUnavailable.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 9: Identity conflict with an apparent audio match
    // ------------------------------------------------------------------
    console.log('\n[Test 9] Identity conflict with an apparent audio match');
    {
      const unrelatedCandidate = makeCandidate({
        source_url: 'https://news.example/cooking-show-episode-12-pasta-recipe',
        domain: 'news.example',
        discovered_title: 'Gordon Ramsay Cooking Masterclass Season 4 Episode 12 Pasta Recipe',
        media_duration_sec: 40
      });

      // 9.1: Apparent audio match (4 segs, conf ~0.59) + contradictory decoded video + UNRELATED_CONTENT identity conflict -> NO_MATCH_FOUND
      const candVUnrelated = Array.from({ length: 20 }, (_, i) =>
        makeCandFrame(i, i * 2, makeDistinctHash(`p3c_id_conflict_v_${i}`))
      );
      const candA4 = Array.from({ length: 20 }, (_, i) =>
        i < 4
          ? makeCandAudio(i, i * 2, flipBits(refA60[i].audio_phash_hex, 2, i))
          : makeCandAudio(i, i * 2, makeDistinctHash(`p3c_id_conflict_a_${i}`))
      );
      const compIdMod = FingerprintEngine.compareFingerprintSequences(candVUnrelated, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 40,
        candidateAudioFps: candA4,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assessIdMod = FingerprintEngine.assessMetadataAndContext({
        candidate: unrelatedCandidate,
        reference,
        verifiedPageTitle: unrelatedCandidate.discovered_title,
        candidateFps: candVUnrelated,
        referenceFps: refV60,
        visualSimilarityScore: compIdMod.visualSimilarityScore,
        matchedFramesCount: compIdMod.matchedFramesCount,
        minHammingDist: compIdMod.minHammingDist,
        confidenceScore: compIdMod.confidenceScore,
        audioMatch: compIdMod.audioMatch
      });

      assert(
        assessIdMod.overallAssessment === 'NO_MATCH_FOUND',
        '9.1: Identity conflict + contradictory decoded video + moderate audio match is rejected as NO_MATCH_FOUND',
        `assess=${assessIdMod.overallAssessment}, aConf=${compIdMod.audioMatch?.audio_confidence_score}`
      );

      // 9.2: Strong sustained apparent audio match (12 segs, conf > 0.80) + UNRELATED_CONTENT identity conflict -> NEVER auto-confirmed MATCH_FOUND (held at POSSIBLE_MATCH)
      const candAStrong = Array.from({ length: 12 }, (_, i) =>
        makeCandAudio(i, i * 2, flipBits(refA60[i].audio_phash_hex, 2, i))
      );
      const compIdStrongNoVideo = FingerprintEngine.compareFingerprintSequences([], refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 24,
        candidateAudioFps: candAStrong,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assessIdStrongNoVideo = FingerprintEngine.assessMetadataAndContext({
        candidate: { ...unrelatedCandidate, media_duration_sec: 24 },
        reference,
        verifiedPageTitle: unrelatedCandidate.discovered_title,
        candidateFps: [],
        referenceFps: refV60,
        visualSimilarityScore: compIdStrongNoVideo.visualSimilarityScore,
        matchedFramesCount: compIdStrongNoVideo.matchedFramesCount,
        minHammingDist: compIdStrongNoVideo.minHammingDist,
        confidenceScore: compIdStrongNoVideo.confidenceScore,
        audioMatch: compIdStrongNoVideo.audioMatch
      });

      const compIdStrongContradictoryV = FingerprintEngine.compareFingerprintSequences(candVUnrelated, refV60, {
        referenceDurationSec: 120,
        candidateDurationSec: 40,
        candidateAudioFps: candAStrong,
        referenceAudioFps: refA60,
        audioSourceStatus: 'EXTRACTED'
      });
      const assessIdStrongContradictoryV = FingerprintEngine.assessMetadataAndContext({
        candidate: unrelatedCandidate,
        reference,
        verifiedPageTitle: unrelatedCandidate.discovered_title,
        candidateFps: candVUnrelated,
        referenceFps: refV60,
        visualSimilarityScore: compIdStrongContradictoryV.visualSimilarityScore,
        matchedFramesCount: compIdStrongContradictoryV.matchedFramesCount,
        minHammingDist: compIdStrongContradictoryV.minHammingDist,
        confidenceScore: compIdStrongContradictoryV.confidenceScore,
        audioMatch: compIdStrongContradictoryV.audioMatch
      });

      assert(
        assessIdStrongNoVideo.overallAssessment === 'POSSIBLE_MATCH' &&
          assessIdStrongContradictoryV.overallAssessment === 'POSSIBLE_MATCH' &&
          assessIdStrongNoVideo.uncertaintyReasons.some(r => /identity/i.test(r)) &&
          assessIdStrongContradictoryV.uncertaintyReasons.some(r => /identity/i.test(r)),
        '9.2: Even sustained strong audio match (>=0.80) under identity conflict is held at POSSIBLE_MATCH (NEVER auto-confirmed MATCH_FOUND)',
        `noVideo=${assessIdStrongNoVideo.overallAssessment}, contradictV=${assessIdStrongContradictoryV.overallAssessment}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 10: Missing audio without penalising a valid visual match
    // ------------------------------------------------------------------
    console.log('\n[Test 10] Missing audio without penalising a valid visual match');
    {
      const refV20 = refV60.slice(0, 20);
      const candV = refV20.map((r, i) => makeCandFrame(i, r.timestamp_sec, flipBits(r.phash_hex, 2, i)));

      const compNoAudioOpts = FingerprintEngine.compareFingerprintSequences(candV, refV20, {
        referenceDurationSec: 40,
        candidateDurationSec: 40
      });
      const compMissingStream = FingerprintEngine.compareFingerprintSequences(candV, refV20, {
        referenceDurationSec: 40,
        candidateDurationSec: 40,
        candidateAudioFps: [],
        referenceAudioFps: refA60.slice(0, 20),
        audioSourceStatus: 'NO_AUDIO_STREAM'
      });
      const assessMissingStream = FingerprintEngine.assessMetadataAndContext({
        candidate: makeCandidate({ media_duration_sec: 40 }),
        reference,
        candidateFps: candV,
        referenceFps: refV20,
        visualSimilarityScore: compMissingStream.visualSimilarityScore,
        matchedFramesCount: compMissingStream.matchedFramesCount,
        minHammingDist: compMissingStream.minHammingDist,
        confidenceScore: compMissingStream.confidenceScore,
        audioMatch: compMissingStream.audioMatch
      });

      assert(
        compNoAudioOpts.matchStatus === 'POTENTIAL_MATCH' &&
          compMissingStream.matchStatus === 'POTENTIAL_MATCH' &&
          compNoAudioOpts.confidenceScore === compMissingStream.confidenceScore &&
          compMissingStream.confidenceScore >= 0.85 &&
          compMissingStream.audioMatch?.audio_match_status === 'UNAVAILABLE' &&
          compMissingStream.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
          assessMissingStream.overallAssessment === 'MATCH_FOUND',
        '10.1: Missing audio stream yields identical visual confidence (zero penalty), VISUAL_ONLY modality, and MATCH_FOUND',
        `noOptsConf=${compNoAudioOpts.confidenceScore}, missingConf=${compMissingStream.confidenceScore}, mod=${compMissingStream.audioMatch?.verification_modality}, assess=${assessMissingStream.overallAssessment}`
      );
    }

    // Final live DB immutability verification
    const liveShaAfter = fs.existsSync(LIVE_DB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
      : null;
    assert(
      liveShaBefore === liveShaAfter,
      'Live data/argus.db remained byte-for-byte unchanged during Priority 3C test execution'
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
  console.error('Unhandled Priority 3C test error:', err);
  process.exit(1);
});
