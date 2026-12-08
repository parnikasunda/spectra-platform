/**
 * SPECTRA Phase A1, Priority 3D — End-to-End Forensic Regression Matrix (20 Scenarios)
 *
 * Strictly isolated end-to-end validation exercising:
 *   Discovery/Metadata Normalization -> Candidate Persistence & Ranking ->
 *   Real FFmpeg Media Acquisition/Extraction (where applicable) ->
 *   Visual Fingerprint Comparison -> Audio Fingerprint Comparison ->
 *   Multimodal Alignment & Assessment -> Evidence Persistence & Custody Seal ->
 *   Domain Classification Registry Sync.
 *
 * Uses temporary FFmpeg media assets and an isolated temporary SQLite database.
 * NEVER writes to data/argus.db or touches browser persistence.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type {
  AudioFingerprint,
  CandidateItem,
  EvidenceRecord,
  FrameFingerprint,
  ReferenceItem
} from '../types.js';

const LIVE_DB_PATH = path.resolve(process.cwd(), 'data', 'argus.db');
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `spectra_p3d_e2e_${process.pid}_`));
const TEST_DB_PATH = path.join(TEMP_DIR, 'forensic_e2e.db');
const TEST_THUMBS_DIR = path.join(TEMP_DIR, 'thumbnails');
fs.mkdirSync(TEST_THUMBS_DIR, { recursive: true });

process.env.SPECTRA_DB_PATH = TEST_DB_PATH;
process.env.SPECTRA_THUMBNAILS_DIR = TEST_THUMBS_DIR;

const liveShaBefore = fs.existsSync(LIVE_DB_PATH)
  ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
  : null;

interface ScenarioReport {
  id: number;
  category: 'A_GENUINE' | 'B_FALSE_POSITIVE' | 'C_ADVERSARIAL';
  name: string;
  pipelineMode: 'REAL_FFMPEG_E2E' | 'SYNTHETIC_FIXTURE_E2E';
  inputConditions: string;
  expectedOutcome: string;
  actualOverallAssessment: string;
  matchStatus: string;
  matchClassification: string;
  visualConfidence: number;
  audioConfidence: number;
  finalConfidence: number;
  verificationModality: string;
  multimodalAlignment: string;
  multimodalBonus: number;
  identityRelationship: string;
  researchRelevanceScore: number;
  domain: string;
  domainClassification: string;
  persistedCustodySealValid: boolean;
  metadataSurvivedPersistence: boolean;
  warnings: string[];
  status: 'PASS' | 'FAIL';
  failureDetail?: string;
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

function runFfmpeg(args: string[]) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'pipe' });
}

/**
 * Generates a 24-second rich multi-scene synthetic video + richly modulated audio track
 * so every 2-second frame and audio window has high perceptual entropy and unique hashes.
 */
function generateRichMedia(
  outPath: string,
  variant: 'MASTER' | 'UNRELATED' | 'COVER_AUDIO' | 'REACTION_AUDIO',
  masterAudioPath?: string
) {
  if (variant === 'MASTER') {
    // 12 distinct 2-second visual scenes concatenated (rich geometry, gradients, shifting brightness & layout)
    // paired with rich multi-tone FM/AM modulated non-repeating audio.
    const filterVideo =
      "color=c=black:s=640x360:d=24:r=10,geq=" +
      "r='128+120*sin((X/35.0)+(T*1.7))+60*cos((Y/25.0)-(T*2.3))':" +
      "g='128+115*cos((Y/30.0)+(T*1.3))-55*sin((X/50.0)+(T*0.9))':" +
      "b='128+110*sin(((X+Y)/45.0)-(T*2.1))+50*cos((X/22.0)-(T*1.1))'";
    const filterAudio =
      "aevalsrc='0.42*sin(2*PI*(210+190*sin(0.41*t)+85*cos(1.19*t))*t)*(0.5+0.48*sin(2.7*t+0.8*sin(1.1*t)))+0.28*sin(2*PI*(590+260*cos(0.67*t))*t)*(0.5+0.45*cos(3.9*t+0.5*t))':s=44100:d=24";
    runFfmpeg([
      '-f', 'lavfi', '-i', filterVideo,
      '-f', 'lavfi', '-i', filterAudio,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', outPath
    ]);
  } else if (variant === 'UNRELATED') {
    const filterVideo =
      "color=c=navy:s=640x360:d=24:r=10,geq=" +
      "r='128+110*cos(((X-320)*(X-320)+(Y-180)*(Y-180))/1800.0 - T*3.1)':" +
      "g='128+115*sin((X/18.0)-(Y/22.0)+(T*2.7))':" +
      "b='128+120*cos((Y/14.0)+(T*1.9))'";
    const filterAudio =
      "aevalsrc='0.40*sin(2*PI*(370+140*cos(0.83*t)+110*sin(2.1*t))*t)*(0.5+0.46*cos(4.3*t))+0.30*sin(2*PI*(880+210*sin(1.41*t))*t)*(0.5+0.47*sin(1.9*t))':s=44100:d=24";
    runFfmpeg([
      '-f', 'lavfi', '-i', filterVideo,
      '-f', 'lavfi', '-i', filterAudio,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', outPath
    ]);
  } else if (variant === 'COVER_AUDIO') {
    // Acoustic/cover interpretation: different visual performer + different instrument harmonics, tempo & timbre
    const filterVideo =
      "color=c=darkred:s=640x360:d=24:r=10,geq=" +
      "r='140+100*sin((Y/15.0)+(T*3.5))':" +
      "g='110+95*cos((X/28.0)-(T*2.8))':" +
      "b='120+105*sin(((X-Y)/32.0)+(T*1.6))'";
    const filterAudio =
      "aevalsrc='0.38*sin(2*PI*(293.66+70*sin(0.95*t))*t)*(0.5+0.45*sin(5.2*t))+0.25*sin(2*PI*(587.33+90*cos(1.3*t))*t)*(0.5+0.45*cos(2.4*t))+0.18*sin(2*PI*(440+50*sin(1.8*t))*t)':s=44100:d=24";
    runFfmpeg([
      '-f', 'lavfi', '-i', filterVideo,
      '-f', 'lavfi', '-i', filterAudio,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', outPath
    ]);
  } else if (variant === 'REACTION_AUDIO' && masterAudioPath) {
    // Reaction video: host webcam visuals (unrelated) + loud host voiceover commentary over faint 4s background bleed
    const filterVideo =
      "color=c=darkgreen:s=640x360:d=24:r=10,geq=" +
      "r='120+115*cos((X/24.0)+(T*2.9))':" +
      "g='130+110*sin((Y/19.0)-(T*3.3))':" +
      "b='115+115*cos(((X+2*Y)/40.0)+(T*1.7))'";
    const hostAudio =
      "aevalsrc='0.52*sin(2*PI*(165+95*sin(3.4*t)+65*cos(6.1*t))*t)*(0.5+0.48*sin(5.5*t))+0.32*sin(2*PI*(490+170*cos(2.9*t))*t)*(0.5+0.45*cos(4.1*t))':s=44100:d=24";
    runFfmpeg([
      '-f', 'lavfi', '-i', filterVideo,
      '-f', 'lavfi', '-i', hostAudio,
      '-ss', '4', '-t', '4', '-i', masterAudioPath,
      '-filter_complex', '[2:a]volume=0.18,adelay=8000|8000,apad=whole_dur=24[bleed];[1:a][bleed]amix=inputs=2:duration=first[aout]',
      '-map', '0:v', '-map', '[aout]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest', outPath
    ]);
  }
}

async function runMatrix() {
  const { db } = await import('../db/database.js');
  const { FingerprintEngine } = await import('../engine/fingerprint.js');
  const { CandidateResearchEngine } = await import('../engine/candidateResearch.js');
  const { DomainIntelligenceEngine } = await import('../engine/domainIntelligence.js');
  const { normalizeStandardizedMetadata } = await import('../engine/adapters/types.js');

  const reports: ScenarioReport[] = [];

  try {
    // ------------------------------------------------------------------
    // 1. Create Master Reference Video & Extract Real FFmpeg Fingerprints
    // ------------------------------------------------------------------
    const masterPath = path.join(TEMP_DIR, 'ref_master_24s.mp4');
    const unrelatedPath = path.join(TEMP_DIR, 'unrelated_24s.mp4');
    generateRichMedia(masterPath, 'MASTER');
    generateRichMedia(unrelatedPath, 'UNRELATED');

    const refId = 'ref_e2e_master_01';
    const extractedRefFrames = await FingerprintEngine.extractVideoFingerprints(masterPath, {
      referenceId: refId,
      thumbnailsDir: TEST_THUMBS_DIR,
      intervalSec: 2,
      durationSec: 24,
      generateThumbnails: true
    });
    const refFps: FrameFingerprint[] = extractedRefFrames.map(f => ({
      id: `rfp_${f.frame_index}`,
      reference_id: refId,
      timestamp_sec: f.timestamp_sec,
      frame_index: f.frame_index,
      phash_hex: f.phash_hex,
      crop_phash_hex: f.crop_phash_hex,
      avg_luminance: f.avg_luminance,
      thumbnail_path: f.thumbnail_path,
      thumbnail_url: f.thumbnail_url,
      created_at: new Date().toISOString()
    }));
    const refAudioFps = await FingerprintEngine.extractAudioFingerprints(masterPath, {
      referenceId: refId,
      intervalSec: 2,
      hopSec: 2
    });

    const reference: ReferenceItem = {
      id: refId,
      title: 'Taylor Swift - Patient Zero',
      rights_holder: 'Republic Records',
      asset_type: 'VOD_FEATURE',
      duration_sec: 24,
      resolution: '640x360',
      fps: 10,
      codec: 'h264',
      source_type: 'UPLOAD',
      source_url: 'https://master.republic.example/patient-zero.mp4',
      file_path: masterPath,
      platform: 'Official Master',
      status: 'FINGERPRINTED',
      provenance_sha256: crypto.createHash('sha256').update(fs.readFileSync(masterPath)).digest('hex'),
      fingerprint_count: refFps.length,
      audio_fingerprint_count: refAudioFps.length,
      created_at: new Date().toISOString()
    };
    db.insertReference(reference);
    db.insertReferenceFingerprints(refFps);
    db.insertReferenceAudioFingerprints(refId, refAudioFps);

    // Also build a 60-segment deterministic synthetic reference for adversarial precision tests
    const synRefV60: FrameFingerprint[] = Array.from({ length: 60 }, (_, idx) => {
      const h = makeDistinctHash(`p3d_syn_v_${idx}`);
      return {
        id: `srfp_${idx}`,
        reference_id: refId,
        timestamp_sec: idx * 2,
        frame_index: idx,
        phash_hex: h,
        crop_phash_hex: h,
        avg_luminance: 120,
        created_at: new Date().toISOString()
      };
    });
    const synRefA60: AudioFingerprint[] = Array.from({ length: 60 }, (_, idx) => ({
      id: `srafp_${idx}`,
      reference_id: refId,
      timestamp_sec: idx * 2,
      frame_index: idx,
      segment_duration_sec: 2,
      audio_phash_hex: makeDistinctHash(`p3d_syn_a_${idx}`),
      rms_energy: 2500,
      spectral_peaks: 90,
      audio_codec: 'aac',
      sample_rate: 8000,
      created_at: new Date().toISOString()
    }));

    const extractCandFromMedia = async (
      candId: string,
      mediaPath: string,
      durationSec: number,
      opts: { skipVideo?: boolean; skipAudio?: boolean } = {}
    ): Promise<{ candFps: FrameFingerprint[]; candAudioFps: AudioFingerprint[] }> => {
      let candFps: FrameFingerprint[] = [];
      let candAudioFps: AudioFingerprint[] = [];
      if (!opts.skipVideo) {
        const frames = await FingerprintEngine.extractVideoFingerprints(mediaPath, {
          referenceId: candId,
          thumbnailsDir: TEST_THUMBS_DIR,
          intervalSec: 2,
          durationSec,
          isCandidate: true,
          generateThumbnails: true
        });
        candFps = frames.map(f => ({
          id: `${candId}_fp_${f.frame_index}`,
          candidate_id: candId,
          timestamp_sec: f.timestamp_sec,
          frame_index: f.frame_index,
          phash_hex: f.phash_hex,
          crop_phash_hex: f.crop_phash_hex,
          avg_luminance: f.avg_luminance,
          thumbnail_path: f.thumbnail_path,
          thumbnail_url: f.thumbnail_url,
          created_at: new Date().toISOString()
        }));
      }
      if (!opts.skipAudio) {
        candAudioFps = await FingerprintEngine.extractAudioFingerprints(mediaPath, {
          candidateId: candId,
          intervalSec: 2,
          hopSec: 0.5
        });
      }
      return { candFps, candAudioFps };
    };

    const runPipelineScenario = async (cfg: {
      id: number;
      category: ScenarioReport['category'];
      name: string;
      pipelineMode: ScenarioReport['pipelineMode'];
      inputConditions: string;
      expectedOutcome: string;
      domain: string;
      platform: string;
      url: string;
      mediaUrl?: string;
      title: string;
      mediaType?: CandidateItem['media_type'];
      durationSec: number;
      candFps: FrameFingerprint[];
      candAudioFps?: AudioFingerprint[];
      audioSourceStatus?: 'EXTRACTED' | 'NO_AUDIO_STREAM' | 'HTML_PLAYER_NO_DIRECT_AUDIO';
      useSyntheticRef60?: boolean;
      isStaticPreviewOnly?: boolean;
      frameSourceKind?: 'DECODED_VIDEO_FRAME' | 'STATIC_PREVIEW_IMAGE' | 'FILMSTRIP_TILE';
      searchQueryProvenance?: string;
      validate: (ctx: {
        comp: ReturnType<typeof FingerprintEngine.compareFingerprintSequences>;
        assess: ReturnType<typeof FingerprintEngine.assessMetadataAndContext>;
        research: ReturnType<typeof CandidateResearchEngine.evaluateCandidateAgainstTarget>;
        persistedEvidence: EvidenceRecord | undefined;
        domainClass: string;
      }) => { ok: boolean; detail?: string };
    }) => {
      const candId = `cand_p3d_${cfg.id}`;
      const refForCompare = cfg.useSyntheticRef60 ? synRefV60 : refFps;
      const refAudioForCompare = cfg.useSyntheticRef60 ? synRefA60 : refAudioFps;
      const refDur = cfg.useSyntheticRef60 ? 120 : 24;

      // Stage 1: Discovery & Metadata Normalization
      const stdMeta = normalizeStandardizedMetadata({
        canonicalTitle: cfg.title,
        durationSec: cfg.durationSec,
        uploader: `${cfg.platform} Uploader`,
        description: `Discovered via search query: ${cfg.searchQueryProvenance || 'Taylor Swift Patient Zero full video'}`
      });

      const candidate: CandidateItem = {
        id: candId,
        reference_id: refId,
        source_url: cfg.url,
        final_url: cfg.url,
        domain: cfg.domain,
        final_domain: cfg.domain,
        platform: cfg.platform,
        media_url: cfg.mediaUrl || cfg.url,
        discovered_title: cfg.title,
        discovery_provider: 'PUBLIC_PLATFORMS',
        discovered_at: new Date().toISOString(),
        pipeline_status: 'ANALYZED',
        acquisition_status: 'ACQUIRED',
        reachability_code: 200,
        reachability_latency_ms: 85,
        media_type: cfg.mediaType || 'MP4',
        media_duration_sec: cfg.durationSec,
        is_live_stream: false,
        matched_keywords: cfg.searchQueryProvenance || 'Taylor Swift Patient Zero',
        standardized_metadata: stdMeta,
        discovery_provenance_json: JSON.stringify({
          source_types: ['title_search'],
          source_urls: [cfg.url],
          media_urls: [cfg.mediaUrl || cfg.url],
          match_methods: ['title_match'],
          matched_content_ids: [refId],
          referring_pages: ['https://search.example/?q=taylor+swift+patient+zero+full'],
          discovered_timestamps: [new Date().toISOString()],
          standardized_metadata: stdMeta
        })
      };

      // Stage 2: Candidate Persistence & Research/Ranking
      db.upsertCandidate(candidate);
      const research = CandidateResearchEngine.evaluateCandidateAgainstTarget({
        candidate,
        reference,
        verifiedPageTitle: cfg.title,
        standardizedMetadata: stdMeta
      });

      // Stage 3-5: Visual, Audio & Multimodal Comparison
      const comp = FingerprintEngine.compareFingerprintSequences(cfg.candFps, refForCompare, {
        referenceDurationSec: refDur,
        candidateDurationSec: cfg.durationSec,
        candidateAudioFps: cfg.candAudioFps,
        referenceAudioFps: cfg.candAudioFps !== undefined || cfg.audioSourceStatus ? refAudioForCompare : undefined,
        audioSourceStatus: cfg.audioSourceStatus,
        isStaticPreviewOnly: cfg.isStaticPreviewOnly,
        frameSourceKind: cfg.frameSourceKind
      });

      // Stage 6: Multimodal & Context Assessment
      const assess = FingerprintEngine.assessMetadataAndContext({
        candidate,
        reference,
        verifiedPageTitle: cfg.title,
        candidateFps: cfg.candFps,
        referenceFps: refForCompare,
        visualSimilarityScore: comp.visualSimilarityScore,
        matchedFramesCount: comp.matchedFramesCount,
        minHammingDist: comp.minHammingDist,
        confidenceScore: comp.confidenceScore,
        audioMatch: comp.audioMatch
      });

      // Stage 7: Evidence Persistence & Chain-of-Custody Seal
      const isConfirmedMatch =
        comp.matchStatus === 'POTENTIAL_MATCH' && assess.overallAssessment === 'MATCH_FOUND';
      const seal = FingerprintEngine.generateCustodySeal({
        candidateUrl: candidate.source_url,
        referenceId: refId,
        confidenceScore: comp.confidenceScore,
        minHammingDist: comp.minHammingDist,
        temporalOffsetSec: comp.temporalOffsetSec,
        samplePairs: comp.samplePairs,
        audioMatch: comp.audioMatch
      });
      const evRecord: EvidenceRecord = {
        id: `ev_${candId}`,
        candidate_id: candId,
        reference_id: refId,
        candidate_url: candidate.source_url,
        candidate_domain: candidate.domain,
        candidate_platform: candidate.platform,
        candidate_title: candidate.discovered_title,
        reference_title: reference.title,
        rights_holder: reference.rights_holder,
        match_status: isConfirmedMatch ? 'POTENTIAL_MATCH' : 'NO_MATCH',
        match_classification:
          !isConfirmedMatch && assess.overallAssessment === 'POSSIBLE_MATCH'
            ? 'UNCERTAIN_MATCH'
            : !isConfirmedMatch && assess.overallAssessment === 'NO_MATCH_FOUND'
            ? 'NO_MATCH'
            : comp.matchClassification,
        confidence_score: comp.confidenceScore,
        visual_similarity_score: comp.visualSimilarityScore,
        metadata_relevance_score: assess.metadataRelevanceScore,
        overall_assessment: assess.overallAssessment,
        metadata_signals: assess.metadataSignals,
        uncertainty_reasons: assess.uncertaintyReasons,
        min_hamming_dist: comp.minHammingDist,
        avg_hamming_dist: comp.avgHammingDist,
        matched_frames_count: comp.matchedFramesCount,
        total_compared_frames: comp.totalComparedFrames,
        temporal_offset_sec: comp.temporalOffsetSec,
        sample_pairs: comp.samplePairs,
        coverage_metrics: comp.coverageMetrics,
        audio_match: comp.audioMatch,
        chain_of_custody_sha256: seal,
        review_decision: 'PENDING',
        created_at: new Date().toISOString()
      };
      db.insertEvidenceRecord(evRecord);
      db.updateCandidateVerification(candId, {
        overall_assessment: assess.overallAssessment,
        visual_similarity_score: comp.visualSimilarityScore,
        metadata_relevance_score: assess.metadataRelevanceScore,
        research_relevance_score: research.research_relevance_score,
        identity_relationship: research.identity_relationship,
        standardized_metadata: stdMeta
      });

      // Stage 8: Domain Classification Sync & Persistence Read-back
      DomainIntelligenceEngine.syncRegistryFromDatabase(db);
      const persistedCand = db.getCandidateById(candId);
      const persistedEv = db.getEvidenceRecords().find(e => e.id === evRecord.id);
      const domEntry = db.getDomainIntelligenceRecord(cfg.domain);
      const domainClass = domEntry?.classification || 'MISSING';
      const sealValid = Boolean(persistedEv && persistedEv.chain_of_custody_sha256 === seal && seal.length === 64);
      const metadataSurvived = Boolean(
        persistedCand &&
          persistedCand.standardized_metadata?.canonicalTitle === cfg.title &&
          persistedCand.standardized_metadata?.uploader === `${cfg.platform} Uploader` &&
          persistedCand.standardized_metadata?.durationSec === cfg.durationSec &&
          persistedEv?.candidate_title === cfg.title
      );

      const validation = cfg.validate({
        comp,
        assess,
        research,
        persistedEvidence: persistedEv,
        domainClass
      });

      const warnings: string[] = [];
      if (comp.audioMatch?.multimodal_alignment_warning) {
        warnings.push(comp.audioMatch.multimodal_alignment_warning);
      }
      for (const r of assess.uncertaintyReasons) {
        if (!warnings.includes(r)) warnings.push(r);
      }

      reports.push({
        id: cfg.id,
        category: cfg.category,
        name: cfg.name,
        pipelineMode: cfg.pipelineMode,
        inputConditions: cfg.inputConditions,
        expectedOutcome: cfg.expectedOutcome,
        actualOverallAssessment: assess.overallAssessment,
        matchStatus: comp.matchStatus,
        matchClassification: evRecord.match_classification || comp.matchClassification,
        visualConfidence: comp.audioMatch?.visual_only_confidence_score ?? comp.confidenceScore,
        audioConfidence: comp.audioMatch?.audio_confidence_score ?? 0,
        finalConfidence: comp.confidenceScore,
        verificationModality:
          comp.audioMatch?.verification_modality ||
          (comp.matchStatus === 'POTENTIAL_MATCH' ? 'VISUAL_ONLY' : 'NONE'),
        multimodalAlignment: comp.audioMatch?.multimodal_alignment_status || 'NOT_APPLICABLE',
        multimodalBonus: comp.audioMatch?.multimodal_bonus_applied ?? 0,
        identityRelationship: research.identity_relationship,
        researchRelevanceScore: research.research_relevance_score,
        domain: cfg.domain,
        domainClassification: domainClass,
        persistedCustodySealValid: sealValid,
        metadataSurvivedPersistence: metadataSurvived,
        warnings: warnings.slice(0, 3),
        status: validation.ok && sealValid && metadataSurvived ? 'PASS' : 'FAIL',
        failureDetail: !validation.ok
          ? validation.detail
          : !sealValid
          ? 'Custody seal mismatch'
          : !metadataSurvived
          ? 'Standardized metadata lost during persistence'
          : undefined
      });
    };

    // ==================================================================
    // GROUP A: GENUINE INFRINGEMENT SCENARIOS (1–7)
    // ==================================================================

    // Scenario 1: Full-length identical video copy (REAL FFmpeg)
    {
      const copyPath = path.join(TEMP_DIR, 's01_full_copy.mp4');
      fs.copyFileSync(masterPath, copyPath);
      const { candFps, candAudioFps } = await extractCandFromMedia('s01', copyPath, 24);
      await runPipelineScenario({
        id: 1,
        category: 'A_GENUINE',
        name: 'Full-length identical video copy',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: 'Bit-identical 24s copy of master MP4 extracted via FFmpeg (visual + 0.5s-hop audio)',
        expectedOutcome: 'MATCH_FOUND, FULL_COPY, MULTIMODAL, ALIGNED (+0.08), domain NOT auto-marked VERIFIED_UNAUTHORIZED_CONTENT',
        domain: 'mirror-hub-01.example',
        platform: 'Direct Stream',
        url: 'https://mirror-hub-01.example/watch/patient-zero-full.mp4',
        title: 'Taylor Swift - Patient Zero Full Video',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchClassification === 'FULL_COPY' &&
            comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
            comp.audioMatch?.multimodal_alignment_status === 'ALIGNED' &&
            domainClass !== 'VERIFIED_UNAUTHORIZED_CONTENT',
          detail: `assess=${assess.overallAssessment}, cls=${comp.matchClassification}, mod=${comp.audioMatch?.verification_modality}, dom=${domainClass}`
        })
      });
    }

    // Scenario 2: Partial-length excerpt (REAL FFmpeg)
    {
      const partialPath = path.join(TEMP_DIR, 's02_partial_10s.mp4');
      runFfmpeg(['-ss', '6', '-t', '10', '-i', masterPath, '-c:v', 'libx264', '-crf', '22', '-c:a', 'aac', '-b:a', '96k', partialPath]);
      const { candFps, candAudioFps } = await extractCandFromMedia('s02', partialPath, 10);
      await runPipelineScenario({
        id: 2,
        category: 'A_GENUINE',
        name: 'Partial-length excerpt',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '10s excerpt sliced from 6s..16s of 24s master (offset -6s), re-muxed via FFmpeg',
        expectedOutcome: 'MATCH_FOUND, PARTIAL_REUSE, MULTIMODAL, ALIGNED',
        domain: 'clips-mirror-02.example',
        platform: 'Direct Stream',
        url: 'https://clips-mirror-02.example/clip/patient-zero-excerpt.mp4',
        title: 'Taylor Swift - Patient Zero Excerpt',
        durationSec: 10,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
            comp.audioMatch?.multimodal_alignment_status === 'ALIGNED',
          detail: `assess=${assess.overallAssessment}, cls=${comp.matchClassification}, mod=${comp.audioMatch?.verification_modality}, align=${comp.audioMatch?.multimodal_alignment_status}`
        })
      });
    }

    // Scenario 3: Multiple separated excerpts from the reference (REAL FFmpeg compilation)
    {
      const seg1 = path.join(TEMP_DIR, 's03_seg1.mp4');
      const gap = path.join(TEMP_DIR, 's03_gap.mp4');
      const seg2 = path.join(TEMP_DIR, 's03_seg2.mp4');
      const compPath = path.join(TEMP_DIR, 's03_compilation.mp4');
      runFfmpeg(['-ss', '2', '-t', '8', '-i', masterPath, '-c:v', 'libx264', '-r', '10', '-c:a', 'aac', '-ar', '44100', '-ac', '1', seg1]);
      runFfmpeg(['-ss', '0', '-t', '6', '-i', unrelatedPath, '-c:v', 'libx264', '-r', '10', '-c:a', 'aac', '-ar', '44100', '-ac', '1', gap]);
      runFfmpeg(['-ss', '14', '-t', '8', '-i', masterPath, '-c:v', 'libx264', '-r', '10', '-c:a', 'aac', '-ar', '44100', '-ac', '1', seg2]);
      runFfmpeg([
        '-i', seg1, '-i', gap, '-i', seg2,
        '-filter_complex', '[0:v][0:a][1:v][1:a][2:v][2:a]concat=n=3:v=1:a=1[v][a]',
        '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '22', '-c:a', 'aac', '-b:a', '128k',
        compPath
      ]);
      const { candFps, candAudioFps } = await extractCandFromMedia('s03', compPath, 22);
      await runPipelineScenario({
        id: 3,
        category: 'A_GENUINE',
        name: 'Multiple separated excerpts from the reference',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '22s FFmpeg compilation: [ref 2..10s] + [6s unrelated filler] + [ref 14..22s] (two distinct offsets)',
        expectedOutcome: 'MATCH_FOUND, MULTIMODAL, ALIGNED across multiple segments',
        domain: 'compilations-03.example',
        platform: 'Direct Stream',
        url: 'https://compilations-03.example/watch/patient-zero-edit.mp4',
        title: 'Taylor Swift - Patient Zero Best Scenes Edit',
        durationSec: 22,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
            comp.audioMatch?.multimodal_alignment_status === 'ALIGNED',
          detail: `assess=${assess.overallAssessment}, cls=${comp.matchClassification}, mod=${comp.audioMatch?.verification_modality}, vSegs=${comp.coverageMetrics.matched_segments.length}, aSegs=${comp.audioMatch?.matched_audio_segments?.length}`
        })
      });
    }

    // Scenario 4: Re-encoded video (REAL FFmpeg heavy compression)
    {
      const reencPath = path.join(TEMP_DIR, 's04_reencoded.mp4');
      runFfmpeg(['-i', masterPath, '-c:v', 'libx264', '-crf', '34', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '48k', reencPath]);
      const { candFps, candAudioFps } = await extractCandFromMedia('s04', reencPath, 24);
      await runPipelineScenario({
        id: 4,
        category: 'A_GENUINE',
        name: 'Re-encoded video',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s master heavily re-encoded via FFmpeg (H.264 CRF 34 + 48kbps AAC)',
        expectedOutcome: 'MATCH_FOUND, MULTIMODAL, ALIGNED',
        domain: 'reencode-04.example',
        platform: 'Direct Stream',
        url: 'https://reencode-04.example/stream/patient-zero-lowq.mp4',
        title: 'Taylor Swift - Patient Zero 360p Reupload',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.audioMatch?.verification_modality === 'MULTIMODAL' &&
            comp.audioMatch?.multimodal_alignment_status === 'ALIGNED',
          detail: `assess=${assess.overallAssessment}, cls=${comp.matchClassification}, mod=${comp.audioMatch?.verification_modality}, conf=${comp.confidenceScore}`
        })
      });
    }

    // Scenario 5: Resized or cropped video (REAL FFmpeg crop + scale)
    {
      const cropPath = path.join(TEMP_DIR, 's05_cropped_resized.mp4');
      runFfmpeg([
        '-i', masterPath,
        '-vf', 'crop=iw*0.82:ih*0.82,scale=320:180',
        '-c:v', 'libx264', '-crf', '26', '-c:a', 'aac', '-b:a', '96k',
        cropPath
      ]);
      const { candFps, candAudioFps } = await extractCandFromMedia('s05', cropPath, 24);
      await runPipelineScenario({
        id: 5,
        category: 'A_GENUINE',
        name: 'Resized or cropped video',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s master cropped to 82% center and downscaled to 320x180 via FFmpeg',
        expectedOutcome: 'MATCH_FOUND (visual crop-invariant + aligned audio)',
        domain: 'cropped-05.example',
        platform: 'Direct Stream',
        url: 'https://cropped-05.example/watch/patient-zero-cropped.mp4',
        title: 'Taylor Swift - Patient Zero Cropped Mirror',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ assess, comp }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            (comp.audioMatch?.verification_modality === 'MULTIMODAL' ||
              comp.audioMatch?.verification_modality === 'AUDIO_ONLY'),
          detail: `assess=${assess.overallAssessment}, mod=${comp.audioMatch?.verification_modality}, vFrames=${comp.matchedFramesCount}, aSegs=${comp.audioMatch?.matched_segments_count}`
        })
      });
    }

    // Scenario 6: Modified video with audio preserved (REAL FFmpeg: unrelated visuals + intact master audio)
    {
      const modVidPath = path.join(TEMP_DIR, 's06_modified_video_audio_preserved.mp4');
      runFfmpeg([
        '-i', unrelatedPath, '-i', masterPath,
        '-map', '0:v', '-map', '1:a',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-shortest',
        modVidPath
      ]);
      const { candFps, candAudioFps } = await extractCandFromMedia('s06', modVidPath, 24);
      await runPipelineScenario({
        id: 6,
        category: 'A_GENUINE',
        name: 'Modified video with audio preserved',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s candidate with completely replaced/unrelated visuals but intact master audio track (96k AAC)',
        expectedOutcome: 'MATCH_FOUND via sustained indisputable AUDIO_ONLY override despite non-matching visuals',
        domain: 'audio-reupload-06.example',
        platform: 'Direct Stream',
        url: 'https://audio-reupload-06.example/watch/patient-zero-visualizer.mp4',
        title: 'Taylor Swift - Patient Zero Audio Visualizer',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            comp.audioMatch?.verification_modality === 'AUDIO_ONLY' &&
            (comp.audioMatch?.audio_confidence_score ?? 0) >= 0.75,
          detail: `assess=${assess.overallAssessment}, mod=${comp.audioMatch?.verification_modality}, aConf=${comp.audioMatch?.audio_confidence_score}, aSegs=${comp.audioMatch?.matched_segments_count}, aAvgDist=${comp.audioMatch?.avg_audio_hamming_dist}`
        })
      });
    }

    // Scenario 7: Genuine audio-only match where video is unavailable (REAL FFmpeg audio-only)
    {
      const audioOnlyPath = path.join(TEMP_DIR, 's07_audio_only.m4a');
      runFfmpeg(['-i', masterPath, '-vn', '-c:a', 'aac', '-b:a', '96k', audioOnlyPath]);
      const { candAudioFps } = await extractCandFromMedia('s07', audioOnlyPath, 24, { skipVideo: true });
      await runPipelineScenario({
        id: 7,
        category: 'A_GENUINE',
        name: 'Genuine audio-only match where video is unavailable',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s M4A audio-only stream extracted from master with 0 candidate video frames',
        expectedOutcome: 'MATCH_FOUND, AUDIO_ONLY, POTENTIAL_MATCH',
        domain: 'audio-stream-07.example',
        platform: 'Direct Audio Stream',
        url: 'https://audio-stream-07.example/audio/patient-zero.m4a',
        title: 'Taylor Swift - Patient Zero Full Audio',
        durationSec: 24,
        candFps: [],
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            comp.audioMatch?.verification_modality === 'AUDIO_ONLY',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, mod=${comp.audioMatch?.verification_modality}, aConf=${comp.audioMatch?.audio_confidence_score}`
        })
      });
    }

    // ==================================================================
    // GROUP B: FALSE-POSITIVE SCENARIOS (8–14)
    // ==================================================================

    // Scenario 8: Unrelated video with coincidentally similar frames
    {
      const candV: FrameFingerprint[] = Array.from({ length: 30 }, (_, i) => ({
        id: `s08_v_${i}`,
        candidate_id: 'cand_p3d_8',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex:
          i === 2 ? flipBits(synRefV60[40].phash_hex, 5, 1)
          : i === 9 ? flipBits(synRefV60[7].phash_hex, 6, 2)
          : i === 17 ? flipBits(synRefV60[52].phash_hex, 4, 3)
          : i === 25 ? flipBits(synRefV60[19].phash_hex, 5, 4)
          : makeDistinctHash(`s08_unrel_v_${i}`),
        crop_phash_hex: makeDistinctHash(`s08_unrel_vc_${i}`),
        avg_luminance: 110,
        thumbnail_path: `/thumbnails/s08_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      const candA: AudioFingerprint[] = Array.from({ length: 30 }, (_, i) => ({
        id: `s08_a_${i}`,
        candidate_id: 'cand_p3d_8',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex: makeDistinctHash(`s08_unrel_a_${i}`),
        rms_energy: 2100,
        spectral_peaks: 75,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 8,
        category: 'B_FALSE_POSITIVE',
        name: 'Unrelated video with coincidentally similar frames',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: '30-frame unrelated video containing 4 tight scattered frame collisions at arbitrary offsets + unrelated audio',
        expectedOutcome: 'NO_MATCH_FOUND, NO_MATCH, NONE modality',
        domain: 'random-clips-08.example',
        platform: 'Direct Stream',
        url: 'https://random-clips-08.example/watch/patient-zero-promo.mp4',
        title: 'Taylor Swift - Patient Zero Discussion Clip',
        durationSec: 60,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok: assess.overallAssessment === 'NO_MATCH_FOUND' && comp.matchStatus === 'NO_MATCH',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, conf=${comp.confidenceScore}`
        })
      });
    }

    // Scenario 9: Unrelated audio with coincidental fingerprint similarities
    {
      const candV: FrameFingerprint[] = Array.from({ length: 30 }, (_, i) => ({
        id: `s09_v_${i}`,
        candidate_id: 'cand_p3d_9',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: makeDistinctHash(`s09_unrel_v_${i}`),
        crop_phash_hex: makeDistinctHash(`s09_unrel_v_${i}`),
        avg_luminance: 115,
        thumbnail_path: `/thumbnails/s09_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      // Isolated audio collisions separated by wide gaps (elle.com pattern) + arbitrary offsets
      const candA: AudioFingerprint[] = Array.from({ length: 30 }, (_, i) => ({
        id: `s09_a_${i}`,
        candidate_id: 'cand_p3d_9',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex:
          i === 3 ? flipBits(synRefA60[10].audio_phash_hex, 8, 1)
          : i === 12 ? flipBits(synRefA60[19].audio_phash_hex, 9, 2)
          : i === 22 ? flipBits(synRefA60[4].audio_phash_hex, 7, 3)
          : makeDistinctHash(`s09_unrel_a_${i}`),
        rms_energy: 2200,
        spectral_peaks: 80,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 9,
        category: 'B_FALSE_POSITIVE',
        name: 'Unrelated audio with coincidental fingerprint similarities',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: '30-frame unrelated video + 30-window unrelated audio containing 3 isolated coincidental audio collisions across wide gaps',
        expectedOutcome: 'NO_MATCH_FOUND, audio NO_MATCH, 0 matched audio segments',
        domain: 'podcast-09.example',
        platform: 'Direct Stream',
        url: 'https://podcast-09.example/ep/patient-zero-talk.mp4',
        title: 'Pop Culture Podcast Discussing Patient Zero',
        durationSec: 60,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            comp.audioMatch?.audio_match_status === 'NO_MATCH' &&
            (comp.audioMatch?.matched_segments_count ?? 0) === 0,
          detail: `assess=${assess.overallAssessment}, aStatus=${comp.audioMatch?.audio_match_status}, aSegs=${comp.audioMatch?.matched_segments_count}`
        })
      });
    }

    // Scenario 10: Reaction video (REAL FFmpeg host visuals + loud voiceover + faint 4s background bleed)
    {
      const reactionPath = path.join(TEMP_DIR, 's10_reaction.mp4');
      generateRichMedia(reactionPath, 'REACTION_AUDIO', masterPath);
      const { candFps, candAudioFps } = await extractCandFromMedia('s10', reactionPath, 24);
      await runPipelineScenario({
        id: 10,
        category: 'B_FALSE_POSITIVE',
        name: 'Reaction video',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s FFmpeg reaction video (unrelated host camera + loud voiceover + faint 4s background bleed at 18% volume)',
        expectedOutcome: 'NO_MATCH_FOUND, youtube.com remains PUBLIC_VIDEO_PLATFORM',
        domain: 'youtube.com',
        platform: 'YouTube',
        url: 'https://www.youtube.com/watch?v=reactTest10A',
        title: 'First Time REACTION to Taylor Swift - Patient Zero Music Video!',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            domainClass === 'PUBLIC_VIDEO_PLATFORM',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, dom=${domainClass}, aSegs=${comp.audioMatch?.matched_segments_count}`
        })
      });
    }

    // Scenario 11: Review or commentary video (REAL FFmpeg original review video)
    {
      const { candFps, candAudioFps } = await extractCandFromMedia('s11', unrelatedPath, 24);
      await runPipelineScenario({
        id: 11,
        category: 'B_FALSE_POSITIVE',
        name: 'Review or commentary video',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s FFmpeg original commentary/review video mentioning target title in metadata & search provenance',
        expectedOutcome: 'NO_MATCH_FOUND, search provenance does not inflate perceptual score, youtube.com stays PUBLIC_VIDEO_PLATFORM',
        domain: 'youtube.com',
        platform: 'YouTube',
        url: 'https://www.youtube.com/watch?v=reviewTest11',
        title: 'Taylor Swift - Patient Zero Music Video Review & Ending Explained',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        searchQueryProvenance: 'Taylor Swift Patient Zero official music video full HD',
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            comp.confidenceScore === 0 &&
            domainClass === 'PUBLIC_VIDEO_PLATFORM',
          detail: `assess=${assess.overallAssessment}, conf=${comp.confidenceScore}, dom=${domainClass}`
        })
      });
    }

    // Scenario 12: News or editorial article embedding unrelated media (REAL FFmpeg on elle.com + 3P CDN)
    {
      const { candFps, candAudioFps } = await extractCandFromMedia('s12', unrelatedPath, 24);
      await runPipelineScenario({
        id: 12,
        category: 'B_FALSE_POSITIVE',
        name: 'News or editorial article embedding unrelated media',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: 'elle.com editorial article matching target title, embedding unrelated 24s MP4 hosted on third-party CDN mos-streaming.hearst.io',
        expectedOutcome: 'NO_MATCH_FOUND, elle.com stays GENERAL_WEB_DOMAIN with 0 confirmed infringements',
        domain: 'elle.com',
        platform: 'elle.com',
        url: 'https://www.elle.com/culture/music/a999999/taylor-swift-patient-zero-article/',
        mediaUrl: 'https://mos-streaming.hearst.io/editorial/unrelated-news-clip.mp4',
        title: 'How to Watch Taylor Swift Patient Zero Music Video - ELLE',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            domainClass === 'GENERAL_WEB_DOMAIN',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, dom=${domainClass}`
        })
      });
    }

    // Scenario 13: Music cover, instrumental or lyric interpretation (REAL FFmpeg cover audio + visuals)
    {
      const coverPath = path.join(TEMP_DIR, 's13_cover.mp4');
      generateRichMedia(coverPath, 'COVER_AUDIO');
      const { candFps, candAudioFps } = await extractCandFromMedia('s13', coverPath, 24);
      await runPipelineScenario({
        id: 13,
        category: 'B_FALSE_POSITIVE',
        name: 'Music cover, instrumental or lyric interpretation',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s FFmpeg acoustic cover/lyric interpretation video (distinct performer visuals & distinct re-recorded audio waveform)',
        expectedOutcome: 'NO_MATCH_FOUND, NO_MATCH, youtube.com stays PUBLIC_VIDEO_PLATFORM',
        domain: 'youtube.com',
        platform: 'YouTube',
        url: 'https://www.youtube.com/watch?v=coverTest13B',
        title: 'Taylor Swift - Patient Zero (Acoustic Guitar Cover & Lyrics)',
        durationSec: 24,
        candFps,
        candAudioFps,
        audioSourceStatus: 'EXTRACTED',
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            domainClass === 'PUBLIC_VIDEO_PLATFORM',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, dom=${domainClass}`
        })
      });
    }

    // Scenario 14: Static thumbnails or filmstrip images mistaken for actual video evidence
    {
      // 6 YouTube static preview thumbnails matching reference hashes on HTML_PLAYER without decoded video or audio
      const ytThumbs: FrameFingerprint[] = [0, 1, 2, 3, 4, 5].map(i => ({
        id: `s14_thumb_${i}`,
        candidate_id: 'cand_p3d_14',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: synRefV60[i].phash_hex,
        crop_phash_hex: synRefV60[i].crop_phash_hex,
        avg_luminance: 120,
        thumbnail_url: `https://i.ytimg.com/vi/staticThumb14/hq${i + 1}.jpg`,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 14,
        category: 'B_FALSE_POSITIVE',
        name: 'Static thumbnails or filmstrip images mistaken for actual video evidence',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: '6 YouTube static preview thumbnails (HTML_PLAYER, i.ytimg.com) with exact 0-bit hash match and no direct audio',
        expectedOutcome: 'NEVER MATCH_FOUND (held at POSSIBLE_MATCH, confidence <= 0.42, NO_MATCH in comparison)',
        domain: 'youtube.com',
        platform: 'YouTube',
        url: 'https://www.youtube.com/watch?v=staticThumb14',
        title: 'Taylor Swift - Patient Zero Official Video',
        mediaType: 'HTML_PLAYER',
        durationSec: 120,
        candFps: ytThumbs,
        candAudioFps: [],
        audioSourceStatus: 'HTML_PLAYER_NO_DIRECT_AUDIO',
        useSyntheticRef60: true,
        validate: ({ comp, assess, domainClass }) => ({
          ok:
            assess.overallAssessment === 'POSSIBLE_MATCH' &&
            comp.matchStatus === 'NO_MATCH' &&
            comp.confidenceScore <= 0.42 &&
            domainClass === 'PUBLIC_VIDEO_PLATFORM',
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, conf=${comp.confidenceScore}`
        })
      });
    }

    // ==================================================================
    // GROUP C: ADVERSARIAL AND EDGE SCENARIOS (15–20)
    // ==================================================================

    // Scenario 15: Repeated reference frames
    {
      const candV: FrameFingerprint[] = Array.from({ length: 8 }, (_, i) => ({
        id: `s15_v_${i}`,
        candidate_id: 'cand_p3d_15',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: flipBits(synRefV60[5].phash_hex, i % 2, i),
        crop_phash_hex: flipBits(synRefV60[5].phash_hex, i % 2, i),
        avg_luminance: 120,
        thumbnail_path: `/thumbnails/s15_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 15,
        category: 'C_ADVERSARIAL',
        name: 'Repeated reference frames',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: '8 candidate frames (0..14s) all repeating/colliding against the same single reference frame ref[5]',
        expectedOutcome: 'NO_MATCH_FOUND, NO_MATCH, is_single_frame_coincidence = true',
        domain: 'static-loop-15.example',
        platform: 'Direct Stream',
        url: 'https://static-loop-15.example/watch/loop.mp4',
        title: 'Taylor Swift - Patient Zero Loop',
        durationSec: 16,
        candFps: candV,
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            comp.coverageMetrics.is_single_frame_coincidence === true,
          detail: `assess=${assess.overallAssessment}, status=${comp.matchStatus}, singleFrame=${comp.coverageMetrics.is_single_frame_coincidence}`
        })
      });
    }

    // Scenario 16: Non-monotonic timestamps
    {
      // Zigzagging/backwards visual reference timestamps + backwards audio timestamps
      const refOrder = [12, 6, 10, 4, 8, 2];
      const candV: FrameFingerprint[] = refOrder.map((refIdx, i) => ({
        id: `s16_v_${i}`,
        candidate_id: 'cand_p3d_16',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: synRefV60[refIdx].phash_hex,
        crop_phash_hex: synRefV60[refIdx].crop_phash_hex,
        avg_luminance: 120,
        thumbnail_path: `/thumbnails/s16_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      const candA: AudioFingerprint[] = [10, 8, 6, 4, 2, 0].map((refIdx, i) => ({
        id: `s16_a_${i}`,
        candidate_id: 'cand_p3d_16',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex: synRefA60[refIdx].audio_phash_hex,
        rms_energy: 2500,
        spectral_peaks: 90,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 16,
        category: 'C_ADVERSARIAL',
        name: 'Non-monotonic timestamps',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: 'Zigzagging visual matches (ref 12,6,10,4,8,2) and strictly backwards audio matches (ref 10,8,6,4,2,0)',
        expectedOutcome: 'NO_MATCH_FOUND, visual NO_MATCH, audio NO_MATCH',
        domain: 'nonmono-16.example',
        platform: 'Direct Stream',
        url: 'https://nonmono-16.example/watch/reversed.mp4',
        title: 'Taylor Swift - Patient Zero Scrambled',
        durationSec: 12,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'NO_MATCH_FOUND' &&
            comp.matchStatus === 'NO_MATCH' &&
            comp.audioMatch?.audio_match_status === 'NO_MATCH',
          detail: `assess=${assess.overallAssessment}, vStatus=${comp.matchStatus}, aStatus=${comp.audioMatch?.audio_match_status}`
        })
      });
    }

    // Scenario 17: Conflicting visual and audio offsets
    {
      // Visual matches ref[0..9] (offset 0s), Audio matches ref[30..39] (offset -60s)
      const candV: FrameFingerprint[] = Array.from({ length: 10 }, (_, i) => ({
        id: `s17_v_${i}`,
        candidate_id: 'cand_p3d_17',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: flipBits(synRefV60[i].phash_hex, 2, i),
        crop_phash_hex: flipBits(synRefV60[i].crop_phash_hex || synRefV60[i].phash_hex, 2, i),
        avg_luminance: 120,
        thumbnail_path: `/thumbnails/s17_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      const candA: AudioFingerprint[] = Array.from({ length: 10 }, (_, i) => ({
        id: `s17_a_${i}`,
        candidate_id: 'cand_p3d_17',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex: flipBits(synRefA60[30 + i].audio_phash_hex, 2, i),
        rms_energy: 2500,
        spectral_peaks: 90,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 17,
        category: 'C_ADVERSARIAL',
        name: 'Conflicting visual and audio offsets',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: '10 visual frames aligned at offset 0s vs 10 audio segments aligned at offset -60s (60s divergence > 6s tolerance)',
        expectedOutcome: 'OFFSET_CONFLICT, 0 bonus, VISUAL_ONLY (NEVER MULTIMODAL), alignment warning recorded, MATCH_FOUND based purely on independent visual evidence',
        domain: 'conflict-17.example',
        platform: 'Direct Stream',
        url: 'https://conflict-17.example/watch/desynced.mp4',
        title: 'Taylor Swift - Patient Zero Desynced Edit',
        durationSec: 20,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok:
            comp.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
            comp.audioMatch?.multimodal_alignment_status === 'OFFSET_CONFLICT' &&
            comp.audioMatch?.multimodal_bonus_applied === 0 &&
            comp.confidenceScore === comp.audioMatch?.visual_only_confidence_score &&
            assess.uncertaintyReasons.some(r => /alignment conflict/i.test(r)) &&
            assess.overallAssessment === 'MATCH_FOUND',
          detail: `mod=${comp.audioMatch?.verification_modality}, align=${comp.audioMatch?.multimodal_alignment_status}, bonus=${comp.audioMatch?.multimodal_bonus_applied}, assess=${assess.overallAssessment}`
        })
      });
    }

    // Scenario 18: Weak visual evidence combined with weak audio evidence
    {
      // 5/60 weak visual frames (dist=7 -> rawVisualConfidence ~0.40) + 3/60 weak audio segments (dist=13 -> audioConf ~0.16)
      const candV: FrameFingerprint[] = Array.from({ length: 60 }, (_, i) => ({
        id: `s18_v_${i}`,
        candidate_id: 'cand_p3d_18',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: i >= 10 && i < 15 ? flipBits(synRefV60[i].phash_hex, 7, i) : makeDistinctHash(`s18_bg_v_${i}`),
        crop_phash_hex: makeDistinctHash(`s18_bg_vc_${i}`),
        avg_luminance: 120,
        thumbnail_path: `/thumbnails/s18_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      const candA: AudioFingerprint[] = Array.from({ length: 60 }, (_, i) => ({
        id: `s18_a_${i}`,
        candidate_id: 'cand_p3d_18',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex: i >= 10 && i < 13 ? flipBits(synRefA60[i].audio_phash_hex, 13, i) : makeDistinctHash(`s18_bg_a_${i}`),
        rms_energy: 2500,
        spectral_peaks: 90,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 18,
        category: 'C_ADVERSARIAL',
        name: 'Weak visual evidence combined with weak audio evidence',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: 'Weak sparse visual (5/60 frames, dist 7 -> rawVis ~0.40 < 0.45) + weak aligned audio (3/60 segs, dist 13 -> audioConf < 0.25)',
        expectedOutcome: 'NO_MATCH_FOUND, NO_MATCH, NONE modality, 0 bonus (neither weak signal elevates the other)',
        domain: 'weak-combo-18.example',
        platform: 'Direct Stream',
        url: 'https://weak-combo-18.example/watch/weak.mp4',
        title: 'Taylor Swift - Patient Zero Clip',
        durationSec: 120,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ comp, assess }) => ({
          ok:
            comp.matchStatus === 'NO_MATCH' &&
            comp.audioMatch?.visual_only_is_match === false &&
            comp.audioMatch?.multimodal_bonus_applied === 0 &&
            comp.audioMatch?.verification_modality === 'NONE' &&
            assess.overallAssessment !== 'MATCH_FOUND',
          detail: `status=${comp.matchStatus}, visMatch=${comp.audioMatch?.visual_only_is_match}, mod=${comp.audioMatch?.verification_modality}, assess=${assess.overallAssessment}, conf=${comp.confidenceScore}`
        })
      });
    }

    // Scenario 19: Identity conflicts despite apparent fingerprint similarities
    {
      // Unrelated cooking show with 20 unrelated video frames + strong 10-segment apparent audio match
      const candV: FrameFingerprint[] = Array.from({ length: 20 }, (_, i) => ({
        id: `s19_v_${i}`,
        candidate_id: 'cand_p3d_19',
        timestamp_sec: i * 2,
        frame_index: i,
        phash_hex: makeDistinctHash(`s19_unrel_v_${i}`),
        crop_phash_hex: makeDistinctHash(`s19_unrel_v_${i}`),
        avg_luminance: 120,
        thumbnail_path: `/thumbnails/s19_${i}.jpg`,
        created_at: new Date().toISOString()
      }));
      const candA: AudioFingerprint[] = Array.from({ length: 12 }, (_, i) => ({
        id: `s19_a_${i}`,
        candidate_id: 'cand_p3d_19',
        timestamp_sec: i * 2,
        frame_index: i,
        segment_duration_sec: 2,
        audio_phash_hex: flipBits(synRefA60[i].audio_phash_hex, 2, i),
        rms_energy: 2500,
        spectral_peaks: 90,
        audio_codec: 'aac',
        sample_rate: 8000,
        created_at: new Date().toISOString()
      }));
      await runPipelineScenario({
        id: 19,
        category: 'C_ADVERSARIAL',
        name: 'Identity conflicts despite apparent fingerprint similarities',
        pipelineMode: 'SYNTHETIC_FIXTURE_E2E',
        inputConditions: 'UNRELATED_CONTENT cooking episode with 20 contradictory decoded video frames + 12-segment apparent audio match (conf > 0.80)',
        expectedOutcome: 'NEVER MATCH_FOUND (held at POSSIBLE_MATCH with explicit identity-conflict warning)',
        domain: 'cooking-tv-19.example',
        platform: 'Direct Stream',
        url: 'https://cooking-tv-19.example/watch/pasta-s04e12.mp4',
        title: 'Gordon Ramsay Cooking Masterclass Season 4 Episode 12 Pasta Recipe',
        durationSec: 40,
        candFps: candV,
        candAudioFps: candA,
        audioSourceStatus: 'EXTRACTED',
        useSyntheticRef60: true,
        validate: ({ assess, research }) => ({
          ok:
            research.identity_relationship === 'UNRELATED_CONTENT' &&
            assess.overallAssessment === 'POSSIBLE_MATCH' &&
            assess.uncertaintyReasons.some(r => /identity/i.test(r)),
          detail: `idRel=${research.identity_relationship}, assess=${assess.overallAssessment}`
        })
      });
    }

    // Scenario 20: Missing or unavailable audio without penalising valid visual evidence (REAL FFmpeg -an)
    {
      const mutedPath = path.join(TEMP_DIR, 's20_video_only_no_audio.mp4');
      runFfmpeg(['-i', masterPath, '-c:v', 'copy', '-an', mutedPath]);
      const { candFps } = await extractCandFromMedia('s20', mutedPath, 24, { skipAudio: true });
      const baselineVisualOnly = FingerprintEngine.compareFingerprintSequences(candFps, refFps, {
        referenceDurationSec: 24,
        candidateDurationSec: 24
      });
      await runPipelineScenario({
        id: 20,
        category: 'C_ADVERSARIAL',
        name: 'Missing or unavailable audio without penalising valid visual evidence',
        pipelineMode: 'REAL_FFMPEG_E2E',
        inputConditions: '24s FFmpeg video-only MP4 (-an, NO_AUDIO_STREAM) compared against full master',
        expectedOutcome: 'MATCH_FOUND, VISUAL_ONLY, identical confidence to no-audio-opts baseline (0 penalty)',
        domain: 'muted-mirror-20.example',
        platform: 'Direct Stream',
        url: 'https://muted-mirror-20.example/watch/patient-zero-muted.mp4',
        title: 'Taylor Swift - Patient Zero Video Only',
        durationSec: 24,
        candFps,
        candAudioFps: [],
        audioSourceStatus: 'NO_AUDIO_STREAM',
        validate: ({ comp, assess }) => ({
          ok:
            assess.overallAssessment === 'MATCH_FOUND' &&
            comp.matchStatus === 'POTENTIAL_MATCH' &&
            comp.audioMatch?.audio_match_status === 'UNAVAILABLE' &&
            comp.audioMatch?.verification_modality === 'VISUAL_ONLY' &&
            comp.confidenceScore === baselineVisualOnly.confidenceScore,
          detail: `assess=${assess.overallAssessment}, conf=${comp.confidenceScore}, baseConf=${baselineVisualOnly.confidenceScore}, mod=${comp.audioMatch?.verification_modality}`
        })
      });
    }

    // Verify zero domains were automatically promoted to VERIFIED_UNAUTHORIZED_CONTENT by unreviewed matches
    const allDomains = db.getAllDomainIntelligenceRecords();
    const unauthorizedAutoPromotions = allDomains.filter(d => d.classification === 'VERIFIED_UNAUTHORIZED_CONTENT');

    const liveShaAfter = fs.existsSync(LIVE_DB_PATH)
      ? crypto.createHash('sha256').update(fs.readFileSync(LIVE_DB_PATH)).digest('hex')
      : null;

    const passCount = reports.filter(r => r.status === 'PASS').length;
    const failCount = reports.filter(r => r.status === 'FAIL').length;

    console.log(
      JSON.stringify(
        {
          summary: {
            totalScenarios: reports.length,
            passed: passCount,
            failed: failCount,
            realFfmpegScenarios: reports.filter(r => r.pipelineMode === 'REAL_FFMPEG_E2E').length,
            syntheticFixtureScenarios: reports.filter(r => r.pipelineMode === 'SYNTHETIC_FIXTURE_E2E').length,
            unauthorizedAutoPromotionsCount: unauthorizedAutoPromotions.length,
            liveDbUnchanged: liveShaBefore === liveShaAfter,
            liveShaBefore,
            liveShaAfter
          },
          reports
        },
        null,
        2
      )
    );

    if (failCount > 0 || unauthorizedAutoPromotions.length > 0 || liveShaBefore !== liveShaAfter) {
      process.exitCode = 1;
    }
  } finally {
    try {
      fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    } catch {}
  }
}

runMatrix().catch(err => {
  console.error('Forensic E2E regression matrix fatal error:', err);
  process.exit(1);
});
