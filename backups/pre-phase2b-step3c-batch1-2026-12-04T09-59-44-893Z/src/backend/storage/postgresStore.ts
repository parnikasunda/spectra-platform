/**
 * SPECTRA Durable Cloud SQL (PostgreSQL) Persistence Adapter
 *
 * Option 1 — Zero Auth Changes:
 * - Connects directly to Cloud SQL / PostgreSQL via `pg` Pool using server-side env vars
 *   (PGHOST / CLOUDSQL_CONNECTION_NAME Unix socket / PGUSER / PGPASSWORD / PGDATABASE / DATABASE_URL).
 * - Preserves 100% of existing synchronous SQLite ArgusDatabase functionality and keeps
 *   SQLite intact as an instant rollback (`DB_BACKEND=sqlite`).
 * - Provides startup hydration (PostgreSQL -> local SQLite working engine), strict FIFO
 *   write-through synchronization with mandatory flush-before-response, explicit DB health
 *   gating (so an unavailable DB never looks like an empty Reference Library), and
 *   checksum-verified portable backup export/import + non-destructive SQLite->PostgreSQL migration.
 */

import { Pool, PoolConfig } from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type DbBackendMode = 'postgres' | 'sqlite';

export type StorageMode =
  | 'CLOUD_SQL_AND_GCS'
  | 'CLOUD_SQL_LOCAL_MEDIA'
  | 'LOCAL_SQLITE_DEV'
  | 'EXPLICIT_SQLITE_ROLLBACK'
  | 'UNAVAILABLE';

export interface GcsVerificationSummary {
  enabled: boolean;
  reachable: boolean;
  bucket?: string;
  error?: string;
}

export interface StorageHealthReport {
  environment: 'CLOUD_RUN_PRODUCTION' | 'LOCAL_DEV_PREVIEW';
  configuredBackend: DbBackendMode;
  activeBackend: DbBackendMode;
  storageMode: StorageMode;
  status: 'HEALTHY' | 'UNAVAILABLE' | 'DEGRADED';
  durableDatabase: boolean;
  persistentStorageActive: boolean;
  productionPersistenceRequired: boolean;
  postgres: {
    configured: boolean;
    connected: boolean;
    hydrated: boolean;
    host?: string;
    database?: string;
    latencyMs?: number;
    pendingWrites: number;
    lastWriteError?: string | null;
    error?: string | null;
  };
  sqlite: {
    path: string;
    integrityOk: boolean;
    error?: string | null;
  };
  counts: Record<string, number>;
  checkedAt: string;
}

/**
 * Distinguishes deployed production Cloud Run from local development and AI Studio dev preview.
 * - Local dev / AI Studio preview: runs cleanly on SQLite unless Cloud SQL env vars are provided.
 * - Deployed Cloud Run production: requires verified PostgreSQL + private GCS unless explicitly
 *   rolled back with DB_BACKEND=sqlite.
 */
export function isDeployedCloudRunProduction(): boolean {
  if (String(process.env.REQUIRE_PERSISTENT_STORAGE || '').trim().toLowerCase() === 'true') {
    return true;
  }
  const isAiStudioDevPreview =
    Boolean(process.env.CONTROL_PLANE_PORT) ||
    String(process.env.K_SERVICE || '').startsWith('ais-dev-');
  if (isAiStudioDevPreview) {
    return false;
  }
  return process.env.NODE_ENV === 'production' || Boolean(process.env.K_SERVICE);
}

export interface PortableBackupSnapshot {
  format: 'SPECTRA_PORTABLE_BACKUP_V1';
  createdAt: string;
  sourceBackend: DbBackendMode;
  counts: Record<string, number>;
  tables: Record<string, Record<string, any>[]>;
  sha256: string;
}

export const SPECTRA_TABLES_IN_ORDER = [
  'reference_items',
  'reference_fingerprints',
  'reference_audio_fingerprints',
  'discovery_sources',
  'discovery_jobs',
  'candidates',
  'candidate_fingerprints',
  'candidate_audio_fingerprints',
  'evidence_records',
  'coverage_snapshots',
  'domain_intelligence_registry'
] as const;

export type SpectraTableName = (typeof SPECTRA_TABLES_IN_ORDER)[number];

const TABLE_PRIMARY_KEY: Record<SpectraTableName, string> = {
  reference_items: 'id',
  reference_fingerprints: 'id',
  reference_audio_fingerprints: 'id',
  discovery_sources: 'id',
  discovery_jobs: 'id',
  candidates: 'id',
  candidate_fingerprints: 'id',
  candidate_audio_fingerprints: 'id',
  evidence_records: 'id',
  coverage_snapshots: 'id',
  domain_intelligence_registry: 'domain'
};

export const TABLE_COLUMNS: Record<SpectraTableName, readonly string[]> = {
  reference_items: [
    'id', 'title', 'rights_holder', 'asset_type', 'duration_sec', 'resolution',
    'fps', 'codec', 'source_type', 'source_url', 'platform', 'season_episode_info',
    'provider_integration_status', 'file_path', 'thumbnail_url', 'created_at',
    'status', 'provenance_sha256', 'fingerprint_count', 'notes', 'final_url',
    'media_url', 'acquisition_status', 'authorization_provenance', 'last_acquisition_at',
    'acquisition_error', 'detected_player_provider', 'embedded_player_metadata_json',
    'inspection_status', 'sample_interval_sec', 'expected_frame_count',
    'extracted_frame_count', 'first_extracted_timestamp_sec', 'last_extracted_timestamp_sec',
    'extraction_status', 'extraction_error', 'extraction_progress_pct'
  ],
  reference_fingerprints: [
    'id', 'reference_id', 'timestamp_sec', 'frame_index', 'phash_hex',
    'avg_luminance', 'thumbnail_data', 'thumbnail_path', 'thumbnail_url',
    'created_at', 'vhash_hex', 'crop_phash_hex'
  ],
  reference_audio_fingerprints: [
    'id', 'reference_id', 'timestamp_sec', 'frame_index', 'segment_duration_sec',
    'audio_phash_hex', 'rms_energy', 'spectral_peaks', 'audio_codec',
    'sample_rate', 'created_at'
  ],
  discovery_sources: [
    'id', 'name', 'url', 'source_type', 'enabled', 'last_scan_at', 'last_scan_status',
    'last_scan_outcome', 'pages_inspected', 'inspected_urls_json', 'candidates_discovered',
    'direct_media_found', 'duplicates_merged', 'acquisitions_succeeded',
    'acquisitions_restricted', 'frames_extracted', 'fingerprinted_count',
    'failure_reasons_json', 'created_at'
  ],
  discovery_jobs: [
    'id', 'name', 'target_reference_id', 'provider', 'query_params', 'status',
    'candidates_found', 'started_at', 'completed_at', 'error_message'
  ],
  candidates: [
    'id', 'job_id', 'reference_id', 'matched_content_id', 'source_type', 'match_method',
    'discovery_provenance_json', 'source_url', 'domain', 'discovered_title',
    'discovery_provider', 'source_category', 'asset_kind', 'discovered_at',
    'pipeline_status', 'reachability_code', 'reachability_latency_ms', 'media_type',
    'media_resolution', 'media_duration_sec', 'is_live_stream', 'drm_scheme',
    'raw_headers_json', 'verification_logs', 'last_inspected_at', 'media_url',
    'canonical_url', 'platform', 'acquisition_status', 'frame_evidence', 'thumbnail_url',
    'visual_similarity_score', 'metadata_relevance_score', 'overall_assessment',
    'original_url', 'final_url', 'final_domain', 'referring_page', 'matched_keywords',
    'crawl_status', 'duplicate_count', 'candidate_classification', 'research_relevance_score',
    'identity_relationship', 'detected_identity_json', 'research_stage', 'comparison_stage'
  ],
  candidate_fingerprints: [
    'id', 'candidate_id', 'timestamp_sec', 'frame_index', 'phash_hex',
    'avg_luminance', 'thumbnail_data', 'thumbnail_path', 'thumbnail_url',
    'created_at', 'vhash_hex', 'crop_phash_hex'
  ],
  candidate_audio_fingerprints: [
    'id', 'candidate_id', 'timestamp_sec', 'frame_index', 'segment_duration_sec',
    'audio_phash_hex', 'rms_energy', 'spectral_peaks', 'audio_codec',
    'sample_rate', 'created_at'
  ],
  evidence_records: [
    'id', 'candidate_id', 'reference_id', 'candidate_url', 'candidate_domain',
    'candidate_platform', 'candidate_title', 'reference_title', 'rights_holder',
    'match_status', 'match_classification', 'confidence_score', 'visual_similarity_score',
    'metadata_relevance_score', 'overall_assessment', 'metadata_signals_json',
    'captured_frames_json', 'uncertainty_reasons_json', 'min_hamming_dist',
    'avg_hamming_dist', 'matched_frames_count', 'total_compared_frames',
    'temporal_offset_sec', 'sample_pairs_json', 'audio_match_json',
    'chain_of_custody_sha256', 'reviewed_by', 'review_decision', 'review_notes',
    'reviewed_at', 'takedown_generated_at', 'takedown_notice_text', 'created_at',
    'reference_duration_sec', 'candidate_duration_sec', 'total_reference_frames',
    'total_candidate_frames', 'unique_reference_frames_matched',
    'unique_candidate_frames_matched', 'reference_coverage_pct',
    'candidate_coverage_pct', 'coverage_metrics_json'
  ],
  coverage_snapshots: [
    'id', 'job_id', 'reference_id', 'reference_title', 'preset_mode',
    'max_unique_candidates', 'deep_research_limit', 'forensic_comparison_limit',
    'overall_estimated_coverage_pct', 'measured_source_inspection_pct',
    'candidate_research_coverage_pct', 'forensic_comparison_coverage_pct',
    'sources_configured', 'sources_checked', 'queries_executed', 'pages_discovered',
    'pages_inspected', 'raw_discovered_count', 'unique_candidates_count',
    'relevant_candidates_count', 'researched_candidates_count', 'awaiting_research_count',
    'queued_for_comparison_count', 'compared_candidates_count', 'rejected_count',
    'created_at'
  ],
  domain_intelligence_registry: [
    'domain', 'canonical_domain', 'root_brand_token', 'classification',
    'classification_confidence', 'classification_evidence_json', 'discovery_origin',
    'first_discovered_at', 'last_seen_at', 'last_revisited_at', 'revisit_count',
    'accessibility_status', 'last_http_status', 'last_latency_ms',
    'redirect_target_domain', 'related_mirror_domains_json', 'associated_pages_json',
    'embedded_hosts_json', 'direct_media_urls_json', 'direct_media_count',
    'candidate_count', 'matched_reference_ids_json', 'potential_match_count',
    'confirmed_infringement_count', 'discovery_history_json', 'notes'
  ]
};

/**
 * Complete PostgreSQL DDL matching SPECTRA's 11 SQLite tables and 14 indexes 1:1.
 * Avoids all SQLite-only constructs (PRAGMA, INSERT OR REPLACE, sqlite_master).
 */
export const POSTGRES_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS reference_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  rights_holder TEXT NOT NULL,
  asset_type TEXT NOT NULL,
  duration_sec DOUBLE PRECISION NOT NULL,
  resolution TEXT NOT NULL,
  fps DOUBLE PRECISION NOT NULL,
  codec TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_url TEXT,
  platform TEXT,
  season_episode_info TEXT,
  provider_integration_status TEXT,
  file_path TEXT,
  thumbnail_url TEXT,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,
  provenance_sha256 TEXT NOT NULL,
  fingerprint_count INTEGER DEFAULT 0,
  notes TEXT,
  final_url TEXT,
  media_url TEXT,
  acquisition_status TEXT,
  authorization_provenance TEXT,
  last_acquisition_at TEXT,
  acquisition_error TEXT,
  detected_player_provider TEXT,
  embedded_player_metadata_json TEXT,
  inspection_status TEXT,
  sample_interval_sec DOUBLE PRECISION,
  expected_frame_count INTEGER,
  extracted_frame_count INTEGER,
  first_extracted_timestamp_sec DOUBLE PRECISION,
  last_extracted_timestamp_sec DOUBLE PRECISION,
  extraction_status TEXT,
  extraction_error TEXT,
  extraction_progress_pct DOUBLE PRECISION
);

CREATE TABLE IF NOT EXISTS reference_fingerprints (
  id TEXT PRIMARY KEY,
  reference_id TEXT NOT NULL REFERENCES reference_items(id) ON DELETE CASCADE,
  timestamp_sec DOUBLE PRECISION NOT NULL,
  frame_index INTEGER NOT NULL,
  phash_hex TEXT NOT NULL,
  avg_luminance DOUBLE PRECISION NOT NULL,
  thumbnail_data TEXT,
  thumbnail_path TEXT,
  thumbnail_url TEXT,
  created_at TEXT NOT NULL,
  vhash_hex TEXT,
  crop_phash_hex TEXT
);
CREATE INDEX IF NOT EXISTS idx_ref_fp_ref_id ON reference_fingerprints(reference_id);

CREATE TABLE IF NOT EXISTS reference_audio_fingerprints (
  id TEXT PRIMARY KEY,
  reference_id TEXT NOT NULL REFERENCES reference_items(id) ON DELETE CASCADE,
  timestamp_sec DOUBLE PRECISION NOT NULL,
  frame_index INTEGER NOT NULL,
  segment_duration_sec DOUBLE PRECISION DEFAULT 2.0,
  audio_phash_hex TEXT NOT NULL,
  rms_energy DOUBLE PRECISION NOT NULL DEFAULT 0,
  spectral_peaks INTEGER NOT NULL DEFAULT 0,
  audio_codec TEXT,
  sample_rate INTEGER DEFAULT 8000,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ref_audio_fp_ref_id ON reference_audio_fingerprints(reference_id);

CREATE TABLE IF NOT EXISTS discovery_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL DEFAULT 'configured_website',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_scan_at TEXT,
  last_scan_status TEXT DEFAULT 'IDLE',
  last_scan_outcome TEXT,
  pages_inspected INTEGER DEFAULT 0,
  inspected_urls_json TEXT,
  candidates_discovered INTEGER DEFAULT 0,
  direct_media_found INTEGER DEFAULT 0,
  duplicates_merged INTEGER DEFAULT 0,
  acquisitions_succeeded INTEGER DEFAULT 0,
  acquisitions_restricted INTEGER DEFAULT 0,
  frames_extracted INTEGER DEFAULT 0,
  fingerprinted_count INTEGER DEFAULT 0,
  failure_reasons_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discovery_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target_reference_id TEXT REFERENCES reference_items(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  query_params TEXT NOT NULL,
  status TEXT NOT NULL,
  candidates_found INTEGER DEFAULT 0,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES discovery_jobs(id) ON DELETE SET NULL,
  reference_id TEXT REFERENCES reference_items(id) ON DELETE SET NULL,
  matched_content_id TEXT,
  source_type TEXT,
  match_method TEXT,
  discovery_provenance_json TEXT,
  source_url TEXT NOT NULL,
  domain TEXT NOT NULL,
  discovered_title TEXT NOT NULL,
  discovery_provider TEXT NOT NULL,
  source_category TEXT,
  asset_kind TEXT,
  discovered_at TEXT NOT NULL,
  pipeline_status TEXT NOT NULL,
  reachability_code INTEGER DEFAULT 0,
  reachability_latency_ms DOUBLE PRECISION DEFAULT 0,
  media_type TEXT NOT NULL,
  media_resolution TEXT,
  media_duration_sec DOUBLE PRECISION,
  is_live_stream INTEGER DEFAULT 0,
  drm_scheme TEXT,
  raw_headers_json TEXT,
  verification_logs TEXT,
  last_inspected_at TEXT,
  media_url TEXT,
  canonical_url TEXT,
  platform TEXT,
  acquisition_status TEXT,
  frame_evidence TEXT,
  thumbnail_url TEXT,
  visual_similarity_score DOUBLE PRECISION,
  metadata_relevance_score DOUBLE PRECISION,
  overall_assessment TEXT,
  original_url TEXT,
  final_url TEXT,
  final_domain TEXT,
  referring_page TEXT,
  matched_keywords TEXT,
  crawl_status TEXT,
  duplicate_count INTEGER DEFAULT 0,
  candidate_classification TEXT,
  research_relevance_score DOUBLE PRECISION,
  identity_relationship TEXT,
  detected_identity_json TEXT,
  research_stage TEXT,
  comparison_stage TEXT
);
CREATE INDEX IF NOT EXISTS idx_candidate_ref ON candidates(reference_id);
CREATE INDEX IF NOT EXISTS idx_candidate_domain ON candidates(domain);
CREATE INDEX IF NOT EXISTS idx_candidate_source_url ON candidates(source_url);

CREATE TABLE IF NOT EXISTS candidate_fingerprints (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  timestamp_sec DOUBLE PRECISION NOT NULL,
  frame_index INTEGER NOT NULL,
  phash_hex TEXT NOT NULL,
  avg_luminance DOUBLE PRECISION DEFAULT 0,
  thumbnail_data TEXT,
  thumbnail_path TEXT,
  thumbnail_url TEXT,
  created_at TEXT NOT NULL,
  vhash_hex TEXT,
  crop_phash_hex TEXT
);
CREATE INDEX IF NOT EXISTS idx_cand_fp_cand_id ON candidate_fingerprints(candidate_id);

CREATE TABLE IF NOT EXISTS candidate_audio_fingerprints (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  timestamp_sec DOUBLE PRECISION NOT NULL,
  frame_index INTEGER NOT NULL,
  segment_duration_sec DOUBLE PRECISION DEFAULT 2.0,
  audio_phash_hex TEXT NOT NULL,
  rms_energy DOUBLE PRECISION NOT NULL DEFAULT 0,
  spectral_peaks INTEGER NOT NULL DEFAULT 0,
  audio_codec TEXT,
  sample_rate INTEGER DEFAULT 8000,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cand_audio_fp_cand_id ON candidate_audio_fingerprints(candidate_id);

CREATE TABLE IF NOT EXISTS evidence_records (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  reference_id TEXT NOT NULL REFERENCES reference_items(id) ON DELETE CASCADE,
  candidate_url TEXT NOT NULL,
  candidate_domain TEXT NOT NULL,
  candidate_platform TEXT,
  candidate_title TEXT,
  reference_title TEXT NOT NULL,
  rights_holder TEXT NOT NULL,
  match_status TEXT NOT NULL,
  match_classification TEXT,
  confidence_score DOUBLE PRECISION NOT NULL,
  visual_similarity_score DOUBLE PRECISION,
  metadata_relevance_score DOUBLE PRECISION,
  overall_assessment TEXT,
  metadata_signals_json TEXT,
  captured_frames_json TEXT,
  uncertainty_reasons_json TEXT,
  min_hamming_dist INTEGER NOT NULL,
  avg_hamming_dist DOUBLE PRECISION NOT NULL,
  matched_frames_count INTEGER NOT NULL,
  total_compared_frames INTEGER NOT NULL,
  temporal_offset_sec DOUBLE PRECISION NOT NULL,
  sample_pairs_json TEXT NOT NULL,
  audio_match_json TEXT,
  chain_of_custody_sha256 TEXT NOT NULL,
  reviewed_by TEXT,
  review_decision TEXT NOT NULL,
  review_notes TEXT,
  reviewed_at TEXT,
  takedown_generated_at TEXT,
  takedown_notice_text TEXT,
  created_at TEXT NOT NULL,
  reference_duration_sec DOUBLE PRECISION,
  candidate_duration_sec DOUBLE PRECISION,
  total_reference_frames INTEGER,
  total_candidate_frames INTEGER,
  unique_reference_frames_matched INTEGER,
  unique_candidate_frames_matched INTEGER,
  reference_coverage_pct DOUBLE PRECISION,
  candidate_coverage_pct DOUBLE PRECISION,
  coverage_metrics_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_evidence_cand ON evidence_records(candidate_id);
CREATE INDEX IF NOT EXISTS idx_evidence_ref ON evidence_records(reference_id);

CREATE TABLE IF NOT EXISTS coverage_snapshots (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES discovery_jobs(id) ON DELETE SET NULL,
  reference_id TEXT REFERENCES reference_items(id) ON DELETE SET NULL,
  reference_title TEXT,
  preset_mode TEXT NOT NULL DEFAULT 'STANDARD',
  max_unique_candidates INTEGER NOT NULL DEFAULT 250,
  deep_research_limit INTEGER NOT NULL DEFAULT 200,
  forensic_comparison_limit INTEGER NOT NULL DEFAULT 100,
  overall_estimated_coverage_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  measured_source_inspection_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  candidate_research_coverage_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  forensic_comparison_coverage_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
  sources_configured INTEGER NOT NULL DEFAULT 0,
  sources_checked INTEGER NOT NULL DEFAULT 0,
  queries_executed INTEGER NOT NULL DEFAULT 0,
  pages_discovered INTEGER NOT NULL DEFAULT 0,
  pages_inspected INTEGER NOT NULL DEFAULT 0,
  raw_discovered_count INTEGER NOT NULL DEFAULT 0,
  unique_candidates_count INTEGER NOT NULL DEFAULT 0,
  relevant_candidates_count INTEGER NOT NULL DEFAULT 0,
  researched_candidates_count INTEGER NOT NULL DEFAULT 0,
  awaiting_research_count INTEGER NOT NULL DEFAULT 0,
  queued_for_comparison_count INTEGER NOT NULL DEFAULT 0,
  compared_candidates_count INTEGER NOT NULL DEFAULT 0,
  rejected_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coverage_snap_job ON coverage_snapshots(job_id);
CREATE INDEX IF NOT EXISTS idx_coverage_snap_ref ON coverage_snapshots(reference_id);

CREATE TABLE IF NOT EXISTS domain_intelligence_registry (
  domain TEXT PRIMARY KEY,
  canonical_domain TEXT NOT NULL,
  root_brand_token TEXT NOT NULL,
  classification TEXT NOT NULL,
  classification_confidence DOUBLE PRECISION DEFAULT 0.5,
  classification_evidence_json TEXT NOT NULL,
  discovery_origin TEXT NOT NULL,
  first_discovered_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_revisited_at TEXT,
  revisit_count INTEGER DEFAULT 0,
  accessibility_status TEXT NOT NULL DEFAULT 'UNKNOWN',
  last_http_status INTEGER DEFAULT 0,
  last_latency_ms DOUBLE PRECISION DEFAULT 0,
  redirect_target_domain TEXT,
  related_mirror_domains_json TEXT NOT NULL DEFAULT '[]',
  associated_pages_json TEXT NOT NULL DEFAULT '[]',
  embedded_hosts_json TEXT NOT NULL DEFAULT '[]',
  direct_media_urls_json TEXT NOT NULL DEFAULT '[]',
  direct_media_count INTEGER DEFAULT 0,
  candidate_count INTEGER DEFAULT 0,
  matched_reference_ids_json TEXT NOT NULL DEFAULT '[]',
  potential_match_count INTEGER DEFAULT 0,
  confirmed_infringement_count INTEGER DEFAULT 0,
  discovery_history_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_domain_intel_classification ON domain_intelligence_registry(classification);
CREATE INDEX IF NOT EXISTS idx_domain_intel_brand ON domain_intelligence_registry(root_brand_token);
CREATE INDEX IF NOT EXISTS idx_domain_intel_access ON domain_intelligence_registry(accessibility_status);
`;

export interface SqliteBridge {
  getDbFilePath(): string;
  checkIntegrity(): { ok: boolean; error?: string };
  exportAllTables(): Record<SpectraTableName, Record<string, any>[]>;
  hydrateAllTables(tables: Partial<Record<SpectraTableName, Record<string, any>[]>>, options?: { overwriteExisting?: boolean }): Record<string, number>;
  getTableCounts(): Record<string, number>;
  setMutationListener(listener: ((event: DbMutationEvent) => void) | null): void;
}

export type DbMutationEvent =
  | { type: 'UPSERT_ROWS'; table: SpectraTableName; rows: Record<string, any>[] }
  | { type: 'DELETE_BY_KEY'; table: SpectraTableName; column: string; value: string };

/**
 * Builds a parameterized PostgreSQL batch upsert statement for any SPECTRA table.
 */
export function buildPostgresBatchUpsertQuery(
  table: SpectraTableName,
  rows: Record<string, any>[],
  options: { doNothingOnConflict?: boolean } = {}
): { text: string; values: any[] } {
  const columns = TABLE_COLUMNS[table];
  const pk = TABLE_PRIMARY_KEY[table];
  const values: any[] = [];
  const rowPlaceholders: string[] = [];

  for (const row of rows) {
    const placeholders: string[] = [];
    for (const col of columns) {
      values.push(row[col] === undefined ? null : row[col]);
      placeholders.push(`$${values.length}`);
    }
    rowPlaceholders.push(`(${placeholders.join(', ')})`);
  }

  const updateClause = options.doNothingOnConflict
    ? 'DO NOTHING'
    : `DO UPDATE SET ${columns
        .filter(c => c !== pk)
        .map(c => `"${c}" = EXCLUDED."${c}"`)
        .join(', ')}`;

  const colList = columns.map(c => `"${c}"`).join(', ');
  const text = `INSERT INTO "${table}" (${colList}) VALUES ${rowPlaceholders.join(', ')} ON CONFLICT ("${pk}") ${updateClause}`;
  return { text, values };
}

export function computeSnapshotSha256(tables: Record<string, Record<string, any>[]>): string {
  const canonical: Record<string, Record<string, any>[]> = {};
  for (const t of SPECTRA_TABLES_IN_ORDER) {
    canonical[t] = Array.isArray(tables[t]) ? tables[t] : [];
  }
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export class PostgresPersistenceStore {
  private pool: Pool | null = null;
  private configuredBackend: DbBackendMode;
  private explicitSqliteRollback = false;
  private productionPersistenceRequired = false;
  private pgConfigured = false;
  private connected = false;
  private hydrated = false;
  private gcsVerified = false;
  private gcsVerifyError: string | null = null;
  private hostDisplay: string | undefined;
  private databaseDisplay: string | undefined;
  private initError: string | null = null;
  private lastWriteError: string | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private pendingWriteCount = 0;
  private suppressMutations = false;

  constructor() {
    const rawBackend = String(process.env.DB_BACKEND || 'auto').trim().toLowerCase();
    const isProdCloudRun = isDeployedCloudRunProduction();
    const hasPgEnv = Boolean(
      process.env.PGHOST ||
      process.env.CLOUDSQL_CONNECTION_NAME ||
      process.env.DATABASE_URL
    );

    if (rawBackend === 'sqlite') {
      // Explicit rollback mode — never claims persistent storage is active
      this.configuredBackend = 'sqlite';
      this.explicitSqliteRollback = true;
      this.pgConfigured = false;
      this.productionPersistenceRequired = false;
    } else if (rawBackend === 'postgres' || rawBackend === 'postgresql') {
      this.configuredBackend = 'postgres';
      this.pgConfigured = true;
      this.productionPersistenceRequired = isProdCloudRun;
    } else if (isProdCloudRun) {
      // Deployed Cloud Run production: never silently fall back to ephemeral SQLite
      this.configuredBackend = 'postgres';
      this.pgConfigured = true;
      this.productionPersistenceRequired = true;
    } else {
      // Local development / AI Studio preview: use PostgreSQL only if configured, otherwise SQLite
      this.configuredBackend = hasPgEnv ? 'postgres' : 'sqlite';
      this.pgConfigured = hasPgEnv;
      this.productionPersistenceRequired = false;
    }

    if (this.pgConfigured) {
      this.pool = this.createPoolFromEnv();
    }
  }

  private createPoolFromEnv(): Pool | null {
    const cloudSqlConn = String(process.env.CLOUDSQL_CONNECTION_NAME || '').trim();
    const pgHost =
      String(process.env.PGHOST || '').trim() ||
      (cloudSqlConn ? `/cloudsql/${cloudSqlConn}` : '');
    const databaseUrl = String(process.env.DATABASE_URL || '').trim();
    const sslMode = String(process.env.PGSSLMODE || '').trim().toLowerCase();

    const sslConfig =
      sslMode === 'require'
        ? { rejectUnauthorized: true }
        : sslMode === 'no-verify'
        ? { rejectUnauthorized: false }
        : undefined;

    let config: PoolConfig;
    if (pgHost) {
      const pgUser = String(process.env.PGUSER || '').trim() || undefined;
      const pgPassword = process.env.PGPASSWORD !== undefined ? String(process.env.PGPASSWORD) : undefined;
      const pgDatabase = String(process.env.PGDATABASE || '').trim() || 'spectra';
      const pgPort = process.env.PGPORT ? Number(process.env.PGPORT) : 5432;
      this.hostDisplay = pgHost;
      this.databaseDisplay = pgDatabase;
      config = {
        host: pgHost,
        port: Number.isFinite(pgPort) ? pgPort : 5432,
        user: pgUser,
        password: pgPassword,
        database: pgDatabase,
        ssl: sslConfig,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
      };
    } else if (databaseUrl) {
      try {
        const parsed = new URL(databaseUrl);
        this.hostDisplay = parsed.hostname;
        this.databaseDisplay = parsed.pathname.replace(/^\//, '') || 'postgres';
      } catch {
        this.hostDisplay = 'configured-url';
      }
      config = {
        connectionString: databaseUrl,
        ssl: sslConfig,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
      };
    } else {
      this.initError = this.productionPersistenceRequired
        ? 'Deployed Cloud Run requires verified PostgreSQL (Cloud SQL) configuration (CLOUDSQL_CONNECTION_NAME + PGUSER/PGPASSWORD/PGDATABASE, or DATABASE_URL). Refusing silent fallback to ephemeral SQLite.'
        : 'DB_BACKEND=postgres is set, but no PostgreSQL connection variables (CLOUDSQL_CONNECTION_NAME, PGHOST, or DATABASE_URL) are configured.';
      return null;
    }

    const pool = new Pool(config);
    pool.on('error', err => {
      this.lastWriteError = err?.message || 'Unexpected PostgreSQL idle pool error';
      this.connected = false;
      console.error('[PostgreSQL Pool Error]', this.lastWriteError);
    });
    return pool;
  }

  public isPostgresConfigured(): boolean {
    return this.pgConfigured;
  }

  public isProductionPersistenceRequired(): boolean {
    return this.productionPersistenceRequired;
  }

  public getConfiguredBackend(): DbBackendMode {
    return this.configuredBackend;
  }

  public setGcsVerificationStatus(gcsHealth: GcsVerificationSummary): void {
    if (gcsHealth.enabled && gcsHealth.reachable) {
      this.gcsVerified = true;
      this.gcsVerifyError = null;
    } else {
      this.gcsVerified = false;
      this.gcsVerifyError = !gcsHealth.enabled
        ? 'Private GCS bucket is not configured (set GCS_BUCKET_NAME and grant roles/storage.objectAdmin to the Cloud Run service account).'
        : gcsHealth.error || `Configured GCS bucket "${gcsHealth.bucket || ''}" is not reachable.`;
    }
  }

  /**
   * Returns true when persistent storage is required/configured AND unavailable:
   * - PostgreSQL configured/required but not connected or not hydrated, OR
   * - Deployed Cloud Run production where GCS media storage is not verified reachable.
   * Ensures API routes return HTTP 503 instead of silently serving an empty Reference Library.
   */
  public isDatabaseUnavailable(): { unavailable: boolean; reason?: string } {
    if (!this.pgConfigured) {
      return { unavailable: false };
    }
    if (!this.pool || !this.connected || !this.hydrated) {
      return {
        unavailable: true,
        reason:
          this.initError ||
          this.lastWriteError ||
          'Configured Cloud SQL (PostgreSQL) database is not reachable or has not completed hydration.'
      };
    }
    if (this.productionPersistenceRequired && !this.gcsVerified) {
      return {
        unavailable: true,
        reason:
          this.gcsVerifyError ||
          'Deployed Cloud Run requires a verified private GCS bucket (GCS_BUCKET_NAME) before persistent storage can be activated.'
      };
    }
    return { unavailable: false };
  }

  /**
   * Connects to PostgreSQL, ensures all 11 tables/indexes exist, hydrates the local SQLite
   * working engine from PostgreSQL, and attaches the write-through mutation listener.
   */
  public async initializeAndHydrate(sqliteBridge: SqliteBridge): Promise<{
    backend: DbBackendMode;
    hydratedCounts?: Record<string, number>;
    error?: string;
  }> {
    if (!this.pgConfigured) {
      return { backend: 'sqlite' };
    }

    if (!this.pool) {
      this.connected = false;
      this.hydrated = false;
      return { backend: 'postgres', error: this.initError || 'PostgreSQL pool not configured' };
    }

    try {
      const client = await this.pool.connect();
      try {
        await client.query('SELECT 1');
        await client.query(POSTGRES_SCHEMA_DDL);

        const tables: Partial<Record<SpectraTableName, Record<string, any>[]>> = {};
        for (const table of SPECTRA_TABLES_IN_ORDER) {
          const pk = TABLE_PRIMARY_KEY[table];
          const res = await client.query(`SELECT * FROM "${table}" ORDER BY "${pk}" ASC`);
          tables[table] = res.rows;
        }

        this.suppressMutations = true;
        let hydratedCounts: Record<string, number> = {};
        try {
          hydratedCounts = sqliteBridge.hydrateAllTables(tables, { overwriteExisting: true });
        } finally {
          this.suppressMutations = false;
        }

        this.connected = true;
        this.hydrated = true;
        this.initError = null;
        this.lastWriteError = null;

        sqliteBridge.setMutationListener(event => {
          this.handleSqliteMutation(event);
        });

        console.log(
          `[PostgreSQL Persistence] Connected to ${this.hostDisplay}/${this.databaseDisplay} and hydrated working store:`,
          hydratedCounts
        );
        return { backend: 'postgres', hydratedCounts };
      } finally {
        client.release();
      }
    } catch (err: any) {
      this.connected = false;
      this.hydrated = false;
      this.initError = err?.message ? String(err.message).slice(0, 300) : 'Failed to connect to PostgreSQL';
      console.error('[PostgreSQL Persistence] Initialization failed:', this.initError);
      return { backend: 'postgres', error: this.initError };
    }
  }

  private handleSqliteMutation(event: DbMutationEvent): void {
    if (!this.pgConfigured || !this.pool || this.suppressMutations) return;

    this.pendingWriteCount++;
    this.writeQueue = this.writeQueue
      .then(async () => {
        try {
          if (event.type === 'UPSERT_ROWS') {
            await this.upsertRowsToPostgres(event.table, event.rows);
          } else if (event.type === 'DELETE_BY_KEY') {
            await this.deleteByKeyInPostgres(event.table, event.column, event.value);
          }
          this.lastWriteError = null;
        } catch (err: any) {
          this.lastWriteError = err?.message ? String(err.message).slice(0, 300) : 'PostgreSQL write failed';
          console.error(`[PostgreSQL Write Error] (${event.type} on ${event.table}):`, this.lastWriteError);
          throw err;
        } finally {
          this.pendingWriteCount = Math.max(0, this.pendingWriteCount - 1);
        }
      });
  }

  public async upsertRowsToPostgres(
    table: SpectraTableName,
    rows: Record<string, any>[],
    options: { doNothingOnConflict?: boolean } = {}
  ): Promise<void> {
    if (!this.pool || rows.length === 0) return;

    // Batch rows safely under PostgreSQL's 65,535 bind-parameter ceiling
    const colsPerRow = TABLE_COLUMNS[table].length;
    const maxRowsPerBatch = Math.max(1, Math.min(200, Math.floor(50000 / Math.max(1, colsPerRow))));

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (let i = 0; i < rows.length; i += maxRowsPerBatch) {
        const batch = rows.slice(i, i + maxRowsPerBatch);
        const query = buildPostgresBatchUpsertQuery(table, batch, options);
        await client.query(query.text, query.values);
      }
      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  private async deleteByKeyInPostgres(
    table: SpectraTableName,
    column: string,
    value: string
  ): Promise<void> {
    if (!this.pool) return;
    if (!TABLE_COLUMNS[table].includes(column)) {
      throw new Error(`Invalid column "${column}" for table "${table}"`);
    }
    await this.pool.query(`DELETE FROM "${table}" WHERE "${column}" = $1`, [value]);
  }

  /**
   * Awaits all queued PostgreSQL writes before an HTTP handler returns 200 OK.
   * Throws if any queued PostgreSQL write failed so callers never report false durability.
   */
  public async flush(): Promise<void> {
    if (!this.pgConfigured) return;
    const current = this.writeQueue;
    try {
      await current;
    } catch (err) {
      // Reset rejected chain so future writes after recovery can proceed
      this.writeQueue = Promise.resolve();
      throw err;
    }
  }

  /**
   * Non-destructively migrates all 11 tables from the local SQLite database into PostgreSQL
   * using idempotent ON CONFLICT DO NOTHING inserts and verifies row-count parity.
   */
  public async migrateLocalSqliteToPostgres(sqliteBridge: SqliteBridge): Promise<{
    migratedCounts: Record<string, number>;
    postgresCounts: Record<string, number>;
    verified: boolean;
    backupFilePath: string;
  }> {
    if (!this.pool || !this.pgConfigured) {
      throw new Error('PostgreSQL is not configured (set PGHOST/DATABASE_URL and DB_BACKEND=postgres).');
    }

    // Step 1: Always capture a verified pre-migration snapshot first
    const snapshot = this.buildPortableBackupSnapshot(sqliteBridge);
    const backupDir = path.resolve(path.dirname(sqliteBridge.getDbFilePath()), 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const backupFilePath = path.join(backupDir, `pre_pg_migration_${Date.now()}.json`);
    fs.writeFileSync(backupFilePath, JSON.stringify(snapshot));

    // Step 2: Ensure schema exists in PostgreSQL
    await this.pool.query(POSTGRES_SCHEMA_DDL);

    // Step 3: Upsert all tables in foreign-key dependency order without overwriting existing rows
    const migratedCounts: Record<string, number> = {};
    for (const table of SPECTRA_TABLES_IN_ORDER) {
      const rows = snapshot.tables[table] || [];
      if (rows.length > 0) {
        await this.upsertRowsToPostgres(table, rows, { doNothingOnConflict: true });
      }
      migratedCounts[table] = rows.length;
    }

    // Step 4: Verify exact row counts in PostgreSQL
    const postgresCounts: Record<string, number> = {};
    let verified = true;
    for (const table of SPECTRA_TABLES_IN_ORDER) {
      const res = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM "${table}"`);
      const pgCnt = Number(res.rows[0]?.cnt || 0);
      postgresCounts[table] = pgCnt;
      if (pgCnt < migratedCounts[table]) {
        verified = false;
      }
    }

    return { migratedCounts, postgresCounts, verified, backupFilePath };
  }

  /**
   * Builds a checksummed portable backup snapshot of all 11 tables.
   */
  public buildPortableBackupSnapshot(sqliteBridge: SqliteBridge): PortableBackupSnapshot {
    const tables = sqliteBridge.exportAllTables();
    const counts: Record<string, number> = {};
    for (const table of SPECTRA_TABLES_IN_ORDER) {
      counts[table] = tables[table]?.length || 0;
    }
    return {
      format: 'SPECTRA_PORTABLE_BACKUP_V1',
      createdAt: new Date().toISOString(),
      sourceBackend: this.pgConfigured && this.connected ? 'postgres' : 'sqlite',
      counts,
      tables,
      sha256: computeSnapshotSha256(tables)
    };
  }

  /**
   * Validates checksum and restores a portable backup snapshot into SQLite and PostgreSQL
   * without duplicating records or overwriting unrelated rows.
   */
  public async restorePortableBackupSnapshot(
    sqliteBridge: SqliteBridge,
    snapshot: PortableBackupSnapshot,
    options: { overwriteExisting?: boolean } = {}
  ): Promise<{ restoredCounts: Record<string, number>; syncedToPostgres: boolean }> {
    if (!snapshot || snapshot.format !== 'SPECTRA_PORTABLE_BACKUP_V1' || !snapshot.tables) {
      throw new Error('Invalid backup archive format (expected SPECTRA_PORTABLE_BACKUP_V1).');
    }
    const expectedHash = computeSnapshotSha256(snapshot.tables);
    if (snapshot.sha256 && snapshot.sha256 !== expectedHash) {
      throw new Error('Backup integrity check failed: SHA-256 digest mismatch.');
    }

    const overwriteExisting = Boolean(options.overwriteExisting);
    this.suppressMutations = true;
    let restoredCounts: Record<string, number> = {};
    try {
      restoredCounts = sqliteBridge.hydrateAllTables(snapshot.tables, { overwriteExisting });
    } finally {
      this.suppressMutations = false;
    }

    let syncedToPostgres = false;
    if (this.pgConfigured && this.pool && this.connected) {
      for (const table of SPECTRA_TABLES_IN_ORDER) {
        const rows = Array.isArray(snapshot.tables[table]) ? snapshot.tables[table] : [];
        if (rows.length > 0) {
          await this.upsertRowsToPostgres(table, rows, { doNothingOnConflict: !overwriteExisting });
        }
      }
      syncedToPostgres = true;
    }

    return { restoredCounts, syncedToPostgres };
  }

  /**
   * Live storage health check covering PostgreSQL + SQLite integrity + GCS verification + row counts.
   */
  public async checkHealth(
    sqliteBridge: SqliteBridge,
    gcsHealth?: GcsVerificationSummary
  ): Promise<StorageHealthReport> {
    if (gcsHealth) {
      this.setGcsVerificationStatus(gcsHealth);
    }

    const sqliteIntegrity = sqliteBridge.checkIntegrity();
    const counts = sqliteIntegrity.ok ? sqliteBridge.getTableCounts() : {};
    const environment: StorageHealthReport['environment'] = isDeployedCloudRunProduction()
      ? 'CLOUD_RUN_PRODUCTION'
      : 'LOCAL_DEV_PREVIEW';

    if (!this.pgConfigured) {
      return {
        environment,
        configuredBackend: 'sqlite',
        activeBackend: 'sqlite',
        storageMode: !sqliteIntegrity.ok
          ? 'UNAVAILABLE'
          : this.explicitSqliteRollback
          ? 'EXPLICIT_SQLITE_ROLLBACK'
          : 'LOCAL_SQLITE_DEV',
        status: sqliteIntegrity.ok ? 'HEALTHY' : 'UNAVAILABLE',
        durableDatabase: false,
        persistentStorageActive: false,
        productionPersistenceRequired: false,
        postgres: {
          configured: false,
          connected: false,
          hydrated: false,
          pendingWrites: 0,
          lastWriteError: null,
          error: null
        },
        sqlite: {
          path: sqliteBridge.getDbFilePath(),
          integrityOk: sqliteIntegrity.ok,
          error: sqliteIntegrity.error || null
        },
        counts,
        checkedAt: new Date().toISOString()
      };
    }

    const start = Date.now();
    let pgConnected = false;
    let pgError: string | null = this.initError;
    let pgCounts: Record<string, number> = counts;

    if (this.pool) {
      try {
        await this.pool.query('SELECT 1');
        pgConnected = true;
        pgError = null;
        this.connected = true;
        const freshCounts: Record<string, number> = {};
        for (const table of ['reference_items', 'reference_fingerprints', 'reference_audio_fingerprints', 'candidates', 'evidence_records'] as const) {
          const r = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM "${table}"`);
          freshCounts[table] = Number(r.rows[0]?.cnt || 0);
        }
        pgCounts = freshCounts;
      } catch (err: any) {
        pgConnected = false;
        this.connected = false;
        pgError = err?.message ? String(err.message).slice(0, 300) : 'PostgreSQL health check failed';
      }
    }

    const latencyMs = Date.now() - start;
    const dbReady = pgConnected && this.hydrated && sqliteIntegrity.ok;
    const gcsReady = gcsHealth ? gcsHealth.enabled && gcsHealth.reachable : this.gcsVerified;
    const persistentStorageActive = dbReady && gcsReady;
    const isHealthy = this.productionPersistenceRequired ? persistentStorageActive : dbReady;

    const storageMode: StorageMode = !isHealthy
      ? 'UNAVAILABLE'
      : persistentStorageActive
      ? 'CLOUD_SQL_AND_GCS'
      : 'CLOUD_SQL_LOCAL_MEDIA';

    return {
      environment,
      configuredBackend: 'postgres',
      activeBackend: dbReady ? 'postgres' : 'sqlite',
      storageMode,
      status: isHealthy ? 'HEALTHY' : 'UNAVAILABLE',
      durableDatabase: dbReady,
      persistentStorageActive,
      productionPersistenceRequired: this.productionPersistenceRequired,
      postgres: {
        configured: true,
        connected: pgConnected,
        hydrated: this.hydrated,
        host: this.hostDisplay,
        database: this.databaseDisplay,
        latencyMs,
        pendingWrites: this.pendingWriteCount,
        lastWriteError: this.lastWriteError,
        error: pgError
      },
      sqlite: {
        path: sqliteBridge.getDbFilePath(),
        integrityOk: sqliteIntegrity.ok,
        error: sqliteIntegrity.error || null
      },
      counts: pgCounts,
      checkedAt: new Date().toISOString()
    };
  }

  public async close(): Promise<void> {
    if (this.pool) {
      try {
        await this.flush();
      } catch {}
      await this.pool.end();
      this.pool = null;
      this.connected = false;
    }
  }
}

export const postgresStore = new PostgresPersistenceStore();
