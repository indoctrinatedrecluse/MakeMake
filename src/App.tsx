import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Header } from './components/Header';
import { Sidebar, TorrentFilter, SavedFilter } from './components/Sidebar';
import { TorrentList } from './components/TorrentList';
import { TorrentDetailsDrawer, DetailTab } from './components/TorrentDetailsDrawer';
import { FooterStatusBar } from './components/FooterStatusBar';
import { ContextMenu } from './components/ContextMenu';
import { ConfirmModal } from './components/ConfirmModal';
import { AddTorrentModal, AddConfirmOptions } from './components/AddTorrentModal';
import { SettingsModal } from './components/SettingsModal';
import { UpdateModal } from './components/UpdateModal';
import { DiagnosticsModal } from './components/DiagnosticsModal';
import { TorrentMetaModal, TorrentMetaUpdate } from './components/TorrentMetaModal';
import { SplashScreen } from './components/SplashScreen';
import { TauriBridge } from './api/tauriBridge';
import { TorrentItem, ClientSettings, SystemStats, TorrentMetadataPreview, PurgeReport, TorrentFileItem } from './types/torrent';
import { cyberAudio } from './utils/cyberAudio';
import { OperationMonitor, PendingOp } from './components/OperationMonitor';
import { WorkKind } from './components/gizmos/WorkGlyph';
import { formatBytes } from './utils/format';
import type { Update } from '@tauri-apps/plugin-updater';

export const App: React.FC = () => {
  const [showSplash, setShowSplash] = useState(true);
  const [torrents, setTorrents] = useState<TorrentItem[]>([]);
  const [selectedTorrent, setSelectedTorrent] = useState<TorrentItem | null>(null);
  const [filter, setFilter] = useState<TorrentFilter>('all');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [isDrawerOpen, setIsDrawerOpen] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [bgVideoEnabled, setBgVideoEnabled] = useState(true);

  const [settings, setSettings] = useState<ClientSettings>({
    defaultDownloadDir: '',
    alwaysAskDownloadDir: true,
    autoBackupEnabled: true,
    backupIntervalHours: 6,
    backupDir: '',
    moveCompletedTorrentEnabled: true,
    completedTorrentDir: '',
    maxDownloadSpeed: 0,
    maxUploadSpeed: 0,
    turtleModeEnabled: false,
    turtleDownloadSpeed: 512 * 1024,
    turtleUploadSpeed: 64 * 1024,
    seedAfterComplete: true,
    listenPort: 6881,
    enableSoundFx: true,
    bgVideoEnabled: true,
    theme: 'cyber-obsidian',
    resumeOnLaunch: true,
    maxConcurrentDownloads: 0,
    seedRatioLimit: 0,
    seedTimeLimitMinutes: 0,
    dhtEnabled: true,
    trackersEnabled: true,
    proxyUrl: '',
    peerLimit: 0,
    sequentialDownload: false,
    minimizeToTray: false,
    notifyOnComplete: true,
    autostartEnabled: false,
  });

  // Keep the latest settings reachable from callbacks created before a re-render.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [searchQuery, setSearchQuery] = useState('');
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>(() => {
    try {
      const raw = window.localStorage.getItem('makemake.savedFilters.v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as SavedFilter[];
      return Array.isArray(parsed)
        ? parsed.filter(
            (item) =>
              item &&
              typeof item.id === 'string' &&
              typeof item.label === 'string' &&
              typeof item.filter === 'string',
          )
        : [];
    } catch {
      return [];
    }
  });
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const [metaTorrent, setMetaTorrent] = useState<TorrentItem | null>(null);

  const [stats, setStats] = useState<SystemStats>({
    globalDownloadSpeed: 0,
    globalUploadSpeed: 0,
    totalActivePeers: 0,
    dhtNodes: 0,
    totalTorrents: 0,
    activeTorrents: 0,
    pausedTorrents: 0,
    completedTorrents: 0,
    totalDownloadedAllTime: 0,
    totalUploadedAllTime: 0,
    globalRatio: 0,
    restoredTorrents: 0,
    resumedTorrents: 0,
    checkpointAt: 0,
  });

  // Modal States
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [initialAddPayload, setInitialAddPayload] = useState<{
    type: 'magnet' | 'file' | 'path';
    data: string;
    name?: string;
  } | null>(null);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState({ downloaded: 0, total: null as number | null });
  const updateRef = useRef<Update | null>(null);
  const updateCheckRef = useRef(false);

  // Tab the details drawer should show (context menu can jump straight to Files)
  const [drawerTab, setDrawerTab] = useState<DetailTab>('overview');

  // Lightweight themed toast (replaces browser alert() popups)
  const TOAST_MS = 5200;
  const [toast, setToast] = useState<{ id: number; message: string; tone: 'info' | 'danger' } | null>(
    null,
  );
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const showToast = useCallback((message: string, tone: 'info' | 'danger' = 'info') => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToast({ id, message, tone });
    // A previous toast's timer used to be able to wipe a *newer* toast off the screen; each
    // timer now only clears the toast it was created for.
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((current) => (current && current.id === id ? null : current));
    }, TOAST_MS);
  }, []);

  const checkForUpdates = useCallback(async (automatic = false) => {
    if (!TauriBridge.isDesktop() || updateCheckRef.current) return;
    if (updateRef.current) {
      setIsUpdateModalOpen(true);
      return;
    }

    updateCheckRef.current = true;
    setIsCheckingUpdate(true);
    if (!automatic) setIsUpdateModalOpen(true);
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const result = await check();
      if (result) {
        updateRef.current = result;
        setPendingUpdate(result);
        setIsUpdateModalOpen(true);
      } else if (!automatic) {
        setIsUpdateModalOpen(false);
        showToast('MakeMake is up to date');
      }
    } catch (error) {
      console.warn('MakeMake update check failed', error);
      if (!automatic) {
        setIsUpdateModalOpen(false);
        showToast(`Update check failed: ${error instanceof Error ? error.message : String(error)}`, 'danger');
      }
    } finally {
      updateCheckRef.current = false;
      setIsCheckingUpdate(false);
    }
  }, [showToast]);

  const installUpdate = useCallback(async () => {
    const update = updateRef.current;
    if (!update || isInstallingUpdate) return;
    setIsInstallingUpdate(true);
    setUpdateProgress({ downloaded: 0, total: null });
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          setUpdateProgress((current) => ({ ...current, total: event.data.contentLength ?? null }));
        } else if (event.event === 'Progress') {
          setUpdateProgress((current) => ({ ...current, downloaded: current.downloaded + event.data.chunkLength }));
        } else if (event.event === 'Finished') {
          setUpdateProgress((current) => ({ ...current, total: current.total ?? current.downloaded }));
        }
      }, { restartAfterInstall: true });
    } catch (error) {
      console.error('MakeMake update installation failed', error);
      setIsInstallingUpdate(false);
      showToast(`Update installation failed: ${error instanceof Error ? error.message : String(error)}`, 'danger');
    }
  }, [isInstallingUpdate, showToast]);

  // Commands that are already on their way to the engine. Every handler funnels through
  // `runOp`, so a slow add/verify/purge shows a live "transmitting" readout instead of silence.
  const [ops, setOps] = useState<PendingOp[]>([]);
  const opSeqRef = useRef(0);
  const runOp = useCallback(
    async <T,>(label: string, kind: WorkKind, action: () => Promise<T>): Promise<T> => {
      opSeqRef.current += 1;
      const id = `op-${opSeqRef.current}`;
      setOps((prev) => [...prev, { id, label, kind, startedAt: Date.now() }]);
      try {
        return await action();
      } finally {
        setOps((prev) => prev.filter((op) => op.id !== id));
      }
    },
    [],
  );

  // Names for the operation readout. Kept in a ref so the handlers below never act on a stale
  // copy of the queue (memoised rows keep the callbacks they were first rendered with).
  const namesRef = useRef<Map<string, string>>(new Map());
  const nameOf = useCallback(
    (id: string) => namesRef.current.get(id) ?? id.slice(0, 8),
    [],
  );

  // Context Menu State
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    torrent: TorrentItem;
  } | null>(null);

  // Irreversible Action Confirm Modal State
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    targetName: string;
    targetPath?: string;
    isDestructive: boolean;
    confirmLabel: string;
    action: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    targetName: '',
    isDestructive: true,
    confirmLabel: 'CONFIRM',
    action: () => {},
  });

  // Sync state from Tauri backend / dev engine
  const restoreAnnouncedRef = useRef(false);
  // The "previous run crashed" notice is announced once per launch as well.
  const crashAnnouncedRef = useRef(false);
  // Which torrent the drawer shows. Kept in a ref so the poll never depends on the
  // selection: that dependency used to re-create the polling effect on every tick, which
  // turned the 1 s interval into an unbounded loop of IPC calls.
  const selectedIdRef = useRef<string | null>(null);
  // Is anything actually moving? Drives the adaptive poll interval.
  const busyRef = useRef(false);
  // Last known completion state per torrent, so a transition to 100% fires one notification.
  const completedRef = useRef<Map<string, boolean>>(new Map());

  // Purge reports: toast each wipe exactly once, when it reports `done`.
  const announcedPurgesRef = useRef<Set<string>>(new Set());
  const reportPurges = useCallback(
    (purges?: PurgeReport[]) => {
      for (const purge of purges ?? []) {
        if (!purge.done) continue;
        const key = `${purge.infoHash}:${purge.filesRemoved}:${purge.filesFailed}`;
        if (announcedPurgesRef.current.has(key)) continue;
        announcedPurgesRef.current.add(key);

        if (purge.error || purge.filesFailed > 0) {
          showToast(
            `${purge.name}: ${purge.filesRemoved} file(s) deleted, ${purge.filesFailed} could not be removed${
              purge.error ? ` — ${purge.error}` : ''
            }`,
            'danger',
          );
        } else {
          showToast(`Purged ${purge.name} — ${purge.filesRemoved} file(s) erased from disk`);
        }
      }
    },
    [showToast],
  );

  const refreshSeqRef = useRef(0);

  const refreshData = useCallback(async () => {
    // Polls and post-action refreshes can overlap; only the newest response may write state,
    // otherwise a slow poll would overwrite a fresher answer (e.g. a just-added torrent).
    const requestSeq = ++refreshSeqRef.current;
    try {
      // The drawer's torrent is the only one whose file manifest is needed; the engine sends
      // it for that row alone (see `get_torrent_files`).
      const snapshot = await TauriBridge.getSnapshot(selectedIdRef.current);
      if (requestSeq !== refreshSeqRef.current) return;
      setTorrents(snapshot.torrents);
      setStats(snapshot.stats);
      reportPurges(snapshot.purges);

      if (snapshot.torrents.length > 0) {
        const names = new Map<string, string>();
        for (const torrent of snapshot.torrents) names.set(torrent.id, torrent.name);
        namesRef.current = names;
      }

      // Fire a desktop notification exactly once when a torrent crosses into 100 %.
      const previousCompletion = completedRef.current;
      const nextCompletion = new Map<string, boolean>();
      for (const torrent of snapshot.torrents) {
        const done = torrent.progress >= 100 || torrent.status === 'Seeding';
        const wasDone = previousCompletion.get(torrent.id);
        if (wasDone === false && done && torrent.completedAt) {
          if (settingsRef.current.notifyOnComplete) {
            void TauriBridge.notifyDesktop(
              'MakeMake // Monolith Complete',
              `${torrent.name} finished downloading`,
            ).catch(() => {
              /* notifications can be disabled at the OS level */
            });
          }
          cyberAudio.playEngage();
        }
        nextCompletion.set(torrent.id, done);
      }
      completedRef.current = nextCompletion;

      busyRef.current = snapshot.torrents.some(
        (t) =>
          t.resolving === true ||
          t.status === 'Downloading' ||
          t.status === 'Checking' ||
          t.status === 'Queued' ||
          t.status === 'Deleting',
      );

      // Announce a recovered session exactly once per launch.
      if (!restoreAnnouncedRef.current && snapshot.stats.restoredTorrents > 0) {
        restoreAnnouncedRef.current = true;
        const resumed = snapshot.stats.resumedTorrents;
        showToast(
          resumed > 0
            ? `Session recovered: ${snapshot.stats.restoredTorrents} swarm${snapshot.stats.restoredTorrents === 1 ? '' : 's'} restored · ${resumed} re-armed`
            : `Session recovered: ${snapshot.stats.restoredTorrents} swarm${snapshot.stats.restoredTorrents === 1 ? '' : 's'} restored in dormant state (auto-resume off)`,
        );
      }

      // The previous run never sealed its session (crash, power loss, kill): say so, and
      // mention what the engine did about it.
      if (!crashAnnouncedRef.current && snapshot.stats.crashedLastRun) {
        crashAnnouncedRef.current = true;
        showToast(
          'Previous session ended unexpectedly — resume data re-verified and missing .torrent archives rewritten',
          'danger',
        );
      }
    } catch (e) {
      if (requestSeq !== refreshSeqRef.current) return;
      console.warn('Error refreshing MakeMake state', e);
    }
  }, [reportPurges, showToast]);

  // Keep the open drawer pointing at the freshest copy of the selected torrent.
  useEffect(() => {
    const selectedId = selectedIdRef.current;
    if (!selectedId) {
      if (torrents.length > 0) {
        selectedIdRef.current = torrents[0].id;
        setSelectedTorrent(torrents[0]);
      }
      return;
    }

    const updated = torrents.find((t) => t.id === selectedId);
    if (updated) {
      setSelectedTorrent(updated);
    } else {
      selectedIdRef.current = null;
      setSelectedTorrent(null);
    }
  }, [torrents]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    TauriBridge.getSettings()
      .then((s) => {
        if (cancelled) return;
        setSettings(s);
        setSoundEnabled(s.enableSoundFx);
        setBgVideoEnabled(s.bgVideoEnabled);
        cyberAudio.enabled = s.enableSoundFx;
      })
      .catch(console.warn);

    // Adaptive poll: once a second while something is transferring or resolving, every
    // three seconds when the queue is idle, and barely at all while the window is hidden.
    const tick = async () => {
      if (cancelled) return;
      const hidden = document.visibilityState === 'hidden';
      if (!hidden) {
        await refreshData();
      }
      if (cancelled) return;
      timer = window.setTimeout(tick, hidden ? 5000 : busyRef.current ? 1000 : 3000);
    };

    void tick();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refreshData]);

  // Check once after startup settles; installation always waits for an explicit choice.
  useEffect(() => {
    if (!TauriBridge.isDesktop()) return;
    const timer = window.setTimeout(() => void checkForUpdates(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [checkForUpdates]);

  // Handle Drag and Drop for .torrent files
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => e.preventDefault();
    const handleDrop = async (e: DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file || !file.name.toLowerCase().endsWith('.torrent')) {
        return;
      }

      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
        };
        reader.onerror = () => reject(new Error(`Cannot read ${file.name}`));
        reader.readAsDataURL(file);
      }).catch((err: unknown) => {
        console.error('Failed to read dropped torrent file', err);
        return '';
      });

      if (!base64) return;

      setInitialAddPayload({
        type: 'file',
        data: base64,
        name: file.name,
      });
      setIsAddModalOpen(true);
      cyberAudio.playEngage();
    };

    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  // Persist saved filters / views.
  useEffect(() => {
    try {
      window.localStorage.setItem('makemake.savedFilters.v1', JSON.stringify(savedFilters));
    } catch {
      /* storage may be unavailable or full — the session still works */
    }
  }, [savedFilters]);

  // OS handoff: .torrent files / magnet links from the command line, file association or a
  // second instance (which forwards them through the backend's handoff file).
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const handleArgs = (args: string[]) => {
      if (cancelled) return;
      const trimmed = args.map((arg) => arg.trim()).filter(Boolean);
      const magnet = trimmed.find((arg) => arg.startsWith('magnet:?'));
      const torrentPath = trimmed.find((arg) => arg.toLowerCase().endsWith('.torrent'));
      if (magnet) {
        setInitialAddPayload({ type: 'magnet', data: magnet });
        setIsAddModalOpen(true);
        cyberAudio.playEngage();
      } else if (torrentPath) {
        setInitialAddPayload({ type: 'path', data: torrentPath });
        setIsAddModalOpen(true);
        cyberAudio.playEngage();
      }
    };

    TauriBridge.takeOpenArgs()
      .then(handleArgs)
      .catch(() => {
        /* no open args */
      });
    TauriBridge.listenOpenExternal(handleArgs)
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* event transport unavailable */
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Keyboard Shortcuts (Space to play/pause, I to toggle drawer)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
        // A focused control owns its keys: Space activates a button, not the selected torrent.
        if (target.closest('button, a, [role="button"], [role="menuitem"], [role="dialog"], [role="alertdialog"]')) {
          return;
        }
      }
      // Shortcuts never fire underneath an open modal or context menu.
      if (
        isAddModalOpen ||
        isSettingsOpen ||
        isUpdateModalOpen ||
        isDiagnosticsOpen ||
        metaTorrent !== null ||
        confirmModal.isOpen ||
        contextMenu
      ) {
        return;
      }

      if (e.key === 'Escape' && isDrawerOpen) {
        e.preventDefault();
        setIsDrawerOpen(false);
        cyberAudio.playClick();
        return;
      }
      if (e.key === ' ' && selectedTorrent) {
        e.preventDefault();
        cyberAudio.playClick();
        if (selectedTorrent.status === 'Paused') {
          handleStart(selectedTorrent.id);
        } else {
          handlePause(selectedTorrent.id);
        }
      } else if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setIsDrawerOpen((prev) => !prev);
        cyberAudio.playClick();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === 'v' || e.key === 'V') &&
        !isAddModalOpen &&
        !isSettingsOpen
      ) {
        // Paste a magnet link straight from the system clipboard.
        navigator.clipboard
          .readText()
          .then((text) => {
            const trimmed = text.trim();
            if (trimmed.startsWith('magnet:?')) {
              cyberAudio.playEngage();
              setInitialAddPayload({ type: 'magnet', data: trimmed });
              setIsAddModalOpen(true);
            }
          })
          .catch(() => {
            /* clipboard read not permitted — user can paste into the modal */
          });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedTorrent,
    isDrawerOpen,
    isAddModalOpen,
    isSettingsOpen,
    isUpdateModalOpen,
    isDiagnosticsOpen,
    metaTorrent,
    confirmModal.isOpen,
    contextMenu,
  ]);

  // Operation Handlers
  //
  // Every handler follows the same shape:
  //   1. ask the engine (which now *returns* the fresh row instead of Ok(())),
  //   2. patch that row straight into the list so the click updates the UI immediately,
  //   3. surface a failure as a toast — never as a silent no-op or a stuck spinner.
  const applyItem = useCallback((item: TorrentItem | null) => {
    if (!item) return;
    setTorrents((prev) => prev.map((t) => (t.id === item.id ? item : t)));
    if (selectedIdRef.current === item.id) {
      setSelectedTorrent(item);
    }
  }, []);

  const handleStart = async (id: string) => {
    cyberAudio.playClick();
    try {
      applyItem(
        await runOp(`Resuming ${nameOf(id)}`, 'transmit', () => TauriBridge.startTorrent(id)),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handlePause = async (id: string) => {
    cyberAudio.playClick();
    try {
      applyItem(
        await runOp(`Pausing ${nameOf(id)}`, 'transmit', () => TauriBridge.pauseTorrent(id)),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleRefreshSwarm = async (id: string) => {
    cyberAudio.playClick();
    try {
      await runOp(`Scraping trackers for ${nameOf(id)}`, 'scrape', () =>
        TauriBridge.refreshSwarm(id),
      );
      showToast('Tracker scrape sent — seed/leech numbers refresh within a few seconds');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleRecheck = async (id: string) => {
    cyberAudio.playClick();
    try {
      await runOp(`Verifying ${nameOf(id)}`, 'verify', () => TauriBridge.forceRecheck(id));
      showToast('Integrity verification started');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleOpenFolder = async (path: string) => {
    cyberAudio.playClick();
    await TauriBridge.openFolder(path);
  };

  const handleBackupNow = async (id: string) => {
    cyberAudio.playClick();
    try {
      const res = await runOp(`Archiving ${nameOf(id)}`, 'seal', () =>
        TauriBridge.backupTorrentNow(id),
      );
      showToast(`Torrent archived to ${res.path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handlePauseAll = async () => {
    cyberAudio.playHazard();
    try {
      await runOp('Placing every swarm in dormant state', 'transmit', () => TauriBridge.pauseAll());
      showToast('All monoliths placed in dormant state');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleResumeAll = async () => {
    cyberAudio.playEngage();
    try {
      await runOp('Re-awakening every swarm', 'transmit', () => TauriBridge.resumeAll());
      showToast('All monoliths re-awakened');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleSetPriority = async (id: string, priority: TorrentItem['priority']) => {
    cyberAudio.playClick();
    try {
      await runOp(`Setting ${priority} priority`, 'transmit', () =>
        TauriBridge.setPriority(id, priority),
      );
      showToast(`Priority set to ${priority}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleExportTorrent = async (torrent: TorrentItem) => {
    cyberAudio.playClick();
    try {
      const target = await TauriBridge.chooseSaveTorrentPath(`${torrent.name}.torrent`);
      if (!target) return;
      const res = await runOp(`Exporting ${torrent.name}.torrent`, 'seal', () =>
        TauriBridge.exportTorrent(torrent.id, target),
      );
      showToast(`.torrent metadata saved to ${res.path}`);
      refreshData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleCopy = async (text: string, label: string) => {
    cyberAudio.playClick();
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copied to clipboard`);
    } catch {
      showToast(`Cannot access the clipboard`, 'danger');
    }
  };

  const handleRevealPath = async (path: string) => {
    try {
      await TauriBridge.revealPath(path);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleOpenPath = async (path: string) => {
    try {
      await TauriBridge.openPath(path);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleEditFiles = (torrent: TorrentItem) => {
    cyberAudio.playClick();
    selectedIdRef.current = torrent.id;
    setSelectedTorrent(torrent);
    setDrawerTab('files');
    setIsDrawerOpen(true);
    // Fetch this torrent's manifest right away (the poll only carries the selected one, and
    // waiting for the next tick would show an empty Files tab for a moment).
    void refreshData();
  };

  const handleApplyFileSelection = async (id: string, files: number[]) => {
    try {
      await runOp(`Applying selection (${files.length} file${files.length === 1 ? '' : 's'})`, 'transmit', () =>
        TauriBridge.setFileSelection(id, files),
      );
      showToast(`Payload selection updated (${files.length} file${files.length === 1 ? '' : 's'})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleEditMeta = (torrent: TorrentItem) => {
    cyberAudio.playClick();
    setMetaTorrent(torrent);
  };

  const handleSaveMeta = async (torrent: TorrentItem, update: TorrentMetaUpdate) => {
    cyberAudio.playClick();
    try {
      const updated = await runOp(`Applying parameters to ${torrent.name}`, 'transmit', () =>
        TauriBridge.updateTorrentMeta(torrent.id, {
          category: update.category,
          tags: update.tags,
          sequential: update.sequential,
          downloadLimit: update.downloadLimit,
          uploadLimit: update.uploadLimit,
        }),
      );
      applyItem(updated);

      const beforeTrackers = (torrent.trackers ?? []).join('\n');
      const afterTrackers = update.trackers.join('\n');
      if (beforeTrackers !== afterTrackers) {
        const withTrackers = await runOp(`Updating trackers for ${torrent.name}`, 'transmit', () =>
          TauriBridge.setCustomTrackers(torrent.id, update.trackers),
        );
        applyItem(withTrackers);
      }

      setMetaTorrent(null);
      showToast(`Parameters applied to ${torrent.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleSetSequential = async (torrent: TorrentItem, enabled: boolean) => {
    cyberAudio.playClick();
    try {
      const updated = await runOp(
        `${enabled ? 'Enabling' : 'Disabling'} sequential order for ${torrent.name}`,
        'transmit',
        () => TauriBridge.updateTorrentMeta(torrent.id, { sequential: enabled }),
      );
      applyItem(updated);
      showToast(`Sequential order ${enabled ? 'enabled' : 'disabled'} for ${torrent.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleForceReannounce = async (torrent: TorrentItem) => {
    cyberAudio.playClick();
    try {
      await runOp(`Re-announcing ${torrent.name} to trackers`, 'scrape', () =>
        TauriBridge.forceReannounce(torrent.id),
      );
      showToast(`Force re-announce sent for ${torrent.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleStreamFile = async (torrent: TorrentItem, file: TorrentFileItem) => {
    cyberAudio.playClick();
    try {
      const url = await runOp(`Preparing stream for ${file.path || file.name}`, 'transmit', () =>
        TauriBridge.streamFile(torrent.id, file.index),
      );
      await TauriBridge.openStreamUrl(url);
      showToast(`Streaming ${file.path || file.name} through the local loopback bridge`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleBatchStart = async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      await runOp(`Starting ${ids.length} swarm(s)`, 'transmit', () => TauriBridge.batchStart(ids));
      showToast(`Start sent for ${ids.length} swarm(s)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleBatchPause = async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      await runOp(`Pausing ${ids.length} swarm(s)`, 'transmit', () => TauriBridge.batchPause(ids));
      showToast(`Pause sent for ${ids.length} swarm(s)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleBatchSetPriority = async (ids: string[], priority: TorrentItem['priority']) => {
    if (ids.length === 0) return;
    try {
      await runOp(`Setting ${priority} priority for ${ids.length} swarm(s)`, 'transmit', () =>
        TauriBridge.batchSetPriority(ids, priority),
      );
      showToast(`Priority set to ${priority} for ${ids.length} swarm(s)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleBatchSetCategory = async (ids: string[], category: string) => {
    if (ids.length === 0) return;
    try {
      await runOp(`Updating category for ${ids.length} swarm(s)`, 'transmit', () =>
        TauriBridge.batchSetCategory(ids, category),
      );
      showToast(
        category
          ? `Category "${category}" applied to ${ids.length} swarm(s)`
          : `Category cleared for ${ids.length} swarm(s)`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleBatchAddTags = async (ids: string[], tags: string[]) => {
    if (ids.length === 0 || tags.length === 0) return;
    try {
      await runOp(`Tagging ${ids.length} swarm(s)`, 'transmit', () =>
        TauriBridge.batchAddTags(ids, tags),
      );
      showToast(`Added tag(s) ${tags.map((t) => `#${t}`).join(', ')} to ${ids.length} swarm(s)`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleBatchRemove = (ids: string[]) => {
    if (ids.length === 0) return;
    cyberAudio.playHazard();
    setConfirmModal({
      isOpen: true,
      title: 'DEREGISTER SELECTED SWARMS',
      message: `Remove ${ids.length} torrent(s) from the active client registry? Downloaded local payload files on disk will NOT be erased.`,
      targetName: `${ids.length} selected swarm${ids.length === 1 ? '' : 's'}`,
      isDestructive: false,
      confirmLabel: 'REMOVE FROM REGISTRY',
      action: async () => {
        cyberAudio.playClick();
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        try {
          await runOp(`Removing ${ids.length} swarm(s)`, 'transmit', () =>
            TauriBridge.batchDelete(ids, false),
          );
          showToast(`Removed ${ids.length} torrent(s) from the registry — files kept on disk`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'danger');
        }
        refreshData();
      },
    });
  };

  const handleBatchDeleteFiles = (ids: string[]) => {
    if (ids.length === 0) return;
    cyberAudio.playHazard();
    setConfirmModal({
      isOpen: true,
      title: 'PURGE SELECTED SWARMS & DESTROY DISK FILES',
      message: `CRITICAL WARNING: This will permanently eradicate ${ids.length} torrent(s) from the client AND delete all of their downloaded files from your physical disk. This action is irreversible!`,
      targetName: `${ids.length} selected swarm${ids.length === 1 ? '' : 's'}`,
      isDestructive: true,
      confirmLabel: 'PURGE & DELETE ALL FILES',
      action: async () => {
        cyberAudio.playHazard();
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        try {
          await runOp(`Purging ${ids.length} swarm(s)`, 'purge', () =>
            TauriBridge.batchDelete(ids, true),
          );
          showToast(`Purging ${ids.length} torrent(s) — erasing payload files from disk…`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'danger');
        }
        refreshData();
      },
    });
  };

  const handleSaveFilter = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    cyberAudio.playClick();
    setSavedFilters((prev) => [
      ...prev.filter((item) => item.label !== trimmed),
      {
        id: `filter-${Date.now()}`,
        label: trimmed,
        filter,
        search: searchQuery,
      },
    ]);
    showToast(`Saved view "${trimmed}"`);
  };

  const handleSelectSavedFilter = (saved: SavedFilter) => {
    cyberAudio.playClick();
    setFilter(saved.filter);
    setSearchQuery(saved.search);
  };

  const handleDeleteSavedFilter = (id: string) => {
    cyberAudio.playClick();
    setSavedFilters((prev) => prev.filter((item) => item.id !== id));
  };

  // Handlers built before a re-render must still send the *current* settings to the engine.
  // (`settingsRef` is declared above, next to the settings state.)

  const handleToggleTurtle = async () => {
    cyberAudio.playClick();
    try {
      const updated = await runOp('Applying bandwidth profile', 'transmit', () =>
        TauriBridge.setTurtleMode(!settingsRef.current.turtleModeEnabled),
      );
      setSettings(updated);
      showToast(updated.turtleModeEnabled ? 'Turtle throttle engaged' : 'Full-speed throttle engaged');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  // Safe removal prompt (removes from list only)
  const handleRemovePrompt = (torrent: TorrentItem) => {
    cyberAudio.playHazard();
    setConfirmModal({
      isOpen: true,
      title: 'DEREGISTER SWARM MONOLITH',
      message:
        'Are you sure you want to remove this data monolith from the active client registry? Downloaded local payload files on disk will NOT be erased.',
      targetName: torrent.name,
      targetPath: torrent.downloadDir,
      isDestructive: false,
      confirmLabel: 'REMOVE FROM REGISTRY',
      action: async () => {
        cyberAudio.playClick();
        // Close the dialog first: the engine answers immediately now, and a modal that
        // stays open while a command runs is exactly what used to feel like a hang.
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        try {
          await runOp(`Removing ${torrent.name}`, 'transmit', () =>
            TauriBridge.deleteTorrent(torrent.id, false),
          );
          showToast(`${torrent.name} removed from the registry — files kept on disk`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'danger');
        }
        refreshData();
      },
    });
  };

  // High-voltage destructive prompt (erases torrent + disk payload)
  const handleDeleteFilesPrompt = (torrent: TorrentItem) => {
    cyberAudio.playHazard();
    setConfirmModal({
      isOpen: true,
      title: 'PURGE MONOLITH & DESTROY DISK FILES',
      message:
        'CRITICAL WARNING: This will permanently eradicate the torrent from the client AND delete all downloaded files from your physical disk. This action is irreversible!',
      targetName: torrent.name,
      targetPath: torrent.downloadDir,
      isDestructive: true,
      confirmLabel: 'PURGE & DELETE ALL FILES',
      action: async () => {
        cyberAudio.playHazard();
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        try {
          await runOp(`Purging ${torrent.name}`, 'purge', () =>
            TauriBridge.deleteTorrent(torrent.id, true),
          );
          // The row returns as "Deleting" (with a live file counter) and disappears when the
          // engine has actually erased the payload; the purge report closes the loop.
          showToast(`Purging ${torrent.name} — erasing payload files from disk…`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err), 'danger');
        }
        refreshData();
      },
    });
  };

  const handleAddConfirm = async (
    preview: TorrentMetadataPreview,
    targetDir: string,
    options?: AddConfirmOptions,
  ) => {
    cyberAudio.playEngage();
    setIsAddModalOpen(false);
    const mode = options?.mode ?? 'resume';
    const onDisk = options?.existing?.bytesPresent ?? 0;
    try {
      // Preparing a payload (folder creation, sparse files, file selection) can take seconds
      // on a 20 000-file pack; the readout names the work while it runs.
      const item = await runOp(
        mode === 'replace' ? `Restarting ${preview.name}` : `Adding ${preview.name}`,
        'queue',
        () => TauriBridge.addTorrent(preview, targetDir, mode),
      );
      selectedIdRef.current = item.id;
      setSelectedTorrent(item);
      setInitialAddPayload(null);
      if (mode === 'replace') {
        showToast(`Restarting ${item.name} — existing payload erased, verifying from zero`);
      } else if (onDisk > 0) {
        showToast(
          `Resuming ${item.name} — ${formatBytes(onDisk)} already on disk, verifying pieces…`,
        );
      } else {
        showToast(
          item.resolving
            ? `Queued swarm: ${item.name} — resolving metadata…`
            : `Swarm engaged: ${item.name}`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
    refreshData();
  };

  const handleSaveSettings = async (newSettings: ClientSettings) => {
    cyberAudio.playClick();
    try {
      const updated = await runOp('Committing vault configuration', 'seal', () =>
        TauriBridge.updateSettings(newSettings),
      );
      setSettings(updated);
      setSoundEnabled(updated.enableSoundFx);
      setBgVideoEnabled(updated.bgVideoEnabled);
      cyberAudio.enabled = updated.enableSoundFx;
      showToast('Vault configuration committed');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleToggleBgVideo = async () => {
    cyberAudio.playClick();
    const next = !bgVideoEnabled;
    setBgVideoEnabled(next);
    try {
      const updated = await TauriBridge.updateSettings({
        ...settingsRef.current,
        bgVideoEnabled: next,
      });
      setSettings(updated);
      setBgVideoEnabled(updated.bgVideoEnabled);
    } catch (err) {
      setBgVideoEnabled(!next);
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const handleToggleSound = async () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    cyberAudio.enabled = next;
    if (next) cyberAudio.playClick();
    try {
      // Spread the *latest* settings, not the ones captured when this callback was created.
      const updated = await TauriBridge.updateSettings({
        ...settingsRef.current,
        enableSoundFx: next,
      });
      setSettings(updated);
      setSoundEnabled(updated.enableSoundFx);
      cyberAudio.enabled = updated.enableSoundFx;
    } catch (err) {
      setSoundEnabled(!next);
      cyberAudio.enabled = !next;
      showToast(err instanceof Error ? err.message : String(err), 'danger');
    }
  };

  const counts = useMemo(
    () => ({
      all: torrents.length,
      active: torrents.filter(
        (t) => t.resolving === true || t.status === 'Downloading' || t.status === 'Seeding',
      ).length,
      completed: torrents.filter((t) => t.status === 'Seeding' || t.progress >= 100).length,
      paused: torrents.filter((t) => t.status === 'Paused').length,
      backedUp: torrents.filter((t) => t.backedUp).length,
    }),
    [torrents],
  );

  return (
    <div data-theme={settings.theme} className="flex flex-col h-screen w-screen overflow-hidden bg-obsidian-950 font-mono text-slate-100 select-none">
      {/* Animated Splash Screen */}
      {showSplash && (
        <SplashScreen
          onDismiss={() => {
            cyberAudio.playEngage();
            setShowSplash(false);
          }}
        />
      )}

      {/* Subtle Ambient Cyber-Moai Looping Canvas Backdrop */}
      {bgVideoEnabled && (
        <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
          <video
            autoPlay
            loop
            muted
            playsInline
            className="w-full h-full object-cover opacity-15"
          >
            <source src="/splash-moai-longer.mp4" type="video/mp4" />
          </video>
          <div className="absolute inset-0 bg-gradient-to-t from-obsidian-950 via-obsidian-950/70 to-obsidian-950/90" />
          <div className="absolute inset-0 scanlines opacity-30" />
        </div>
      )}

      {/* Top Cyber HUD Header */}
      <Header
        stats={stats}
        onOpenAddModal={(initial) => {
          cyberAudio.playClick();
          setInitialAddPayload(initial || null);
          setIsAddModalOpen(true);
        }}
        onOpenSettings={() => {
          cyberAudio.playClick();
          setIsSettingsOpen(true);
        }}
        onShowSplash={() => setShowSplash(true)}
        onCheckUpdates={() => void checkForUpdates(false)}
        updateAvailable={pendingUpdate !== null}
        isCheckingUpdate={isCheckingUpdate}
        updaterEnabled={TauriBridge.isDesktop()}
        onPauseAll={handlePauseAll}
        onResumeAll={handleResumeAll}
        torrentCount={torrents.length}
        onOpenDiagnostics={() => {
          cyberAudio.playClick();
          setIsDiagnosticsOpen(true);
        }}
      />

      {/* Main Client Body: Sidebar + Torrent Deck + Details Drawer */}
      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          currentFilter={filter}
          onSelectFilter={(f) => {
            cyberAudio.playClick();
            setFilter(f);
          }}
          counts={counts}
          selectedTorrentName={selectedTorrent?.name}
          activePeers={stats.totalActivePeers}
          torrents={torrents}
          stats={stats}
          savedFilters={savedFilters}
          currentSearch={searchQuery}
          onSaveFilter={handleSaveFilter}
          onSelectSavedFilter={handleSelectSavedFilter}
          onDeleteSavedFilter={handleDeleteSavedFilter}
        />

        <div className="min-w-0 flex-1 flex flex-col overflow-hidden">
          {/* Torrent List Area */}
          <TorrentList
            torrents={torrents}
            filter={filter}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            viewMode={viewMode}
            selectedTorrent={selectedTorrent}
            onSelectTorrent={(t) => {
              selectedIdRef.current = t.id;
              setSelectedTorrent(t);
              // Pull this torrent's file manifest immediately instead of waiting for the tick.
              void refreshData();
            }}
            onContextMenu={(e, t) => {
              e.preventDefault();
              cyberAudio.playClick();
              setContextMenu({ x: e.clientX, y: e.clientY, torrent: t });
            }}
            onStart={handleStart}
            onPause={handlePause}
            onOpenAddModal={() => {
              cyberAudio.playClick();
              setInitialAddPayload(null);
              setIsAddModalOpen(true);
            }}
            onBatchStart={handleBatchStart}
            onBatchPause={handleBatchPause}
            onBatchSetPriority={handleBatchSetPriority}
            onBatchSetCategory={handleBatchSetCategory}
            onBatchAddTags={handleBatchAddTags}
            onBatchRemove={handleBatchRemove}
            onBatchDeleteFiles={handleBatchDeleteFiles}
          />

          {/* VueTorrent-Inspired Ahu Inspector Details Drawer */}
          {selectedTorrent && (
            <TorrentDetailsDrawer
              torrent={selectedTorrent}
              isOpen={isDrawerOpen}
              activeTab={drawerTab}
              onTabChange={setDrawerTab}
              onClose={() => setIsDrawerOpen(false)}
              onOpenFolder={handleOpenFolder}
              onRevealPath={handleRevealPath}
              onOpenPath={handleOpenPath}
              onApplyFileSelection={handleApplyFileSelection}
              onStreamFile={handleStreamFile}
              onEditMeta={handleEditMeta}
              onReannounce={handleForceReannounce}
            />
          )}
        </div>
      </div>

      {/* Bottom Status Bar & Quick Toggles */}
      <FooterStatusBar
        stats={stats}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        bgVideoEnabled={bgVideoEnabled}
        onToggleBgVideo={handleToggleBgVideo}
        isDrawerOpen={isDrawerOpen}
        onToggleDrawer={() => {
          cyberAudio.playClick();
          setIsDrawerOpen((prev) => !prev);
        }}
        viewMode={viewMode}
        onChangeViewMode={(mode) => {
          cyberAudio.playClick();
          setViewMode(mode);
        }}
        backupIntervalHours={settings.backupIntervalHours}
        settings={settings}
        onToggleTurtle={handleToggleTurtle}
      />

      {/* Floating Right-Click Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          torrent={contextMenu.torrent}
          onClose={() => setContextMenu(null)}
          onStart={handleStart}
          onPause={handlePause}
          onRecheck={handleRecheck}
          onOpenFolder={handleOpenFolder}
          onRevealPath={handleRevealPath}
          onOpenPath={handleOpenPath}
          onCopy={handleCopy}
          onSetPriority={handleSetPriority}
          onRefreshSwarm={handleRefreshSwarm}
          onBackupNow={handleBackupNow}
          onExportTorrent={handleExportTorrent}
          onEditFiles={handleEditFiles}
          onRemovePrompt={handleRemovePrompt}
          onDeleteFilesPrompt={handleDeleteFilesPrompt}
          onEditMeta={handleEditMeta}
          onSetSequential={handleSetSequential}
          onReannounce={handleForceReannounce}
          onOpenStream={handleEditFiles}
        />
      )}

      {/* High-Voltage Confirmation Modal */}
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        targetName={confirmModal.targetName}
        targetPath={confirmModal.targetPath}
        isDestructive={confirmModal.isDestructive}
        confirmLabel={confirmModal.confirmLabel}
        onConfirm={confirmModal.action}
        onCancel={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
      />

      {/* Torrent Ingestion & Metadata Preview Modal */}
      <AddTorrentModal
        isOpen={isAddModalOpen}
        defaultDownloadDir={settings.defaultDownloadDir}
        alwaysAskDownloadDir={settings.alwaysAskDownloadDir}
        diskFreeBytes={stats.diskFreeBytes}
        initialMagnetOrFile={initialAddPayload}
        onClose={() => setIsAddModalOpen(false)}
        onAddConfirm={handleAddConfirm}
      />

      {/* Settings & Temporal Auto-Backup Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        settings={settings}
        onClose={() => setIsSettingsOpen(false)}
        onSave={handleSaveSettings}
      />

      <UpdateModal
        update={isUpdateModalOpen ? pendingUpdate : null}
        isChecking={isUpdateModalOpen && isCheckingUpdate}
        isInstalling={isInstallingUpdate}
        downloadedBytes={updateProgress.downloaded}
        contentLength={updateProgress.total}
        onClose={() => setIsUpdateModalOpen(false)}
        onInstall={() => void installUpdate()}
      />

      {/* Diagnostics Console & Log Export */}
      <DiagnosticsModal
        isOpen={isDiagnosticsOpen}
        onClose={() => setIsDiagnosticsOpen(false)}
        onNotify={showToast}
      />

      {/* Per-torrent Parameters (category, tags, caps, sequential, trackers) */}
      <TorrentMetaModal
        isOpen={metaTorrent !== null}
        torrent={metaTorrent}
        onClose={() => setMetaTorrent(null)}
        onSave={handleSaveMeta}
        onForceReannounce={handleForceReannounce}
      />

      {/* Commands in flight: a live readout so a slow engine call never reads as a freeze */}
      <OperationMonitor ops={ops} />

      {/* Themed Toast Notifications */}
      {toast && (
        <div
          key={toast.id}
          className={`fixed bottom-12 right-5 z-[60] w-[22rem] overflow-hidden rounded-lg border font-mono text-[11px] shadow-2xl backdrop-blur-md animate-fadeIn ${
            toast.tone === 'danger'
              ? 'bg-red-950/90 border-cyber-red/60 text-red-200'
              : 'bg-obsidian-900/95 border-cyber-cyan/50 text-cyber-cyan'
          }`}
          role="status"
        >
          <div className="px-4 py-2.5">{toast.message}</div>
          {/* The countdown is visible, so a toast disappearing is never a surprise. */}
          <div
            className={`h-[2px] anim-toast-drain ${
              toast.tone === 'danger' ? 'bg-cyber-red/70' : 'bg-cyber-cyan/70'
            }`}
            style={{ animationDuration: `${TOAST_MS}ms` }}
          />
        </div>
      )}
    </div>
  );
};
