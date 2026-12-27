import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useModalA11y } from '../hooks/useModalA11y';
import {
  Download,
  FolderOpen,
  FileCode,
  CheckSquare,
  Square,
  Loader2,
  X,
  FileCheck,
  AlertTriangle,
  Magnet,
  UploadCloud,
  HardDrive,
  Film,
  RefreshCw,
  Trash2,
  ShieldCheck,
} from 'lucide-react';
import {
  TorrentMetadataPreview,
  TorrentFileItem,
  ExistingPayload,
  AddMode,
} from '../types/torrent';
import { TauriBridge } from '../api/tauriBridge';
import { WorkBand } from './gizmos/WorkBand';
import { WorkGlyph } from './gizmos/WorkGlyph';
import { formatBytes } from '../utils/format';

/** What the dialog tells the engine to do with the chosen destination. */
export interface AddConfirmOptions {
  mode: AddMode;
  /** The pre-flight report, so the caller can toast "3.1 GB already on disk". */
  existing: ExistingPayload | null;
}

interface AddTorrentModalProps {
  isOpen: boolean;
  defaultDownloadDir: string;
  alwaysAskDownloadDir?: boolean;
  /** Free bytes on the download volume (0/undefined = unknown). */
  diskFreeBytes?: number;
  initialMagnetOrFile?: { type: 'magnet' | 'file' | 'path'; data: string; name?: string } | null;
  onClose: () => void;
  onAddConfirm: (
    preview: TorrentMetadataPreview,
    targetDir: string,
    options: AddConfirmOptions,
  ) => void;
}

export const AddTorrentModal: React.FC<AddTorrentModalProps> = ({
  isOpen,
  defaultDownloadDir,
  alwaysAskDownloadDir = true,
  diskFreeBytes,
  initialMagnetOrFile,
  onClose,
  onAddConfirm,
}) => {
  const [inputMagnet, setInputMagnet] = useState('');
  const [downloadDir, setDownloadDir] = useState(defaultDownloadDir);
  const [isLoadingMetadata, setIsLoadingMetadata] = useState(false);
  // Live elapsed counter for the metadata wait: a 20 s spinner with no clock is the definition
  // of "does this app still work?".
  const [resolveElapsed, setResolveElapsed] = useState(0);
  const resolveStartRef = useRef(0);
  const [preview, setPreview] = useState<TorrentMetadataPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [dirError, setDirError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  // Every metadata request gets a ticket; a slower earlier answer (including a
  // post-abort directory picker) is dropped instead of overwriting the current preview.
  const previewSeqRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  useModalA11y(isOpen, panelRef, onClose);

  // Tick the elapsed clock only while the swarm is being interrogated.
  useEffect(() => {
    if (!isLoadingMetadata) {
      setResolveElapsed(0);
      return;
    }
    resolveStartRef.current = Date.now();
    const timer = window.setInterval(() => {
      setResolveElapsed(Math.floor((Date.now() - resolveStartRef.current) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [isLoadingMetadata]);

  /** Pre-flight of the per-torrent folder (`<dir>/<torrent name>`). */
  const [existing, setExisting] = useState<ExistingPayload | null>(null);
  /** The destination folder the report describes — a stale report must never be trusted. */
  const [existingDir, setExistingDir] = useState<string | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [addMode, setAddMode] = useState<AddMode>('resume');

  /**
   * Ask where the payload should land. MakeMake prompts for the location on every
   * add unless the user disabled "ask every time" *and* a default is configured.
   * `.torrent` files prompt as soon as they parse; magnets prompt after the swarm
   * returns the metadata.
   */
  const askForDestination = async (requestSeq: number) => {
    const fallback = defaultDownloadDir.trim();
    const mustAsk = alwaysAskDownloadDir || !fallback;

    if (!mustAsk) {
      if (requestSeq !== previewSeqRef.current) return;
      setDownloadDir(fallback);
      setDirError(null);
      return;
    }

    const picked = await TauriBridge.selectDirectory(
      'Where should MakeMake store this payload?',
      fallback || undefined,
    );
    if (requestSeq !== previewSeqRef.current) return;

    if (picked) {
      setDownloadDir(picked);
      setDirError(null);
      return;
    }

    if (fallback) {
      setDownloadDir(fallback);
      setDirError(
        'Folder picker cancelled — falling back to the configured default download location.',
      );
    } else {
      setDownloadDir('');
      setDirError(
        'No destination selected. Choose a folder — there is no default download location configured.',
      );
    }
  };

  const resolveMagnet = async (uri: string) => {
    if (!uri.startsWith('magnet:?')) {
      setPreviewError('A magnet link must start with "magnet:?"');
      return;
    }
    if (!isOpenRef.current) return;
    const requestSeq = ++previewSeqRef.current;
    setPreviewError(null);
    setIsLoadingMetadata(true);
    try {
      // Resolves the torrent metadata from the swarm (DHT + trackers).
      const res = await TauriBridge.parseMagnetLink(uri);
      if (requestSeq !== previewSeqRef.current) return;
      setPreview(res);
      await askForDestination(requestSeq);
    } catch (err) {
      if (requestSeq !== previewSeqRef.current) return;
      console.error('Failed to parse magnet link', err);
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestSeq === previewSeqRef.current) setIsLoadingMetadata(false);
    }
  };

  const loadTorrentFile = async (name: string, base64Content: string) => {
    if (!isOpenRef.current) return;
    const requestSeq = ++previewSeqRef.current;
    setPreviewError(null);
    setIsLoadingMetadata(true);
    try {
      const res = await TauriBridge.parseTorrentFile(name, base64Content);
      if (requestSeq !== previewSeqRef.current) return;
      setPreview(res);
      await askForDestination(requestSeq);
    } catch (err) {
      if (requestSeq !== previewSeqRef.current) return;
      console.error('Failed to parse torrent file', err);
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestSeq === previewSeqRef.current) setIsLoadingMetadata(false);
    }
  };

  /** `.torrent` file handed over by the OS (file association / second instance). */
  const loadTorrentPath = async (filePath: string) => {
    if (!isOpenRef.current) return;
    const requestSeq = ++previewSeqRef.current;
    setPreviewError(null);
    setIsLoadingMetadata(true);
    try {
      const res = await TauriBridge.parseTorrentFilePath(filePath);
      if (requestSeq !== previewSeqRef.current) return;
      setPreview(res);
      await askForDestination(requestSeq);
    } catch (err) {
      if (requestSeq !== previewSeqRef.current) return;
      console.error('Failed to open torrent file path', err);
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestSeq === previewSeqRef.current) setIsLoadingMetadata(false);
    }
  };

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
      void loadTorrentFile(file.name, base64);
    };
    reader.onerror = () => setPreviewError(`Cannot read ${file.name}`);
    reader.readAsDataURL(file);
  };

  const handleFilePicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) readFile(file);
  };

  useEffect(() => {
    // Opening or closing invalidates whatever request was in flight.
    previewSeqRef.current += 1;
    if (!isOpen) {
      setPreview(null);
      setPreviewError(null);
      setDirError(null);
      setInputMagnet('');
      setIsLoadingMetadata(false);
      setDownloadDir(defaultDownloadDir);
      setExisting(null);
      setExistingDir(null);
      setIsInspecting(false);
      setAddMode('resume');
      return;
    }

    setDownloadDir(defaultDownloadDir);
    setDirError(null);
    if (initialMagnetOrFile?.type === 'magnet') {
      setInputMagnet(initialMagnetOrFile.data);
      void resolveMagnet(initialMagnetOrFile.data);
    } else if (initialMagnetOrFile?.type === 'file') {
      void loadTorrentFile(initialMagnetOrFile.name || 'archive.torrent', initialMagnetOrFile.data);
    } else if (initialMagnetOrFile?.type === 'path') {
      void loadTorrentPath(initialMagnetOrFile.data);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialMagnetOrFile]);

  // A destructive "start over" choice belongs to the folder it was made for.
  useEffect(() => {
    setAddMode('resume');
  }, [downloadDir, isOpen]);

  // When metadata arrives the destination field becomes the primary control; hand it focus.
  useEffect(() => {
    if (!isOpen || !preview) return;
    const frame = window.requestAnimationFrame(() => {
      panelRef.current
        ?.querySelector<HTMLElement>('[data-autofocus]')
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
    // Only a newly resolved torrent moves focus; toggling files must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, preview?.infoHash]);

  const handleBrowseDir = async () => {
    const selected = await TauriBridge.selectDirectory(
      'Choose Download Destination',
      downloadDir || defaultDownloadDir || undefined,
    );
    if (selected && isOpenRef.current) {
      setDownloadDir(selected);
      setDirError(null);
    }
  };

  const handleToggleFile = (index: number) => {
    if (!preview) return;
    setPreview({
      ...preview,
      files: preview.files.map((f) =>
        f.index === index && !f.padding ? { ...f, selected: !f.selected } : f,
      ),
    });
  };

  const handleSelectAll = (select: boolean) => {
    if (!preview) return;
    setPreview({
      ...preview,
      // Padding files are never written, so they are not part of "all".
      files: preview.files.map((f) => (f.padding ? f : { ...f, selected: select })),
    });
  };

  // Only the selection and destination matter to the pre-flight; toggling a file changes the
  // signature, anything else about the preview does not re-trigger a filesystem scan.
  const selectionSignature = useMemo(
    () =>
      preview
        ? `${preview.infoHash}:${preview.files
            .map((f) => (f.padding ? 'p' : f.selected ? '1' : '0'))
            .join('')}`
        : '',
    [preview],
  );

  /**
   * Pre-flight of the destination.
   *
   * Every torrent is written into `<download folder>/<torrent name>`, so the engine can tell
   * up front whether that folder already exists and how much of the selection is already on
   * disk. Typing a path must not stat the disk on every keystroke, hence the debounce.
   */
  useEffect(() => {
    if (!isOpen || !preview) {
      setExisting(null);
      setExistingDir(null);
      setIsInspecting(false);
      return;
    }

    const dir = downloadDir.trim();
    if (!dir || preview.files.length === 0) {
      // No metadata yet (slow magnet) or no destination: nothing to inspect.
      setExisting(null);
      setExistingDir(null);
      setIsInspecting(false);
      return;
    }

    let cancelled = false;
    setIsInspecting(true);
    // The pre-flight only reads the raw torrent bytes plus which files are selected; the
    // display strings of a 20 000-file manifest do not need to cross IPC for it.
    const inspectionPreview: TorrentMetadataPreview = {
      ...preview,
      files: preview.files.map((file) => ({
        index: file.index,
        name: '',
        path: '',
        length: file.length,
        selected: file.selected,
        padding: file.padding,
      })),
    };
    const timer = window.setTimeout(() => {
      TauriBridge.inspectDestination(inspectionPreview, dir)
        .then((report) => {
          if (cancelled) return;
          setExisting(report);
          // The report is only valid for the folder it was measured against.
          setExistingDir(dir);
          // "Start over" only exists for a folder that is actually there.
          if (!report?.exists) setAddMode('resume');
        })
        .catch((err) => {
          console.warn('Destination pre-flight failed', err);
          if (cancelled) return;
          setExisting(null);
          setExistingDir(null);
        })
        .finally(() => {
          if (!cancelled) setIsInspecting(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, selectionSignature, downloadDir, preview?.rawBencodeBase64]);

  if (!isOpen) return null;

  const payloadFiles = preview ? preview.files.filter((f) => !f.padding) : [];
  const selectedFiles = payloadFiles.filter((f) => f.selected);
  const selectedSize = selectedFiles.reduce((acc, f) => acc + f.length, 0);
  const hasFileList = payloadFiles.length > 0;
  const canSubmit =
    !!preview && !!downloadDir.trim() && (!hasFileList || selectedFiles.length > 0);

  // Existing-folder prompt (see the pre-flight effect above). A report only counts while it
  // describes the folder currently typed into the destination box.
  const reportIsCurrent = !!existing && existingDir === downloadDir.trim();
  const folderExists = reportIsCurrent && existing.exists;
  const resumePercent =
    existing && reportIsCurrent && existing.bytesTotal > 0
      ? Math.min(100, (existing.bytesPresent / existing.bytesTotal) * 100)
      : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fadeIn">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-torrent-title"
        tabIndex={-1}
        className="relative w-full max-w-2xl cyber-panel border border-cyber-cyan/40 rounded-lg text-slate-100 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden focus:outline-none"
      >
        {/* Top Header with ambient short-form Moai canvas */}
        <div className="relative px-6 pt-5 pb-4 border-b border-slate-800 overflow-hidden">
          <video
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
          >
            <source src="/splash-moai.mp4" type="video/mp4" />
          </video>
          <div className="absolute inset-0 bg-gradient-to-r from-obsidian-950 via-obsidian-950/80 to-transparent" />

          <div className="relative flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded bg-cyber-cyan/20 border border-cyber-cyan/40 text-cyber-cyan shadow-glow-cyan">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h2
                  id="add-torrent-title"
                  className="text-lg font-bold font-cyber tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-cyber-cyan to-white"
                >
                  INGEST SACRED SWARM PAYLOAD
                </h2>
                <div className="text-[11px] font-mono text-slate-400 flex items-center gap-1.5">
                  <Film className="w-3 h-3 text-cyber-gold" />
                  .TORRENT &amp; MAGNET METADATA INSPECTOR
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-800 transition-colors"
              title="Abort"
              aria-label="Close add torrent dialog"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>


        {/* Input Area (if not yet loaded) */}
        {!preview && !isLoadingMetadata && (
          <div className="px-6 py-6 space-y-4 overflow-y-auto">
            <div>
              <label className="block text-xs font-mono text-cyber-cyan mb-1.5 flex items-center gap-1.5">
                <Magnet className="w-3.5 h-3.5" />
                PASTE MAGNET URI:
              </label>
              <div className="flex space-x-2">
                <input
                  type="text"
                  data-autofocus
                  value={inputMagnet}
                  onChange={(e) => setInputMagnet(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void resolveMagnet(inputMagnet);
                  }}
                  placeholder="magnet:?xt=urn:btih:..."
                  className="flex-1 px-3 py-2 rounded bg-obsidian-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyber-cyan"
                />
                <button
                  onClick={() => void resolveMagnet(inputMagnet)}
                  disabled={!inputMagnet.startsWith('magnet:?')}
                  className="cyber-button px-4 py-2 bg-cyber-cyan text-black font-bold font-mono text-xs uppercase disabled:opacity-40"
                >
                  Resolve
                </button>
              </div>
              <div className="text-[10px] font-mono text-slate-500 mt-1">
                MakeMake fetches the metadata from the swarm, then asks where to store the files.
              </div>
            </div>

            <div className="flex items-center space-x-3 text-[10px] font-mono text-slate-500">
              <div className="flex-1 h-px bg-slate-800" />
              <span>OR</span>
              <div className="flex-1 h-px bg-slate-800" />
            </div>

            {/* Drag & drop / file picker */}
            <div
              role="button"
              tabIndex={0}
              aria-label="Choose a .torrent file"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (!file) return;
                if (!file.name.toLowerCase().endsWith('.torrent')) {
                  setPreviewError(
                    'Only .torrent files are accepted here. Magnet links go in the field above.',
                  );
                  return;
                }
                readFile(file);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-lg border-2 border-dashed px-6 py-8 flex flex-col items-center justify-center space-y-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cyber-cyan ${
                isDragging
                  ? 'border-cyber-cyan bg-cyber-cyan/10'
                  : 'border-slate-700 hover:border-cyber-cyan/60 hover:bg-obsidian-900/60'
              }`}
            >
              <UploadCloud className="w-8 h-8 text-cyber-gold" />
              <div className="text-xs font-mono font-bold text-slate-200">
                DROP A .TORRENT FILE HERE
              </div>
              <div className="text-[10px] font-mono text-slate-500">
                or click to browse your obsidian vault
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".torrent,application/x-bittorrent"
                onChange={handleFilePicked}
                className="hidden"
              />
            </div>

            {previewError && (
              <div className="flex items-start space-x-2 rounded border border-red-500/50 bg-red-950/40 px-3 py-2 text-[11px] font-mono text-red-300">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-red-400" />
                <span className="break-all">{previewError}</span>
              </div>
            )}
          </div>
        )}

        {/* Loading Metadata Sequence */}
        {isLoadingMetadata && (
          <div className="py-16 flex flex-col items-center justify-center space-y-4">
            <WorkGlyph kind="resolve" size={44} />
            <div className="w-full max-w-md px-6">
              <WorkBand
                kind="resolve"
                label="Resolving swarm metadata"
                detail={`Interrogating the Rapa Nui peer routing table — ${resolveElapsed}s elapsed`}
                tone="gold"
              />
            </div>
            <div className="text-center">
              <div className="text-sm font-bold font-mono text-cyber-gold">
                RESOLVING SWARM METADATA FROM DHT…
              </div>
              <div className="text-[11px] font-mono text-slate-400 mt-1 max-w-md">
                Up to 20 seconds. If the swarm is slow the torrent is still queued and resolves in
                the background — nothing here is stuck.
              </div>
            </div>
          </div>
        )}


        {/* Resolved Metadata Preview & File Inspector */}
        {preview && !isLoadingMetadata && (
          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
            {/* Torrent Info Banner */}
            <div className="p-3 bg-obsidian-950/90 rounded border border-slate-800 flex flex-col space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-bold text-cyber-cyan truncate max-w-[420px]">
                  {preview.name}
                </span>
                <span className="text-xs font-mono text-cyber-gold font-bold">
                  TOTAL: {formatBytes(preview.totalSize)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                <div>
                  PIECES:{' '}
                  <span className="text-slate-300 font-bold">{preview.pieceCount || '—'}</span>
                </div>
                <div>
                  PIECE SIZE:{' '}
                  <span className="text-slate-300 font-bold">
                    {preview.pieceLength ? formatBytes(preview.pieceLength) : '—'}
                  </span>
                </div>
                <div className="truncate">
                  HASH:{' '}
                  <span className="text-slate-300 font-bold">{preview.infoHash.slice(0, 10)}...</span>
                </div>
              </div>

              {preview.files.length === 0 && (
                <div className="text-[10px] font-mono text-cyber-gold border-t border-slate-800/80 pt-2">
                  Metadata not available yet — MakeMake will fetch the file list from the swarm and
                  begin the download automatically.
                </div>
              )}

              {/* The disk cannot hold this swarm. Payload files are sparse, so adding it is
                  free — but it will stall once the volume actually fills. */}
              {!!diskFreeBytes && preview.totalSize > diskFreeBytes && (
                <div className="flex items-start space-x-1.5 text-[10px] font-mono text-cyber-amber border-t border-slate-800/80 pt-2">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-[1px]" />
                  <span>
                    Only {formatBytes(diskFreeBytes)} free on the download volume, but this swarm
                    needs {formatBytes(preview.totalSize)}. Files are allocated sparse as pieces
                    arrive, so it can be queued — it will stall once the disk fills.
                  </span>
                </div>
              )}
            </div>

            {/* Destination Selector */}
            <div>
              <label className="block text-xs font-mono text-slate-300 mb-1 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-cyber-gold" />
                DESTINATION CHAMBER (DOWNLOAD DIRECTORY):
              </label>
              <div className="flex space-x-2">
                <input
                  type="text"
                  data-autofocus
                  value={downloadDir}
                  onChange={(e) => {
                    setDownloadDir(e.target.value);
                    setDirError(null);
                  }}
                  placeholder="Choose a folder..."
                  className="flex-1 px-3 py-1.5 rounded bg-obsidian-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyber-cyan"
                />
                <button
                  onClick={() => void handleBrowseDir()}
                  className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-mono flex items-center space-x-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-cyber-cyan" />
                  <span>Browse...</span>
                </button>
              </div>
              {dirError ? (
                <div className="mt-1.5 flex items-start gap-1.5 text-[10px] font-mono text-cyber-gold">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{dirError}</span>
                </div>
              ) : (
                <div className="mt-1 text-[10px] font-mono text-slate-500">
                  {alwaysAskDownloadDir || !defaultDownloadDir
                    ? 'You will be asked for a location for every new torrent.'
                    : 'Using the vault default from Settings — change it there or type a path above.'}
                </div>
              )}
              {isInspecting && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[10px] font-mono text-slate-500">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Scanning the destination chamber for existing payload…</span>
                </div>
              )}
            </div>

            {/* Existing destination: ask before touching it */}
            {folderExists && existing && (
              <div className="rounded-lg border border-cyber-gold/50 bg-cyber-gold/5 p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-cyber-gold flex-shrink-0 mt-[1px]" />
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-bold text-cyber-gold tracking-wide">
                        DESTINATION CHAMBER ALREADY EXISTS
                      </div>
                      <div
                        className="text-[10px] font-mono text-slate-400 truncate"
                        title={existing.folder}
                      >
                        {existing.folder}
                      </div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono font-bold text-cyber-cyan flex-shrink-0">
                    {resumePercent.toFixed(1)}% ON DISK
                  </span>
                </div>

                <div className="h-1.5 w-full rounded bg-obsidian-950 overflow-hidden border border-slate-800">
                  <div
                    className="h-full bg-gradient-to-r from-cyber-cyan to-cyber-teal"
                    style={{ width: `${resumePercent}%` }}
                  />
                </div>

                <div className="text-[10px] font-mono text-slate-400 leading-relaxed">
                  {existing.bytesPresent > 0 ? (
                    <>
                      <span className="text-cyber-cyan font-bold">
                        {formatBytes(existing.bytesPresent)}
                      </span>{' '}
                      of {formatBytes(existing.bytesTotal)} already on disk ·{' '}
                      {existing.filesPresent}/{existing.filesTotal} file
                      {existing.filesTotal === 1 ? '' : 's'} present · {existing.filesComplete}{' '}
                      complete.
                    </>
                  ) : (
                    <>The folder exists but holds none of this torrent&apos;s payload files.</>
                  )}
                  {existing.foreignFiles > 0 && (
                    <div className="text-cyber-gold">
                      It also holds {existing.foreignFiles}
                      {existing.foreignFiles >= 1000 ? '+' : ''} unrelated file
                      {existing.foreignFiles === 1 ? '' : 's'} — resuming never touches those.
                    </div>
                  )}
                  {existing.alreadyManaged && (
                    <div className="text-cyber-vermilion">
                      This swarm is already in your queue — engaging it again continues that
                      entry.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    onClick={() => setAddMode('resume')}
                    className={`text-left rounded border px-2.5 py-2 transition-colors ${
                      addMode === 'resume'
                        ? 'border-cyber-cyan bg-cyber-cyan/10 text-cyber-cyan'
                        : 'border-slate-700 text-slate-300 hover:border-cyber-cyan/50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold">
                      <RefreshCw className="w-3.5 h-3.5" />
                      RESUME &amp; VERIFY
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Hash the files on disk, keep what matches, fetch only the missing pieces.
                    </div>
                  </button>

                  <button
                    onClick={() => setAddMode('replace')}
                    className={`text-left rounded border px-2.5 py-2 transition-colors ${
                      addMode === 'replace'
                        ? 'border-cyber-red bg-cyber-red/10 text-cyber-red'
                        : 'border-slate-700 text-slate-300 hover:border-cyber-red/50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold">
                      <Trash2 className="w-3.5 h-3.5" />
                      START OVER
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Delete this torrent&apos;s payload files in that folder, then download all
                      of it again.
                    </div>
                  </button>
                </div>

                {addMode === 'replace' ? (
                  <div className="flex items-start gap-1.5 text-[10px] font-mono text-cyber-red">
                    <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-[1px]" />
                    <span>
                      {formatBytes(existing.bytesPresent)} of data will be permanently deleted.
                      Unrelated files in the folder are kept.
                    </span>
                  </div>
                ) : (
                  <div className="flex items-start gap-1.5 text-[10px] font-mono text-cyber-teal/90">
                    <ShieldCheck className="w-3.5 h-3.5 flex-shrink-0 mt-[1px]" />
                    <span>
                      Existing data is verified piece by piece — nothing that already matches is
                      downloaded again.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* File List Tree & Checkbox Selector */}
            {preview.files.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-slate-300 font-bold flex items-center gap-1.5">
                    <FileCheck className="w-4 h-4 text-cyber-cyan" />
                    PAYLOAD FILES ({selectedFiles.length}/{payloadFiles.length} SELECTED)
                  </span>
                  <div className="flex items-center space-x-2 text-[11px]">
                    <button
                      onClick={() => handleSelectAll(true)}
                      className="text-cyber-cyan hover:underline"
                    >
                      Select All
                    </button>
                    <span className="text-slate-600">•</span>
                    <button
                      onClick={() => handleSelectAll(false)}
                      className="text-slate-400 hover:underline"
                    >
                      Deselect All
                    </button>
                  </div>
                </div>

                <div
                  aria-label="Payload files"
                  role="group"
                  className="max-h-48 overflow-y-auto rounded bg-obsidian-950/80 border border-slate-800 divide-y divide-slate-800/60"
                >
                  {preview.files.map((file: TorrentFileItem) => (
                    <div
                      key={file.index}
                      role={file.padding ? undefined : 'checkbox'}
                      aria-checked={file.padding ? undefined : file.selected}
                      aria-disabled={file.padding ? true : undefined}
                      tabIndex={file.padding ? -1 : 0}
                      onClick={file.padding ? undefined : () => handleToggleFile(file.index)}
                      onKeyDown={
                        file.padding
                          ? undefined
                          : (e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                handleToggleFile(file.index);
                              }
                            }
                      }
                      title={
                        file.padding
                          ? 'BEP-47 padding file — alignment filler, never written to disk'
                          : undefined
                      }
                      className={`px-3 py-2 flex items-center justify-between text-xs font-mono transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyber-cyan ${
                        file.padding
                          ? 'opacity-45 cursor-default'
                          : 'hover:bg-slate-800/40 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center space-x-2.5 truncate max-w-[420px]">
                        {file.padding ? (
                          <Square className="w-4 h-4 text-slate-600 flex-shrink-0" />
                        ) : file.selected ? (
                          <CheckSquare className="w-4 h-4 text-cyber-cyan flex-shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-500 flex-shrink-0" />
                        )}
                        <FileCode className="w-3.5 h-3.5 text-slate-500 flex-shrink-0" />
                        <span
                          className={`truncate ${
                            file.padding
                              ? 'text-slate-600 line-through'
                              : file.selected
                                ? 'text-slate-200'
                                : 'text-slate-500'
                          }`}
                        >
                          {file.path || file.name}
                        </span>
                        {file.padding && (
                          <span className="text-[9px] font-mono uppercase text-slate-600 flex-shrink-0">
                            padding
                          </span>
                        )}
                      </div>

                      <span className="text-[11px] text-slate-400 font-mono flex-shrink-0 ml-2">
                        {formatBytes(file.length)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewError && (
              <div className="flex items-start space-x-2 rounded border border-red-500/50 bg-red-950/40 px-3 py-2 text-[11px] font-mono text-red-300">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 text-red-400" />
                <span className="break-all">{previewError}</span>
              </div>
            )}
          </div>
        )}



        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-slate-800 flex items-center justify-between">
          <div className="text-xs font-mono text-slate-400">
            {preview && hasFileList ? (
              <span>
                SELECTED PAYLOAD:{' '}
                <span className="text-cyber-cyan font-bold">{formatBytes(selectedSize)}</span>
                {folderExists && existing && existing.bytesPresent > 0 && (
                  <span className="text-cyber-teal">
                    {' '}
                    · {formatBytes(existing.bytesPresent)} ALREADY ON DISK
                  </span>
                )}
              </span>
            ) : preview ? (
              <span className="text-slate-500">Awaiting metadata from the swarm…</span>
            ) : null}
          </div>

          <div className="flex items-center space-x-3">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded text-xs font-mono font-bold text-slate-400 hover:text-white transition-colors"
            >
              ABORT
            </button>

            {preview && (
              <button
                onClick={() => {
                  onAddConfirm(preview, downloadDir.trim(), {
                    // A destructive mode is only ever sent for a report that is still current.
                    mode: folderExists ? addMode : 'resume',
                    existing: reportIsCurrent ? existing : null,
                  });
                  onClose();
                }}
                disabled={!canSubmit}
                title={
                  !downloadDir.trim()
                    ? 'Choose a destination folder first'
                    : folderExists && addMode === 'replace'
                      ? 'Existing payload files in that folder will be deleted first'
                      : undefined
                }
                className={`cyber-button px-6 py-2 font-bold font-mono text-xs uppercase tracking-wider disabled:opacity-40 ${
                  folderExists && addMode === 'replace'
                    ? 'bg-gradient-to-r from-cyber-red to-cyber-vermilion text-white shadow-glow-red'
                    : 'bg-gradient-to-r from-cyber-cyan to-cyber-teal text-black shadow-glow-cyan'
                }`}
              >
                {folderExists
                  ? addMode === 'replace'
                    ? 'START OVER'
                    : existing && existing.bytesPresent > 0
                      ? 'RESUME & VERIFY'
                      : 'ENGAGE SWARM'
                  : 'ENGAGE SWARM'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
