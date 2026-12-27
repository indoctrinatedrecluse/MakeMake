import {
  TorrentItem,
  TorrentMetadataPreview,
  ClientSettings,
  SystemStats,
  PeerDetail,
  TorrentSnapshot,
  TorrentDiskUsage,
  TorrentFilesPayload,
  ExistingPayload,
  AddMode,
} from '../types/torrent';

// Detect whether we are running within the Tauri desktop container
const isTauriEnv = (): boolean => {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
};

// Safe invoke wrapper
async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (isTauriEnv()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke<T>(cmd, args);
    } catch (err) {
      console.warn(`[Tauri invoke error for ${cmd}]:`, err);
      throw err;
    }
  }
  throw new Error('Not in Tauri environment');
}


// -------------------------------------------------------------
// BROWSER DEV STORE
// -------------------------------------------------------------
// The desktop app always talks to the real librqbit engine through Tauri.
// When the UI runs in a plain browser tab (vite dev/preview) there is no
// backend at all, so we keep a small in-memory store that starts EMPTY and
// only reflects torrents the developer adds during that session. Nothing is
// fabricated: no seed torrents, no fake progress.

const DEFAULT_SETTINGS: ClientSettings = {
  defaultDownloadDir: 'C:/MakeMake/Downloads',
  alwaysAskDownloadDir: true,
  autoBackupEnabled: true,
  backupIntervalHours: 6,
  backupDir: 'C:/MakeMake/TorrentBackups',
  moveCompletedTorrentEnabled: true,
  completedTorrentDir: 'C:/MakeMake/CompletedTorrents',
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
};

class DevStore {
  private torrents: TorrentItem[] = [];
  private settings: ClientSettings = { ...DEFAULT_SETTINGS };

  public getTorrents(): TorrentItem[] {
    return this.torrents;
  }

  public getSettings(): ClientSettings {
    return this.settings;
  }

  public updateSettings(next: ClientSettings): ClientSettings {
    this.settings = { ...this.settings, ...next };
    return this.settings;
  }

  public startTorrent(id: string): void {
    this.torrents = this.torrents.map((t) =>
      t.id === id ? { ...t, status: t.progress >= 100 ? 'Seeding' : 'Downloading' } : t,
    );
  }

  public pauseTorrent(id: string): void {
    this.torrents = this.torrents.map((t) =>
      t.id === id ? { ...t, status: 'Paused', downloadSpeed: 0, uploadSpeed: 0 } : t,
    );
  }

  public forceRecheck(id: string): void {
    this.torrents = this.torrents.map((t) =>
      t.id === id ? { ...t, status: 'Checking', downloadSpeed: 0, uploadSpeed: 0 } : t,
    );
  }

  public backupTorrentNow(id: string): { success: boolean; path: string } {
    void id;
    throw new Error('Torrent backups are available in the MakeMake desktop app only');
  }

  public deleteTorrent(id: string, _deleteFiles: boolean): void {
    this.torrents = this.torrents.filter((t) => t.id !== id);
  }

  public pauseAll(): void {
    this.torrents = this.torrents.map((t) => ({
      ...t,
      status: 'Paused',
      downloadSpeed: 0,
      uploadSpeed: 0,
    }));
  }

  public resumeAll(): void {
    this.torrents = this.torrents.map((t) => ({
      ...t,
      status: t.progress >= 100 ? 'Seeding' : 'Downloading',
    }));
  }

  public setPriority(id: string, priority: TorrentItem['priority']): void {
    this.torrents = this.torrents.map((t) => (t.id === id ? { ...t, priority } : t));
  }

  public setFileSelection(id: string, files: number[]): void {
    const selected = new Set(files);
    this.torrents = this.torrents.map((t) =>
      t.id === id
        ? { ...t, files: t.files.map((f) => ({ ...f, selected: selected.has(f.index) })) }
        : t,
    );
  }

  public updateMeta(
    id: string,
    meta: {
      category?: string;
      tags?: string[];
      sequential?: boolean;
      downloadLimit?: number;
      uploadLimit?: number;
    },
  ): TorrentItem {
    const existing = this.torrents.find((t) => t.id === id);
    if (!existing) throw new Error(`Torrent ${id} is not in the queue`);
    const updated: TorrentItem = {
      ...existing,
      category: meta.category !== undefined ? meta.category.trim() : existing.category,
      tags: meta.tags !== undefined ? meta.tags : existing.tags,
      sequential: meta.sequential !== undefined ? meta.sequential : existing.sequential,
      downloadLimit:
        meta.downloadLimit !== undefined ? meta.downloadLimit : existing.downloadLimit,
      uploadLimit: meta.uploadLimit !== undefined ? meta.uploadLimit : existing.uploadLimit,
    };
    this.torrents = this.torrents.map((t) => (t.id === id ? updated : t));
    return updated;
  }

  public setTrackers(id: string, trackers: string[]): TorrentItem {
    const existing = this.torrents.find((t) => t.id === id);
    if (!existing) throw new Error(`Torrent ${id} is not in the queue`);
    const updated = { ...existing, trackers };
    this.torrents = this.torrents.map((t) => (t.id === id ? updated : t));
    return updated;
  }

  public getPeers(_id: string): PeerDetail[] {
    // The browser preview has no BitTorrent engine, so it honestly reports none.
    return [];
  }

  public exportTorrent(id: string, path: string): { success: boolean; path: string } {
    void id;
    void path;
    throw new Error('Torrent export is available in the MakeMake desktop app only');
  }

  public setTurtleMode(enabled: boolean): ClientSettings {
    this.settings = { ...this.settings, turtleModeEnabled: enabled };
    return this.settings;
  }

  public addTorrent(preview: TorrentMetadataPreview, targetDir: string): TorrentItem {
    const item: TorrentItem = {
      id: preview.infoHash,
      name: preview.name,
      infoHash: preview.infoHash,
      magnetUri: preview.magnetUri,
      totalBytes: preview.totalSize,
      downloadedBytes: 0,
      uploadedBytes: 0,
      downloadSpeed: 0,
      uploadSpeed: 0,
      progress: 0,
      status: 'Queued',
      peersConnected: 0,
      peersTotal: 0,
      peersConnecting: 0,
      peersQueued: 0,
      peersDead: 0,
      seedsTotal: 0,
      leechersTotal: 0,
      swarmSources: 0,
      swarmCheckedAt: 0,
      statusDetail: 'Queued: waiting for the engine to start verifying this torrent',
      stalledSeconds: 0,
      etaSeconds: null,
      downloadDir: targetDir,
      files: preview.files,
      pieceCount: preview.pieceCount,
      piecesCompleted: 0,
      piecesBitfield: Array.from({ length: 64 }, () => 0),
      fileProgress: preview.files.map(() => 0),
      trackers: [],
      createdAt: Date.now(),
      completedAt: null,
      backedUp: false,
      backupPath: undefined,
      priority: 'Normal',
      fileCount: preview.files.length,
      primaryPath:
        preview.files.length === 1
          ? `${targetDir}/${preview.files[0].path || preview.files[0].name}`
          : undefined,
      swarmRefreshing: false,
      category: '',
      tags: [],
      sequential: this.settings.sequentialDownload,
      queueDeferred: false,
      ratio: 0,
      seedTimeSeconds: 0,
      seedLimitReached: false,
      downloadLimit: 0,
      uploadLimit: 0,
    };
    this.torrents = [item, ...this.torrents.filter((t) => t.id !== item.id)];
    return item;
  }

  public parseMagnet(magnetUri: string): TorrentMetadataPreview {
    const hashMatch = /xt=urn:btih:([a-zA-Z0-9]+)/i.exec(magnetUri);
    const infoHash = (hashMatch?.[1] ?? '').toLowerCase();
    if (!infoHash) {
      throw new Error('Invalid magnet link: missing btih info hash');
    }
    const nameMatch = /[?&]dn=([^&]+)/.exec(magnetUri);
    const name = nameMatch
      ? decodeURIComponent(nameMatch[1].replace(/\+/g, ' '))
      : `Magnet ${infoHash.slice(0, 8)}`;
    return {
      name,
      infoHash,
      totalSize: 0,
      pieceLength: 0,
      pieceCount: 0,
      files: [],
      isMagnet: true,
      magnetUri,
    };
  }

  public parseTorrentFile(fileName: string, _contentBase64: string): TorrentMetadataPreview {
    throw new Error(`Parsing ${fileName} requires the MakeMake desktop app`);
  }

  public getSystemStats(): SystemStats {
    let globalDownloadSpeed = 0;
    let globalUploadSpeed = 0;
    let totalActivePeers = 0;
    let activeTorrents = 0;
    let pausedTorrents = 0;
    let completedTorrents = 0;
    let totalDownloadedAllTime = 0;

    for (const t of this.torrents) {
      globalDownloadSpeed += t.downloadSpeed;
      globalUploadSpeed += t.uploadSpeed;
      totalActivePeers += t.peersConnected;
      totalDownloadedAllTime += t.downloadedBytes;
      if (t.status === 'Downloading' || t.status === 'Seeding') activeTorrents += 1;
      if (t.status === 'Paused') pausedTorrents += 1;
      if (t.progress >= 100 || t.completedAt) completedTorrents += 1;
    }

    return {
      globalDownloadSpeed,
      globalUploadSpeed,
      totalActivePeers,
      dhtNodes: 0,
      totalTorrents: this.torrents.length,
      activeTorrents,
      pausedTorrents,
      completedTorrents,
      totalDownloadedAllTime,
      totalUploadedAllTime: 0,
      globalRatio: 0,
      restoredTorrents: 0,
      resumedTorrents: 0,
      checkpointAt: Date.now(),
      // No filesystem in the browser dev store; the footer hides the disk chip when unknown.
      diskFreeBytes: 0,
      diskTotalBytes: 0,
    };
  }
}

const devStore = new DevStore();


// -------------------------------------------------------------
// UNIFIED TAURI BRIDGE
// -------------------------------------------------------------
// In the desktop app every call goes straight to the Rust engine and errors
// are propagated to the UI (never replaced by fabricated data).

export const TauriBridge = {
  isDesktop: isTauriEnv,

  async getTorrents(): Promise<TorrentItem[]> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem[]>('get_torrents');
    }
    return devStore.getTorrents();
  },

  /**
   * One poll = one IPC round trip. The window used to ask for the torrent list and the
   * system stats separately, which made the engine walk the whole queue twice per tick.
   *
   * `selectedId` is the torrent the details drawer has open. Only that row carries its full
   * file manifest, so a big pack no longer ships thousands of paths on every tick.
   */
  async getSnapshot(selectedId?: string | null): Promise<TorrentSnapshot> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentSnapshot>('get_snapshot', { selected: selectedId ?? null });
    }
    return { torrents: devStore.getTorrents(), stats: devStore.getSystemStats() };
  },

  /**
   * Full payload manifest of one torrent (paths + per-file progress).
   *
   * Needed when a torrent is not the one in the snapshot's `selected` slot: opening the Files
   * tab right after switching rows, or "Select files…" from the context menu.
   */
  async getTorrentFiles(id: string): Promise<TorrentFilesPayload> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentFilesPayload>('get_torrent_files', { id });
    }
    const torrent = devStore.getTorrents().find((t) => t.id === id);
    return {
      files: torrent?.files ?? [],
      fileProgress: torrent?.fileProgress ?? [],
    };
  },

  /** Re-arm a queued magnet whose metadata resolution failed. */
  async retryPending(id: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('retry_pending', { id });
      return;
    }
    throw new Error('Magnet metadata resolution is available in the MakeMake desktop app only');
  },

  /**
   * Logical size vs. bytes actually reserved on disk for one torrent.
   *
   * Payload files are kept sparse, so this is the number that shows a 133 GiB torrent
   * costing a few megabytes until it actually downloads.
   */
  async getTorrentDiskUsage(id: string): Promise<TorrentDiskUsage> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentDiskUsage>('get_torrent_disk_usage', { id });
    }
    void id;
    throw new Error('Filesystem allocation data is available in the MakeMake desktop app only');
  },

  async getSettings(): Promise<ClientSettings> {
    if (isTauriEnv()) {
      return invokeTauri<ClientSettings>('get_settings');
    }
    return devStore.getSettings();
  },

  async updateSettings(settings: ClientSettings): Promise<ClientSettings> {
    if (isTauriEnv()) {
      return invokeTauri<ClientSettings>('update_settings', { settings });
    }
    return devStore.updateSettings(settings);
  },

  /**
   * Resume a swarm. Returns the engine's fresh row so the list updates on the click, not on
   * the next poll.
   */
  async startTorrent(id: string): Promise<TorrentItem | null> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem>('start_torrent', { id });
    }
    devStore.startTorrent(id);
    return devStore.getTorrents().find((t) => t.id === id) ?? null;
  },

  /** Pause a swarm; returns the fresh row (see {@link startTorrent}). */
  async pauseTorrent(id: string): Promise<TorrentItem | null> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem>('pause_torrent', { id });
    }
    devStore.pauseTorrent(id);
    return devStore.getTorrents().find((t) => t.id === id) ?? null;
  },

  /** Ask the trackers for the swarm size right now (seeds/leechers). */
  async refreshSwarm(id: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('refresh_swarm', { id });
      return;
    }
    void id;
    throw new Error('Tracker scrapes are available in the MakeMake desktop app only');
  },

  async forceRecheck(id: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('force_recheck', { id });
      return;
    }
    void id;
    throw new Error('Piece verification is available in the MakeMake desktop app only');
  },

  async backupTorrentNow(id: string): Promise<{ success: boolean; path: string }> {
    if (isTauriEnv()) {
      return invokeTauri<{ success: boolean; path: string }>('backup_torrent_now', { id });
    }
    return devStore.backupTorrentNow(id);
  },

  async deleteTorrent(id: string, deleteFiles: boolean): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('delete_torrent', { id, deleteFiles });
      return;
    }
    if (deleteFiles) {
      throw new Error('Deleting payload files is available in the MakeMake desktop app only');
    }
    devStore.deleteTorrent(id, false);
  },

  async pauseAll(): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('pause_all');
      return;
    }
    devStore.pauseAll();
  },

  async resumeAll(): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('resume_all');
      return;
    }
    devStore.resumeAll();
  },

  async setPriority(id: string, priority: TorrentItem['priority']): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('set_priority', { id, priority });
      return;
    }
    devStore.setPriority(id, priority);
  },

  async setFileSelection(id: string, files: number[]): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('set_file_selection', { id, files });
      return;
    }
    devStore.setFileSelection(id, files);
  },

  async getTorrentPeers(id: string): Promise<PeerDetail[]> {
    if (isTauriEnv()) {
      return invokeTauri<PeerDetail[]>('get_torrent_peers', { id });
    }
    return devStore.getPeers(id);
  },

  async exportTorrent(id: string, path: string): Promise<{ success: boolean; path: string }> {
    if (isTauriEnv()) {
      return invokeTauri<{ success: boolean; path: string }>('export_torrent', { id, path });
    }
    return devStore.exportTorrent(id, path);
  },

  async setTurtleMode(enabled: boolean): Promise<ClientSettings> {
    if (isTauriEnv()) {
      return invokeTauri<ClientSettings>('set_turtle_mode', { enabled });
    }
    return devStore.setTurtleMode(enabled);
  },

  async openPath(path: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('open_path', { path });
      return;
    }
    throw new Error(`Opening paths is available in the MakeMake desktop app only: ${path}`);
  },

  async revealPath(path: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('reveal_path', { path });
      return;
    }
    throw new Error(`Revealing paths is available in the MakeMake desktop app only: ${path}`);
  },

  async addTorrent(
    preview: TorrentMetadataPreview,
    targetDir: string,
    mode: AddMode = 'resume',
  ): Promise<TorrentItem> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem>('add_torrent', { preview, targetDir, mode });
    }
    return devStore.addTorrent(preview, targetDir);
  },

  /**
   * Pre-flight for the add dialog: does `<dir>/<torrent name>` already exist, and how much
   * of the current selection is already on disk? `null` when the metadata (and therefore the
   * folder name) is not known yet.
   */
  async inspectDestination(
    preview: TorrentMetadataPreview,
    targetDir: string,
  ): Promise<ExistingPayload | null> {
    if (isTauriEnv()) {
      return invokeTauri<ExistingPayload | null>('inspect_destination', { preview, targetDir });
    }
    // The browser dev store has no filesystem to look at.
    return null;
  },

  async parseMagnetLink(magnetUri: string): Promise<TorrentMetadataPreview> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentMetadataPreview>('parse_magnet_link', { magnetUri });
    }
    return devStore.parseMagnet(magnetUri);
  },

  async parseTorrentFile(fileName: string, contentBase64: string): Promise<TorrentMetadataPreview> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentMetadataPreview>('parse_torrent_file', { fileName, contentBase64 });
    }
    return devStore.parseTorrentFile(fileName, contentBase64);
  },

  async openFolder(path: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('open_folder', { path });
      return;
    }
    throw new Error(`Opening folders is available in the MakeMake desktop app only: ${path}`);
  },

  async getSystemStats(): Promise<SystemStats> {
    if (isTauriEnv()) {
      return invokeTauri<SystemStats>('get_system_stats');
    }
    return devStore.getSystemStats();
  },

  async selectDirectory(
    title = 'Select Destination Folder',
    defaultPath?: string,
  ): Promise<string | null> {
    if (isTauriEnv()) {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        multiple: false,
        title,
        defaultPath: defaultPath && defaultPath.trim() ? defaultPath : undefined,
      });
      return typeof selected === 'string' ? selected : null;
    }
    // Browser fallback for the vite dev preview only.
    return window.prompt('Enter Directory Path:', defaultPath || 'C:/MakeMake/Downloads') || null;
  },

  async updateTorrentMeta(
    id: string,
    meta: {
      category?: string;
      tags?: string[];
      sequential?: boolean;
      downloadLimit?: number;
      uploadLimit?: number;
    },
  ): Promise<TorrentItem> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem>('update_torrent_meta', {
        id,
        category: meta.category ?? null,
        tags: meta.tags ?? null,
        sequential: meta.sequential ?? null,
        downloadLimit: meta.downloadLimit ?? null,
        uploadLimit: meta.uploadLimit ?? null,
      });
    }
    return devStore.updateMeta(id, meta);
  },

  async setCustomTrackers(id: string, trackers: string[]): Promise<TorrentItem> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentItem>('set_custom_trackers', { id, trackers });
    }
    return devStore.setTrackers(id, trackers);
  },

  async forceReannounce(id: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('force_reannounce', { id });
      return;
    }
    const torrent = devStore.getTorrents().find((t) => t.id === id);
    if (!torrent) throw new Error('Torrent is not in the queue');
  },

  async streamFile(id: string, fileId: number): Promise<string> {
    if (isTauriEnv()) {
      return invokeTauri<string>('stream_file', { id, fileId });
    }
    throw new Error('Payload streaming is available in the MakeMake desktop app only');
  },

  async openStreamUrl(url: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('open_stream_url', { url });
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  },

  async batchStart(ids: string[]): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_start', { ids });
      return;
    }
    for (const id of ids) devStore.startTorrent(id);
  },

  async batchPause(ids: string[]): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_pause', { ids });
      return;
    }
    for (const id of ids) devStore.pauseTorrent(id);
  },

  async batchDelete(ids: string[], deleteFiles: boolean): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_delete', { ids, deleteFiles });
      return;
    }
    if (deleteFiles) {
      throw new Error('Deleting payload files is available in the MakeMake desktop app only');
    }
    for (const id of ids) devStore.deleteTorrent(id, false);
  },

  async batchSetPriority(ids: string[], priority: TorrentItem['priority']): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_set_priority', { ids, priority });
      return;
    }
    for (const id of ids) devStore.setPriority(id, priority);
  },

  async batchSetCategory(ids: string[], category: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_set_category', { ids, category });
      return;
    }
    for (const id of ids) devStore.updateMeta(id, { category });
  },

  async batchAddTags(ids: string[], tags: string[]): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('batch_add_tags', { ids, tags });
      return;
    }
    for (const id of ids) {
      const current = devStore.getTorrents().find((t) => t.id === id)?.tags ?? [];
      const merged = [...current];
      for (const tag of tags) {
        if (tag && !merged.includes(tag)) merged.push(tag);
      }
      devStore.updateMeta(id, { tags: merged });
    }
  },

  async notifyDesktop(title: string, body: string): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('notify_desktop', { title, body });
      return;
    }
    void title;
    void body;
  },

  async syncAutostart(enabled: boolean): Promise<void> {
    if (isTauriEnv()) {
      await invokeTauri<void>('sync_autostart', { enabled });
    }
  },

  async parseTorrentFilePath(path: string): Promise<TorrentMetadataPreview> {
    if (isTauriEnv()) {
      return invokeTauri<TorrentMetadataPreview>('parse_torrent_file_path', { path });
    }
    throw new Error('Opening .torrent files from the OS is available in the desktop app only');
  },

  async takeOpenArgs(): Promise<string[]> {
    if (isTauriEnv()) {
      return invokeTauri<string[]>('take_open_args');
    }
    return [];
  },

  async listenOpenExternal(handler: (args: string[]) => void): Promise<() => void> {
    if (!isTauriEnv()) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<string[]>('open-external', (event) => {
      handler(event.payload ?? []);
    });
    return unlisten;
  },

  async readLogs(tailLines?: number): Promise<string> {
    if (isTauriEnv()) {
      return invokeTauri<string>('read_logs', { tailLines: tailLines ?? null });
    }
    return 'Logs are available in the MakeMake desktop app only.';
  },

  async exportDiagnostics(path: string): Promise<string> {
    if (isTauriEnv()) {
      return invokeTauri<string>('export_diagnostics', { path });
    }
    void path;
    throw new Error('Diagnostics export is available in the MakeMake desktop app only');
  },

  async chooseSaveDiagnosticsPath(defaultFileName: string): Promise<string | null> {
    if (isTauriEnv()) {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const selected = await save({
        title: 'Save Diagnostics Bundle',
        defaultPath: defaultFileName,
        filters: [{ name: 'JSON Diagnostics', extensions: ['json'] }],
      });
      return selected ?? null;
    }
    return window.prompt('Save diagnostics to:', defaultFileName) || null;
  },

  async chooseSaveTorrentPath(defaultFileName: string): Promise<string | null> {
    if (isTauriEnv()) {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const selected = await save({
        title: 'Save .torrent As',
        defaultPath: defaultFileName,
        filters: [{ name: 'BitTorrent metadata', extensions: ['torrent'] }],
      });
      return selected ?? null;
    }
    return window.prompt('Save .torrent to:', defaultFileName) || null;
  },
};

