/**
 * SPECTRA Private Google Cloud Storage (GCS) Media & Backup Adapter
 *
 * Uses Cloud Run Service Account IAM (Application Default Credentials) by default.
 * Never hardcodes credentials or secrets. Falls back cleanly to local disk when
 * GCS_BUCKET_NAME is not configured so existing SQLite/local workflows remain unbroken.
 */

import fs from 'node:fs';
import path from 'node:path';
import { Storage, Bucket } from '@google-cloud/storage';

export interface GcsHealthStatus {
  enabled: boolean;
  reachable: boolean;
  bucket?: string;
  prefix: string;
  authMode: 'CLOUD_RUN_IAM_ADC' | 'KEY_FILE_ENV' | 'DISABLED';
  latencyMs?: number;
  error?: string;
}

export interface GcsUploadedObject {
  bucket: string;
  objectKey: string;
  gcsUri: string;
  sizeBytes: number;
}

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]{1,220}$/;

function sanitizeSegment(input: string, fallback = 'item'): string {
  const base = path.basename(String(input || '')).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return fallback;
  return base.slice(0, 220);
}

function guessMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.json') return 'application/json';
  if (ext === '.gz') return 'application/gzip';
  return 'application/octet-stream';
}

export class GcsMediaStore {
  private storage: Storage | null = null;
  private bucket: Bucket | null = null;
  private bucketName: string;
  private prefix: string;
  private authMode: 'CLOUD_RUN_IAM_ADC' | 'KEY_FILE_ENV' | 'DISABLED';
  private lastHealthError: string | null = null;

  constructor() {
    this.bucketName = String(process.env.GCS_BUCKET_NAME || '').trim();
    this.prefix = String(process.env.GCS_PREFIX || 'spectra')
      .trim()
      .replace(/^\/+|\/+$/g, '') || 'spectra';

    if (!this.bucketName) {
      this.authMode = 'DISABLED';
      return;
    }

    const keyFilename = String(process.env.GCS_KEY_FILE || '').trim();
    if (keyFilename) {
      this.authMode = 'KEY_FILE_ENV';
      this.storage = new Storage({ keyFilename });
    } else {
      // Cloud Run Service Account IAM via Application Default Credentials (no hardcoded keys)
      this.authMode = 'CLOUD_RUN_IAM_ADC';
      this.storage = new Storage();
    }
    this.bucket = this.storage.bucket(this.bucketName);
  }

  public isEnabled(): boolean {
    return Boolean(this.bucket && this.bucketName);
  }

  public getBucketName(): string | undefined {
    return this.bucketName || undefined;
  }

  public getPrefix(): string {
    return this.prefix;
  }

  public buildReferenceMediaKey(referenceId: string, fileName: string): string {
    const safeRef = sanitizeSegment(referenceId, 'ref');
    const safeFile = sanitizeSegment(fileName, 'media.mp4');
    return `${this.prefix}/uploads/${safeRef}/${safeFile}`;
  }

  public buildThumbnailKey(fileName: string): string {
    const safeFile = sanitizeSegment(fileName, 'frame.jpg');
    return `${this.prefix}/thumbnails/${safeFile}`;
  }

  public buildBackupKey(fileName: string): string {
    const safeFile = sanitizeSegment(fileName, 'backup.json');
    return `${this.prefix}/backups/db/${safeFile}`;
  }

  /**
   * Checks live connectivity and IAM permissions against the configured private GCS bucket.
   */
  public async checkHealth(): Promise<GcsHealthStatus> {
    if (!this.isEnabled() || !this.bucket) {
      return {
        enabled: false,
        reachable: false,
        prefix: this.prefix,
        authMode: 'DISABLED'
      };
    }

    const start = Date.now();
    try {
      const [exists] = await this.bucket.exists();
      const latencyMs = Date.now() - start;
      if (!exists) {
        const error = `Configured GCS bucket "${this.bucketName}" does not exist or is not visible to the service account.`;
        this.lastHealthError = error;
        return {
          enabled: true,
          reachable: false,
          bucket: this.bucketName,
          prefix: this.prefix,
          authMode: this.authMode,
          latencyMs,
          error
        };
      }
      this.lastHealthError = null;
      return {
        enabled: true,
        reachable: true,
        bucket: this.bucketName,
        prefix: this.prefix,
        authMode: this.authMode,
        latencyMs
      };
    } catch (err: any) {
      const error = err?.message ? String(err.message).slice(0, 300) : 'GCS bucket health check failed';
      this.lastHealthError = error;
      return {
        enabled: true,
        reachable: false,
        bucket: this.bucketName,
        prefix: this.prefix,
        authMode: this.authMode,
        latencyMs: Date.now() - start,
        error
      };
    }
  }

  public getLastError(): string | null {
    return this.lastHealthError;
  }

  /**
   * Streams an original reference MP4 file into private GCS without loading it into RAM.
   */
  public async uploadReferenceMedia(
    referenceId: string,
    localFilePath: string
  ): Promise<GcsUploadedObject | null> {
    if (!this.isEnabled() || !this.bucket) return null;
    if (!localFilePath || !fs.existsSync(localFilePath)) return null;

    const stat = fs.statSync(localFilePath);
    const fileName = sanitizeSegment(path.basename(localFilePath), 'master.mp4');
    const objectKey = this.buildReferenceMediaKey(referenceId, fileName);

    await this.bucket.upload(localFilePath, {
      destination: objectKey,
      resumable: stat.size > 5 * 1024 * 1024,
      metadata: {
        contentType: guessMimeType(fileName),
        metadata: {
          referenceId: sanitizeSegment(referenceId, 'ref'),
          originalFileName: fileName
        }
      }
    });

    return {
      bucket: this.bucketName,
      objectKey,
      gcsUri: `gs://${this.bucketName}/${objectKey}`,
      sizeBytes: stat.size
    };
  }

  /**
   * Restores an original reference MP4 from private GCS to local uploads/ cache
   * if the container restarted and lost its local file.
   */
  public async ensureLocalReferenceMedia(
    referenceId: string,
    expectedLocalFilePath: string,
    uploadsDir: string
  ): Promise<string | null> {
    if (expectedLocalFilePath && fs.existsSync(expectedLocalFilePath)) {
      return expectedLocalFilePath;
    }
    if (!this.isEnabled() || !this.bucket) return null;

    const baseName = sanitizeSegment(path.basename(expectedLocalFilePath || ''), '');
    const resolvedUploadsDir = path.resolve(uploadsDir);
    if (!fs.existsSync(resolvedUploadsDir)) {
      fs.mkdirSync(resolvedUploadsDir, { recursive: true });
    }

    const candidateKeys: string[] = [];
    if (baseName) {
      candidateKeys.push(this.buildReferenceMediaKey(referenceId, baseName));
    }

    // If filename changed or wasn't exact, list objects under uploads/<referenceId>/
    let matchedKey: string | null = null;
    for (const key of candidateKeys) {
      try {
        const [exists] = await this.bucket.file(key).exists();
        if (exists) {
          matchedKey = key;
          break;
        }
      } catch {}
    }

    if (!matchedKey && SAFE_ID_RE.test(referenceId)) {
      try {
        const [files] = await this.bucket.getFiles({
          prefix: `${this.prefix}/uploads/${sanitizeSegment(referenceId, 'ref')}/`,
          maxResults: 5
        });
        if (files.length > 0) {
          matchedKey = files[0].name;
        }
      } catch {}
    }

    if (!matchedKey) return null;

    const targetFileName = sanitizeSegment(path.basename(matchedKey), `${sanitizeSegment(referenceId)}.mp4`);
    const targetPath = path.resolve(resolvedUploadsDir, targetFileName);
    if (!targetPath.startsWith(resolvedUploadsDir + path.sep)) {
      throw new Error('Blocked unsafe target path during GCS media restore');
    }

    const tmpPath = `${targetPath}.gcs_tmp_${process.pid}_${Date.now()}`;
    try {
      await this.bucket.file(matchedKey).download({ destination: tmpPath });
      fs.renameSync(tmpPath, targetPath);
      return targetPath;
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      throw err;
    }
  }

  /**
   * Streams a reference media file directly from GCS by filename when serving /uploads/:filename
   * on a freshly booted container.
   */
  public async findAndDownloadUploadByFilename(
    fileName: string,
    uploadsDir: string
  ): Promise<string | null> {
    if (!this.isEnabled() || !this.bucket) return null;
    const safeName = sanitizeSegment(fileName, '');
    if (!safeName || !SAFE_FILENAME_RE.test(safeName)) return null;

    const resolvedUploadsDir = path.resolve(uploadsDir);
    const targetPath = path.resolve(resolvedUploadsDir, safeName);
    if (!targetPath.startsWith(resolvedUploadsDir + path.sep)) return null;
    if (fs.existsSync(targetPath)) return targetPath;

    try {
      const [files] = await this.bucket.getFiles({
        prefix: `${this.prefix}/uploads/`,
        maxResults: 500
      });
      const match = files.find(f => path.basename(f.name) === safeName);
      if (!match) return null;

      if (!fs.existsSync(resolvedUploadsDir)) {
        fs.mkdirSync(resolvedUploadsDir, { recursive: true });
      }
      const tmpPath = `${targetPath}.gcs_tmp_${process.pid}_${Date.now()}`;
      await match.download({ destination: tmpPath });
      fs.renameSync(tmpPath, targetPath);
      return targetPath;
    } catch {
      return null;
    }
  }

  /**
   * Uploads an extracted JPEG frame or thumbnail buffer to private GCS.
   */
  public async uploadThumbnailBuffer(
    fileName: string,
    buffer: Buffer,
    mimeType = 'image/jpeg'
  ): Promise<GcsUploadedObject | null> {
    if (!this.isEnabled() || !this.bucket || !buffer || buffer.length === 0) return null;
    const safeName = sanitizeSegment(fileName, '');
    if (!safeName) return null;

    const objectKey = this.buildThumbnailKey(safeName);
    await this.bucket.file(objectKey).save(buffer, {
      resumable: false,
      metadata: {
        contentType: mimeType,
        cacheControl: 'private, max-age=3600'
      }
    });

    return {
      bucket: this.bucketName,
      objectKey,
      gcsUri: `gs://${this.bucketName}/${objectKey}`,
      sizeBytes: buffer.length
    };
  }

  /**
   * Uploads a batch of local JPEG frame files to private GCS with bounded concurrency.
   */
  public async uploadThumbnailsBatch(
    localFilePaths: string[],
    concurrency = 8
  ): Promise<{ uploaded: number; skipped: number; failed: number }> {
    if (!this.isEnabled() || !this.bucket || localFilePaths.length === 0) {
      return { uploaded: 0, skipped: localFilePaths.length, failed: 0 };
    }

    const uniquePaths = Array.from(new Set(localFilePaths.filter(p => p && fs.existsSync(p))));
    let uploaded = 0;
    let failed = 0;
    let idx = 0;

    const worker = async () => {
      while (idx < uniquePaths.length) {
        const current = uniquePaths[idx++];
        try {
          const safeName = sanitizeSegment(path.basename(current), '');
          if (!safeName) continue;
          const objectKey = this.buildThumbnailKey(safeName);
          await this.bucket!.upload(current, {
            destination: objectKey,
            resumable: false,
            metadata: {
              contentType: guessMimeType(safeName),
              cacheControl: 'private, max-age=3600'
            }
          });
          uploaded++;
        } catch {
          failed++;
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, uniquePaths.length) }, () => worker());
    await Promise.all(workers);
    return { uploaded, skipped: localFilePaths.length - uniquePaths.length, failed };
  }

  /**
   * Downloads a thumbnail/frame JPEG from private GCS and caches it locally in thumbnailsDir.
   */
  public async downloadThumbnailBuffer(
    fileName: string,
    localThumbnailsDir?: string
  ): Promise<{ buffer: Buffer; mimeType: string } | null> {
    if (!this.isEnabled() || !this.bucket) return null;
    const safeName = sanitizeSegment(fileName, '');
    if (!safeName || !SAFE_FILENAME_RE.test(safeName)) return null;

    const objectKey = this.buildThumbnailKey(safeName);
    try {
      const file = this.bucket.file(objectKey);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [buffer] = await file.download();
      if (!buffer || buffer.length === 0) return null;

      if (localThumbnailsDir) {
        try {
          const resolvedDir = path.resolve(localThumbnailsDir);
          if (!fs.existsSync(resolvedDir)) {
            fs.mkdirSync(resolvedDir, { recursive: true });
          }
          const cachePath = path.resolve(resolvedDir, safeName);
          if (cachePath.startsWith(resolvedDir + path.sep)) {
            fs.writeFileSync(cachePath, buffer);
          }
        } catch {}
      }

      return { buffer, mimeType: guessMimeType(safeName) };
    } catch {
      return null;
    }
  }

  /**
   * Uploads an independent database/fingerprint backup archive to private GCS.
   */
  public async uploadBackupArchive(
    fileName: string,
    payload: Buffer | string
  ): Promise<GcsUploadedObject | null> {
    if (!this.isEnabled() || !this.bucket) return null;
    const safeName = sanitizeSegment(fileName, `backup_${Date.now()}.json`);
    const objectKey = this.buildBackupKey(safeName);
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');

    await this.bucket.file(objectKey).save(buf, {
      resumable: buf.length > 5 * 1024 * 1024,
      metadata: {
        contentType: guessMimeType(safeName)
      }
    });

    return {
      bucket: this.bucketName,
      objectKey,
      gcsUri: `gs://${this.bucketName}/${objectKey}`,
      sizeBytes: buf.length
    };
  }

  public async listBackupArchives(): Promise<Array<{ name: string; objectKey: string; sizeBytes: number; updated: string }>> {
    if (!this.isEnabled() || !this.bucket) return [];
    try {
      const [files] = await this.bucket.getFiles({
        prefix: `${this.prefix}/backups/db/`,
        maxResults: 100
      });
      return files
        .map(f => ({
          name: path.basename(f.name),
          objectKey: f.name,
          sizeBytes: Number(f.metadata?.size || 0),
          updated: String(f.metadata?.updated || '')
        }))
        .sort((a, b) => b.updated.localeCompare(a.updated));
    } catch {
      return [];
    }
  }

  public async downloadBackupArchive(fileName: string): Promise<Buffer | null> {
    if (!this.isEnabled() || !this.bucket) return null;
    const safeName = sanitizeSegment(fileName, '');
    if (!safeName || !SAFE_FILENAME_RE.test(safeName)) return null;
    const objectKey = this.buildBackupKey(safeName);
    try {
      const file = this.bucket.file(objectKey);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [buf] = await file.download();
      return buf;
    } catch {
      return null;
    }
  }
}

export const gcsMediaStore = new GcsMediaStore();
