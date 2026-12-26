import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Home, Images, LayoutGrid,
  MoreHorizontal, QrCode, RefreshCw, SlidersHorizontal, Sun, Timer, Volume2, VolumeX,
} from 'lucide-react';
import { CloudSyncWarningDialog, triggerFrameDownload } from '@/src/components/CloudSyncWarningDialog';
import {
  getNativeCameraBridge,
  saveBlobToNativePhotos,
  saveFrameUrlToNativePhotos,
} from '@/src/native/cadreCameraBridge';
import { ContactSheetModal } from '@/src/components/ContactSheetModal';
import { DiagnosticsModal } from '@/src/components/DiagnosticsModal';
import { DirectorRail } from '@/src/components/DirectorRail';
import { HomeHub } from '@/src/components/HomeHub';
import { PoseLikeThisModal } from '@/src/components/PoseLikeThisModal';
import { OfflineIndicator } from '@/src/components/PWAInstallButton';
import { QRScannerModal } from '@/src/components/QRScannerModal';
import { SetupSheet } from '@/src/components/SetupSheet';
import { ShotReviewModal } from '@/src/components/ShotReviewModal';
import { SAMPLE_SHOOT_PACKS } from '@/src/data/samplePacks';
import { useNativeDeepLink } from '@/src/hooks/useNativeDeepLink';
import { type SimulatorControls, useVisionDirector } from '@/src/hooks/useVisionDirector';
import type {
  CameraPrefs,
  CapturedFrame,
  ExpressionProfileId,
  QRShootManifest,
} from '@/src/types/shoot';
import {
  fetchBc2Manifest, fetchRemoteStudioDirectory, fetchStudioShoots, isSingleShootV1Session,
  submitBc2Shoot,
  submitRetouchPhotos,
  uploadPendingFramesForShoot,
  uploadSingleTakeRecord,
} from '@/src/utils/bc2Client';
import {
  addCustomPose,
  buildMyPosesManifest,
  loadCustomPoses,
} from '@/src/utils/customPosesStore';
import {
  type ConnectedStudio,
  connectedStudioToPairingSession,
  loadCachedStudioDirectory,
  loadConnectedStudios,
  mergeSyncedShoots,
  pairingSessionToConnectedStudio,
  removeConnectedStudio,
  saveCachedStudioDirectory,
  saveConnectedStudios,
  type StudioDirectoryEntry,
  updateStudioShootStatus,
  upsertConnectedStudio,
} from '@/src/utils/studioConnectionsStore';
import { DEFAULT_CADRE_THEME, sanitizeStudioTheme } from '@/src/utils/studioTheme';
import { adaptBc2ManifestToCadre } from '@/src/utils/bc2ManifestAdapter';
import {
  type Bc2PairingSession,
  clearPairingSession,
  savePairingSession,
} from '@/src/utils/bc2Pairing';
import {
  loadInitialManifest,
  loadInitialPairing,
  loadInitialReadyGesturePref,
  shouldEnableDebugHudOnLoad,
  shouldOpenDiagnosticsOnLoad,
  STORAGE_READY_GATE_KEY,
} from '@/src/utils/appBootstrap';
import { audioCoach } from '@/src/utils/audioCoach';
import {
  frameStore,
  MAX_TAKE_INDEX,
} from '@/src/utils/frameStore';
import {
  acknowledgeCloudSyncWarning,
  createMemoryFrameStore,
  hasAcknowledgedCloudSyncWarning,
  type MemoryFrameStore,
  mergeFramesByNewest,
  resolveStorageMode,
  resolveStudioName,
} from '@/src/utils/studioStorageMode';
import {
  isExpressionGatedShot,
  isSkeletonGatedShot,
  resolveTiltDirection,
  TILT_ARROW_BY_DIRECTION,
  tiltDirectionFromCue,
} from '@/src/utils/poseEngine';
import {
  LEGACY_STORAGE_MANIFEST_KEY,
  STORAGE_MANIFEST_KEY,
} from '@/src/utils/qrManifest';
import {
  computeQuotaBlockedAfterDelete,
  countTakesForShot,
  filterFramesForActiveShoot,
  getCapturedCountsByShot,
  getCapturedShotIdsForManifest,
  resolveRetakeShotTarget,
} from '@/src/utils/shootRollState';
import { resolveSetupStartAction } from '@/src/utils/visionDirectorState';

export default function App() {
  const initialLoad = useMemo(() => loadInitialManifest(), []);
  const initialPairing = useMemo(() => loadInitialPairing(), []);
  const [manifest, setManifest] = useState<QRShootManifest>(initialLoad.manifest);
  const [pairingSession, setPairingSession] = useState<Bc2PairingSession | null>(
    initialPairing.session
  );
  const [syncState, setSyncState] = useState<{
    isPairing: boolean;
    isUploading: boolean;
    isSubmitting: boolean;
    progressText: string | null;
    lastError: string | null;
  }>({
    isPairing: false,
    isUploading: false,
    isSubmitting: false,
    progressText: null,
    lastError: null,
  });
  const [memoryFrameStore] = useState<MemoryFrameStore>(() => createMemoryFrameStore());
  const [activeShotIndex, setActiveShotIndex] = useState(0);
  const [persistedFrames, setPersistedFrames] = useState<CapturedFrame[]>([]);
  const [ramFrames, setRamFrames] = useState<CapturedFrame[]>([]);
  const [framesHydrated, setFramesHydrated] = useState(false);
  const [showAllShootsInContactSheet, setShowAllShootsInContactSheet] = useState(false);
  const [sendingFrameId, setSendingFrameId] = useState<string | null>(null);
  const [pendingReviewFrameId, setPendingReviewFrameId] = useState<string | null>(null);
  const [cloudSyncPendingFrame, setCloudSyncPendingFrame] = useState<CapturedFrame | null>(null);
  const [cloudSyncPendingEnableLocalCopy, setCloudSyncPendingEnableLocalCopy] = useState(false);
  const [poseLikeThisOpen, setPoseLikeThisOpen] = useState(false);
  const [customPoses, setCustomPoses] = useState<QRShootManifest['shots']>(() =>
    loadCustomPoses()
  );
  const [connectedStudios, setConnectedStudios] = useState<ConnectedStudio[]>(() =>
    loadConnectedStudios()
  );
  const connectedStudiosRef = useRef<ConnectedStudio[]>(connectedStudios);
  const manifestRef = useRef<QRShootManifest>(manifest);
  const standaloneManifestRef = useRef<QRShootManifest | null>(
    manifest.sourceLabel !== 'Connected Studio' ? manifest : null
  );
  useEffect(() => {
    connectedStudiosRef.current = connectedStudios;
  }, [connectedStudios]);
  useEffect(() => {
    manifestRef.current = manifest;
  }, [manifest]);
  const [studiosSyncing, setStudiosSyncing] = useState(false);
  const [syncingShootKey, setSyncingShootKey] = useState<string | null>(null);
  const [shootLoadError, setShootLoadError] = useState<{
    shootKey: string;
    message: string;
  } | null>(null);
  const [directoryEntries, setDirectoryEntries] = useState<StudioDirectoryEntry[]>(() =>
    loadCachedStudioDirectory()
  );
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const directoryFetchedRef = useRef(false);
  const lastHydratedContextRef = useRef<string | null>(null);

  const customPosesManifest = useMemo(
    () => buildMyPosesManifest(customPoses),
    [customPoses]
  );
  const retouchStudios = useMemo(
    () => connectedStudios.filter((s) => s.capabilities.includes('retouching')),
    [connectedStudios]
  );
  const directoryUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? String(import.meta.env.VITE_CADRE_DIRECTORY_URL ?? '').trim()
      : '';

  const frames = useMemo(
    () => mergeFramesByNewest(ramFrames, persistedFrames),
    [ramFrames, persistedFrames]
  );

  const [prefs, setPrefs] = useState<CameraPrefs>(() => ({
    facingMode: 'environment',
    mirrorPreview: true,
    voiceCoach: true,
    audioSonar: true,
    autoShutter: true,
    burstOnLock: false,
    skeletonOpacity: 0.75,
    showReferencePip: true,
    lensMode: '1x',
    requireReadyGesture: loadInitialReadyGesturePref(),
    keepLocalCopyWhenPaired: false,
    reviewEachShotImmediately: false,
    fastBurst12Mp: false,
    freeShootTimerSec: 3,
  }));

  const activeConnectedStudio = useMemo(() => {
    if (!pairingSession) return null;
    const ep = pairingSession.endpoint.replace(/\/+$/, '');
    return (
      connectedStudios.find((s) => s.endpoint.replace(/\/+$/, '') === ep) ?? null
    );
  }, [connectedStudios, pairingSession]);

  const activeStudioTheme = useMemo(() => {
    if (!pairingSession) return DEFAULT_CADRE_THEME;
    return sanitizeStudioTheme(activeConnectedStudio?.theme ?? pairingSession.theme);
  }, [activeConnectedStudio?.theme, pairingSession]);

  const studioName = useMemo(
    () => resolveStudioName(pairingSession, manifest),
    [manifest, pairingSession]
  );
  const storageMode = useMemo(
    () => resolveStorageMode(pairingSession, prefs),
    [pairingSession, prefs]
  );
  const studioOnlyMode = storageMode === 'studio-only';
  const unsentRamCount = useMemo(
    () =>
      ramFrames.filter((f) => !f.imagePurged && f.uploadStatus !== 'uploaded').length,
    [ramFrames]
  );

  const [shootCompleted, setShootCompleted] = useState(false);
  const [autoCapturedShotIds, setAutoCapturedShotIds] = useState<string[]>([]);
  const [quotaBlockedShotIds, setQuotaBlockedShotIds] = useState<string[]>([]);
  const [debugHud, setDebugHud] = useState(() => shouldEnableDebugHudOnLoad());

  const [simulator, setSimulator] = useState<SimulatorControls>({
    enabled: false,
    postureMatch: 72,
    expressionMatch: 74,
    exposureStatus: 'balanced',
  });

  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'home' | 'viewfinder'>(() =>
    initialPairing.fromUrl || initialLoad.fromUrl || shouldOpenDiagnosticsOnLoad()
      ? 'viewfinder'
      : 'home'
  );
  const [setupSheetOpen, setSetupSheetOpen] = useState(
    () => initialLoad.fromUrl && !shouldOpenDiagnosticsOnLoad()
  );
  const [setupSheetInitialTab, setSetupSheetInitialTab] = useState<'setup' | 'packs' | 'studios'>(
    () => (initialLoad.fromUrl ? 'setup' : 'packs')
  );
  const [sessionArmed, setSessionArmed] = useState(false);
  const [launchCardShown, setLaunchCardShown] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [freeShootCapturedToast, setFreeShootCapturedToast] = useState(false);
  const lastLimitSpokenShotIdRef = useRef<string | null>(null);
  const [contactSheetOpen, setContactSheetOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(() => shouldOpenDiagnosticsOnLoad());
  const [diagnosticsHeavyBusy, setDiagnosticsHeavyBusy] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(
    initialLoad.fromUrl ? `Loaded "${initialLoad.manifest.shootTitle}" from QR link` : null
  );
  const [submittedReceipt, setSubmittedReceipt] = useState<{ studioName: string } | null>(null);

  const activeShot = manifest.shots[activeShotIndex] || manifest.shots[0];
  const skelGated = isSkeletonGatedShot(activeShot);
  const exprGated = isExpressionGatedShot(activeShot);

  // Migrate any legacy localStorage frames once and load IndexedDB roll on mount
  useEffect(() => {
    let cancelled = false;
    const hydrateRoll = async () => {
      try {
        await frameStore.migrateLegacyLocalStorageFrames();
        const storedFrames = await frameStore.listCapturedFrames();
        if (!cancelled) {
          setPersistedFrames(storedFrames);
          setFramesHydrated(true);
        }
      } catch {
        // Ignore IndexedDB hydration errors on restricted environments
        if (!cancelled) {
          setFramesHydrated(true);
        }
      }
    };
    void hydrateRoll();
    return () => {
      cancelled = true;
    };
  }, []);

  // Guard accidental tab close/reload while unsent RAM-only photos exist
  useEffect(() => {
    if (unsentRamCount <= 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsentRamCount]);

  // Auto-dismiss transient feedback toast
  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToastMessage(null), 3200);
    return () => clearTimeout(t);
  }, [toastMessage]);

  // Auto-dismiss 1.5s neutral Free-Shoot Captured toast
  useEffect(() => {
    if (!freeShootCapturedToast) return;
    const t = setTimeout(() => setFreeShootCapturedToast(false), 1500);
    return () => clearTimeout(t);
  }, [freeShootCapturedToast]);

  // Hydrate quotaBlockedShotIds from IndexedDB on initial load or manifest switch;
  // autoCapturedShotIds is session-only so fresh loads never show a stale capture-paused state.
  useEffect(() => {
    if (!framesHydrated) return;
    const contextKey = `${manifest.id}:${pairingSession?.shootId ?? ''}`;
    if (lastHydratedContextRef.current === contextKey) return;
    lastHydratedContextRef.current = contextKey;
    const pairedId = pairingSession?.shootId ?? null;
    setAutoCapturedShotIds([]);
    setQuotaBlockedShotIds(
      manifest.shots
        .filter((s, idx) => countTakesForShot(frames, manifest.id, s, idx, pairedId) >= MAX_TAKE_INDEX)
        .map((s) => s.id)
    );
  }, [frames, framesHydrated, manifest, pairingSession?.shootId]);

  // Persist active manifest locally
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MANIFEST_KEY, JSON.stringify(manifest));
      localStorage.removeItem(LEGACY_STORAGE_MANIFEST_KEY);
    } catch {
      // Ignore storage quota errors
    }
  }, [manifest]);

  const handleCaptureFrames = useCallback(
    (newFrames: CapturedFrame[]) => {
      if (studioOnlyMode) {
        setRamFrames(memoryFrameStore.listCapturedFrames());
      } else {
        setPersistedFrames((prev) => [...newFrames, ...prev]);
        void frameStore.requestPersistentStorage();
        // When user explicitly opted into "Keep a copy on this device" inside the native app
        // (behind CloudSyncWarningDialog acknowledgement), mirror each capture to Gallery/Photos.
        if (
          storageMode === 'studio-with-local-copy' &&
          hasAcknowledgedCloudSyncWarning() &&
          getNativeCameraBridge().isAvailable()
        ) {
          for (const frame of newFrames) {
            const slug = frame.shotTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const filename = `cadre-${slug}-${frame.id.slice(-4)}.jpg`;
            void frameStore
              .getFrame(frame.id)
              .then((rec) => {
                if (rec?.blob) {
                  return saveBlobToNativePhotos(rec.blob, filename);
                }
                return undefined;
              })
              .catch(() => {});
          }
        }
      }
      setAutoCapturedShotIds((prev) => {
        const next = new Set(prev);
        for (const frame of newFrames) {
          if (frame.shotId) next.add(frame.shotId);
        }
        return Array.from(next);
      });
      if (pairingSession && prefs.reviewEachShotImmediately && newFrames[0]) {
        setPendingReviewFrameId(newFrames[0].id);
      }
      if (activeShot.freeShoot && !studioOnlyMode) {
        setFreeShootCapturedToast(true);
        return;
      }
      const hasSoftFocus = newFrames.some((f) => f.softFocusWarning);
      setToastMessage(
        hasSoftFocus
          ? studioOnlyMode
            ? `Captured — photo may be soft; tap Retake or Send to ${studioName}`
            : 'Saved — photo may be soft; tap Retake or steady the phone'
          : studioOnlyMode
            ? newFrames.length > 1
              ? `Captured ${newFrames.length}-frame burst — ready to review & send to ${studioName}`
              : `Captured "${newFrames[0]?.shotTitle}" — ready to review & send to ${studioName}`
            : newFrames.length > 1
              ? `Saved ${newFrames.length}-frame burst to Contact Sheet`
              : `Captured "${newFrames[0]?.shotTitle}"`
      );
    },
    [
      activeShot.freeShoot,
      pairingSession,
      prefs.reviewEachShotImmediately,
      storageMode,
      studioName,
      studioOnlyMode,
      memoryFrameStore,
    ]
  );

  const handleDeleteFrame = useCallback(
    (id: string) => {
      const pairedId = pairingSession?.shootId ?? null;
      const deletedFrame = frames.find((f) => f.id === id);
      const remainingFrames = frames.filter((f) => f.id !== id);
      if (memoryFrameStore.hasFrame(id)) {
        memoryFrameStore.deleteFrame(id);
        setRamFrames(memoryFrameStore.listCapturedFrames());
      } else {
        setPersistedFrames((prev) => prev.filter((f) => f.id !== id));
        void frameStore.deleteFrame(id);
      }
      if (pendingReviewFrameId === id) {
        setPendingReviewFrameId(null);
      }
      setQuotaBlockedShotIds((prev) =>
        computeQuotaBlockedAfterDelete(prev, remainingFrames, deletedFrame, manifest, pairedId)
      );
      if (deletedFrame) {
        setAutoCapturedShotIds(
          getCapturedShotIdsForManifest(remainingFrames, manifest, pairedId)
        );
      }
    },
    [frames, manifest, memoryFrameStore, pairingSession?.shootId, pendingReviewFrameId]
  );

  const activeShootFrames = useMemo(
    () => filterFramesForActiveShoot(frames, manifest.id, pairingSession?.shootId ?? null),
    [frames, manifest.id, pairingSession?.shootId]
  );

  const handleClearRollFrames = useCallback(() => {
    const clearingAll =
      showAllShootsInContactSheet || activeShootFrames.length === frames.length;
    if (clearingAll) {
      memoryFrameStore.clearAll();
      setRamFrames([]);
      setPersistedFrames([]);
      setPendingReviewFrameId(null);
      setAutoCapturedShotIds([]);
      setQuotaBlockedShotIds([]);
      setShootCompleted(false);
      void frameStore.clearAllFrames();
      setToastMessage(
        studioOnlyMode
          ? 'Cleared temporary review roll'
          : 'Cleared local Contact Sheet roll'
      );
      return;
    }
    const idsToDelete = new Set(activeShootFrames.map((f) => f.id));
    for (const f of activeShootFrames) {
      if (memoryFrameStore.hasFrame(f.id)) {
        memoryFrameStore.deleteFrame(f.id);
      } else {
        void frameStore.deleteFrame(f.id);
      }
    }
    setRamFrames(memoryFrameStore.listCapturedFrames());
    setPersistedFrames((prev) => prev.filter((f) => !idsToDelete.has(f.id)));
    if (pendingReviewFrameId && idsToDelete.has(pendingReviewFrameId)) {
      setPendingReviewFrameId(null);
    }
    setAutoCapturedShotIds([]);
    setQuotaBlockedShotIds([]);
    setShootCompleted(false);
    setToastMessage(`Cleared ${manifest.shootTitle} captures`);
  }, [
    activeShootFrames,
    frames.length,
    manifest.shootTitle,
    memoryFrameStore,
    pendingReviewFrameId,
    showAllShootsInContactSheet,
    studioOnlyMode,
  ]);

  const resetOverlays = useCallback(() => {
    audioCoach.silenceNow();
    setSetupSheetOpen(false);
    setContactSheetOpen(false);
    setQrModalOpen(false);
    setMoreMenuOpen(false);
    setMobileRailOpen(false);
    setPoseLikeThisOpen(false);
    setCloudSyncPendingFrame(null);
    setCloudSyncPendingEnableLocalCopy(false);
    setPendingReviewFrameId(null);
    setSessionArmed(false);
  }, []);

  const handleAdvanceShot = useCallback(() => {
    if (activeShotIndex + 1 < manifest.shots.length) {
      setActiveShotIndex(activeShotIndex + 1);
      return;
    }
    setShootCompleted(true);
    setToastMessage(`All ${manifest.shots.length} shots captured — review Contact Sheet`);
    if (prefs.voiceCoach) {
      audioCoach.speakCue(
        'All shots complete. Come back to your phone to review your Contact Sheet.',
        true
      );
    }
  }, [activeShotIndex, manifest.shots.length, prefs.voiceCoach]);

  const syncAllConnectedStudios = useCallback(async (studiosSnapshot?: ConnectedStudio[]) => {
    const targets = studiosSnapshot ?? connectedStudios;
    if (targets.length === 0) return;
    setStudiosSyncing(true);
    try {
      let updated = [...targets];
      for (const studio of targets) {
        if (isSingleShootV1Session(studio)) continue;
        try {
          const res = await fetchStudioShoots(studio);
          if (res.supported) {
            updated = upsertConnectedStudio(updated, {
              ...studio,
              studioName: res.profile?.studioName?.trim() || studio.studioName,
              capabilities:
                res.profile?.capabilities && res.profile.capabilities.length > 0
                  ? res.profile.capabilities
                  : studio.capabilities,
              theme: res.profile?.theme ?? studio.theme,
              shoots: mergeSyncedShoots(studio.shoots, res.shoots),
              syncMode: 'studio',
              lastSyncedAt: Date.now(),
            });
          } else if (res.profile?.theme) {
            updated = upsertConnectedStudio(updated, {
              ...studio,
              theme: res.profile.theme,
              lastSyncedAt: Date.now(),
            });
          }
        } catch {
          // Keep cached studio shoots offline gracefully
        }
      }
      setConnectedStudios(updated);
      saveConnectedStudios(updated);
    } finally {
      setStudiosSyncing(false);
    }
  }, [connectedStudios]);

  const handleStudiosTabOpened = useCallback(() => {
    void syncAllConnectedStudios();
    if (!directoryUrl || directoryFetchedRef.current) return;
    directoryFetchedRef.current = true;
    setDirectoryLoading(true);
    void fetchRemoteStudioDirectory(directoryUrl)
      .then((entries) => {
        setDirectoryEntries(entries);
        saveCachedStudioDirectory(entries);
      })
      .catch(() => {
        // Keep cached entries silently on offline/network error
      })
      .finally(() => setDirectoryLoading(false));
  }, [directoryUrl, syncAllConnectedStudios]);

  const handlePairBc2Session = useCallback(
    async (
      session: Bc2PairingSession,
      opts?: { openSetupOnLoad?: boolean }
    ): Promise<boolean> => {
    const label = session.studioName?.trim() || 'Connected Studio';
    savePairingSession(session);
    setPairingSession(session);

    setConnectedStudios((prev) => {
      const existing = prev.find(
        (s) => s.endpoint.replace(/\/+$/, '') === session.endpoint.replace(/\/+$/, '')
      );
      const nextStudio = pairingSessionToConnectedStudio(session, existing);
      const updated = upsertConnectedStudio(prev, nextStudio);
      saveConnectedStudios(updated);
      return updated;
    });

    setSyncState((prev) => ({
      ...prev,
      isPairing: true,
      progressText: `Syncing ${label} shoot plan...`,
      lastError: null,
    }));

    try {
      let loadedManifest: QRShootManifest | null = null;
      if (session.shootId && session.shootId !== 'studio-sync') {
        const summaryTitle = connectedStudiosRef.current
          .flatMap((s) => s.shoots)
          .find((s) => s.shootId === session.shootId)?.title;
        const { manifest: studioManifest } = await fetchBc2Manifest(session);
        loadedManifest = adaptBc2ManifestToCadre(studioManifest, { shootTitle: summaryTitle });
      }
      if (loadedManifest) {
        if (manifestRef.current.sourceLabel !== 'Connected Studio') {
          standaloneManifestRef.current = manifestRef.current;
        }
        setManifest(loadedManifest);
        setActiveShotIndex(0);
        setAutoCapturedShotIds([]);
        setQuotaBlockedShotIds([]);
        setShootCompleted(false);
        if (opts?.openSetupOnLoad === true) {
          setSetupSheetOpen(true);
        } else {
          resetOverlays();
        }
        setSubmittedReceipt(null); setViewMode('viewfinder');
        setConnectedStudios((prev) => {
          const existing = prev.find(
            (s) => s.endpoint.replace(/\/+$/, '') === session.endpoint.replace(/\/+$/, '')
          );
          const nextStudio = pairingSessionToConnectedStudio(session, existing, loadedManifest);
          const updated = upsertConnectedStudio(prev, nextStudio);
          saveConnectedStudios(updated);
          return updated;
        });
        setToastMessage(`Connected to ${label} (${loadedManifest.shots.length} shots)`);
      } else {
        if (session.shootId === 'studio-sync') {
          setSetupSheetInitialTab('studios');
          setSetupSheetOpen(true);
        }
        setToastMessage(`Connected to ${label}`);
      }
      setSyncState((prev) => ({
        ...prev,
        isPairing: false,
        progressText: null,
        lastError: null,
      }));
      if (!isSingleShootV1Session(session)) void syncAllConnectedStudios();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Unable to fetch ${label} manifest.`;
      setSyncState((prev) => ({
        ...prev,
        isPairing: false,
        progressText: null,
        lastError: msg,
      }));
      setToastMessage(`Connected, but shoot sync failed: ${msg}`);
      return false;
    }
  }, [resetOverlays, syncAllConnectedStudios]);

  const handleDeepLinkError = useCallback((msg: string) => {
    setToastMessage(`Unable to open studio link: ${msg}`);
  }, []);

  useNativeDeepLink({
    initialPairing,
    onPairSession: handlePairBc2Session,
    onDeepLinkError: handleDeepLinkError,
  });

  const handleSendSingleFrame = useCallback(
    async (frameId: string) => {
      if (!pairingSession) return;
      const ramRecord = memoryFrameStore.getRecord(frameId);

      setSendingFrameId(frameId);
      setSyncState((prev) => ({ ...prev, lastError: null }));

      try {
        if (ramRecord) {
          memoryFrameStore.updateUploadState(frameId, { uploadStatus: 'uploading', uploadError: null });
          setRamFrames(memoryFrameStore.listCapturedFrames());

          const response = await uploadSingleTakeRecord(pairingSession, ramRecord);
          memoryFrameStore.purgeImageAfterSend(frameId, response.takeId);
          setRamFrames(memoryFrameStore.listCapturedFrames());
          if (pendingReviewFrameId === frameId) {
            setPendingReviewFrameId(null);
          }
          setToastMessage(`Sent to ${studioName} · removed from phone memory`);
          setSyncState((prev) => ({
            ...prev,
            progressText: `Sent to ${studioName}`,
            lastError: null,
          }));
          return;
        }

        const stored = await frameStore.listFrames();
        const diskRecord = stored.find((r) => r.id === frameId);
        if (!diskRecord) return;

        await frameStore.updateFrameUploadState(frameId, {
          uploadStatus: 'uploading',
          uploadError: null,
        });
        setPersistedFrames(await frameStore.listCapturedFrames());

        const response = await uploadSingleTakeRecord(pairingSession, diskRecord);
        await frameStore.updateFrameUploadState(frameId, {
          uploadStatus: 'uploaded',
          remoteTakeId: response.takeId,
          uploadError: null,
        });
        setPersistedFrames(await frameStore.listCapturedFrames());
        if (pendingReviewFrameId === frameId) {
          setPendingReviewFrameId(null);
        }
        setToastMessage(`Sent to ${studioName}`);
        setSyncState((prev) => ({
          ...prev,
          progressText: `Sent to ${studioName}`,
          lastError: null,
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Send failed.';
        if (ramRecord) {
          memoryFrameStore.updateUploadState(frameId, {
            uploadStatus: 'failed',
            uploadError: message,
          });
          setRamFrames(memoryFrameStore.listCapturedFrames());
        } else {
          await frameStore.updateFrameUploadState(frameId, {
            uploadStatus: 'failed',
            uploadError: message,
          });
          setPersistedFrames(await frameStore.listCapturedFrames());
        }
        setSyncState((prev) => ({
          ...prev,
          progressText: null,
          lastError: message,
        }));
      } finally {
        setSendingFrameId((cur) => (cur === frameId ? null : cur));
      }
    },
    [memoryFrameStore, pairingSession, pendingReviewFrameId, studioName]
  );

  const uploadActiveRamFrames = useCallback(
    async (session: Bc2PairingSession) => {
      const allRam = memoryFrameStore.listRecords();
      const targets = filterFramesForActiveShoot(allRam, manifest.id, session.shootId)
        .filter((r) => r.uploadStatus === 'pending' || r.uploadStatus === 'failed')
        .sort((a, b) => a.capturedAt - b.capturedAt);

      let uploadedCount = 0;
      let failedCount = 0;
      let lastErr: string | null = null;

      for (const rec of targets) {
        memoryFrameStore.updateUploadState(rec.id, { uploadStatus: 'uploading', uploadError: null });
        setRamFrames(memoryFrameStore.listCapturedFrames());
        try {
          const response = await uploadSingleTakeRecord(session, rec);
          memoryFrameStore.purgeImageAfterSend(rec.id, response.takeId);
          setRamFrames(memoryFrameStore.listCapturedFrames());
          uploadedCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Send failed.';
          memoryFrameStore.updateUploadState(rec.id, { uploadStatus: 'failed', uploadError: msg });
          setRamFrames(memoryFrameStore.listCapturedFrames());
          failedCount += 1;
          lastErr = msg;
        }
      }
      return { uploadedCount, failedCount, lastErr };
    },
    [manifest.id, memoryFrameStore]
  );

  const handleUploadPendingToBc2 = useCallback(async () => {
    if (!pairingSession) return;
    setSyncState((prev) => ({
      ...prev,
      isUploading: true,
      progressText: `Sending photos to ${studioName}...`,
      lastError: null,
    }));

    try {
      const ramResult = await uploadActiveRamFrames(pairingSession);
      const storedFrames = await frameStore.listFrames();
      const activeFrameIds = filterFramesForActiveShoot(
        storedFrames,
        manifest.id,
        pairingSession.shootId
      ).map((f) => f.id);
      const diskResult = await uploadPendingFramesForShoot(pairingSession, frameStore, {
        frameIds: activeFrameIds,
        onFrameUpdated: () => {
          void frameStore.listCapturedFrames().then((updated) => setPersistedFrames(updated));
        },
      });
      const latestDisk = await frameStore.listCapturedFrames();
      setPersistedFrames(latestDisk);

      const totalUploaded = ramResult.uploadedCount + diskResult.uploadedCount;
      const totalFailed = ramResult.failedCount + diskResult.failedCount;
      const lastErr = ramResult.lastErr ?? diskResult.errors[0]?.message ?? null;

      setSyncState((prev) => ({
        ...prev,
        isUploading: false,
        progressText:
          totalFailed === 0
            ? `Sent ${totalUploaded} ${totalUploaded === 1 ? 'photo' : 'photos'} to ${studioName}`
            : null,
        lastError:
          totalFailed > 0
            ? `${totalFailed} photo(s) failed${lastErr ? `: ${lastErr}` : ''}`
            : null,
      }));
      if (totalUploaded > 0) {
        setConnectedStudios((prev) => {
          const updated = updateStudioShootStatus(
            prev,
            pairingSession.endpoint,
            pairingSession.shootId,
            'in_progress',
            totalUploaded
          );
          saveConnectedStudios(updated);
          return updated;
        });
      }
      if (totalFailed === 0 && totalUploaded > 0) {
        setToastMessage(
          `Sent ${totalUploaded} ${totalUploaded === 1 ? 'photo' : 'photos'} to ${studioName}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed.';
      setSyncState((prev) => ({
        ...prev,
        isUploading: false,
        progressText: null,
        lastError: msg,
      }));
    }
  }, [manifest.id, pairingSession, studioName, uploadActiveRamFrames]);

  const handleSubmitShootToBc2 = useCallback(async () => {
    if (!pairingSession) return;
    setSyncState((prev) => ({
      ...prev,
      isSubmitting: true,
      progressText: 'Finalizing pending uploads & submitting...',
      lastError: null,
    }));

    try {
      const ramResult = await uploadActiveRamFrames(pairingSession);
      const storedFrames = await frameStore.listFrames();
      const activeFrameIds = filterFramesForActiveShoot(
        storedFrames,
        manifest.id,
        pairingSession.shootId
      ).map((f) => f.id);
      const diskBatch = await uploadPendingFramesForShoot(pairingSession, frameStore, {
        frameIds: activeFrameIds,
      });
      const latestDisk = await frameStore.listCapturedFrames();
      setPersistedFrames(latestDisk);

      const totalFailed = ramResult.failedCount + diskBatch.failedCount;
      if (totalFailed > 0) {
        const msg =
          ramResult.lastErr ??
          diskBatch.errors[0]?.message ??
          'Some photos failed to send.';
        setSyncState((prev) => ({
          ...prev,
          isSubmitting: false,
          progressText: null,
          lastError: `${totalFailed} photo(s) failed before submit: ${msg}`,
        }));
        return;
      }

      const latestRam = memoryFrameStore.listCapturedFrames();
      const mergedLatest = mergeFramesByNewest(latestRam, latestDisk);
      const scopedLatest = filterFramesForActiveShoot(
        mergedLatest,
        manifest.id,
        pairingSession.shootId
      );
      const selectedTakeIds = scopedLatest
        .map((f) => f.remoteTakeId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);

      if (selectedTakeIds.length === 0) {
        setSyncState((prev) => ({
          ...prev,
          isSubmitting: false,
          progressText: null,
          lastError: 'Capture at least one photo before submitting your shoot.',
        }));
        return;
      }

      await submitBc2Shoot(pairingSession, {
        curationMode: 'ai_review',
        selectedTakeIds,
      });

      const submittedStudioLabel = studioName.trim() || 'Connected Studio';
      resetOverlays();
      setViewMode('home');
      memoryFrameStore.clearShoot(manifest.id, pairingSession.shootId);
      setRamFrames(memoryFrameStore.listCapturedFrames());
      clearPairingSession();
      setPairingSession(null);
      setSyncState({
        isPairing: false, isUploading: false, isSubmitting: false, progressText: null, lastError: null,
      });
      setToastMessage(null);
      setSubmittedReceipt({ studioName: submittedStudioLabel });
      setConnectedStudios((prev) => {
        const updated = updateStudioShootStatus(
          prev,
          pairingSession.endpoint,
          pairingSession.shootId,
          'complete'
        );
        saveConnectedStudios(updated);
        return updated;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Submit failed.';
      setSyncState((prev) => ({
        ...prev,
        isSubmitting: false,
        progressText: null,
        lastError: msg,
      }));
    }
  }, [manifest.id, memoryFrameStore, pairingSession, resetOverlays, studioName, uploadActiveRamFrames]);

  const handleUnpairBc2 = useCallback(() => {
    memoryFrameStore.clearAll();
    setRamFrames([]);
    setPendingReviewFrameId(null);
    clearPairingSession();
    setPairingSession(null);
    if (manifestRef.current.sourceLabel === 'Connected Studio') {
      setManifest(standaloneManifestRef.current ?? SAMPLE_SHOOT_PACKS[0]);
      setActiveShotIndex(0);
      setAutoCapturedShotIds([]);
      setShootCompleted(false);
    }
    setSyncState({
      isPairing: false,
      isUploading: false,
      isSubmitting: false,
      progressText: null,
      lastError: null,
    });
    setToastMessage(`Disconnected ${studioName} shoot`);
  }, [memoryFrameStore, studioName]);

  const exportFrameToDevice = useCallback((frame: CapturedFrame) => {
    const slug = frame.shotTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const filename = `cadre-${slug}-${frame.id.slice(-4)}.jpg`;
    if (getNativeCameraBridge().isAvailable()) {
      const ramRec = memoryFrameStore.getRecord(frame.id);
      if (ramRec?.blob) {
        void saveBlobToNativePhotos(ramRec.blob, filename).catch(() => {});
        return;
      }
      void frameStore
        .getFrame(frame.id)
        .then((rec) => {
          if (rec?.blob) {
            return saveBlobToNativePhotos(rec.blob, filename);
          }
          if (frame.dataUrl) {
            return saveFrameUrlToNativePhotos(frame.dataUrl, filename);
          }
          return undefined;
        })
        .catch(() => {});
      return;
    }
    triggerFrameDownload(frame);
  }, [memoryFrameStore]);

  const handleRequestSavePhoto = useCallback(
    (frame: CapturedFrame) => {
      if (hasAcknowledgedCloudSyncWarning()) {
        exportFrameToDevice(frame);
        return;
      }
      setCloudSyncPendingFrame(frame);
    },
    [exportFrameToDevice]
  );

  const handleCaptureBlocked = useCallback(
    (reason: string, meta?: { shotId: string; reasonCode: 'pose-quota' | 'take-limit' }) => {
      setToastMessage(reason);
      if (meta && (meta.reasonCode === 'take-limit' || meta.reasonCode === 'pose-quota')) {
        setQuotaBlockedShotIds((prev) =>
          prev.includes(meta.shotId) ? prev : [...prev, meta.shotId]
        );
      }
    },
    []
  );

  const pendingReviewFrame = pendingReviewFrameId
    ? frames.find((f) => f.id === pendingReviewFrameId) ?? null
    : null;

  const anyModalBlockingCamera =
    qrModalOpen ||
    contactSheetOpen ||
    setupSheetOpen ||
    mobileRailOpen ||
    poseLikeThisOpen ||
    Boolean(pendingReviewFrame);

  const railInert = anyModalBlockingCamera && !mobileRailOpen;

  const activeShotAutoCaptured = autoCapturedShotIds.includes(activeShot.id);
  const activeShotTakeCount = useMemo(
    () =>
      countTakesForShot(
        frames,
        manifest.id,
        activeShot,
        activeShotIndex,
        pairingSession?.shootId ?? null
      ),
    [activeShot, activeShotIndex, frames, manifest.id, pairingSession?.shootId]
  );
  const activeShotAtTakeLimit =
    activeShotTakeCount >= MAX_TAKE_INDEX || quotaBlockedShotIds.includes(activeShot.id);

  // Speak post-pause handoff once when pose limit blocks auto-shutter and advancing is possible
  useEffect(() => {
    if (!activeShotAtTakeLimit) {
      if (lastLimitSpokenShotIdRef.current === activeShot.id) {
        lastLimitSpokenShotIdRef.current = null;
      }
      return;
    }
    if (
      activeShot.freeShoot ||
      shootCompleted ||
      anyModalBlockingCamera ||
      diagnosticsOpen ||
      !prefs.voiceCoach ||
      activeShotIndex + 1 >= manifest.shots.length ||
      lastLimitSpokenShotIdRef.current === activeShot.id
    ) {
      return;
    }
    lastLimitSpokenShotIdRef.current = activeShot.id;
    audioCoach.speakCue("Raise your hand when you're ready.", false);
  }, [
    activeShot.freeShoot,
    activeShot.id,
    activeShotAtTakeLimit,
    activeShotIndex,
    anyModalBlockingCamera,
    diagnosticsOpen,
    manifest.shots.length,
    prefs.voiceCoach,
    shootCompleted,
  ]);

  const handleRetakeShotById = useCallback((shotId: string, idx?: number) => {
    setAutoCapturedShotIds((prev) => prev.filter((id) => id !== shotId));
    setShootCompleted(false);
    if (typeof idx === 'number') {
      setActiveShotIndex(idx);
    }
  }, []);

  const suppressAutoShutter =
    anyModalBlockingCamera ||
    diagnosticsOpen ||
    shootCompleted ||
    activeShotAutoCaptured ||
    activeShotAtTakeLimit;

  const {
    videoRef,
    overlayCanvasRef,
    stageContainerRef,
    isNativeCameraActive,
    updateNativePreviewRect,
    cameraState,
    cameraError,
    modelState,
    telemetry,
    countdown,
    isFlashing,
    burstBanner,
    deviceTiltDeg,
    wakeLockState,
    tiltState,
    lensApplyResult,
    startCamera,
    triggerManualShutter,
    handleClickerAction,
    announceShotBrief,
    confirmReadyForShot,
    requestWakeLock,
    requestTiltPermission,
    primeMobileSession,
    captureDiagnosticFrame,
    applyLensMode,
    getVisionDiagnostics,
    getWakeLockState,
    getTiltState,
  } = useVisionDirector({
    shootId: manifest.id,
    pairedRemoteShootId: pairingSession?.shootId ?? null,
    shot: activeShot,
    shotIndex: activeShotIndex,
    shotCount: manifest.shots.length,
    prefs,
    paused: viewMode === 'home' || anyModalBlockingCamera,
    pauseInference: diagnosticsHeavyBusy,
    releaseCamera: qrModalOpen,
    cameraOff: viewMode === 'home',
    suppressAutoShutter,
    simulator,
    onCaptureFrames: handleCaptureFrames,
    onCaptureBlocked: handleCaptureBlocked,
    onAdvanceShot: handleAdvanceShot,
    studioOnlyMode,
    memoryFrameStore,
    disableAutoAdvance: Boolean(pairingSession && prefs.reviewEachShotImmediately),
    sessionArmed: sessionArmed || Boolean(activeShot.freeShoot),
    onSessionArmedByGesture: () => {
      setSessionArmed(true);
      setLaunchCardShown(true);
    },
  });

  const handleOpenContactSheet = useCallback(() => {
    audioCoach.silenceNow();
    primeMobileSession();
    if (activeShootFrames.length === 0 && frames.length > 0) {
      setShowAllShootsInContactSheet(true);
    }
    setContactSheetOpen(true);
  }, [activeShootFrames.length, frames.length, primeMobileSession]);

  const handleConfirmReady = useCallback(() => {
    const wasUnarmed = !sessionArmed;
    setLaunchCardShown(true);
    if (wasUnarmed) {
      setSessionArmed(true);
    }
    if (activeShotAutoCaptured) {
      handleRetakeShotById(activeShot.id);
    }
    confirmReadyForShot(wasUnarmed ? { withShotBrief: true } : undefined);
  }, [
    activeShot.id,
    activeShotAutoCaptured,
    confirmReadyForShot,
    handleRetakeShotById,
    sessionArmed,
  ]);

  const handleStartGuidedCapture = useCallback(() => {
    primeMobileSession();
    setLaunchCardShown(true);
    setSessionArmed(true);
    setSetupSheetOpen(false);
    if (
      resolveSetupStartAction({
        readyGateActive:
          prefs.requireReadyGesture !== false &&
          telemetry.isReadyForShot === false &&
          !simulator.enabled,
      }) === 'confirm_ready_with_brief'
    ) {
      if (activeShotAutoCaptured) {
        handleRetakeShotById(activeShot.id);
      }
      confirmReadyForShot({ withShotBrief: true });
    } else {
      announceShotBrief({ force: false });
    }
  }, [
    activeShot.id,
    activeShotAutoCaptured,
    announceShotBrief,
    confirmReadyForShot,
    handleRetakeShotById,
    prefs.requireReadyGesture,
    primeMobileSession,
    simulator.enabled,
    telemetry.isReadyForShot,
  ]);

  const handleClickerWithPauseClear = useCallback(() => {
    if (activeShotAutoCaptured && telemetry.isReadyForShot === false) {
      handleRetakeShotById(activeShot.id);
    }
    handleClickerAction();
  }, [
    activeShot.id,
    activeShotAutoCaptured,
    handleClickerAction,
    handleRetakeShotById,
    telemetry.isReadyForShot,
  ]);

  // Global Bluetooth shutter clicker (VolumeUp / Enter) override
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isInteractiveElement = (el: Element | null): boolean => {
      if (!el) return false;
      const tag = el.tagName?.toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        tag === 'A'
      ) {
        return true;
      }
      if (typeof (el as HTMLElement).closest === 'function') {
        return Boolean((el as HTMLElement).closest('button, a, input, textarea, select, [role="button"]'));
      }
      return false;
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.repeat) return;
      if (
        viewMode === 'home' ||
        anyModalBlockingCamera ||
        diagnosticsOpen ||
        shootCompleted ||
        activeShotAtTakeLimit
      ) {
        return;
      }
      const isVolumeUp =
        ev.key === 'VolumeUp' ||
        ev.key === 'AudioVolumeUp' ||
        ev.code === 'AudioVolumeUp';
      const isEnterOverride =
        ev.key === 'Enter' && !isInteractiveElement(document.activeElement);
      if (!isVolumeUp && !isEnterOverride) return;

      ev.preventDefault();
      handleClickerWithPauseClear();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    activeShotAtTakeLimit,
    anyModalBlockingCamera,
    diagnosticsOpen,
    handleClickerWithPauseClear,
    shootCompleted,
    viewMode,
  ]);

  const handleReturnHome = useCallback(() => {
    resetOverlays();
    setViewMode('home');
  }, [resetOverlays]);

  const handleLoadManifest = useCallback(
    (nextManifest: QRShootManifest) => {
      primeMobileSession();
      audioCoach.silenceNow();
      setMobileRailOpen(false);
      setManifest(nextManifest);
      setActiveShotIndex(0);
      setAutoCapturedShotIds([]);
      setQuotaBlockedShotIds([]);
      setShootCompleted(false);
      setLaunchCardShown(true);
      setSessionArmed(false);
      setSetupSheetOpen(false);
      setSubmittedReceipt(null); setViewMode('viewfinder');
      setToastMessage(
        nextManifest.shots[0]?.freeShoot
          ? null
          : `Loaded "${nextManifest.shootTitle}" (${nextManifest.shots.length} ${nextManifest.shots.length === 1 ? 'shot' : 'shots'})`
      );
    },
    [primeMobileSession]
  );

  const handleReadShotInstructionsAloud = useCallback(() => {
    primeMobileSession();
    announceShotBrief({ force: true });
  }, [announceShotBrief, primeMobileSession]);

  const handleOverrideExpression = useCallback(
    (expressionId: ExpressionProfileId) => {
      primeMobileSession();
      setManifest((prev) => ({
        ...prev,
        shots: prev.shots.map((s, idx) =>
          idx === activeShotIndex ? { ...s, expressionId } : s
        ),
      }));
    },
    [activeShotIndex, primeMobileSession]
  );

  const handleToggleShotGating = useCallback(
    (gate: 'skeleton' | 'expression') => {
      primeMobileSession();
      setManifest((prev) => ({
        ...prev,
        shots: prev.shots.map((s, idx) => {
          if (idx !== activeShotIndex) return s;
          if (gate === 'skeleton') {
            const nextVal = !isSkeletonGatedShot(s);
            return { ...s, requireSkeletonLock: nextVal };
          }
          if (
            s.faceless === true ||
            s.facelessMode === 'native_faceless' ||
            s.gaze === 'face_hidden' ||
            s.gaze === 'eyes_down_closed' ||
            s.gaze === 'detail_crop' ||
            s.gaze === 'over_shoulder_away' ||
            s.gaze === 'away'
          ) {
            return s;
          }
          const nextVal = !isExpressionGatedShot(s);
          return {
            ...s,
            requireExpressionLock: nextVal,
          };
        }),
      }));
    },
    [activeShotIndex, primeMobileSession]
  );

  const handleUpdatePrefs = useCallback(
    (patch: Partial<CameraPrefs>) => {
      primeMobileSession();
      if (typeof patch.requireReadyGesture === 'boolean') {
        try {
          localStorage.setItem(STORAGE_READY_GATE_KEY, patch.requireReadyGesture ? '1' : '0');
        } catch {
          // Ignore storage errors
        }
      }
      if (patch.keepLocalCopyWhenPaired === true && !hasAcknowledgedCloudSyncWarning()) {
        setCloudSyncPendingEnableLocalCopy(true);
        return;
      }
      setPrefs((prev) => ({ ...prev, ...patch }));
    },
    [primeMobileSession]
  );

  // Toggle transparent WebView backdrop when native CameraX/AVFoundation owns live preview
  const showingNativePreview = isNativeCameraActive && !simulator.enabled && viewMode === 'viewfinder';
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('cadre-native-preview', showingNativePreview);
    return () => {
      document.documentElement.classList.remove('cadre-native-preview');
    };
  }, [showingNativePreview]);

  // Keep native CameraX/AVFoundation preview bounds synced to the viewfinder stage container
  useEffect(() => {
    if (!showingNativePreview) return;
    const el = stageContainerRef.current;
    if (!el) return;
    const syncRect = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        updateNativePreviewRect({
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        });
      }
    };
    syncRect();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncRect) : null;
    ro?.observe(el);
    window.addEventListener('resize', syncRect);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncRect);
    };
  }, [showingNativePreview, stageContainerRef, updateNativePreviewRect]);

  const handleUpdateSimulator = useCallback((patch: Partial<SimulatorControls>) => {
    setSimulator((prev) => ({ ...prev, ...patch }));
  }, []);

  const capturedCountsByShot = useMemo(
    () => getCapturedCountsByShot(frames, manifest, pairingSession?.shootId ?? null),
    [frames, manifest, pairingSession?.shootId]
  );

  const latestFrame = activeShootFrames[0] || null;
  const isMirrored = prefs.facingMode === 'user' && prefs.mirrorPreview;
  const isDigitalCrop2x =
    (prefs.lensMode ?? '1x') === '2x' && lensApplyResult.appliedMode === 'digital-crop';
  const freeShootSec = prefs.freeShootTimerSec ?? 3;
  const timerTriggerSec = activeShot.freeShoot ? freeShootSec : 3;
  const displayActiveCue =
    activeShot.freeShoot &&
    telemetry.activeCue === 'Framing guide active — tap 3s Timer or Shutter when ready'
      ? `Framing guide active — tap ${freeShootSec}s Timer or Shutter when ready`
      : telemetry.activeCue;
  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [moreMenuOpen]);

  const showCalmLaunchCard =
    !activeShot.freeShoot &&
    !activeShotAutoCaptured &&
    !sessionArmed &&
    !launchCardShown &&
    !simulator.enabled &&
    !shootCompleted &&
    !anyModalBlockingCamera &&
    !diagnosticsOpen &&
    cameraState !== 'denied' &&
    cameraState !== 'unavailable';

  return (
    <div
      style={
        {
          '--studio-accent': activeStudioTheme.accentColor,
          '--studio-accent-fg': activeStudioTheme.accentForeground,
          '--studio-surface': activeStudioTheme.surfaceColor,
        } as React.CSSProperties
      }
      className={`flex h-[100dvh] w-full overflow-hidden text-[#F5F3EF] ${
        showingNativePreview ? 'bg-transparent' : 'bg-[#0A0A0A]'
      }`}
    >
      {/* PRIMARY HOME HUB OR VIEWFINDER STAGE */}
      {viewMode === 'home' ? (
        <div
          inert={anyModalBlockingCamera || undefined}
          aria-hidden={anyModalBlockingCamera || undefined}
          className="w-full overflow-y-auto"
        >
          <HomeHub
            pairingSession={pairingSession}
            studioName={studioName}
            studioShootTitle={
              pairingSession
                ? connectedStudios
                    .flatMap((s) => s.shoots)
                    .find((s) => s.shootId === pairingSession.shootId)?.title ?? manifest.shootTitle
                : manifest.shootTitle
            }
            studioOnlyMode={studioOnlyMode}
            studioTheme={activeStudioTheme}
            photoCount={frames.length}
            connectedStudiosCount={connectedStudios.length}
            toastMessage={toastMessage}
            syncError={syncState.lastError}
            submittedReceipt={submittedReceipt}
            onDismissToast={() => setToastMessage(null)}
            onDismissSyncError={() => setSyncState((prev) => ({ ...prev, lastError: null }))}
            onDismissReceipt={() => setSubmittedReceipt(null)}
            onResumeStudio={() => {
              primeMobileSession();
              setSubmittedReceipt(null); setViewMode('viewfinder');
            }}
            onBrowsePacks={() => {
              setSetupSheetInitialTab('packs');
              setSetupSheetOpen(true);
            }}
            onStartFreeShoot={() => {
              const freeShoot = SAMPLE_SHOOT_PACKS.find((p) => p.id === 'free-shoot-timer');
              if (freeShoot) handleLoadManifest(freeShoot);
            }}
            onOpenPoseLikeThis={() => setPoseLikeThisOpen(true)}
            onConnectStudio={() => setQrModalOpen(true)}
            onOpenPhotos={handleOpenContactSheet}
            onOpenStudios={() => {
              setSetupSheetInitialTab('studios');
              setSetupSheetOpen(true);
            }}
          />
        </div>
      ) : (
      <>
      <main
        inert={anyModalBlockingCamera || undefined}
        aria-hidden={anyModalBlockingCamera || undefined}
        className={`relative flex flex-1 flex-col overflow-hidden ${
          showingNativePreview ? 'bg-transparent' : 'bg-[#0A0A0A]'
        }`}
      >
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="viewfinder-status-live"
          className="sr-only"
        >
          {countdown !== null
            ? String(countdown)
            : activeShot.freeShoot && freeShootCapturedToast
              ? 'Captured'
              : ''}
        </div>
        {/* Full-Bleed Live Camera + Overlay Stage */}
        <div
          ref={stageContainerRef}
          onClick={primeMobileSession}
          className={`relative flex-1 overflow-hidden ${
            showingNativePreview ? 'bg-transparent' : 'bg-[#0A0A0A]'
          }`}
        >
          {/* Live Camera Stream OR Native Preview OR Simulator Reference Backdrop */}
          {simulator.enabled ? (
            <div className="absolute inset-0 flex items-center justify-center bg-[#0D0D0C]">
              {activeShot.referenceImage ? (
                <img
                  src={activeShot.referenceImage}
                  alt={activeShot.title}
                  referrerPolicy="no-referrer"
                  style={{ transform: isDigitalCrop2x ? 'scale(2)' : undefined }}
                  className="h-full w-full object-contain opacity-65 transition-transform duration-150"
                />
              ) : null}
            </div>
          ) : showingNativePreview ? (
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="pointer-events-none hidden"
            />
          ) : (
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              style={{ transform: isDigitalCrop2x ? 'scale(2)' : undefined }}
              className={`absolute inset-0 h-full w-full object-cover transition-transform duration-150 ${
                isMirrored ? '-scale-x-100' : ''
              }`}
            />
          )}

          {/* Synchronized OpenPose Ghost Skeleton + Framing Lines Canvas */}
          <canvas
            ref={overlayCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
          />

          {/* Realistic Shutter Flash */}
          {isFlashing && (
            <div className="pointer-events-none absolute inset-0 z-30 bg-[#F5F3EF]/85 transition-opacity duration-150" />
          )}

          {/* TOP COMPACT VIEWFINDER SCRIM (Minimal chrome, <= 64px tall) */}
          <header
            className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-1.5 sm:gap-2 bg-gradient-to-b from-black/80 via-black/40 to-transparent px-3 pb-2 pt-safe sm:px-4 short:pt-1.5 short:pb-1.5"
          >
            <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5 sm:gap-3">
              <button
                type="button"
                data-testid="viewfinder-home-button"
                aria-label="Return to Home Hub"
                onClick={handleReturnHome}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl bg-black/55 text-[#F5F3EF] backdrop-blur-md hover:bg-black/75"
              >
                <Home className="h-4 w-4 text-[#D6D2CB]" />
              </button>
              <button
                type="button"
                aria-label="Open Pose Packs and Shoots"
                onClick={() => {
                  audioCoach.silenceNow();
                  primeMobileSession();
                  setSetupSheetInitialTab('packs');
                  setSetupSheetOpen(true);
                }}
                className="inline-flex min-h-[44px] min-w-0 max-w-full overflow-hidden items-center gap-1.5 rounded-xl bg-black/55 px-2.5 text-left text-xs font-medium text-[#F5F3EF] backdrop-blur-md hover:bg-black/75"
              >
                <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[#9E9A93]" />
                <span className="truncate whitespace-nowrap">{manifest.shootTitle}</span>
                {manifest.shots.length > 1 && (
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#9E9A93]">
                    · {String(activeShotIndex + 1).padStart(2, '0')}/{String(manifest.shots.length).padStart(2, '0')}
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#9E9A93]" />
              </button>
            </div>

            <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleUpdatePrefs({ voiceCoach: !prefs.voiceCoach })}
                aria-label={prefs.voiceCoach ? 'Mute voice coach' : 'Enable voice coach'}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-black/50 text-[#F5F3EF] backdrop-blur-md hover:bg-black/70"
              >
                {prefs.voiceCoach ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4 text-[#9E9A93]" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  audioCoach.silenceNow();
                  primeMobileSession();
                  setQrModalOpen(true);
                }}
                aria-label="Scan photoshoot QR code"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl bg-black/50 px-3 max-[430px]:px-0 text-xs font-medium text-[#F5F3EF] backdrop-blur-md hover:bg-black/70 whitespace-nowrap lg:hidden"
              >
                <QrCode className="h-4 w-4 text-[#9E9A93]" />
                <span className="max-[430px]:sr-only">QR</span>
              </button>
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  aria-label="More camera controls"
                  aria-expanded={moreMenuOpen}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-black/50 text-[#F5F3EF] backdrop-blur-md hover:bg-black/70"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                {moreMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full z-40 mt-1.5 min-w-[230px] rounded-2xl border border-[#262624] bg-[#141414]/95 p-1.5 text-xs text-[#F5F3EF] shadow-2xl backdrop-blur-md"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Toggle 1x or 2x lens"
                      onClick={() => {
                        audioCoach.silenceNow();
                        primeMobileSession();
                        handleUpdatePrefs({
                          lensMode: (prefs.lensMode ?? '1x') === '1x' ? '2x' : '1x',
                        });
                        setMoreMenuOpen(false);
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 text-left hover:bg-[#1C1C1B]"
                    >
                      <span>Lens</span>
                      <span className="font-mono text-[#9E9A93]">{prefs.lensMode ?? '1x'}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-facing-mode={prefs.facingMode}
                      aria-label={
                        prefs.facingMode === 'user'
                          ? 'Front camera active — switch to rear camera'
                          : 'Rear camera active — switch to front camera'
                      }
                      onClick={() => {
                        audioCoach.silenceNow();
                        primeMobileSession();
                        handleUpdatePrefs({
                          facingMode: prefs.facingMode === 'user' ? 'environment' : 'user',
                          audioSonar: prefs.facingMode === 'user' ? true : prefs.audioSonar,
                        });
                        setMoreMenuOpen(false);
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 text-left hover:bg-[#1C1C1B]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <RefreshCw className="h-3.5 w-3.5 text-[#9E9A93]" />
                        <span>Camera: {prefs.facingMode === 'user' ? 'Front' : 'Rear'}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Open lighting and camera setup guide"
                      onClick={() => {
                        audioCoach.silenceNow();
                        primeMobileSession();
                        setMoreMenuOpen(false);
                        setSetupSheetInitialTab('setup');
                        setSetupSheetOpen(true);
                      }}
                      className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-[#1C1C1B]"
                    >
                      <Sun className="h-3.5 w-3.5 text-[#9E9A93]" />
                      <span>Lighting &amp; setup guide</span>
                    </button>
                    {!activeShot.freeShoot && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={activeShotAtTakeLimit}
                        aria-label="Start 3 second timer capture"
                        onClick={() => {
                          audioCoach.silenceNow();
                          primeMobileSession();
                          setMoreMenuOpen(false);
                          triggerManualShutter(true);
                        }}
                        className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-[#1C1C1B] disabled:opacity-40"
                      >
                        <Timer className="h-3.5 w-3.5 text-[#9E9A93]" />
                        <span>3s timer capture</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Open director controls"
                      onClick={() => {
                        audioCoach.silenceNow();
                        primeMobileSession();
                        setMoreMenuOpen(false);
                        setMobileRailOpen(true);
                      }}
                      className="flex min-h-[44px] w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-[#1C1C1B] lg:hidden"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[#9E9A93]" />
                      <span>Director controls</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* TOP FLEX OVERLAY BAND: Reference PiP (left) + Status Pills & Debug HUD (right) */}
          <div className="pointer-events-none absolute inset-x-3 top-[68px] z-20 flex items-start justify-between gap-2 short:top-[66px] lg:inset-x-4">
            {/* Enlarged Target Reference Preview (Tap to inspect full step-by-step set card) */}
            <div>
              {prefs.showReferencePip &&
                activeShot.referenceImage &&
                !simulator.enabled &&
                !activeShot.freeShoot && (
                <button
                  type="button"
                  onClick={() => {
                    audioCoach.silenceNow();
                    primeMobileSession();
                    setSetupSheetInitialTab('setup');
                    setSetupSheetOpen(true);
                  }}
                  aria-label="Inspect target pose and lighting setup"
                  className="pointer-events-auto group w-32 shrink-0 overflow-hidden rounded-xl border border-[#F5F3EF]/30 bg-[#141414] shadow-xl transition-transform hover:scale-[1.02] sm:w-36 short:w-20"
                >
                  <img
                    src={activeShot.referenceImage}
                    alt={`Target reference: ${activeShot.title}`}
                    referrerPolicy="no-referrer"
                    className="h-44 w-full object-cover sm:h-48 short:h-20"
                  />
                  <span className="block truncate bg-black/85 px-1 py-1 font-mono text-[9px] tracking-tight text-[#F5F3EF] sm:px-2 sm:text-[10px] sm:tracking-normal">
                    POSE<span className="short:hidden"> · TAP TO ENLARGE</span>
                  </span>
                </button>
              )}
            </div>

            {/* Right Status Column (Never collides horizontally with Reference PiP) */}
            <div className="flex min-w-0 flex-1 flex-col items-end gap-1.5">
              {!anyModalBlockingCamera && !diagnosticsOpen && <OfflineIndicator inline />}

              {/* Compact Storage Mode Badge when connected to a Studio */}
              {pairingSession && !anyModalBlockingCamera && !diagnosticsOpen && (
                <button
                  type="button"
                  onClick={() => {
                    audioCoach.silenceNow();
                    primeMobileSession();
                    setSetupSheetInitialTab('studios');
                    setSetupSheetOpen(true);
                  }}
                  data-testid="storage-mode-badge"
                  style={{
                    borderColor: `${activeStudioTheme.accentColor}88`,
                    color: activeStudioTheme.accentColor,
                  }}
                  className="pointer-events-auto shrink-0 whitespace-nowrap rounded-full border bg-black/75 px-2.5 py-1 font-mono text-[10px] font-medium backdrop-blur-md"
                >
                  {studioOnlyMode ? `Studio-Only · ${studioName}` : `Local Copy · ${studioName}`}
                </button>
              )}

              {/* Visual-only orientation mismatch notice (portrait shot on landscape stream) */}
              {telemetry.orientationMismatch &&
                !anyModalBlockingCamera &&
                !diagnosticsOpen && (
                  <div
                    data-testid="rotate-portrait-pill"
                    className="shrink-0 whitespace-nowrap rounded-full border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-3 py-1 font-mono text-[11px] font-medium text-[#F59E0B] backdrop-blur-md"
                  >
                    Rotate phone to portrait
                  </div>
                )}

              {/* Pose 12-Take Quota Reached Notice */}
              {!shootCompleted &&
                activeShotAtTakeLimit &&
                !activeShot.freeShoot &&
                !contactSheetOpen &&
                !diagnosticsOpen &&
                !qrModalOpen &&
                !setupSheetOpen && (
                  <div
                    data-testid="status-pill"
                    className="pointer-events-auto flex max-w-[260px] flex-wrap items-center justify-end gap-2 rounded-xl border border-[#F59E0B]/50 bg-black/85 px-3 py-1.5 backdrop-blur-md"
                  >
                    <span className="font-mono text-[11px] text-[#F59E0B]">
                      Pose limit reached ({activeShotTakeCount}/{MAX_TAKE_INDEX}) · Auto-shutter paused
                    </span>
                    <button
                      type="button"
                      onClick={handleOpenContactSheet}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-[#F5F3EF]/30 bg-[#1C1C1B] px-3 font-mono text-[10px] font-medium text-[#F5F3EF] hover:border-[#F5F3EF]"
                    >
                      Manage Roll
                    </button>
                  </div>
                )}

              {/* Live Model Initialization Notice (Quiet, non-intrusive) */}
              {!simulator.enabled && cameraState === 'active' && modelState === 'loading' && (
                <div className="rounded-lg bg-black/70 px-3 py-1.5 font-mono text-[11px] text-[#F5F3EF] backdrop-blur-md">
                  Loading pose & face tracker...
                </div>
              )}

              {/* Optional Live Telemetry Debug HUD (?debug=1 or DirectorRail toggle) */}
              {debugHud && !contactSheetOpen && !diagnosticsOpen && !qrModalOpen && !setupSheetOpen && (
                <div
                  data-testid="live-debug-hud"
                  className="w-[228px] max-w-full space-y-1 rounded-xl border border-[#262624] bg-black/80 p-2 font-mono text-[10px] leading-tight text-[#F5F3EF] backdrop-blur-md sm:w-[250px] sm:p-2.5 short:w-[205px] short:max-h-[156px] short:overflow-y-auto short:p-1.5 short:text-[9px]"
                >
                  <div className="flex items-center justify-between text-[#9E9A93]">
                    <span>Build {typeof __CADRE_BUILD_SHA__ === 'string' ? __CADRE_BUILD_SHA__ : 'dev'}</span>
                    <span>
                      Takes {activeShotTakeCount}/{MAX_TAKE_INDEX}
                    </span>
                  </div>
                  <div className="truncate text-[#F5F3EF]">
                    Shot {activeShotIndex + 1}/{manifest.shots.length} ({activeShot.id})
                  </div>
                  <div className="flex items-center justify-between text-[#9E9A93]">
                    <span>
                      Cam {prefs.facingMode} (m={String(isMirrored)})
                    </span>
                    <span>FPS {telemetry.inferenceFps ?? 0}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className={telemetry.isLocked ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                      Lock {telemetry.isLocked ? 'YES' : 'NO'}
                    </span>
                    <span className="text-[#9E9A93]">
                      Auto:{' '}
                      {!prefs.autoShutter
                        ? 'OFF'
                        : activeShotAtTakeLimit
                          ? 'TAKE_LIMIT'
                          : activeShotAutoCaptured
                            ? 'CAPTURED'
                            : shootCompleted
                              ? 'COMPLETE'
                              : 'ARMED'}
                    </span>
                  </div>
                  <div className="text-[#9E9A93]">
                    Light: {telemetry.exposureStatus} (lum {telemetry.ambientLuminance})
                  </div>
                  <div className="truncate text-[#F59E0B]">
                    Framing: {telemetry.framingIssue || 'OK'}
                  </div>
                  <div>
                    Pose {telemetry.postureSuspended ? '—' : `${telemetry.postureScore}%`} · Expr{' '}
                    {telemetry.expressionSuspended ? '—' : `${telemetry.expressionScore}%`}
                  </div>
                  {telemetry.joints.length > 0 && (
                    <div className="space-y-0.5 border-t border-[#262624] pt-1">
                      {telemetry.joints.map((j) => (
                        <div key={j.id} className="flex items-center justify-between gap-2">
                          <span className="truncate text-[#9E9A93]">{j.id}</span>
                          <span className={j.aligned ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                            {j.visible === false ? 'OUT OF VIEW' : `${j.measuredDeg}°/${j.targetDeg}°`} ({j.score}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="truncate border-t border-[#262624] pt-1 text-[#9E9A93]">
                    Cue: {telemetry.activeCue}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Centered Large-Type Post-Capture Handoff Banner (readable from 1.5–2m in guided mode) */}
          {!activeShot.freeShoot &&
            !shootCompleted &&
            !activeShotAtTakeLimit &&
            activeShotAutoCaptured &&
            !contactSheetOpen &&
            !diagnosticsOpen &&
            !qrModalOpen &&
            !setupSheetOpen && (
              <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center px-6">
                <div
                  data-testid="status-pill"
                  className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-[#10B981]/50 bg-black/85 px-6 py-5 text-center shadow-2xl backdrop-blur-md"
                >
                  <p className="text-2xl font-semibold leading-tight text-[#10B981]">
                    {activeShotIndex + 1 < manifest.shots.length
                      ? `Shot ${activeShotIndex + 2} next — raise your hand`
                      : 'All done — review photos'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      primeMobileSession();
                      handleRetakeShotById(activeShot.id);
                    }}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#F5F3EF]/30 bg-[#1C1C1B] px-4 font-mono text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]"
                  >
                    Retake
                  </button>
                </div>
              </div>
            )}

          {/* Neutral 1.5s Captured Toast for Free-Shoot */}
          {activeShot.freeShoot && freeShootCapturedToast && (
            <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center px-6">
              <div
                data-testid="freeshoot-captured-toast"
                className="rounded-full border border-[#262624] bg-black/80 px-5 py-2 text-sm font-medium text-[#F5F3EF] backdrop-blur-md"
              >
                Captured
              </div>
            </div>
          )}

          {/* Calm Launch State Card (lower third so it never overlaps POSE PiP; no voice plays until armed) */}
          {showCalmLaunchCard && (
            <div className="pointer-events-none absolute inset-0 z-24 flex items-end justify-center px-4 pb-[160px]">
              <div
                data-testid="calm-launch-card"
                className="pointer-events-auto flex w-full max-w-xs flex-col items-center rounded-2xl border border-[#262624] bg-[#141414]/95 p-5 text-center shadow-2xl backdrop-blur-md"
              >
                <h2 className="font-display text-xl font-normal text-[#F5F3EF]">
                  Ready when you are
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[#9E9A93]">
                  Tap I&apos;m Ready, then step back — or step back and raise a hand.
                </p>
                <button
                  type="button"
                  data-testid="ready-gesture-button"
                  onClick={handleConfirmReady}
                  className="mt-4 min-h-[48px] w-full rounded-xl bg-[#E03E2D] px-4 text-sm font-semibold text-[#F5F3EF] transition-opacity hover:opacity-90"
                >
                  I&apos;m Ready
                </button>
              </div>
            </div>
          )}

          {/* Session Complete Overlay (Disarms Auto-Shutter After Final Shot) */}
          {shootCompleted &&
            !contactSheetOpen &&
            !diagnosticsOpen &&
            !qrModalOpen &&
            !setupSheetOpen && (
              <div className="absolute inset-0 z-25 flex items-center justify-center bg-black/65 p-6 backdrop-blur-xs">
                <div className="w-full max-w-sm rounded-2xl border border-[#10B981]/50 bg-[#141414] p-6 text-center shadow-2xl">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[#10B981]">
                    Session Complete
                  </p>
                  <h2 className="mt-1.5 font-display text-2xl font-normal text-[#F5F3EF]">
                    All {manifest.shots.length} {manifest.shots.length === 1 ? 'Shot' : 'Shots'} Captured
                  </h2>
                  <p className="mt-2 text-xs leading-relaxed text-[#9E9A93]">
                    Auto-shutter is paused so it won&apos;t keep retaking this shot. Review your frames in
                    the Contact Sheet or retake any pose.
                  </p>
                  <div className="mt-5 flex flex-col gap-2.5">
                    <button
                      type="button"
                      onClick={handleOpenContactSheet}
                      className="min-h-[44px] w-full rounded-xl bg-[#E03E2D] px-4 text-sm font-semibold text-[#F5F3EF] hover:opacity-90"
                    >
                      Review Contact Sheet ({frames.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        primeMobileSession();
                        handleRetakeShotById(activeShot.id);
                      }}
                      className="min-h-[44px] w-full rounded-xl border border-[#262624] bg-[#1C1C1B] px-4 text-xs font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                    >
                      Retake Current Shot
                    </button>
                  </div>
                </div>
              </div>
            )}

          {/* Center 3-2-1 Auto-Shutter Countdown */}
          {countdown !== null && (
            <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/25">
              <span className="font-mono text-8xl font-medium tabular-nums text-[#F5F3EF] drop-shadow-lg">
                {countdown}
              </span>
              {!activeShot.freeShoot && (
                <span className="mt-2 font-mono text-xs tracking-widest text-[#10B981]">
                  {exprGated ? 'HOLD POSE & EXPRESSION' : 'HOLD POSE'}
                </span>
              )}
            </div>
          )}

          {/* Camera Permission / Unavailable Recovery Card */}
          {!simulator.enabled && (cameraState === 'denied' || cameraState === 'unavailable') && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0A0A0A]/90 p-6">
              <div className="w-full max-w-sm rounded-2xl border border-[#262624] bg-[#141414] p-6 text-center">
                <Camera className="mx-auto h-7 w-7 text-[#E03E2D]" />
                <h2 className="mt-3 font-display text-2xl font-normal text-[#F5F3EF]">
                  Camera Access Needed
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[#9E9A93]">
                  {cameraError || 'Allow camera access to track your pose and facial expression in real time.'}
                </p>
                <div className="mt-5 flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      primeMobileSession();
                      void startCamera();
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-[#E03E2D] text-sm font-semibold text-[#F5F3EF] hover:opacity-90"
                  >
                    Retry Camera
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateSimulator({ enabled: true })}
                    className="w-full min-h-[44px] rounded-xl border border-[#262624] bg-[#1C1C1B] text-sm font-medium text-[#F5F3EF] hover:border-[#F5F3EF]/40"
                  >
                    Launch Studio Simulator
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* BOTTOM FLEX OVERLAY STACK: Burst / Toast Banner above Live Coaching Cue Bar */}
          <div className="pointer-events-none absolute inset-x-0 bottom-1 z-30 flex flex-col items-center gap-1.5 px-3">
            {/* Burst Micro-Movement Prompt Banner */}
            {burstBanner && (
              <div
                data-testid="burst-banner"
                className="w-fit max-w-[calc(100%-2rem)] rounded-xl border border-[#10B981]/50 bg-black/80 px-4 py-2 text-xs font-medium text-[#F5F3EF] backdrop-blur-md short:max-w-sm short:py-1"
              >
                {burstBanner}
              </div>
            )}

            {/* Transient Capture / QR Import Toast */}
            {toastMessage && !burstBanner && (
              <div
                data-testid="toast-banner"
                className="relative z-40 w-fit max-w-[calc(100%-2rem)] rounded-xl border border-[#262624] bg-[#141414]/95 px-4 py-2 text-xs text-[#F5F3EF] shadow-lg backdrop-blur-md short:max-w-sm short:py-1"
              >
                {toastMessage}
              </div>
            )}

            {/* Visual-only non-blocking tilt advisory pill */}
            {telemetry.tiltAdvisory &&
              !telemetry.orientationMismatch &&
              !anyModalBlockingCamera &&
              !diagnosticsOpen && (() => {
                const cueDir = tiltDirectionFromCue(telemetry.tiltAdvisory);
                const liveDir = resolveTiltDirection(deviceTiltDeg, activeShot.camera.tiltDeg);
                if (
                  Math.abs(deviceTiltDeg - activeShot.camera.tiltDeg) <= 4 ||
                  liveDir === null ||
                  (cueDir && cueDir !== liveDir)
                ) {
                  return null;
                }
                const tiltDir = cueDir ?? liveDir;
                return (
                  <div
                    data-testid="tilt-level-pill"
                    className="rounded-full border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-3 py-1 font-mono text-[11px] font-medium text-[#F59E0B] backdrop-blur-md"
                  >
                    Level phone{tiltDir ? ` ${TILT_ARROW_BY_DIRECTION[tiltDir]}` : ''}{' '}
                    {Math.abs(Math.round(deviceTiltDeg - activeShot.camera.tiltDeg))}°
                  </div>
                );
              })()}

            {/* Ready Gesture Confirmation Pill (after launch card shown/dismissed, when waiting for user ready signal) */}
            {!simulator.enabled &&
              !activeShot.freeShoot &&
              (sessionArmed ? telemetry.isReadyForShot === false : launchCardShown) &&
              !shootCompleted &&
              cameraState === 'active' &&
              prefs.requireReadyGesture !== false &&
              !anyModalBlockingCamera &&
              !diagnosticsOpen && (
                <button
                  type="button"
                  data-testid="ready-gesture-button"
                  onClick={handleConfirmReady}
                  className="pointer-events-auto relative inline-flex min-h-[44px] items-center gap-2 overflow-hidden rounded-full border border-[#F59E0B]/70 bg-black/85 px-4 py-1.5 font-mono text-xs font-medium text-[#F5F3EF] shadow-lg backdrop-blur-md hover:border-[#10B981] hover:text-[#10B981]"
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 bg-[#10B981]/30 transition-[width] duration-100"
                    style={{
                      width: `${Math.round(Math.max(0, Math.min(1, telemetry.readyGestureProgress ?? 0)) * 100)}%`,
                    }}
                  />
                  <span className="relative h-2 w-2 rounded-full bg-[#F59E0B]" />
                  <span className="relative">Raise Hand Overhead or Tap I&apos;m Ready</span>
                </button>
              )}

            {/* LIVE DIRECTIONAL COACHING CUE BAR (Above Bottom Dock; sr-only in Free-Shoot) */}
            <div
              data-testid="cue-bar"
              className={
                activeShot.freeShoot
                  ? 'sr-only'
                  : 'w-full max-w-xl rounded-t-xl bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3 pb-2 pt-3 text-center short:max-w-sm short:px-2 short:pb-1 short:pt-1.5'
              }
            >
              {!activeShot.freeShoot && sessionArmed && (
                <p className="font-mono text-[11px] tabular-nums text-[#9E9A93]">
                  {skelGated ? (
                    <>
                      Pose{' '}
                      <span
                        className={
                          !telemetry.postureSuspended && telemetry.postureScore >= 78
                            ? 'text-[#10B981]'
                            : 'text-[#F5F3EF]'
                        }
                      >
                        {telemetry.postureSuspended ? '—' : `${telemetry.postureScore}%`}
                      </span>
                    </>
                  ) : (
                    <span>Pose Optional</span>
                  )}
                </p>
              )}
              <p
                className={`mt-1 text-base font-medium leading-snug sm:text-lg short:mt-0.5 short:text-sm ${
                  telemetry.isLocked ? 'text-[#10B981]' : 'text-[#F5F3EF]'
                }`}
              >
                {telemetry.orientationMismatch
                  ? 'Rotate phone to portrait'
                  : countdown !== null
                    ? activeShot.freeShoot
                      ? String(countdown)
                      : 'Hold right there — perfect alignment'
                    : showCalmLaunchCard
                      ? activeShot.title
                      : displayActiveCue}
              </p>
            </div>
          </div>
        </div>

        {/* BOTTOM THUMB-ZONE CAMERA DOCK (>= 44x44px ergonomic controls) */}
        <footer className="z-20 border-t border-[#262624] bg-[#0A0A0A] px-4 pt-3 pb-safe short:px-3 short:py-1.5">
          <div className="mx-auto flex max-w-xl items-center justify-between gap-2">
            {/* Contact Sheet Thumbnail (uses lightweight thumbnailUrl to prevent GPU OOM) */}
            <button
              type="button"
              onClick={handleOpenContactSheet}
              aria-label={`Open Contact Sheet (${frames.length} ${frames.length === 1 ? 'photo' : 'photos'})`}
              className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#262624] bg-[#141414] transition-colors hover:border-[#F5F3EF]/50 short:h-11 short:w-11"
            >
              {latestFrame && !latestFrame.imagePurged && Boolean(latestFrame.thumbnailUrl || latestFrame.dataUrl) ? (
                <img
                  src={latestFrame.thumbnailUrl || latestFrame.dataUrl}
                  alt="Latest captured shot"
                  className="h-full w-full object-cover"
                />
              ) : latestFrame?.imagePurged ? (
                <CheckCircle2
                  aria-label={`Sent to ${studioName} — photo purged from device`}
                  className="h-5 w-5 text-[#10B981]"
                />
              ) : (
                <Images className="h-5 w-5 text-[#9E9A93]" />
              )}
              {frames.length > 0 && (
                <span className="absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 font-mono text-[10px] tabular-nums text-[#F5F3EF]">
                  {frames.length}
                </span>
              )}
            </button>

            {/* Shot Stepper (multi-shot packs only) + Tactile Rangefinder Shutter */}
            <div className="flex items-center gap-2 sm:gap-3">
              {manifest.shots.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    primeMobileSession();
                    setShootCompleted(false);
                    setActiveShotIndex((i) => (i - 1 + manifest.shots.length) % manifest.shots.length);
                  }}
                  aria-label="Previous shot"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#141414] hover:text-[#F5F3EF]"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}

              <button
                type="button"
                disabled={activeShotAtTakeLimit}
                onClick={() => triggerManualShutter(Boolean(activeShot.freeShoot))}
                aria-label={
                  activeShot.freeShoot
                    ? `Capture photo now (${freeShootSec}s timer)`
                    : 'Capture photo now'
                }
                title={
                  activeShotAtTakeLimit
                    ? `Pose limit (${MAX_TAKE_INDEX}/${MAX_TAKE_INDEX}) reached — delete a take or advance`
                    : undefined
                }
                className={`relative flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 transition-transform active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 short:h-12 short:w-12 ${
                  telemetry.isLocked ? 'border-[#10B981]' : 'border-[#F5F3EF]'
                }`}
              >
                <span
                  className={`flex h-12 w-12 items-center justify-center rounded-full transition-colors short:h-9 short:w-9 ${
                    telemetry.isLocked ? 'bg-[#10B981]' : 'bg-[#E03E2D]'
                  }`}
                >
                  {activeShot.freeShoot && (
                    <span className="font-mono text-xs font-semibold tabular-nums text-[#F5F3EF]">
                      {freeShootSec}s
                    </span>
                  )}
                </span>
              </button>

              {manifest.shots.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    primeMobileSession();
                    setShootCompleted(false);
                    setActiveShotIndex((i) => (i + 1) % manifest.shots.length);
                  }}
                  aria-label="Next shot"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#9E9A93] hover:bg-[#141414] hover:text-[#F5F3EF]"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
            </div>

            {/* Free-Shoot Unified Timer (selector attached directly above trigger); spacer keeps Shutter centered on guided packs */}
            {activeShot.freeShoot ? (
              <div className="flex shrink-0 flex-col items-center gap-1">
                <div
                  role="group"
                  aria-label="Free-Shoot timer duration"
                  className="inline-flex items-center gap-0.5 rounded-full border border-[#262624] bg-[#141414] p-0.5"
                >
                  {([3, 5, 10] as const).map((sec) => {
                    const active = (prefs.freeShootTimerSec ?? 3) === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleUpdatePrefs({ freeShootTimerSec: sec })}
                        className={`min-h-[24px] rounded-full px-2 font-mono text-[10px] font-semibold transition-colors ${
                          active
                            ? 'bg-[#F5F3EF] text-[#0A0A0A]'
                            : 'text-[#9E9A93] hover:text-[#F5F3EF]'
                        }`}
                      >
                        {sec}s
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  disabled={activeShotAtTakeLimit}
                  onClick={() => triggerManualShutter(true)}
                  aria-label={`Start ${timerTriggerSec} second timer capture`}
                  title={
                    activeShotAtTakeLimit
                      ? `Pose limit (${MAX_TAKE_INDEX}/${MAX_TAKE_INDEX}) reached — delete a take or advance`
                      : undefined
                  }
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#262624] bg-[#141414] px-3 text-xs font-medium text-[#F5F3EF] transition-colors hover:border-[#F5F3EF]/40 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                >
                  <Timer className="h-4 w-4 text-[#9E9A93]" />
                  <span>{timerTriggerSec}s Timer</span>
                </button>
              </div>
            ) : (
              <div className="h-12 w-12 shrink-0" aria-hidden="true" />
            )}
          </div>
        </footer>
      </main>

      {/* COMPANION DIRECTOR RAIL (Persistent right sidebar on desktop, slide-over on mobile) */}
      <div
        inert={railInert || undefined}
        aria-hidden={railInert || undefined}
        className="flex h-full shrink-0"
      >
        <DirectorRail
          manifest={manifest}
          pairingSession={pairingSession}
          studioName={studioName}
          activeShotIndex={activeShotIndex}
          activeShot={activeShot}
          telemetry={telemetry}
          prefs={prefs}
          lensApplyResult={lensApplyResult}
          simulator={simulator}
          capturedCountsByShot={capturedCountsByShot}
          debugHud={debugHud}
          mobileOpen={mobileRailOpen}
          onCloseMobile={() => setMobileRailOpen(false)}
          onSelectShot={(idx) => {
            primeMobileSession();
            setShootCompleted(false);
            setActiveShotIndex(idx);
          }}
          onSelectManifest={handleLoadManifest}
          onOpenQRScanner={() => {
            audioCoach.silenceNow();
            primeMobileSession();
            setMobileRailOpen(false);
            setQrModalOpen(true);
          }}
          onOpenSetupSheet={() => {
            audioCoach.silenceNow();
            primeMobileSession();
            setMobileRailOpen(false);
            setSetupSheetInitialTab('setup');
            setSetupSheetOpen(true);
          }}
          onOpenDiagnostics={() => {
            primeMobileSession();
            setMobileRailOpen(false);
            setDiagnosticsOpen(true);
          }}
          onToggleDebugHud={() => setDebugHud((prev) => !prev)}
          onUpdatePrefs={handleUpdatePrefs}
          onOverrideExpression={handleOverrideExpression}
          onToggleShotGating={handleToggleShotGating}
          onUpdateSimulator={handleUpdateSimulator}
        />
      </div>
      </>
      )}

      {/* CONTEXTUAL COMPANION SHEETS */}
      <QRScannerModal
        isOpen={qrModalOpen}
        activePackId={manifest.id}
        onLoadManifest={handleLoadManifest}
        onPairBc2Session={(session) => void handlePairBc2Session(session)}
        onClose={() => setQrModalOpen(false)}
      />

      <SetupSheet
        isOpen={setupSheetOpen}
        initialTab={setupSheetInitialTab}
        manifest={manifest}
        pairingSession={pairingSession}
        studioName={studioName}
        keepLocalCopyWhenPaired={Boolean(prefs.keepLocalCopyWhenPaired)}
        reviewEachShotImmediately={Boolean(prefs.reviewEachShotImmediately)}
        nativeCameraActive={isNativeCameraActive}
        fastBurst12Mp={Boolean(prefs.fastBurst12Mp)}
        customPosesManifest={customPosesManifest}
        connectedStudios={connectedStudios}
        directoryEntries={directoryEntries}
        directoryConfigured={Boolean(directoryUrl)}
        directoryLoading={directoryLoading}
        studiosSyncing={studiosSyncing}
        syncingShootKey={syncingShootKey}
        shootLoadError={shootLoadError}
        onOpenPoseLikeThis={() => setPoseLikeThisOpen(true)}
        onOpenConnectStudio={() => setQrModalOpen(true)}
        onRefreshStudios={() => void syncAllConnectedStudios()}
        onStudiosTabOpened={handleStudiosTabOpened}
        onSelectStudioShoot={async (studio, shootId) => {
          const shootKey = `${studio.id}:${shootId}`;
          setSyncingShootKey(shootKey);
          setShootLoadError(null);
          const ok = await handlePairBc2Session(
            connectedStudioToPairingSession(studio, shootId),
            { openSetupOnLoad: false }
          );
          setSyncingShootKey(null);
          if (!ok) {
            setShootLoadError({
              shootKey,
              message: `Couldn't load this shoot from ${studio.studioName || 'Connected Studio'}. Check the connection and try again.`,
            });
          }
          return ok;
        }}
        retouchableFrameCount={
          pairingSession ? 0 : frames.filter((f) => !f.imagePurged).length
        }
        onDisconnectStudio={(studioId) => {
          const target = connectedStudios.find((s) => s.id === studioId);
          setConnectedStudios((prev) => {
            const next = removeConnectedStudio(prev, studioId);
            saveConnectedStudios(next);
            return next;
          });
          if (target && pairingSession?.endpoint.replace(/\/+$/, '') === target.endpoint.replace(/\/+$/, '')) {
            handleUnpairBc2();
          } else if (target) {
            setToastMessage(`Disconnected ${target.studioName}`);
          }
        }}
        onOpenRetouchForStudio={() => {
          handleOpenContactSheet();
        }}
        shot={activeShot}
        shotIndex={activeShotIndex}
        totalShots={manifest.shots.length}
        deviceTiltDeg={deviceTiltDeg}
        exposureStatus={telemetry.exposureStatus}
        lensMode={prefs.lensMode ?? '1x'}
        lensApplyResult={lensApplyResult}
        wakeLockState={wakeLockState}
        tiltState={tiltState}
        onSelectManifest={handleLoadManifest}
        onUpdatePrefs={handleUpdatePrefs}
        onRequestTiltPermission={() => void requestTiltPermission()}
        onRequestWakeLock={() => void requestWakeLock()}
        onReadInstructionsAloud={handleReadShotInstructionsAloud}
        onStartGuidedCapture={handleStartGuidedCapture}
        onClose={() => {
          primeMobileSession();
          setShootLoadError(null);
          setSetupSheetOpen(false);
          if (sessionArmed) {
            announceShotBrief({ force: false });
          }
        }}
      />

      <ContactSheetModal
        isOpen={contactSheetOpen}
        frames={showAllShootsInContactSheet ? frames : activeShootFrames}
        shots={manifest.shots}
        shootScopeLabel={manifest.shootTitle}
        totalAllShootsCount={frames.length}
        showingAllShoots={showAllShootsInContactSheet}
        onToggleShowAllShoots={() => setShowAllShootsInContactSheet((v) => !v)}
        canRetakeFrame={(frame) =>
          resolveRetakeShotTarget(
            manifest,
            frame.shotIndex,
            frame,
            pairingSession?.shootId ?? null
          ) !== null
        }
        pairingSession={pairingSession}
        studioName={studioName}
        studioShootTitle={
          pairingSession
            ? connectedStudios
                .flatMap((s) => s.shoots)
                .find((s) => s.shootId === pairingSession.shootId)?.title ?? manifest.shootTitle
            : undefined
        }
        studioOnlyMode={studioOnlyMode}
        unsentRamCount={unsentRamCount}
        sendingFrameId={sendingFrameId}
        isUploading={syncState.isUploading}
        isSubmitting={syncState.isSubmitting}
        syncProgress={syncState.progressText}
        syncError={syncState.lastError}
        onSendFrame={(frameId) => void handleSendSingleFrame(frameId)}
        onUploadPending={() => void handleUploadPendingToBc2()}
        onSubmitShoot={() => void handleSubmitShootToBc2()}
        onUnpair={handleUnpairBc2}
        onSavePhoto={handleRequestSavePhoto}
        onRetakeShot={(idx, frame) => {
          const target = resolveRetakeShotTarget(
            manifest,
            idx,
            frame,
            pairingSession?.shootId ?? null
          );
          if (target) {
            handleRetakeShotById(target.shotId, target.shotIndex);
          }
        }}
        onDeleteFrame={handleDeleteFrame}
        onClearAllFrames={handleClearRollFrames}
        onClose={() => setContactSheetOpen(false)}
        retouchStudios={retouchStudios}
        onOpenConnectStudio={() => {
          setContactSheetOpen(false);
          setQrModalOpen(true);
        }}
        onSubmitRetouch={async ({ studio, frameIds, retouchNote }) => {
          const records: Array<{
            blob: Blob;
            width: number;
            height: number;
            shotTitle: string;
            mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
          }> = [];
          for (const fid of frameIds) {
            const ram = memoryFrameStore.getRecord(fid);
            if (ram?.blob) {
              records.push({
                blob: ram.blob,
                width: ram.width,
                height: ram.height,
                shotTitle: ram.shotTitle,
                mimeType: ram.mimeType,
              });
              continue;
            }
            const stored = await frameStore.getFrame(fid);
            if (stored?.blob) {
              records.push({
                blob: stored.blob,
                width: stored.width,
                height: stored.height,
                shotTitle: stored.shotTitle,
                mimeType: stored.mimeType,
              });
            }
          }
          return submitRetouchPhotos(studio, records, { retouchNote });
        }}
      />

      <PoseLikeThisModal
        isOpen={poseLikeThisOpen}
        onClose={() => setPoseLikeThisOpen(false)}
        onSaveAndShoot={(clonedShot) => {
          const updated = addCustomPose(clonedShot);
          setCustomPoses(updated);
          const myManifest = buildMyPosesManifest(updated);
          if (myManifest) {
            setManifest(myManifest);
            setActiveShotIndex(0);
            setShootCompleted(false);
            setLaunchCardShown(true);
            setSubmittedReceipt(null); setViewMode('viewfinder');
            setToastMessage(`Saved "${clonedShot.title}" to My Poses`);
          }
        }}
        onUseOnce={(clonedShot) => {
          setManifest({
            schemaVersion: '1.0',
            id: `temp-pose-${clonedShot.id}`,
            shootTitle: clonedShot.title,
            sourceLabel: 'Pose Like This',
            photographerCredit: 'On-Device Reference',
            packTag: 'Custom',
            coverImage: clonedShot.referenceImage,
            shots: [clonedShot],
          });
          setActiveShotIndex(0);
          setShootCompleted(false);
          setLaunchCardShown(true);
          setSubmittedReceipt(null); setViewMode('viewfinder');
          setToastMessage(`Loaded "${clonedShot.title}"`);
        }}
      />

      <ShotReviewModal
        isOpen={Boolean(pendingReviewFrame)}
        frame={pendingReviewFrame}
        studioName={studioName}
        studioOnlyMode={studioOnlyMode}
        isSending={Boolean(pendingReviewFrame && sendingFrameId === pendingReviewFrame.id)}
        sendError={syncState.lastError}
        onSendFrame={(frameId) => void handleSendSingleFrame(frameId)}
        onRetakeFrame={(frame) => {
          handleDeleteFrame(frame.id);
          handleRetakeShotById(frame.shotId, frame.shotIndex);
        }}
        onKeepInTray={() => setPendingReviewFrameId(null)}
        onSaveToPhone={handleRequestSavePhoto}
      />

      <CloudSyncWarningDialog
        isOpen={Boolean(cloudSyncPendingFrame) || cloudSyncPendingEnableLocalCopy}
        onCancel={() => {
          setCloudSyncPendingFrame(null);
          setCloudSyncPendingEnableLocalCopy(false);
        }}
        onConfirm={() => {
          acknowledgeCloudSyncWarning();
          if (cloudSyncPendingEnableLocalCopy) {
            setPrefs((prev) => ({ ...prev, keepLocalCopyWhenPaired: true }));
            setCloudSyncPendingEnableLocalCopy(false);
          }
          if (cloudSyncPendingFrame) {
            exportFrameToDevice(cloudSyncPendingFrame);
            setCloudSyncPendingFrame(null);
          }
        }}
      />

      <DiagnosticsModal
        isOpen={diagnosticsOpen}
        facingMode={prefs.facingMode}
        priorLensMode={prefs.lensMode ?? '1x'}
        onSwitchFacingMode={(facingMode) => handleUpdatePrefs({ facingMode })}
        captureDiagnosticFrame={captureDiagnosticFrame}
        applyLensMode={applyLensMode}
        getVisionDiagnostics={getVisionDiagnostics}
        modelState={modelState}
        requestWakeLock={requestWakeLock}
        getWakeLockState={getWakeLockState}
        requestTiltPermission={requestTiltPermission}
        getTiltState={getTiltState}
        onHeavyCheckActiveChange={setDiagnosticsHeavyBusy}
        onClose={() => setDiagnosticsOpen(false)}
      />
    </div>
  );
}
