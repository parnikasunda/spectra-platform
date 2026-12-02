/**
 * SPECTRA Anti-Piracy Intelligence & Evidence Platform
 * Root Application Component
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Navbar } from './components/Navbar.js';
import { OverviewView } from './components/OverviewView.js';
import { ReferenceLibraryView } from './components/ReferenceLibraryView.js';
import { DiscoverySweepsView } from './components/DiscoverySweepsView.js';
import { CandidateMatrixView } from './components/CandidateMatrixView.js';
import { EvidenceVaultView } from './components/EvidenceVaultView.js';
import { LiveSportsMonitorView } from './components/LiveSportsMonitorView.js';

import { 
  fetchStats, 
  fetchReferences, 
  fetchDiscoveryJobs, 
  fetchCandidates, 
  fetchEvidenceRecords,
  deleteReference,
  registerReferenceUpload,
  registerReferenceUrl,
  launchDiscoveryJob,
  verifyCandidate,
  quickInspectUrl,
  loadForensicFixtureSuite,
  clearAllData,
  syncBackendSnapshotToBrowser,
  restoreSnapshotSmart,
  restoreReferenceMediaChunked
} from './api.js';
import {
  loadSnapshotFromBrowser,
  loadReferenceMediaBlob,
  deleteReferenceMediaBlob,
  clearBrowserVault,
  requestPersistentStoragePermission
} from './storage/browserPersistence.js';

import { 
  SystemStats, 
  ReferenceItem, 
  DiscoveryJob, 
  CandidateItem, 
  EvidenceRecord 
} from './types/client.js';

export default function App() {
  const [currentTab, setCurrentTab] = useState<string>('overview');
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [references, setReferences] = useState<ReferenceItem[]>([]);
  const [referencesError, setReferencesError] = useState<string | null>(null);
  const [referencesLoaded, setReferencesLoaded] = useState<boolean>(false);
  const [isLoadingReferences, setIsLoadingReferences] = useState<boolean>(true);
  const [jobs, setJobs] = useState<DiscoveryJob[]>([]);
  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [evidenceRecords, setEvidenceRecords] = useState<EvidenceRecord[]>([]);
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceRecord | null>(null);
  const selectedEvidenceRef = useRef<EvidenceRecord | null>(null);
  selectedEvidenceRef.current = selectedEvidence;

  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [isRegisterModalOpen, setIsRegisterModalOpen] = useState(false);
  const [selectedReferenceFilter, setSelectedReferenceFilter] = useState<string>('');
  const [notification, setNotification] = useState<{ message: string; type: 'success' | 'info' | 'error' } | null>(null);
  const rehydrationInFlightRef = useRef<boolean>(false);

  const showNotification = (message: string, type: 'success' | 'info' | 'error' = 'info') => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 4000);
  };

  const restoreMissingMediaBlobsForReferences = useCallback(async (refs: ReferenceItem[]): Promise<boolean> => {
    let restoredAny = false;
    for (const ref of refs) {
      if (!ref?.id || ref.source_video_available) continue;
      try {
        const storedMedia = await loadReferenceMediaBlob(ref.id);
        if (storedMedia?.blob && storedMedia.blob.size > 0) {
          await restoreReferenceMediaChunked(ref.id, storedMedia.blob, storedMedia.fileName);
          restoredAny = true;
        }
      } catch (err) {
        console.warn(`[BrowserPersistence] Failed to restore media file for ${ref.id}:`, err);
      }
    }
    return restoredAny;
  }, []);

  const loadReferencesWithRetry = useCallback(async (maxAttempts = 3): Promise<ReferenceItem[] | null> => {
    setIsLoadingReferences(true);
    let lastError: string | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const freshRefs = await fetchReferences();
        if (!Array.isArray(freshRefs)) {
          throw new Error('Unexpected response format while loading Reference Library from backend.');
        }
        setReferences(freshRefs);
        setReferencesError(null);
        setReferencesLoaded(true);
        setIsLoadingReferences(false);
        return freshRefs;
      } catch (err: any) {
        lastError = err?.message || 'Unable to retrieve references from backend SQLite database.';
        if (attempt < maxAttempts) {
          await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        }
      }
    }
    setReferencesError(lastError || 'Unable to retrieve references from backend SQLite database.');
    setIsLoadingReferences(false);
    return null;
  }, []);

  const loadAllData = useCallback(async () => {
    try {
      let [s, r, j, c, e] = await Promise.all([
        fetchStats().catch(() => null),
        loadReferencesWithRetry(3),
        fetchDiscoveryJobs().catch(() => null),
        fetchCandidates().catch(() => null),
        fetchEvidenceRecords().catch(() => null)
      ]);

      // Transparent automatic rehydration: if the backend container reset to an empty
      // ephemeral SQLite database, restore the user's saved references, fingerprints,
      // evidence, and original uploaded media from browser-local IndexedDB storage.
      if (Array.isArray(r) && r.length === 0 && !rehydrationInFlightRef.current) {
        rehydrationInFlightRef.current = true;
        try {
          const savedVault = await loadSnapshotFromBrowser();
          const savedRefCount = Number(
            savedVault?.referenceCount ?? savedVault?.snapshot?.counts?.reference_items ?? 0
          );
          if (savedVault && !savedVault.explicitEmpty && savedRefCount > 0 && savedVault.snapshot) {
            await restoreSnapshotSmart(savedVault.snapshot, { overwriteExisting: false });
            const [s2, r2, j2, c2, e2] = await Promise.all([
              fetchStats().catch(() => null),
              fetchReferences().catch(() => null),
              fetchDiscoveryJobs().catch(() => null),
              fetchCandidates().catch(() => null),
              fetchEvidenceRecords().catch(() => null)
            ]);
            if (Array.isArray(r2) && r2.length > 0) {
              s = s2 ?? s;
              r = r2;
              j = j2 ?? j;
              c = c2 ?? c;
              e = e2 ?? e;
              void (async () => {
                const restoredMedia = await restoreMissingMediaBlobsForReferences(r2);
                if (restoredMedia) {
                  const [s3, r3] = await Promise.all([
                    fetchStats().catch(() => null),
                    fetchReferences().catch(() => null)
                  ]);
                  if (s3) setStats(s3);
                  if (Array.isArray(r3)) setReferences(r3);
                }
                await syncBackendSnapshotToBrowser({ explicitEmpty: false }).catch(() => {});
              })();
            }
          }
        } catch (rehydrateErr) {
          console.warn('[BrowserPersistence] Auto-rehydration skipped or incomplete:', rehydrateErr);
        } finally {
          rehydrationInFlightRef.current = false;
        }
      } else if (Array.isArray(r) && r.length > 0) {
        // Keep browser vault fresh with latest backend state (audio fingerprints, candidates, evidence)
        // and transparently restore any missing local upload files if needed.
        const currentRefs = r;
        void (async () => {
          const repairedMedia = await restoreMissingMediaBlobsForReferences(currentRefs);
          if (repairedMedia) {
            const refreshed = await fetchReferences().catch(() => null);
            if (Array.isArray(refreshed)) {
              setReferences(refreshed);
            }
          }
          await syncBackendSnapshotToBrowser({ explicitEmpty: false }).catch(() => {});
        })();
      }

      if (s) setStats(s);
      if (Array.isArray(r)) setReferences(r);
      if (Array.isArray(j)) setJobs(j);
      if (Array.isArray(c)) setCandidates(c);
      if (Array.isArray(e)) {
        setEvidenceRecords(e);
        if (e.length > 0 && !selectedEvidenceRef.current) {
          const preferred = e.find(item => item.id === 'ev_ts_youtube_fullcopy') || 
                            e.find(item => item.sample_pairs && item.sample_pairs.length > 0) || 
                            e[0];
          setSelectedEvidence(preferred);
        }
      }
    } catch (err) {
      console.error('Failed to load system state:', err);
    } finally {
      setIsLoading(false);
    }
  }, [loadReferencesWithRetry, restoreMissingMediaBlobsForReferences]);

  useEffect(() => {
    void requestPersistentStoragePermission();
    loadAllData();
  }, [loadAllData]);

  useEffect(() => {
    if (currentTab === 'references') {
      loadReferencesWithRetry(2).then((fresh) => {
        if (Array.isArray(fresh) && fresh.length > 0) {
          void syncBackendSnapshotToBrowser({ explicitEmpty: false }).catch(() => {});
        }
      });
    }
  }, [currentTab, loadReferencesWithRetry]);

  const handleLoadSampleSuite = async () => {
    setIsLoadingSample(true);
    try {
      const res = await loadForensicFixtureSuite();
      showNotification(`${res.message}: Seeded ${res.loadedReferences} reference items and ${res.loadedCandidates} candidates across all edge cases.`, 'success');
      await loadAllData();
    } catch (err: any) {
      showNotification(`Failed to load test suite: ${err.message}`, 'error');
    } finally {
      setIsLoadingSample(false);
    }
  };

  const handleResetDb = async () => {
    try {
      await clearAllData();
      await clearBrowserVault().catch(() => {});
      setSelectedEvidence(null);
      showNotification('Database cleared to pristine empty state.', 'info');
      await loadAllData();
    } catch (err: any) {
      showNotification(`Failed to clear database: ${err.message}`, 'error');
    }
  };

  const handleDeleteReference = async (id: string) => {
    try {
      await deleteReference(id);
      await deleteReferenceMediaBlob(id).catch(() => {});
      const remaining = await fetchReferences().catch(() => null);
      if (Array.isArray(remaining)) {
        await syncBackendSnapshotToBrowser({ explicitEmpty: remaining.length === 0 }).catch(() => {});
      }
      showNotification('Reference item deleted.', 'info');
      await loadAllData();
    } catch (err: any) {
      showNotification(`Delete error: ${err.message}`, 'error');
    }
  };

  const handleRegisterUpload = async (formData: FormData) => {
    const item = await registerReferenceUpload(formData);
    showNotification('Reference video uploaded and perceptual fingerprints generated.', 'success');
    await loadAllData();
    return item;
  };

  const handleRegisterUrl = async (payload: any) => {
    const item = await registerReferenceUrl(payload);
    if (item?.status === 'METADATA_REGISTERED' || item?.status === 'AWAITING_AUTHORIZED_MEDIA') {
      showNotification(
        `Reference metadata registered (${item.status}) — direct video stream was not acquired. Attach an authorized master video file to compute frame fingerprints.`,
        'info'
      );
    } else if (item?.status === 'INVALID') {
      showNotification('Source rejected as INVALID (test pattern). Upload an authentic video master.', 'error');
    } else if (item?.status === 'PROCESSING' || item?.extraction_status === 'PARTIAL') {
      showNotification(
        `Reference registered with partial frame extraction (${item.retrievable_frame_image_count ?? item.fingerprint_count ?? 0}/${item.expected_frame_count ?? 0} frames).`,
        'info'
      );
    } else {
      showNotification('Reference stream registered and frame fingerprints computed.', 'success');
    }
    await loadAllData();
    return item;
  };

  const handleLaunchSweep = async (payload: any) => {
    const job = await launchDiscoveryJob(payload);
    showNotification(`Discovery sweep "${job.name}" completed. Found ${job.candidates_found} candidates.`, 'success');
    await loadAllData();
  };

  const handleVerifyCandidate = async (candidateId: string, targetReferenceId?: string) => {
    const result = await verifyCandidate(candidateId, targetReferenceId);
    showNotification(`Candidate verified: ${result.candidate.pipeline_status}`, 'success');
    await loadAllData();
    return result;
  };

  const handleQuickInspect = async (payload: any) => {
    const result = await quickInspectUrl(payload);
    showNotification(`Ad-hoc inspection completed: ${result.candidate.pipeline_status}`, 'success');
    await loadAllData();
    return result;
  };

  const handleLiveSportsSweep = async () => {
    const sportsRef =
      references.find(r => r.asset_type === 'LIVE_SPORTS' && (r.status === 'FINGERPRINTED' || r.status === 'REGISTERED' || r.status === 'AWAITING_AUTHORIZED_MEDIA' || r.status === 'METADATA_REGISTERED')) ||
      references.find(r => r.status === 'FINGERPRINTED' || r.status === 'REGISTERED') ||
      references[0];
    const keywords = sportsRef ? sportsRef.title : 'Live Sports Champions League Final';
    showNotification(`Executing automated live sports surveillance sweep for "${keywords}"...`, 'info');
    try {
      const job = await launchDiscoveryJob({
        job_name: `Live Event Surveillance: ${keywords.slice(0, 24)}`,
        provider: 'SPORTS_DIRECTORY',
        target_reference_id: sportsRef?.id,
        query_keywords: keywords,
        max_candidates: 10
      });
      showNotification(`Live sweep complete! Found ${job.candidates_found} candidate source(s).`, 'success');
      await loadAllData();
    } catch (err: any) {
      showNotification(`Live sweep error: ${err.message}`, 'error');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-['Plus_Jakarta_Sans',sans-serif]">
      {/* Top Navigation */}
      <Navbar
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        onOpenRegisterModal={() => setIsRegisterModalOpen(true)}
        onLoadSampleSuite={handleLoadSampleSuite}
        onResetDb={handleResetDb}
        isLoadingSample={isLoadingSample}
      />

      {/* Global Toast Notification */}
      {notification && (
        <div className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-2 duration-200">
          <div className={`px-4 py-2.5 rounded-lg border text-xs shadow-xl flex items-center gap-2.5 font-medium ${
            notification.type === 'success'
              ? 'bg-slate-900 border-emerald-500/60 text-emerald-300'
              : (notification.type === 'error' ? 'bg-slate-900 border-rose-500/60 text-rose-300' : 'bg-slate-900 border-cyan-500/60 text-cyan-300')
          }`}>
            <span>{notification.message}</span>
          </div>
        </div>
      )}

      {/* Main Viewport Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 sm:p-6 lg:p-8">
        {isLoading ? (
          <div className="py-24 text-center text-slate-500 text-xs font-mono">
            Loading SPECTRA intelligence state from database...
          </div>
        ) : (
          <>
            {currentTab === 'overview' && (
              <OverviewView
                stats={stats}
                recentEvidence={evidenceRecords}
                onNavigate={setCurrentTab}
                onSelectEvidence={(ev) => {
                  setSelectedEvidence(ev);
                  setCurrentTab('evidence');
                }}
              />
            )}

            {currentTab === 'references' && (
              <ReferenceLibraryView
                references={references}
                referencesError={referencesError}
                referencesLoaded={referencesLoaded}
                isLoadingReferences={isLoadingReferences}
                onRetryLoad={() => { loadReferencesWithRetry(3); }}
                onRefresh={loadAllData}
                onDelete={handleDeleteReference}
                onRegisterUpload={handleRegisterUpload}
                onRegisterUrl={handleRegisterUrl}
                isRegisterModalOpen={isRegisterModalOpen}
                onCloseRegisterModal={() => setIsRegisterModalOpen(false)}
                onOpenRegisterModal={() => setIsRegisterModalOpen(true)}
              />
            )}

            {currentTab === 'discovery' && (
              <DiscoverySweepsView
                jobs={jobs}
                references={references}
                candidates={candidates}
                onRefresh={loadAllData}
                onLaunchSweep={handleLaunchSweep}
                onNavigateToCandidates={(refId) => {
                  setSelectedReferenceFilter(refId || '');
                  setCurrentTab('candidates');
                }}
              />
            )}

            {currentTab === 'candidates' && (
              <CandidateMatrixView
                candidates={candidates}
                references={references}
                initialReferenceId={selectedReferenceFilter}
                onRefresh={loadAllData}
                onVerifyCandidate={handleVerifyCandidate}
                onQuickInspect={handleQuickInspect}
                onNavigateToEvidence={(evId) => {
                  if (evId) {
                    const match = evidenceRecords.find(e => e.id === evId);
                    if (match) setSelectedEvidence(match);
                  }
                  setCurrentTab('evidence');
                }}
              />
            )}

            {currentTab === 'evidence' && (
              <EvidenceVaultView
                evidenceRecords={evidenceRecords}
                selectedEvidence={selectedEvidence}
                onSelectEvidence={setSelectedEvidence}
                onRefresh={loadAllData}
              />
            )}

            {currentTab === 'livesports' && (
              <LiveSportsMonitorView
                references={references}
                candidates={candidates}
                evidenceRecords={evidenceRecords}
                onRefresh={loadAllData}
                onNavigateToEvidence={(ev) => {
                  setSelectedEvidence(ev);
                  setCurrentTab('evidence');
                }}
                onLaunchLiveSweep={handleLiveSportsSweep}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet, Compliant Footer (no bottom telemetry tickers) */}
      <footer className="border-t border-slate-900 bg-slate-950 py-4 px-6 text-xs text-slate-400">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-300">SPECTRA</span>
            <span>·</span>
            <span>Anti-Piracy Intelligence & Digital Evidence Architecture</span>
          </div>
          <div className="flex items-center gap-4 text-[11px] font-mono text-slate-400">
            <span>SQLite Persistent Storage</span>
            <span>·</span>
            <span>FFmpeg Perceptual dHash/pHash Engine</span>
            <span>·</span>
            <span>RFC-Compliant Chain of Custody</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
