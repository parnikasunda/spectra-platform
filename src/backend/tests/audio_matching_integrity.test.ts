/**
 * SPECTRA Phase A1, Priority 3A + 3B — Audio Matching Integrity Regression Tests
 *
 * Validates:
 * Priority 3A (strict monotonic, non-overlapping, locally contiguous temporal clustering):
 *  1. Genuine full-audio copy
 *  2. Genuine partial excerpt at shifted offset (including dense 0.05s overlapping candidate hops)
 *  3. Multi-segment edited compilation at distinct offsets + scattered noise exclusion
 *  4. Isolated collisions separated by long gaps (elle.com-style false positive rejection)
 *  5. Overlapping candidate windows prevented from double-counting
 *  6. Repeated collisions against a single reference window rejected
 *  7. Backwards, corridor-inverted, zigzagging, and flat timestamps rejected
 *  8. Single-window short-clip loophole removed
 *  9. Tight genuine 2-segment (4s) clip preserved vs weak borderline 2-segment pair
 * 10. Real FFmpeg re-encoded shifted partial audio excerpt end-to-end verification
 *
 * Priority 3B (audio confidence calibration & low-entropy hash filtering):
 * 11. Artificial 0.45 confidence floor removed for weak sparse and borderline short clusters
 * 12. Gradual non-saturating confidence scaling across 3, 5, 10, 15, 30 segments + genuine preservation
 * 13. Low-entropy uninformative audio hashes (extreme popcounts, dual-half collapse, FFmpeg constant sine tone) rejected
 *
 * Strictly isolated: never writes to data/argus.db.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { AudioFingerprint } from '../types.js';

const LIVE_DB_PATH = path.resolve(process.cwd(), 'data', 'argus.db');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `spectra_p3a_audio_${process.pid}_`));
process.env.SPECTRA_DB_PATH = path.join(TEMP_DIR, 'audio_test.db');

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
 * Deterministically produces a well-balanced 64-bit hex hash (popcount near 32)
 * so synthetic audio segments never accidentally collide with one another.
 */
function makeDistinctAudioHash(seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest();
  let hex = digest.subarray(0, 8).toString('hex');
  const val = BigInt(`0x${hex}`);
  let bits = 0;
  for (let b = 0n; b < 64n; b++) {
    if ((val >> b) & 1n) bits++;
  }
  if (bits < 20 || bits > 44) {
    hex = (val ^ 0xa5a55a5aa5a55a5an).toString(16).padStart(16, '0');
  }
  return hex;
}

/**
 * Flips exactly `numBits` deterministic bits across a 64-bit hex audio hash.
 */
function flipBits(hex: string, numBits: number, startBit = 0): string {
  let val = BigInt(`0x${hex.padStart(16, '0')}`);
  for (let i = 0; i < numBits; i++) {
    val ^= 1n << BigInt((startBit + i * 5) % 64);
  }
  return val.toString(16).padStart(16, '0');
}

function makeRefAudioSequence(count: number, segDur = 2, prefix = 'ref_audio'): AudioFingerprint[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}_${idx}`,
    reference_id: 'ref_audio_test',
    timestamp_sec: Number((idx * segDur).toFixed(2)),
    frame_index: idx,
    segment_duration_sec: segDur,
    audio_phash_hex: makeDistinctAudioHash(`${prefix}_hash_${idx}`),
    rms_energy: 2500,
    spectral_peaks: 90,
    audio_codec: 'aac',
    sample_rate: 8000,
    created_at: ''
  }));
}

function makeCandAudioWindow(
  frameIndex: number,
  timestampSec: number,
  hashHex: string,
  rmsEnergy = 2400,
  segDur = 2
): AudioFingerprint {
  return {
    id: `cand_afp_${frameIndex}`,
    candidate_id: 'cand_audio_test',
    timestamp_sec: Number(timestampSec.toFixed(3)),
    frame_index: frameIndex,
    segment_duration_sec: segDur,
    audio_phash_hex: hashHex,
    rms_energy: rmsEnergy,
    spectral_peaks: 85,
    audio_codec: 'aac',
    sample_rate: 8000,
    created_at: ''
  };
}

function assertStrictlyMonotonicAndNonOverlapping(
  pairs: NonNullable<ReturnType<typeof import('../engine/fingerprint.js').FingerprintEngine.compareAudioFingerprints>['matched_audio_pairs']>,
  minCandStepSec = 1.5
): boolean {
  const seenRefTs = new Set<number>();
  for (let i = 0; i < pairs.length; i++) {
    if (seenRefTs.has(pairs[i].reference_timestamp_sec)) return false;
    seenRefTs.add(pairs[i].reference_timestamp_sec);
    if (i > 0) {
      const candStep = pairs[i].candidate_timestamp_sec - pairs[i - 1].candidate_timestamp_sec;
      if (candStep < minCandStepSec - 1e-6) return false;
    }
  }
  return true;
}

async function runTests() {
  const { FingerprintEngine } = await import('../engine/fingerprint.js');

  try {
    console.log('\n====================================================================');
    console.log('  PHASE A1 PRIORITY 3A — AUDIO TEMPORAL CLUSTERING INTEGRITY SUITE');
    console.log('====================================================================\n');

    const ref80 = makeRefAudioSequence(80, 2, 'master80'); // 160s reference @ 2s interval

    // ------------------------------------------------------------------
    // Test 1: Genuine full-audio copy
    // ------------------------------------------------------------------
    console.log('[Test 1] Genuine Full-Audio Copy');
    const fullCopyCand = ref80.slice(0, 25).map((rf, idx) =>
      makeCandAudioWindow(idx, idx * 2, flipBits(rf.audio_phash_hex, idx % 4))
    );
    const fullRes = FingerprintEngine.compareAudioFingerprints(fullCopyCand, ref80.slice(0, 25));
    assert(
      fullRes.audio_match_status === 'MATCHED' &&
        fullRes.matched_segments_count === 25 &&
        Math.abs((fullRes.best_temporal_offset_sec ?? 999) - 0) <= 0.5 &&
        (fullRes.matched_audio_segments?.length ?? 0) === 1 &&
        assertStrictlyMonotonicAndNonOverlapping(fullRes.matched_audio_pairs || []),
      '1.1: Full audio copy matches cleanly with 25/25 monotonic non-overlapping segments at offset 0s',
      `status=${fullRes.audio_match_status}, segs=${fullRes.matched_segments_count}, offset=${fullRes.best_temporal_offset_sec}, groups=${fullRes.matched_audio_segments?.length}`
    );

    // ------------------------------------------------------------------
    // Test 2: Genuine partial excerpt with shifted offset & dense 0.05s overlapping hops
    // ------------------------------------------------------------------
    console.log('\n[Test 2] Genuine Partial Excerpt with Shifted Offset & Dense 0.05s Hops');
    // Simulate a candidate sampled at 0.05s hop over 24s (480 windows):
    // Excerpt matches ref[20..26] (40s..52s) shifted to cand [9.75s..21.75s] (offset -30.25s),
    // with 1 dropped window at ref[23] (46s) and nearby ±0.05s/±0.10s hops also matching each ref window.
    const densePartialCand: AudioFingerprint[] = [];
    const targetRefIndices = [20, 21, 22, 24, 25, 26]; // 6 coherent segments with 1 skipped window (4s gap)
    for (let i = 0; i < 480; i++) {
      const ts = Number((i * 0.05).toFixed(2));
      let hash = makeDistinctAudioHash(`dense_unrelated_${i}`);
      for (const rIdx of targetRefIndices) {
        const alignedCandTs = Number((rIdx * 2 - 30.25).toFixed(2));
        const delta = Math.abs(ts - alignedCandTs);
        if (delta <= 0.101) {
          // Exact hop gets 2-bit distance, adjacent ±0.05s/0.10s hops get 5-8 bit distance
          const flips = delta < 0.01 ? 2 : delta < 0.06 ? 5 : 8;
          hash = flipBits(ref80[rIdx].audio_phash_hex, flips);
          break;
        }
      }
      densePartialCand.push(makeCandAudioWindow(i, ts, hash));
    }
    const densePartialRes = FingerprintEngine.compareAudioFingerprints(densePartialCand, ref80);
    assert(
      densePartialRes.audio_match_status === 'MATCHED' &&
        densePartialRes.matched_segments_count === 6 &&
        Math.abs((densePartialRes.best_temporal_offset_sec ?? 0) - -30.25) <= 0.5 &&
        (densePartialRes.matched_audio_segments?.length ?? 0) === 1 &&
        assertStrictlyMonotonicAndNonOverlapping(densePartialRes.matched_audio_pairs || []),
      '2.1: Dense 0.05s-hop shifted partial excerpt (-30.25s, 1 dropped window) matches exactly 6 non-overlapping segments without double-counting adjacent hops',
      `status=${densePartialRes.audio_match_status}, segs=${densePartialRes.matched_segments_count}, offset=${densePartialRes.best_temporal_offset_sec}, groups=${densePartialRes.matched_audio_segments?.length}`
    );

    // ------------------------------------------------------------------
    // Test 3: Multi-segment edited compilation at different offsets + scattered noise exclusion
    // ------------------------------------------------------------------
    console.log('\n[Test 3] Multi-Segment Edited Compilation + Scattered Collision Exclusion');
    const compCand: AudioFingerprint[] = [
      // Segment 1: cand 0,2,4,6s -> ref[30..33] (60..66s), offset -60s (4 segments)
      ...ref80.slice(30, 34).map((rf, i) =>
        makeCandAudioWindow(i, i * 2, flipBits(rf.audio_phash_hex, 2))
      ),
      // Filler + isolated scattered collision at cand 10s -> ref[75] (150s), offset -140s
      makeCandAudioWindow(4, 8, makeDistinctAudioHash('comp_fill_a')),
      makeCandAudioWindow(5, 10, flipBits(ref80[75].audio_phash_hex, 1)),
      makeCandAudioWindow(6, 12, makeDistinctAudioHash('comp_fill_b')),
      // Segment 2: cand 14,16,18s -> ref[4..6] (8..12s), offset +6s (3 segments)
      ...ref80.slice(4, 7).map((rf, i) =>
        makeCandAudioWindow(7 + i, 14 + i * 2, flipBits(rf.audio_phash_hex, 3))
      ),
      // Another isolated scattered collision at cand 22s -> ref[55] (110s), offset -88s
      makeCandAudioWindow(10, 20, makeDistinctAudioHash('comp_fill_c')),
      makeCandAudioWindow(11, 22, flipBits(ref80[55].audio_phash_hex, 2))
    ];
    const compRes = FingerprintEngine.compareAudioFingerprints(compCand, ref80);
    assert(
      compRes.audio_match_status === 'MATCHED' &&
        compRes.matched_segments_count === 7 &&
        (compRes.matched_audio_segments?.length ?? 0) === 2 &&
        Math.abs(compRes.matched_audio_segments![0].offset_sec - -60) <= 0.5 &&
        Math.abs(compRes.matched_audio_segments![1].offset_sec - 6) <= 0.5,
      '3.1: Edited compilation preserves both genuine segments (4 segs @ -60s and 3 segs @ +6s) while excluding both scattered 1-window collisions',
      `status=${compRes.audio_match_status}, segs=${compRes.matched_segments_count}, groups=${JSON.stringify(compRes.matched_audio_segments)}`
    );

    // ------------------------------------------------------------------
    // Test 4: Isolated collisions separated by long gap (elle.com false-positive reproduction)
    // ------------------------------------------------------------------
    console.log('\n[Test 4] Isolated Collisions Separated by Long Gap (elle.com Reproduction)');
    // Two isolated borderline collisions 11.1s apart at offset -139.6s and -138.5s in a 116s track
    const elleStyleRef = makeRefAudioSequence(110, 2, 'elle_ref'); // 220s reference
    const elleStyleCand: AudioFingerprint[] = Array.from({ length: 58 }, (_, i) =>
      makeCandAudioWindow(i, i * 2, makeDistinctAudioHash(`elle_unrelated_${i}`))
    );
    // Inject the exact two isolated collisions observed in live data:
    // cand 50.4s -> ref[95] (190s), dist=15, offset=-139.6s
    // cand 61.5s -> ref[100] (200s), dist=13, offset=-138.5s
    elleStyleCand.push(makeCandAudioWindow(1001, 50.4, flipBits(elleStyleRef[95].audio_phash_hex, 15)));
    elleStyleCand.push(makeCandAudioWindow(1002, 61.5, flipBits(elleStyleRef[100].audio_phash_hex, 13)));
    elleStyleCand.sort((a, b) => a.timestamp_sec - b.timestamp_sec);

    const elleRes = FingerprintEngine.compareAudioFingerprints(elleStyleCand, elleStyleRef);
    assert(
      elleRes.audio_match_status === 'NO_MATCH' &&
        elleRes.matched_segments_count === 0 &&
        elleRes.audio_confidence_score === 0,
      '4.1: Two isolated collisions 11.1s apart (elle.com pattern) are rejected as NO_MATCH (0 matched segments)',
      `status=${elleRes.audio_match_status}, segs=${elleRes.matched_segments_count}, conf=${elleRes.audio_confidence_score}`
    );

    // 4b: Even 5 scattered tight-distance collisions at arbitrary offsets must be rejected
    const scattered5Cand: AudioFingerprint[] = Array.from({ length: 30 }, (_, i) =>
      makeCandAudioWindow(i, i * 2, makeDistinctAudioHash(`scat5_unrel_${i}`))
    );
    const scatterSpecs = [
      { idx: 1, refIdx: 12 },
      { idx: 6, refIdx: 44 },
      { idx: 12, refIdx: 70 },
      { idx: 19, refIdx: 5 },
      { idx: 25, refIdx: 61 }
    ];
    for (const s of scatterSpecs) {
      scattered5Cand[s.idx] = makeCandAudioWindow(
        s.idx,
        s.idx * 2,
        flipBits(ref80[s.refIdx].audio_phash_hex, 2)
      );
    }
    const scattered5Res = FingerprintEngine.compareAudioFingerprints(scattered5Cand, ref80);
    assert(
      scattered5Res.audio_match_status === 'NO_MATCH' && scattered5Res.matched_segments_count === 0,
      '4.2: Five tight-distance scattered collisions at arbitrary offsets are rejected as NO_MATCH',
      `status=${scattered5Res.audio_match_status}, segs=${scattered5Res.matched_segments_count}`
    );

    // ------------------------------------------------------------------
    // Test 5: Overlapping candidate windows cannot count as independent matches
    // ------------------------------------------------------------------
    console.log('\n[Test 5] Overlapping Candidate Window Double-Counting Prevention');
    // Dense 0.05s overlapping windows within a 1.0s span matching adjacent reference windows ref[5] (10s) and ref[6] (12s)
    // Old clustering accepted cand 10.0s -> ref[5] (offset 0.0s) and cand 10.6s -> ref[6] (offset -1.4s) as 2 matched segments!
    const overlapAbuseCand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 10.0, flipBits(ref80[5].audio_phash_hex, 1)),
      makeCandAudioWindow(1, 10.05, flipBits(ref80[5].audio_phash_hex, 2)),
      makeCandAudioWindow(2, 10.6, flipBits(ref80[6].audio_phash_hex, 1)),
      makeCandAudioWindow(3, 10.65, flipBits(ref80[6].audio_phash_hex, 2)),
      makeCandAudioWindow(4, 11.1, flipBits(ref80[7].audio_phash_hex, 1))
    ];
    const overlapAbuseRes = FingerprintEngine.compareAudioFingerprints(overlapAbuseCand, ref80);
    assert(
      overlapAbuseRes.audio_match_status === 'NO_MATCH' && overlapAbuseRes.matched_segments_count === 0,
      '5.1: Overlapping candidate windows (< 1.5s apart) matching consecutive reference frames are rejected as NO_MATCH',
      `status=${overlapAbuseRes.audio_match_status}, segs=${overlapAbuseRes.matched_segments_count}`
    );

    // ------------------------------------------------------------------
    // Test 6: Repeated collisions against one single reference segment
    // ------------------------------------------------------------------
    console.log('\n[Test 6] Repeated Collisions Against One Reference Window');
    const singleRefCand: AudioFingerprint[] = Array.from({ length: 6 }, (_, i) =>
      makeCandAudioWindow(i, i * 2, flipBits(ref80[15].audio_phash_hex, 2, i * 5))
    );
    const singleRefRes = FingerprintEngine.compareAudioFingerprints(singleRefCand, ref80);
    assert(
      singleRefRes.audio_match_status === 'NO_MATCH' && singleRefRes.matched_segments_count === 0,
      '6.1: Six candidate windows colliding against one reference segment are rejected as NO_MATCH',
      `status=${singleRefRes.audio_match_status}, segs=${singleRefRes.matched_segments_count}`
    );

    // ------------------------------------------------------------------
    // Test 7: Backwards, corridor-inverted, zigzagging, and flat timestamps
    // ------------------------------------------------------------------
    console.log('\n[Test 7] Backwards, Corridor-Inverted, Zigzagging & Flat Timestamps');
    // 7a. Strictly backwards reference progression
    const backwardsCand: AudioFingerprint[] = [15, 14, 13, 12, 11].map((rIdx, i) =>
      makeCandAudioWindow(i, i * 2, flipBits(ref80[rIdx].audio_phash_hex, 1))
    );
    const backwardsRes = FingerprintEngine.compareAudioFingerprints(backwardsCand, ref80);
    assert(
      backwardsRes.audio_match_status === 'NO_MATCH' && backwardsRes.matched_segments_count === 0,
      '7.1: Strictly backwards reference progression is rejected as NO_MATCH',
      `status=${backwardsRes.audio_match_status}, segs=${backwardsRes.matched_segments_count}`
    );

    // 7b. Corridor-inverted backwards reference jump (the exact bug caught in archive.org segment 3/4 & ±2.5s window):
    //     cand 10.0s -> ref[6] (12s, offset -2.0s), cand 11.8s -> ref[5] (10s, offset +1.8s)
    //     or cand 10.0s -> ref[6] (12s, offset -2.0s), cand 11.6s -> ref[5] (10s, offset +1.6s)
    const invertedPairCand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 10.0, flipBits(ref80[6].audio_phash_hex, 1)),
      makeCandAudioWindow(1, 11.6, flipBits(ref80[5].audio_phash_hex, 1))
    ];
    const invertedPairRes = FingerprintEngine.compareAudioFingerprints(invertedPairCand, ref80);
    assert(
      invertedPairRes.audio_match_status === 'NO_MATCH' && invertedPairRes.matched_segments_count === 0,
      '7.2: Backwards reference jump within offset corridor (ref 12s -> ref 10s as cand advances) is rejected as NO_MATCH',
      `status=${invertedPairRes.audio_match_status}, segs=${invertedPairRes.matched_segments_count}`
    );

    // 7c. Non-monotonic zigzagging timestamps
    const zigzagCand: AudioFingerprint[] = [10, 4, 18, 2].map((rIdx, i) =>
      makeCandAudioWindow(i, i * 2, flipBits(ref80[rIdx].audio_phash_hex, 1))
    );
    const zigzagRes = FingerprintEngine.compareAudioFingerprints(zigzagCand, ref80);
    assert(
      zigzagRes.audio_match_status === 'NO_MATCH' && zigzagRes.matched_segments_count === 0,
      '7.3: Non-monotonic zigzagging timestamps are rejected as NO_MATCH',
      `status=${zigzagRes.audio_match_status}, segs=${zigzagRes.matched_segments_count}`
    );

    // 7d. Non-advancing identical candidate timestamps (all 0s)
    const flatCand: AudioFingerprint[] = ref80.slice(0, 4).map((rf, i) =>
      makeCandAudioWindow(i, 0, rf.audio_phash_hex)
    );
    const flatRes = FingerprintEngine.compareAudioFingerprints(flatCand, ref80);
    assert(
      flatRes.audio_match_status === 'NO_MATCH' && flatRes.matched_segments_count === 0,
      '7.4: Non-advancing identical candidate timestamps (all 0s) are rejected as NO_MATCH',
      `status=${flatRes.audio_match_status}, segs=${flatRes.matched_segments_count}`
    );

    // ------------------------------------------------------------------
    // Test 8: Single-window short-clip loophole removed
    // ------------------------------------------------------------------
    console.log('\n[Test 8] Single-Window Short-Clip Loophole Removal');
    // Previously, a <=4s clip with 1 single window match (dist <= 8) triggered isShortClipSingleMatch -> MATCHED!
    const singleWindowShortCand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 0, ref80[12].audio_phash_hex) // exact 0-bit hit on 1 single window
    ];
    const singleWindowShortRes = FingerprintEngine.compareAudioFingerprints(singleWindowShortCand, ref80);
    assert(
      singleWindowShortRes.audio_match_status === 'NO_MATCH' &&
        singleWindowShortRes.matched_segments_count === 0 &&
        singleWindowShortRes.audio_confidence_score === 0,
      '8.1: Single-window short clip (even 0-bit exact match) is rejected as NO_MATCH (short-clip loophole removed)',
      `status=${singleWindowShortRes.audio_match_status}, segs=${singleWindowShortRes.matched_segments_count}, conf=${singleWindowShortRes.audio_confidence_score}`
    );

    const twoSlotOneHitCand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 0, flipBits(ref80[12].audio_phash_hex, 2)),
      makeCandAudioWindow(1, 2, makeDistinctAudioHash('short_unrelated_slot_1'))
    ];
    const twoSlotOneHitRes = FingerprintEngine.compareAudioFingerprints(twoSlotOneHitCand, ref80);
    assert(
      twoSlotOneHitRes.audio_match_status === 'NO_MATCH' && twoSlotOneHitRes.matched_segments_count === 0,
      '8.2: 4-second clip with only 1 matching window out of 2 is rejected as NO_MATCH',
      `status=${twoSlotOneHitRes.audio_match_status}, segs=${twoSlotOneHitRes.matched_segments_count}`
    );

    // ------------------------------------------------------------------
    // Test 9: Tight genuine 2-segment (4s) partial clip preserved vs weak 2-segment pair
    // ------------------------------------------------------------------
    console.log('\n[Test 9] Tight 2-Segment (4s) Genuine Clip vs Borderline 2-Segment Pair');
    const tight2Cand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 0, flipBits(ref80[20].audio_phash_hex, 3)),
      makeCandAudioWindow(1, 2, flipBits(ref80[21].audio_phash_hex, 4))
    ];
    const tight2Res = FingerprintEngine.compareAudioFingerprints(tight2Cand, ref80);
    assert(
      tight2Res.audio_match_status === 'MATCHED' && tight2Res.matched_segments_count === 2,
      '9.1: Genuine tight contiguous 2-segment (4s) partial clip (avgDist 3.5) is preserved as MATCHED',
      `status=${tight2Res.audio_match_status}, segs=${tight2Res.matched_segments_count}, avgDist=${tight2Res.avg_audio_hamming_dist}`
    );

    const weak2Cand: AudioFingerprint[] = [
      makeCandAudioWindow(0, 0, flipBits(ref80[20].audio_phash_hex, 14)),
      makeCandAudioWindow(1, 4, flipBits(ref80[22].audio_phash_hex, 14))
    ];
    const weak2Res = FingerprintEngine.compareAudioFingerprints(weak2Cand, ref80);
    assert(
      weak2Res.audio_match_status === 'WEAK_MATCH',
      '9.2: Borderline 2-segment pair (avgDist 14) is downgraded to WEAK_MATCH instead of MATCHED',
      `status=${weak2Res.audio_match_status}, segs=${weak2Res.matched_segments_count}, avgDist=${weak2Res.avg_audio_hamming_dist}`
    );

    // ------------------------------------------------------------------
    // Test 10: Real FFmpeg re-encoded shifted partial audio excerpt
    // ------------------------------------------------------------------
    console.log('\n[Test 10] Real FFmpeg Re-Encoded Shifted Partial Audio Excerpt');
    const hasFfmpeg = await FingerprintEngine.checkFfmpegAvailability();
    if (hasFfmpeg) {
      const refAudioPath = path.join(TEMP_DIR, 'real_ref_audio_20s.m4a');
      const candAudioPath = path.join(TEMP_DIR, 'real_cand_shifted_reencoded.m4a');
      // Rich non-repeating amplitude- and frequency-modulated synthetic audio track (20s)
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-f', 'lavfi',
          '-i',
          "aevalsrc='0.45*sin(2*PI*(220+180*sin(0.37*t)+90*cos(1.13*t))*t)*(0.5+0.48*sin(2.3*t+0.7*sin(0.9*t)))+0.25*sin(2*PI*(610+240*cos(0.61*t))*t)*(0.5+0.45*cos(3.7*t))':s=44100:d=20",
          '-c:a', 'aac',
          '-b:a', '128k',
          refAudioPath
        ],
        { stdio: 'ignore' }
      );
      // Extract a 10s partial excerpt starting at fractional offset 4.3s, re-encoded at 64k AAC
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-ss', '4.3',
          '-t', '10',
          '-i', refAudioPath,
          '-c:a', 'aac',
          '-b:a', '64k',
          candAudioPath
        ],
        { stdio: 'ignore' }
      );

      const refExtracted = await FingerprintEngine.extractAudioFingerprints(refAudioPath, {
        intervalSec: 2,
        hopSec: 2,
        referenceId: 'ref_ffmpeg_test'
      });
      const candExtracted = await FingerprintEngine.extractAudioFingerprints(candAudioPath, {
        intervalSec: 2,
        hopSec: 0.1,
        candidateId: 'cand_ffmpeg_test'
      });

      const realRes = FingerprintEngine.compareAudioFingerprints(candExtracted, refExtracted);
      assert(
        realRes.audio_match_status === 'MATCHED' &&
          (realRes.matched_segments_count ?? 0) >= 3 &&
          Math.abs((realRes.best_temporal_offset_sec ?? 0) - -4.3) <= 1.0 &&
          assertStrictlyMonotonicAndNonOverlapping(realRes.matched_audio_pairs || []),
        '10.1: Real FFmpeg 64k AAC re-encoded shifted excerpt (offset -4.3s, 0.1s hop) matches coherently with strictly monotonic non-overlapping segments',
        `status=${realRes.audio_match_status}, segs=${realRes.matched_segments_count}, offset=${realRes.best_temporal_offset_sec}, avgDist=${realRes.avg_audio_hamming_dist}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 11 (Priority 3B): Artificial 0.45 confidence floor removed
    // ------------------------------------------------------------------
    console.log('\n[Test 11] Priority 3B: No artificial 0.45 confidence floor for weak evidence');
    {
      const ref60 = makeRefAudioSequence(60, 2, 'p3b_floor_ref');

      // 11.1: Sparse weak 3-segment match inside a 60-segment (120s) candidate with high distance (14 bits)
      const candWeakSparse: AudioFingerprint[] = Array.from({ length: 60 }, (_, idx) => {
        if (idx >= 20 && idx < 23) {
          return makeCandAudioWindow(idx, idx * 2, flipBits(ref60[idx - 10].audio_phash_hex, 14, idx));
        }
        return makeCandAudioWindow(idx, idx * 2, makeDistinctAudioHash(`p3b_noise_sparse_${idx}`));
      });
      const resWeakSparse = FingerprintEngine.compareAudioFingerprints(candWeakSparse, ref60);
      const weakSparseConf = resWeakSparse.audio_confidence_score ?? -1;
      assert(
        resWeakSparse.audio_match_status === 'MATCHED' &&
          resWeakSparse.matched_segments_count === 3 &&
          weakSparseConf >= 0 &&
          weakSparseConf < 0.25,
        '11.1: Weak sparse 3/60 cluster (dist=14) is no longer elevated to 0.45 floor (scores < 0.25)',
        `status=${resWeakSparse.audio_match_status}, segs=${resWeakSparse.matched_segments_count}, conf=${resWeakSparse.audio_confidence_score}`
      );

      // 11.2: Borderline short 3/3 clip with degraded distance (13 bits) scores honestly below 0.45
      const candBorderlineShort = [0, 1, 2].map(idx =>
        makeCandAudioWindow(idx, idx * 2, flipBits(ref60[10 + idx].audio_phash_hex, 13, idx))
      );
      const resBorderlineShort = FingerprintEngine.compareAudioFingerprints(candBorderlineShort, ref60);
      const borderlineShortConf = resBorderlineShort.audio_confidence_score ?? -1;
      assert(
        resBorderlineShort.audio_match_status === 'MATCHED' &&
          resBorderlineShort.matched_segments_count === 3 &&
          borderlineShortConf > 0.25 &&
          borderlineShortConf < 0.45,
        '11.2: Borderline short 3/3 clip (dist=13) reflects weaker perceptual precision (< 0.45)',
        `status=${resBorderlineShort.audio_match_status}, segs=${resBorderlineShort.matched_segments_count}, conf=${resBorderlineShort.audio_confidence_score}`
      );

      // 11.3: Tight 2-segment (4s) clip stays MATCHED but scores honestly (< 0.45) rather than inflating
      const candTightTwo = [0, 1].map(idx =>
        makeCandAudioWindow(idx, idx * 2, flipBits(ref60[5 + idx].audio_phash_hex, 3, idx))
      );
      const resTightTwo = FingerprintEngine.compareAudioFingerprints(candTightTwo, ref60);
      const tightTwoConf = resTightTwo.audio_confidence_score ?? -1;
      assert(
        resTightTwo.audio_match_status === 'MATCHED' &&
          resTightTwo.matched_segments_count === 2 &&
          tightTwoConf >= 0.30 &&
          tightTwoConf < 0.45,
        '11.3: Tight genuine 2-segment (4s, dist=3) clip remains MATCHED with honest conservative confidence (< 0.45)',
        `status=${resTightTwo.audio_match_status}, segs=${resTightTwo.matched_segments_count}, conf=${resTightTwo.audio_confidence_score}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 12 (Priority 3B): Gradual non-saturating scaling & genuine preservation
    // ------------------------------------------------------------------
    console.log('\n[Test 12] Priority 3B: Gradual confidence scaling without /5 saturation');
    {
      const ref60 = makeRefAudioSequence(60, 2, 'p3b_scale_ref');
      const runEmbedded = (matchedCount: number, bitFlips: number) => {
        const cand: AudioFingerprint[] = Array.from({ length: 60 }, (_, idx) => {
          if (idx >= 5 && idx < 5 + matchedCount) {
            return makeCandAudioWindow(idx, idx * 2, flipBits(ref60[idx].audio_phash_hex, bitFlips, idx));
          }
          return makeCandAudioWindow(idx, idx * 2, makeDistinctAudioHash(`p3b_scale_bg_${matchedCount}_${idx}`));
        });
        return FingerprintEngine.compareAudioFingerprints(cand, ref60);
      };

      const c3 = runEmbedded(3, 3).audio_confidence_score ?? -1;
      const c5 = runEmbedded(5, 3).audio_confidence_score ?? -1;
      const c10 = runEmbedded(10, 3).audio_confidence_score ?? -1;
      const c15 = runEmbedded(15, 3).audio_confidence_score ?? -1;
      const c30 = runEmbedded(30, 3).audio_confidence_score ?? -1;

      assert(
        c3 > 0 &&
          c3 < c5 &&
          c5 < c10 &&
          c10 < c15 &&
          c15 < c30 &&
          c10 - c5 >= 0.12 &&
          c30 - c10 >= 0.12,
        '12.1: Confidence scales gradually across 3 < 5 < 10 < 15 < 30 embedded segments without /5 saturation',
        `c3=${c3}, c5=${c5}, c10=${c10}, c15=${c15}, c30=${c30}`
      );

      // 12.2: Genuine full copy, tight short excerpt, and edited compilation retain strong calibrated confidence
      const ref25 = makeRefAudioSequence(25, 2, 'p3b_genuine_ref');
      const fullCopy = ref25.map((r, i) =>
        makeCandAudioWindow(i, r.timestamp_sec, flipBits(r.audio_phash_hex, i % 3, i))
      );
      const resFullCopy = FingerprintEngine.compareAudioFingerprints(fullCopy, ref25);

      const tightShort = [0, 1, 2].map(i =>
        makeCandAudioWindow(i, i * 2, flipBits(ref25[8 + i].audio_phash_hex, 2, i))
      );
      const resTightShort = FingerprintEngine.compareAudioFingerprints(tightShort, ref25);

      const editedComp: AudioFingerprint[] = [
        ...[0, 1, 2, 3].map(i =>
          makeCandAudioWindow(i, i * 2, flipBits(ref25[2 + i].audio_phash_hex, 3, i))
        ),
        ...[4, 5, 6, 7, 8].map(i =>
          makeCandAudioWindow(i, i * 2, makeDistinctAudioHash(`p3b_edit_gap_${i}`))
        ),
        ...[0, 1, 2].map(i =>
          makeCandAudioWindow(9 + i, (9 + i) * 2, flipBits(ref25[16 + i].audio_phash_hex, 3, i + 10))
        )
      ];
      const resEditedComp = FingerprintEngine.compareAudioFingerprints(editedComp, ref25);

      const fullConf = resFullCopy.audio_confidence_score ?? -1;
      const shortConf = resTightShort.audio_confidence_score ?? -1;
      const compConf = resEditedComp.audio_confidence_score ?? -1;

      assert(
        resFullCopy.audio_match_status === 'MATCHED' &&
          fullConf >= 0.90 &&
          resTightShort.audio_match_status === 'MATCHED' &&
          shortConf >= 0.55 &&
          resEditedComp.audio_match_status === 'MATCHED' &&
          compConf >= 0.55,
        '12.2: Genuine full copy (>=0.90), tight 6s excerpt (>=0.55), and edited compilation (>=0.55) preserve strong calibrated confidence',
        `full=${fullConf}, short=${shortConf}, comp=${compConf}`
      );
    }

    // ------------------------------------------------------------------
    // TEST 13 (Priority 3B): Low-entropy uninformative audio hash safeguard
    // ------------------------------------------------------------------
    console.log('\n[Test 13] Priority 3B: Low-entropy uninformative audio hash rejection');
    {
      const lowEntropyCases: Array<{ label: string; hex: string }> = [
        { label: 'all-zero (pop=0)', hex: '0000000000000000' },
        { label: 'sparse low popcount (pop=6)', hex: '0000000700000007' },
        { label: 'saturated high popcount (pop=58)', hex: 'fffffff8fffffff8' },
        { label: 'all-one (pop=64)', hex: 'ffffffffffffffff' },
        { label: 'dual-half collapse (hi=32, lo=0)', hex: 'ffffffff00000000' },
        { label: 'dual-half collapse (hi=1, lo=31)', hex: '00000001fffffffe' },
        { label: 'single-half ZCR collapse (lo=32, DC signal)', hex: '6b4a5296ffffffff' }
      ];

      let allRejected = true;
      const details: string[] = [];
      for (const tc of lowEntropyCases) {
        const refLow = Array.from({ length: 10 }, (_, idx) => ({
          id: `ref_le_${idx}`,
          reference_id: 'ref_le',
          timestamp_sec: idx * 2,
          frame_index: idx,
          segment_duration_sec: 2,
          audio_phash_hex: tc.hex,
          rms_energy: 500,
          spectral_peaks: 10,
          audio_codec: 'aac',
          sample_rate: 8000,
          created_at: ''
        }));
        const candLow = Array.from({ length: 10 }, (_, idx) =>
          makeCandAudioWindow(idx, idx * 2, tc.hex, 500)
        );
        const res = FingerprintEngine.compareAudioFingerprints(candLow, refLow);
        const ok =
          res.audio_match_status === 'NO_MATCH' &&
          res.matched_segments_count === 0 &&
          res.audio_confidence_score === 0 &&
          /low-entropy/i.test(res.audio_status_reason || '');
        if (!ok) {
          allRejected = false;
          details.push(`${tc.label}=>status:${res.audio_match_status},segs:${res.matched_segments_count},conf:${res.audio_confidence_score}`);
        }
      }
      assert(
        allRejected,
        '13.1: All synthetic low-entropy non-silent hashes (pop<=6, pop>=58, dual-half collapse) are rejected as NO_MATCH with entropy reason',
        details.join('; ')
      );

      // 13.2: Real FFmpeg constant pure 440Hz sine tone (audible rms > 500) must be rejected as low-entropy NO_MATCH
      let hasFfmpegForTone = false;
      try {
        execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
        hasFfmpegForTone = true;
      } catch {
        hasFfmpegForTone = false;
      }

      if (hasFfmpegForTone) {
        const tonePath = path.join(TEMP_DIR, 'constant_440hz_tone.m4a');
        execFileSync(
          'ffmpeg',
          [
            '-y',
            '-f', 'lavfi',
            '-i', 'sine=frequency=440:duration=12:sample_rate=44100',
            '-c:a', 'aac',
            '-b:a', '128k',
            tonePath
          ],
          { stdio: 'ignore' }
        );
        const refTone = await FingerprintEngine.extractAudioFingerprints(tonePath, {
          intervalSec: 2,
          hopSec: 2,
          referenceId: 'ref_tone_test'
        });
        const candTone = await FingerprintEngine.extractAudioFingerprints(tonePath, {
          intervalSec: 2,
          hopSec: 2,
          candidateId: 'cand_tone_test'
        });
        const resTone = FingerprintEngine.compareAudioFingerprints(candTone, refTone);
        assert(
          refTone.length >= 4 &&
            refTone.every(f => (f.rms_energy ?? 0) > 500) &&
            resTone.audio_match_status === 'NO_MATCH' &&
            resTone.matched_segments_count === 0 &&
            resTone.audio_confidence_score === 0,
          '13.2: Real FFmpeg audible constant 440Hz sine tone compared against itself is rejected as NO_MATCH by low-entropy safeguard',
          `windows=${refTone.length}, sampleHash=${refTone[0]?.audio_phash_hex}, status=${resTone.audio_match_status}, segs=${resTone.matched_segments_count}, conf=${resTone.audio_confidence_score}`
        );
      }
    }

    // Final live DB immutability verification
    const liveShaAfter = fs.existsSync(LIVE_DB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
      : null;
    assert(
      liveShaBefore === liveShaAfter,
      'Live data/argus.db remained byte-for-byte unchanged during audio integrity test execution'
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
  console.error('Unhandled audio matching integrity test error:', err);
  process.exit(1);
});
