/**
 * SPECTRA Audio Fingerprinting Pipeline Orchestrator
 *
 * Coordinates automatic full-duration chunked audio extraction for references
 * (with safe incremental resumption that preserves existing rows) and honest
 * candidate audio extraction with explicit status diagnostics.
 */

import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/database.js';
import { FingerprintEngine } from './fingerprint.js';
import { AudioFingerprint, AudioMatchMetrics, CandidateItem } from '../types.js';
import { gcsMediaStore } from '../storage/gcsMediaStore.js';
import { postgresStore } from '../storage/postgresStore.js';

export interface ReferenceAudioExtractionResult {
  referenceId: string;
  status: 'COMPLETE' | 'PARTIAL' | 'EXTRACTING' | 'NO_AUDIO_STREAM' | 'NOT_EXTRACTED' | 'FAILED';
  existingSegmentsBefore: number;
  newlyExtractedSegments: number;
  totalSegments: number;
  expectedSegments: number;
  extractedDurationSec: number;
  progressPct: number;
  codec?: string;
  resumedFromSec: number;
  alreadyComplete: boolean;
  background?: boolean;
  error?: string;
}

const activeReferenceJobs = new Map<string, Promise<ReferenceAudioExtractionResult>>();
let backfillRunning = false;

export class AudioPipeline {
  public static isExtractingReference(referenceId: string): boolean {
    return activeReferenceJobs.has(referenceId);
  }

  /**
   * Automatically extracts (or safely resumes/completes) full-duration audio fingerprints
   * for a registered reference without ever deleting existing segments unless forceReplace=true.
   */
  public static async ensureReferenceAudioExtracted(
    referenceId: string,
    options: {
      intervalSec?: number;
      forceReplace?: boolean;
      awaitCompletion?: boolean;
      sourceMediaPath?: string;
      startOffsetSec?: number;
      maxDurationSec?: number;
    } = {}
  ): Promise<ReferenceAudioExtractionResult> {
    const existingPromise = activeReferenceJobs.get(referenceId);
    if (existingPromise) {
      if (options.awaitCompletion === false) {
        const ref = db.getReferenceById(referenceId);
        const summary = db.getReferenceAudioSummary(referenceId, ref?.duration_sec);
        return {
          referenceId,
          status: summary.audio_extraction_status,
          existingSegmentsBefore: summary.audio_fingerprint_count,
          newlyExtractedSegments: 0,
          totalSegments: summary.audio_fingerprint_count,
          expectedSegments: summary.expected_audio_segments,
          extractedDurationSec: summary.audio_extracted_duration_sec,
          progressPct: summary.audio_extraction_progress_pct,
          codec: summary.audio_codec,
          resumedFromSec: summary.audio_extracted_duration_sec,
          alreadyComplete: summary.audio_extraction_status === 'COMPLETE',
          background: true
        };
      }
      return existingPromise;
    }

    const ref = db.getReferenceById(referenceId);
    if (!ref) {
      return {
        referenceId,
        status: 'FAILED',
        existingSegmentsBefore: 0,
        newlyExtractedSegments: 0,
        totalSegments: 0,
        expectedSegments: 0,
        extractedDurationSec: 0,
        progressPct: 0,
        resumedFromSec: 0,
        alreadyComplete: false,
        error: `Reference "${referenceId}" not found.`
      };
    }

    let mediaSource =
      (options.sourceMediaPath && (fs.existsSync(options.sourceMediaPath) || /^https?:\/\//i.test(options.sourceMediaPath))
        ? options.sourceMediaPath
        : null) ||
      db.resolveExistingReferenceVideoPath(ref) ||
      (ref.media_url && /^https?:\/\//i.test(ref.media_url) && !FingerprintEngine.extractYouTubeVideoId(ref.media_url)
        ? ref.media_url
        : null);

    if (!mediaSource && gcsMediaStore.isEnabled() && ref.file_path) {
      const uploadsDir = path.resolve(process.cwd(), 'uploads');
      const restoredPath = await gcsMediaStore.ensureLocalReferenceMedia(ref.id, ref.file_path, uploadsDir);
      if (restoredPath && fs.existsSync(restoredPath)) {
        mediaSource = restoredPath;
      }
    }

    const intervalSec = options.intervalSec && options.intervalSec > 0 ? options.intervalSec : 2;
    const forceReplace = Boolean(options.forceReplace);

    if (!mediaSource) {
      const summary = db.getReferenceAudioSummary(ref.id, ref.duration_sec, intervalSec);
      return {
        referenceId: ref.id,
        status: summary.audio_extraction_status,
        existingSegmentsBefore: summary.audio_fingerprint_count,
        newlyExtractedSegments: 0,
        totalSegments: summary.audio_fingerprint_count,
        expectedSegments: summary.expected_audio_segments,
        extractedDurationSec: summary.audio_extracted_duration_sec,
        progressPct: summary.audio_extraction_progress_pct,
        codec: summary.audio_codec,
        resumedFromSec: summary.audio_extracted_duration_sec,
        alreadyComplete: summary.audio_extraction_status === 'COMPLETE',
        error: 'Reference source media is not available on disk for audio extraction.'
      };
    }

    const initialCursor = db.getReferenceAudioResumeCursor(ref.id, ref.duration_sec, intervalSec);
    if (
      initialCursor.isComplete &&
      !forceReplace &&
      options.startOffsetSec === undefined &&
      options.maxDurationSec === undefined
    ) {
      const summary = db.getReferenceAudioSummary(ref.id, ref.duration_sec, intervalSec);
      return {
        referenceId: ref.id,
        status: 'COMPLETE',
        existingSegmentsBefore: initialCursor.existingCount,
        newlyExtractedSegments: 0,
        totalSegments: summary.audio_fingerprint_count,
        expectedSegments: summary.expected_audio_segments,
        extractedDurationSec: summary.audio_extracted_duration_sec,
        progressPct: 100,
        codec: summary.audio_codec,
        resumedFromSec: initialCursor.nextStartOffsetSec,
        alreadyComplete: true
      };
    }

    const runExtraction = async (): Promise<ReferenceAudioExtractionResult> => {
      const probe = await FingerprintEngine.probeAudioStreamMetadata(mediaSource);
      const totalDurationSec = Math.max(
        ref.duration_sec || 0,
        probe.durationSec || 0
      );

      if (!probe.hasAudioStream) {
        const reason = probe.probeError
          ? `Audio stream probe failed: ${probe.probeError}`
          : 'No decodable audio stream found in reference media container.';
        db.setReferenceAudioExtractionState(ref.id, {
          status: 'NO_AUDIO_STREAM',
          progressPct: 0,
          extractedSegments: initialCursor.existingCount,
          expectedSegments: 0,
          extractedDurationSec: 0,
          error: reason
        });
        return {
          referenceId: ref.id,
          status: 'NO_AUDIO_STREAM',
          existingSegmentsBefore: initialCursor.existingCount,
          newlyExtractedSegments: 0,
          totalSegments: initialCursor.existingCount,
          expectedSegments: 0,
          extractedDurationSec: 0,
          progressPct: 0,
          resumedFromSec: 0,
          alreadyComplete: false,
          error: reason
        };
      }

      const cursor = db.getReferenceAudioResumeCursor(ref.id, totalDurationSec, intervalSec);
      const expectedSegments =
        totalDurationSec > 0 ? Math.max(1, Math.floor(totalDurationSec / intervalSec)) : cursor.expectedSegments;

      if (cursor.isComplete && !forceReplace && options.startOffsetSec === undefined && options.maxDurationSec === undefined) {
        db.setReferenceAudioExtractionState(ref.id, {
          status: 'COMPLETE',
          progressPct: 100,
          extractedSegments: cursor.existingCount,
          expectedSegments,
          extractedDurationSec: totalDurationSec,
          codec: probe.audioCodec
        });
        return {
          referenceId: ref.id,
          status: 'COMPLETE',
          existingSegmentsBefore: cursor.existingCount,
          newlyExtractedSegments: 0,
          totalSegments: cursor.existingCount,
          expectedSegments,
          extractedDurationSec: totalDurationSec,
          progressPct: 100,
          codec: probe.audioCodec,
          resumedFromSec: cursor.nextStartOffsetSec,
          alreadyComplete: true
        };
      }

      let startOffsetSec = 0;
      let startFrameIndex = 0;
      let baseExistingCount = cursor.existingCount;

      if (forceReplace) {
        // Only clear if explicitly requested and audio stream is verified decodable
        db.clearReferenceAudioFingerprints(ref.id);
        baseExistingCount = 0;
        startOffsetSec = options.startOffsetSec && options.startOffsetSec > 0 ? options.startOffsetSec : 0;
        startFrameIndex = Math.round(startOffsetSec / intervalSec);
      } else if (options.startOffsetSec !== undefined && options.startOffsetSec >= 0) {
        startOffsetSec = options.startOffsetSec;
        startFrameIndex = Math.round(startOffsetSec / intervalSec);
      } else if (cursor.existingCount > 0) {
        // Safe incremental resumption: preserve existing rows 0..N-1 verbatim
        startOffsetSec = cursor.nextStartOffsetSec;
        startFrameIndex = cursor.nextFrameIndex;
      }

      // Guard against seeking past media end when resuming near EOF
      if (totalDurationSec > 0 && startOffsetSec >= totalDurationSec - intervalSec * 0.5 && baseExistingCount > 0) {
        db.setReferenceAudioExtractionState(ref.id, {
          status: 'COMPLETE',
          progressPct: 100,
          extractedSegments: baseExistingCount,
          expectedSegments,
          extractedDurationSec: totalDurationSec,
          codec: probe.audioCodec
        });
        return {
          referenceId: ref.id,
          status: 'COMPLETE',
          existingSegmentsBefore: baseExistingCount,
          newlyExtractedSegments: 0,
          totalSegments: baseExistingCount,
          expectedSegments,
          extractedDurationSec: totalDurationSec,
          progressPct: 100,
          codec: probe.audioCodec,
          resumedFromSec: startOffsetSec,
          alreadyComplete: true
        };
      }

      const initialPct =
        expectedSegments > 0
          ? Math.min(99, Number(((baseExistingCount / expectedSegments) * 100).toFixed(1)))
          : 0;
      db.setReferenceAudioExtractionState(ref.id, {
        status: 'EXTRACTING',
        progressPct: initialPct,
        extractedSegments: baseExistingCount,
        expectedSegments,
        extractedDurationSec: startOffsetSec,
        codec: probe.audioCodec
      });

      let newlyExtracted = 0;

      try {
        await FingerprintEngine.extractAudioFingerprints(mediaSource, {
          intervalSec,
          totalDurationSec,
          startOffsetSec,
          startFrameIndex,
          maxDurationSec: options.maxDurationSec,
          chunkSegments: 150,
          referenceId: ref.id,
          collectAll: false,
          onChunkExtracted: (chunk, progress) => {
            if (chunk.length > 0) {
              db.insertReferenceAudioFingerprints(ref.id, chunk);
              newlyExtracted += chunk.length;
              const currentTotal = baseExistingCount + newlyExtracted;
              const pct =
                expectedSegments > 0
                  ? Math.min(99.9, Number(((currentTotal / expectedSegments) * 100).toFixed(1)))
                  : 0;
              db.setReferenceAudioExtractionState(ref.id, {
                status: 'EXTRACTING',
                progressPct: pct,
                extractedSegments: currentTotal,
                expectedSegments,
                extractedDurationSec: progress.processedDurationSec,
                codec: probe.audioCodec
              });
            }
          }
        });

        // Recompute ground truth summary from SQLite
        db.clearReferenceAudioExtractionState(ref.id);
        const finalSummary = db.getReferenceAudioSummary(ref.id, totalDurationSec, intervalSec);
        db.setReferenceAudioExtractionState(ref.id, {
          status:
            finalSummary.audio_extraction_status === 'COMPLETE'
              ? 'COMPLETE'
              : finalSummary.audio_fingerprint_count > 0
              ? 'PARTIAL'
              : 'FAILED',
          progressPct: finalSummary.audio_extraction_progress_pct,
          extractedSegments: finalSummary.audio_fingerprint_count,
          expectedSegments: finalSummary.expected_audio_segments,
          extractedDurationSec: finalSummary.audio_extracted_duration_sec,
          codec: finalSummary.audio_codec || probe.audioCodec
        });

        if (newlyExtracted > 0) {
          try {
            db.syncUserReferencesJournal();
          } catch {}
        }

        if (postgresStore.isPostgresConfigured()) {
          await postgresStore.flush();
        }

        console.log(
          `[Audio Pipeline] Reference "${ref.title}" (${ref.id}): ${finalSummary.audio_fingerprint_count}/${finalSummary.expected_audio_segments} audio segments (${finalSummary.audio_extraction_status}, +${newlyExtracted} new, resumed from ${startOffsetSec}s, codec=${finalSummary.audio_codec || probe.audioCodec || 'pcm'}).`
        );

        return {
          referenceId: ref.id,
          status: finalSummary.audio_extraction_status,
          existingSegmentsBefore: baseExistingCount,
          newlyExtractedSegments: newlyExtracted,
          totalSegments: finalSummary.audio_fingerprint_count,
          expectedSegments: finalSummary.expected_audio_segments,
          extractedDurationSec: finalSummary.audio_extracted_duration_sec,
          progressPct: finalSummary.audio_extraction_progress_pct,
          codec: finalSummary.audio_codec || probe.audioCodec,
          resumedFromSec: startOffsetSec,
          alreadyComplete: false
        };
      } catch (err: any) {
        const msg = err?.message || 'Audio extraction failed';
        const afterSummary = db.getReferenceAudioSummary(ref.id, totalDurationSec, intervalSec);
        db.setReferenceAudioExtractionState(ref.id, {
          status: 'FAILED',
          progressPct: afterSummary.audio_extraction_progress_pct,
          extractedSegments: afterSummary.audio_fingerprint_count,
          expectedSegments: afterSummary.expected_audio_segments,
          extractedDurationSec: afterSummary.audio_extracted_duration_sec,
          codec: afterSummary.audio_codec || probe.audioCodec,
          error: msg
        });
        console.warn(`[Audio Pipeline] Reference "${ref.title}" (${ref.id}) extraction error: ${msg}`);
        return {
          referenceId: ref.id,
          status: afterSummary.audio_fingerprint_count > 0 ? 'PARTIAL' : 'FAILED',
          existingSegmentsBefore: baseExistingCount,
          newlyExtractedSegments: newlyExtracted,
          totalSegments: afterSummary.audio_fingerprint_count,
          expectedSegments: afterSummary.expected_audio_segments,
          extractedDurationSec: afterSummary.audio_extracted_duration_sec,
          progressPct: afterSummary.audio_extraction_progress_pct,
          codec: afterSummary.audio_codec || probe.audioCodec,
          resumedFromSec: startOffsetSec,
          alreadyComplete: false,
          error: msg
        };
      }
    };

    const jobPromise = runExtraction().finally(() => {
      activeReferenceJobs.delete(referenceId);
    });
    activeReferenceJobs.set(referenceId, jobPromise);

    if (options.awaitCompletion === false) {
      const summary = db.getReferenceAudioSummary(ref.id, ref.duration_sec, intervalSec);
      return {
        referenceId: ref.id,
        status: 'EXTRACTING',
        existingSegmentsBefore: initialCursor.existingCount,
        newlyExtractedSegments: 0,
        totalSegments: summary.audio_fingerprint_count,
        expectedSegments: summary.expected_audio_segments,
        extractedDurationSec: summary.audio_extracted_duration_sec,
        progressPct: summary.audio_extraction_progress_pct,
        codec: summary.audio_codec,
        resumedFromSec: initialCursor.nextStartOffsetSec,
        alreadyComplete: false,
        background: true
      };
    }

    return jobPromise;
  }

  /**
   * Safely backfills incomplete audio fingerprints for existing registered references
   * on server startup without clearing or altering any existing rows.
   */
  public static async backfillIncompleteReferencesAudio(): Promise<void> {
    if (backfillRunning) return;
    if (postgresStore.isDatabaseUnavailable().unavailable) return;
    backfillRunning = true;
    try {
      const refs = db.getReferences();
      const uploadsDir = path.resolve(process.cwd(), 'uploads');
      for (const ref of refs) {
        if (ref.status !== 'FINGERPRINTED' && ref.status !== 'REGISTERED') continue;
        let localVideo = db.resolveExistingReferenceVideoPath(ref);
        if (!localVideo && gcsMediaStore.isEnabled() && ref.file_path) {
          localVideo = await gcsMediaStore.ensureLocalReferenceMedia(ref.id, ref.file_path, uploadsDir);
        }
        if (!localVideo) continue;
        const cursor = db.getReferenceAudioResumeCursor(ref.id, ref.duration_sec, 2);
        if (cursor.isComplete) {
          continue;
        }
        console.log(
          `[Audio Backfill] Safely completing audio fingerprints for "${ref.title}" (${ref.id}): ${cursor.existingCount}/${cursor.expectedSegments} existing segments, resuming at ${cursor.nextStartOffsetSec}s (preserving existing rows 0..${Math.max(0, cursor.nextFrameIndex - 1)}).`
        );
        await this.ensureReferenceAudioExtracted(ref.id, {
          intervalSec: 2,
          forceReplace: false,
          awaitCompletion: true,
          sourceMediaPath: localVideo
        });
      }
    } catch (err: any) {
      console.warn('[Audio Backfill] Notice:', err?.message || err);
    } finally {
      backfillRunning = false;
    }
  }

  /**
   * Extracts and persists full-duration candidate audio fingerprints when candidate media
   * is genuinely accessible, using 1-second overlapping hops on 2-second windows for accurate
   * partial-clip phase alignment. Returns honest diagnostics when audio is inaccessible.
   */
  public static async extractCandidateAudioSafely(params: {
    candidate: CandidateItem;
    resolvedMediaUrl?: string;
    mediaType?: string;
    reachabilityCode?: number;
    mediaDurationSec?: number;
    log?: (msg: string) => void;
  }): Promise<{
    fingerprints: AudioFingerprint[];
    audioSourceStatus: NonNullable<AudioMatchMetrics['audio_source_status']>;
    audioStatusReason: string;
  }> {
    const { candidate, resolvedMediaUrl, mediaType, reachabilityCode, mediaDurationSec, log } = params;
    const emit = (msg: string) => {
      if (log) log(msg);
    };

    const existing = db.getCandidateAudioFingerprints(candidate.id);
    if (existing.length > 0) {
      return {
        fingerprints: existing,
        audioSourceStatus: 'EXTRACTED',
        audioStatusReason: `Loaded ${existing.length} persisted candidate audio fingerprint segments.`
      };
    }

    const localFile =
      candidate.file_path && fs.existsSync(candidate.file_path) ? candidate.file_path : null;
    const candidateHttpSource =
      resolvedMediaUrl ||
      (candidate.media_url && /^https?:\/\//i.test(candidate.media_url) ? candidate.media_url : null);

    const isYouTubeOrEmbedPage = Boolean(
      !localFile &&
      (mediaType === 'HTML_PLAYER' ||
        (candidateHttpSource &&
          (FingerprintEngine.extractYouTubeVideoId(candidateHttpSource) ||
            /dailymotion\.com\/video\//i.test(candidateHttpSource) ||
            /vimeo\.com\/\d+/i.test(candidateHttpSource))))
    );

    const mediaSource = localFile || (!isYouTubeOrEmbedPage ? candidateHttpSource : null);

    if (!mediaSource) {
      if (isYouTubeOrEmbedPage) {
        const reason =
          'Candidate is an HTML player page without a direct decodable audio stream; only visual/static frames were reachable.';
        emit(`[Audio Verification] ${reason}`);
        return {
          fingerprints: [],
          audioSourceStatus: 'HTML_PLAYER_NO_DIRECT_AUDIO',
          audioStatusReason: reason
        };
      }
      const isBlocked =
        reachabilityCode === 401 ||
        reachabilityCode === 403 ||
        reachabilityCode === 404 ||
        reachabilityCode === 429 ||
        reachabilityCode === 451;
      const reason = isBlocked
        ? `Candidate audio stream inaccessible (HTTP ${reachabilityCode}).`
        : 'No direct decodable candidate audio stream URL was resolved.';
      emit(`[Audio Verification] ${reason}`);
      return {
        fingerprints: [],
        audioSourceStatus: 'INACCESSIBLE_OR_BLOCKED',
        audioStatusReason: reason
      };
    }

    const probe = await FingerprintEngine.probeAudioStreamMetadata(mediaSource);
    if (!probe.hasAudioStream) {
      const errLower = (probe.probeError || '').toLowerCase();
      const isHttpBlocked =
        /403|401|404|forbidden|unauthorized|denied|captcha|cloudflare|timeout|refused|reset|invalid data found/i.test(
          errLower
        );
      if (isHttpBlocked && /^https?:\/\//i.test(mediaSource)) {
        const reason = `Candidate media URL blocked or returned non-media response during audio probe (${probe.probeError || 'HTTP/container error'}).`;
        emit(`[Audio Verification] ${reason}`);
        return {
          fingerprints: [],
          audioSourceStatus: 'INACCESSIBLE_OR_BLOCKED',
          audioStatusReason: reason
        };
      }
      const reason = probe.probeError
        ? `No decodable audio stream found in candidate media (${probe.probeError}).`
        : 'Candidate media container contains no audio track (video-only/muted stream).';
      emit(`[Audio Verification] ${reason}`);
      return {
        fingerprints: [],
        audioSourceStatus: 'NO_AUDIO_STREAM',
        audioStatusReason: reason
      };
    }

    const effectiveDur = Math.max(mediaDurationSec || 0, probe.durationSec || 0);
    // Use 0.05s (50ms) Nyquist hop on 2-second windows for candidate clips <= 2 minutes so arbitrary
    // fractional-second clip cuts and AAC priming delays align within <= 25ms (< 0.5 sub-frame) of the reference 2s grid.
    const hopSec =
      effectiveDur > 0 && effectiveDur <= 120
        ? 0.05
        : effectiveDur > 0 && effectiveDur <= 300
        ? 0.1
        : effectiveDur > 0 && effectiveDur <= 900
        ? 0.5
        : 2;
    let totalSaved = 0;

    db.clearCandidateAudioFingerprints(candidate.id);
    const extracted = await FingerprintEngine.extractAudioFingerprints(mediaSource, {
      intervalSec: 2,
      hopSec,
      totalDurationSec: effectiveDur,
      chunkSegments: 150,
      candidateId: candidate.id,
      collectAll: true,
      onChunkExtracted: chunk => {
        if (chunk.length > 0) {
          db.insertCandidateAudioFingerprints(candidate.id, chunk);
          totalSaved += chunk.length;
        }
      }
    });

    if (extracted.length === 0 && totalSaved === 0) {
      const reason = 'Candidate audio stream was detected by ffprobe, but zero PCM segments could be decoded.';
      emit(`[Audio Verification] ${reason}`);
      return {
        fingerprints: [],
        audioSourceStatus: 'INACCESSIBLE_OR_BLOCKED',
        audioStatusReason: reason
      };
    }

    if (postgresStore.isPostgresConfigured()) {
      await postgresStore.flush();
    }

    const persisted = db.getCandidateAudioFingerprints(candidate.id);
    emit(
      `[Stage 4 Audio Fingerprinting] Extracted and persisted ${persisted.length} full-duration candidate audio segments (window=2s, hop=${hopSec}s, codec=${probe.audioCodec || 'pcm'}, duration=${effectiveDur.toFixed(1)}s).`
    );
    return {
      fingerprints: persisted,
      audioSourceStatus: 'EXTRACTED',
      audioStatusReason: `Extracted ${persisted.length} candidate audio segments across ${effectiveDur.toFixed(1)}s (${probe.audioCodec || 'pcm'}).`
    };
  }
}
