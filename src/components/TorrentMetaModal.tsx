import React, { useEffect, useRef, useState } from 'react';
import { useModalA11y } from '../hooks/useModalA11y';
import {
  Folder,
  Gauge,
  ListOrdered,
  Radio,
  RefreshCw,
  Save,
  Tag,
  X,
} from 'lucide-react';
import { TorrentItem } from '../types/torrent';

export interface TorrentMetaUpdate {
  category: string;
  tags: string[];
  sequential: boolean;
  /** Bytes/sec, 0 = inherit global / unlimited. */
  downloadLimit: number;
  uploadLimit: number;
  trackers: string[];
}

interface TorrentMetaModalProps {
  isOpen: boolean;
  torrent: TorrentItem | null;
  onClose: () => void;
  onSave: (torrent: TorrentItem, update: TorrentMetaUpdate) => void;
  onForceReannounce: (torrent: TorrentItem) => void;
}

/**
 * Per-torrent parameters: category/tags, speed caps, sequential ordering and the
 * custom tracker list. Limits and tracker edits re-arm the managed swarm in place
 * (resume data is preserved, only the live limits/trackers are rebuilt).
 */
export const TorrentMetaModal: React.FC<TorrentMetaModalProps> = ({
  isOpen,
  torrent,
  onClose,
  onSave,
  onForceReannounce,
}) => {
  const [category, setCategory] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [sequential, setSequential] = useState(false);
  const [downloadKb, setDownloadKb] = useState('0');
  const [uploadKb, setUploadKb] = useState('0');
  const [trackersText, setTrackersText] = useState('');
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalA11y(isOpen && torrent !== null, panelRef, onClose);

  useEffect(() => {
    if (!isOpen || !torrent) return;
    setCategory(torrent.category ?? '');
    setTagsText((torrent.tags ?? []).join(', '));
    setSequential(Boolean(torrent.sequential));
    setDownloadKb(String(Math.round((torrent.downloadLimit ?? 0) / 1024)));
    setUploadKb(String(Math.round((torrent.uploadLimit ?? 0) / 1024)));
    setTrackersText((torrent.trackers ?? []).join('\n'));
  }, [isOpen, torrent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isOpen || !torrent) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const downloadKbParsed = Number.parseInt(downloadKb, 10);
    const uploadKbParsed = Number.parseInt(uploadKb, 10);
    onSave(torrent, {
      category: category.trim(),
      tags: tagsText
        .split(',')
        .map((tag) => tag.trim().replace(/^#+/, ''))
        .filter((tag) => tag.length > 0),
      sequential,
      downloadLimit: Math.max(0, Number.isFinite(downloadKbParsed) ? downloadKbParsed : 0) * 1024,
      uploadLimit: Math.max(0, Number.isFinite(uploadKbParsed) ? uploadKbParsed : 0) * 1024,
      trackers: Array.from(
        new Set(
          trackersText
            .split(/[\n,]+/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        ),
      ),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fadeIn">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="torrent-meta-title"
        tabIndex={-1}
        className="relative w-full max-w-2xl cyber-panel border border-cyber-cyan/40 p-6 rounded-lg text-slate-100 shadow-2xl flex flex-col max-h-[90vh] focus:outline-none"
      >
        <div className="flex items-center justify-between pb-4 border-b border-slate-800">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="p-2 rounded bg-cyber-gold/20 border border-cyber-gold/40 text-cyber-gold shadow-glow-gold">
              <Gauge className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="torrent-meta-title"
                className="text-lg font-bold font-cyber tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-cyber-gold via-white to-cyber-cyan"
              >
                SWARM PARAMETERS // {torrent.name.slice(0, 36)}
                {torrent.name.length > 36 ? '…' : ''}
              </h2>
              <div className="text-[11px] font-mono text-slate-400 truncate">
                CATEGORY · TAGS · PER-TORRENT CAPS · SEQUENTIAL ORDER · TRACKERS
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close torrent parameters dialog"
            className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-800 transition-colors flex-shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto py-4 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-mono font-bold text-cyber-cyan mb-1 flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5" />
                CATEGORY
              </label>
              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. Films, ISOs, Research"
                className="w-full px-3 py-1.5 rounded bg-obsidian-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyber-cyan"
              />
            </div>
            <div>
              <label className="block text-[11px] font-mono font-bold text-cyber-cyan mb-1 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5" />
                TAGS (COMMA SEPARATED)
              </label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="archive, linux, fav"
                className="w-full px-3 py-1.5 rounded bg-obsidian-950 border border-slate-700 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyber-cyan"
              />
            </div>
          </div>

          <div className="p-4 rounded-lg bg-obsidian-950/80 border border-cyber-cyan/30 space-y-3">
            <div className="text-xs font-mono font-bold text-cyber-cyan flex items-center gap-1.5">
              <Gauge className="w-4 h-4" />
              PER-TORRENT BANDWIDTH CAPS (KB/s, 0 = INHERIT GLOBAL)
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-mono text-slate-300 mb-1">
                  DOWNLOAD CAP:
                </label>
                <input
                  type="number"
                  min={0}
                  value={downloadKb}
                  onChange={(e) => setDownloadKb(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-obsidian-900 border border-slate-700 font-mono text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-slate-300 mb-1">
                  UPLOAD CAP:
                </label>
                <input
                  type="number"
                  min={0}
                  value={uploadKb}
                  onChange={(e) => setUploadKb(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-obsidian-900 border border-slate-700 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
            <div className="text-[10px] font-mono text-slate-500 leading-relaxed">
              Changing a cap re-arms the live swarm with the same resume data — verified pieces
              stay on disk, only the active limiters are rebuilt.
            </div>
          </div>

          <div className="flex items-center justify-between p-3 rounded bg-obsidian-950/60 border border-slate-800">
            <div className="pr-3">
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-300">
                <ListOrdered className="w-4 h-4 text-cyber-cyan" />
                <span>SEQUENTIAL PIECE ORDER &amp; PREFETCH</span>
              </div>
              <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                Downloads pieces in file order and warms the payload for playback — required for
                streaming a large media file before it finishes.
              </div>
            </div>
            <input
              type="checkbox"
              checked={sequential}
              onChange={(e) => setSequential(e.target.checked)}
              className="w-4 h-4 rounded border-slate-700 text-cyber-cyan focus:ring-0 flex-shrink-0"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-mono font-bold text-cyber-cyan flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5" />
              ORACLE ANNOUNCE URLS / TRACKERS (ONE PER LINE)
            </label>
            <textarea
              rows={4}
              value={trackersText}
              onChange={(e) => setTrackersText(e.target.value)}
              placeholder="udp://tracker.opentrackr.org:1337/announce"
              className="w-full px-3 py-2 rounded bg-obsidian-950 border border-slate-700 font-mono text-[11px] text-slate-200 focus:outline-none focus:border-cyber-cyan resize-y select-text"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-mono text-slate-500 leading-relaxed">
                Supports udp://, http://, https://, ws:// and wss:// announce URLs. Emptying the
                list drops every tracker (DHT-only).
              </div>
              <button
                type="button"
                onClick={() => onForceReannounce(torrent)}
                className="px-3 py-1.5 rounded bg-obsidian-900 border border-slate-700 text-[11px] font-mono text-slate-300 hover:text-cyber-cyan hover:border-cyber-cyan/50 flex items-center gap-1.5 flex-shrink-0"
                title="Re-arm the swarm and ask every tracker for peers right now"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                FORCE RE-ANNOUNCE
              </button>
            </div>
          </div>
        </form>

        <div className="pt-4 border-t border-slate-800 flex items-center justify-end space-x-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded text-xs font-mono font-bold text-slate-400 hover:text-white transition-colors"
          >
            DISCARD
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            className="cyber-button px-6 py-2 bg-gradient-to-r from-cyber-gold to-cyber-cyan text-black font-bold font-mono text-xs uppercase tracking-wider shadow-glow-gold flex items-center space-x-1.5"
          >
            <Save className="w-4 h-4" />
            <span>APPLY PARAMETERS</span>
          </button>
        </div>
      </div>
    </div>
  );
};
