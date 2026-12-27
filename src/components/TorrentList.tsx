import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TorrentItem } from '../types/torrent';
import { TorrentRow } from './TorrentRow';
import {
  Search,
  Inbox,
  ArrowUpDown,
  CheckSquare,
  Square,
  Play,
  Pause,
  Trash2,
  FileX,
  Gauge,
  Folder,
  Tag,
  X,
} from 'lucide-react';
import { TorrentFilter, RECENT_COMPLETION_WINDOW_MS } from './Sidebar';
import { cyberAudio } from '../utils/cyberAudio';

interface TorrentListProps {
  torrents: TorrentItem[];
  filter: TorrentFilter;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  viewMode: 'cards' | 'table';
  selectedTorrent: TorrentItem | null;
  onSelectTorrent: (torrent: TorrentItem) => void;
  onContextMenu: (e: React.MouseEvent, torrent: TorrentItem) => void;
  onStart: (id: string) => void;
  onPause: (id: string) => void;
  onOpenAddModal: () => void;
  onBatchStart: (ids: string[]) => Promise<void>;
  onBatchPause: (ids: string[]) => Promise<void>;
  onBatchSetPriority: (ids: string[], priority: TorrentItem['priority']) => Promise<void>;
  onBatchSetCategory: (ids: string[], category: string) => Promise<void>;
  onBatchAddTags: (ids: string[], tags: string[]) => Promise<void>;
  onBatchRemove: (ids: string[]) => void;
  onBatchDeleteFiles: (ids: string[]) => void;
}

type SortField = 'name' | 'progress' | 'size' | 'dlSpeed' | 'ulSpeed' | 'eta';

const filterTitle = (filter: TorrentFilter): string => {
  if (filter === 'all') return 'ALL MONOLITHS';
  if (filter === 'active') return 'ACTIVE SWARMS';
  if (filter === 'completed') return 'COMPLETED DATA STELAE';
  if (filter === 'paused') return 'DORMANT MONOLITHS';
  if (filter === 'backedUp') return 'ARCHIVED VAULT BACKUPS';
  if (filter === 'recent') return 'RECENTLY COMPLETED MONOLITHS';
  if (filter.startsWith('category:')) return `CATEGORY // ${filter.slice('category:'.length).toUpperCase()}`;
  if (filter.startsWith('tag:')) return `TAG // #${filter.slice('tag:'.length).toUpperCase()}`;
  return 'ALL MONOLITHS';
};

export const TorrentList: React.FC<TorrentListProps> = ({
  torrents,
  filter,
  searchQuery,
  onSearchChange,
  viewMode,
  selectedTorrent,
  onSelectTorrent,
  onContextMenu,
  onStart,
  onPause,
  onOpenAddModal,
  onBatchStart,
  onBatchPause,
  onBatchSetPriority,
  onBatchSetCategory,
  onBatchAddTags,
  onBatchRemove,
  onBatchDeleteFiles,
}) => {
  const [sortField, setSortField] = useState<SortField>('progress');
  const [sortAsc, setSortAsc] = useState(false);

  // Multi-select for batch actions (Ctrl/⌘-click, checkboxes or "select all").
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchCategory, setBatchCategory] = useState('');
  const [batchTag, setBatchTag] = useState('');

  // Drop selected ids whose torrents vanished (removed, purged, or finished deleting).
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(torrents.map((t) => t.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (live.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [torrents]);

  const toggleSelect = useCallback((torrent: TorrentItem) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(torrent.id)) next.delete(torrent.id);
      else next.add(torrent.id);
      return next;
    });
  }, []);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  // Filter torrents
  const filteredTorrents = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return torrents.filter((t) => {
      if (query) {
        const haystack = [
          t.name,
          t.infoHash,
          t.downloadDir,
          t.statusDetail,
          t.category ?? '',
          (t.tags ?? []).join(' '),
          (t.trackers ?? []).join(' '),
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      if (filter.startsWith('category:')) {
        return (t.category ?? '').trim() === filter.slice('category:'.length);
      }
      if (filter.startsWith('tag:')) {
        const wanted = filter.slice('tag:'.length);
        return (t.tags ?? []).some((tag) => tag.trim() === wanted);
      }

      switch (filter) {
        case 'active':
          return (
            t.resolving === true || t.status === 'Downloading' || t.status === 'Seeding'
          );
        case 'completed':
          return t.status === 'Seeding' || t.progress >= 100;
        case 'paused':
          return t.status === 'Paused';
        case 'backedUp':
          return t.backedUp;
        case 'recent':
          return (
            t.completedAt != null &&
            t.progress >= 100 &&
            Date.now() - t.completedAt <= RECENT_COMPLETION_WINDOW_MS
          );
        default:
          return true;
      }
    });
  }, [torrents, filter, searchQuery]);

  // Sort torrents
  const sortedTorrents = useMemo(() => {
    const rows = [...filteredTorrents];
    rows.sort((a, b) => {
      let comp = 0;
      switch (sortField) {
        case 'name':
          comp = a.name.localeCompare(b.name);
          break;
        case 'progress':
          comp = a.progress - b.progress;
          break;
        case 'size':
          comp = a.totalBytes - b.totalBytes;
          break;
        case 'dlSpeed':
          comp = a.downloadSpeed - b.downloadSpeed;
          break;
        case 'ulSpeed':
          comp = a.uploadSpeed - b.uploadSpeed;
          break;
        case 'eta':
          comp = (a.etaSeconds ?? 999999) - (b.etaSeconds ?? 999999);
          break;
      }
      return sortAsc ? comp : -comp;
    });
    return rows;
  }, [filteredTorrents, sortField, sortAsc]);

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allVisibleSelected =
    sortedTorrents.length > 0 && sortedTorrents.every((t) => selectedIds.has(t.id));

  const clearSelection = () => setSelectedIds(new Set());

  const runBatch = async (action: (ids: string[]) => Promise<void>) => {
    if (selectedArray.length === 0) return;
    cyberAudio.playClick();
    await action(selectedArray);
  };

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      clearSelection();
    } else {
      setSelectedIds(new Set(sortedTorrents.map((t) => t.id)));
    }
    cyberAudio.playClick();
  };

  const applyBatchCategory = () => {
    if (selectedArray.length === 0) return;
    const category = batchCategory.trim();
    void runBatch((ids) => onBatchSetCategory(ids, category));
    setBatchCategory('');
  };

  const applyBatchTag = () => {
    const tag = batchTag.trim().replace(/^#+/, '');
    if (selectedArray.length === 0 || !tag) return;
    void runBatch((ids) => onBatchAddTags(ids, [tag]));
    setBatchTag('');
  };

  return (
    <main className="min-w-0 flex-1 flex flex-col h-full bg-obsidian-950 overflow-hidden">
      {/* Sub-header Toolbar with Sort & Search */}
      <div className="h-12 px-4 border-b border-slate-800/80 bg-obsidian-900/40 flex items-center justify-between gap-4 flex-shrink-0">
        <div className="flex items-center space-x-3 text-xs font-mono text-slate-400 min-w-0">
          <span className="text-cyber-cyan font-bold uppercase tracking-wider truncate">
            {filterTitle(filter)}
          </span>
          <span className="text-slate-600">•</span>
          <span className="flex-shrink-0">{sortedTorrents.length} PAYLOADS</span>
        </div>

        {/* Quick Sort Pills & Search */}
        <div className="flex items-center space-x-3 flex-shrink-0">
          <button
            type="button"
            onClick={toggleSelectAll}
            disabled={sortedTorrents.length === 0}
            className="hidden lg:flex items-center space-x-1.5 px-2 py-0.5 rounded border border-slate-800 hover:border-cyber-gold/60 text-[10px] font-mono text-slate-400 hover:text-cyber-gold transition-colors disabled:opacity-40"
            title={allVisibleSelected ? 'Clear the batch selection' : 'Select every visible torrent for batch actions'}
          >
            {allVisibleSelected ? (
              <CheckSquare className="w-3 h-3 text-cyber-gold" />
            ) : (
              <Square className="w-3 h-3" />
            )}
            <span>{allVisibleSelected ? 'DESELECT ALL' : 'SELECT ALL'}</span>
          </button>

          <div className="hidden xl:flex items-center space-x-1.5 text-[10px] font-mono text-slate-400">
            <span>SORT:</span>
            {(['progress', 'dlSpeed', 'size', 'name'] as SortField[]).map((f) => (
              <button
                key={f}
                onClick={() => handleSort(f)}
                className={`px-2 py-0.5 rounded border transition-colors flex items-center space-x-1 ${
                  sortField === f
                    ? 'bg-cyber-cyan/20 border-cyber-cyan text-cyber-cyan font-bold'
                    : 'border-slate-800 hover:border-slate-700 text-slate-400'
                }`}
              >
                <span>{f.toUpperCase()}</span>
                {sortField === f && <ArrowUpDown className="w-2.5 h-2.5" />}
              </button>
            ))}
          </div>

          <div className="relative w-56">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search name, hash, tracker, tag…"
              aria-label="Search torrents by name, info hash, tracker, category or tag"
              className="w-full pl-9 pr-3 py-1 rounded bg-obsidian-950 border border-slate-800 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-cyber-cyan transition-colors"
            />
          </div>
        </div>
      </div>

      {/* Batch Action Bar */}
      {selectedArray.length > 0 && (
        <div className="px-4 py-2 border-b border-cyber-gold/30 bg-cyber-gold/5 flex items-center gap-2 flex-wrap text-[10px] font-mono flex-shrink-0">
          <span className="flex items-center gap-1.5 text-cyber-gold font-bold">
            <CheckSquare className="w-3.5 h-3.5" />
            {selectedArray.length} SELECTED
          </span>

          <div className="h-4 w-[1px] bg-slate-800" />

          <button
            type="button"
            onClick={() => void runBatch(onBatchStart)}
            className="px-2 py-1 rounded bg-obsidian-900 border border-slate-700 text-cyber-cyan hover:border-cyber-cyan/60 flex items-center gap-1"
            title="Start every selected torrent"
          >
            <Play className="w-3 h-3" /> START
          </button>
          <button
            type="button"
            onClick={() => void runBatch(onBatchPause)}
            className="px-2 py-1 rounded bg-obsidian-900 border border-slate-700 text-cyber-red hover:border-cyber-red/60 flex items-center gap-1"
            title="Pause every selected torrent"
          >
            <Pause className="w-3 h-3" /> PAUSE
          </button>

          <label className="flex items-center gap-1 text-slate-400">
            <Gauge className="w-3 h-3 text-cyber-teal" />
            <select
              value=""
              onChange={(e) => {
                const priority = e.target.value as TorrentItem['priority'];
                if (priority) void runBatch((ids) => onBatchSetPriority(ids, priority));
              }}
              aria-label="Set priority for selected torrents"
              className="px-1.5 py-1 rounded bg-obsidian-900 border border-slate-700 text-[10px] text-slate-200"
            >
              <option value="">PRIORITY…</option>
              <option value="High">HIGH</option>
              <option value="Normal">NORMAL</option>
              <option value="Low">LOW</option>
            </select>
          </label>

          <div className="flex items-center gap-1">
            <Folder className="w-3 h-3 text-cyber-cyan" />
            <input
              type="text"
              value={batchCategory}
              onChange={(e) => setBatchCategory(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyBatchCategory();
                }
              }}
              placeholder="category (empty clears)"
              aria-label="Category to apply to selected torrents"
              className="w-36 px-1.5 py-1 rounded bg-obsidian-950 border border-slate-800 text-[10px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-cyber-cyan"
            />
            <button
              type="button"
              onClick={applyBatchCategory}
              className="px-2 py-1 rounded bg-obsidian-900 border border-slate-700 text-slate-300 hover:text-cyber-cyan hover:border-cyber-cyan/50"
            >
              SET
            </button>
          </div>

          <div className="flex items-center gap-1">
            <Tag className="w-3 h-3 text-cyber-gold" />
            <input
              type="text"
              value={batchTag}
              onChange={(e) => setBatchTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyBatchTag();
                }
              }}
              placeholder="tag"
              aria-label="Tag to add to selected torrents"
              className="w-24 px-1.5 py-1 rounded bg-obsidian-950 border border-slate-800 text-[10px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-cyber-gold"
            />
            <button
              type="button"
              onClick={applyBatchTag}
              disabled={!batchTag.trim()}
              className="px-2 py-1 rounded bg-obsidian-900 border border-slate-700 text-slate-300 hover:text-cyber-gold hover:border-cyber-gold/50 disabled:opacity-40"
            >
              ADD
            </button>
          </div>

          <div className="h-4 w-[1px] bg-slate-800" />

          <button
            type="button"
            onClick={() => {
              cyberAudio.playHazard();
              onBatchRemove(selectedArray);
              clearSelection();
            }}
            className="px-2 py-1 rounded bg-obsidian-900 border border-slate-700 text-cyber-vermilion hover:border-cyber-vermilion/60 flex items-center gap-1"
            title="Remove the selected torrents from the registry (files stay on disk)"
          >
            <FileX className="w-3 h-3" /> REMOVE
          </button>
          <button
            type="button"
            onClick={() => {
              cyberAudio.playHazard();
              onBatchDeleteFiles(selectedArray);
              clearSelection();
            }}
            className="px-2 py-1 rounded bg-cyber-red/15 border border-cyber-red/50 text-cyber-red hover:bg-cyber-red/25 flex items-center gap-1"
            title="Purge the selected torrents AND erase their payload files from disk"
          >
            <Trash2 className="w-3 h-3" /> PURGE + FILES
          </button>

          <button
            type="button"
            onClick={clearSelection}
            className="ml-auto p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Clear batch selection"
            title="Clear selection"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Torrent Scroll Area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
        {sortedTorrents.length > 0 ? (
          viewMode === 'table' ? (
            <div className="rounded border border-slate-800 overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left divide-y divide-slate-800">
                <thead className="bg-obsidian-900 text-slate-400 font-mono text-[10px] font-bold">
                  <tr>
                    <th scope="col" className="w-8 px-3 py-2" aria-label="Selection" />
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('name')}>NAME</button></th>
                    <th scope="col" className="px-3 py-2">STATUS</th>
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('progress')}>PROGRESS</button></th>
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('size')}>SIZE</button></th>
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('dlSpeed')}>DL SPEED</button></th>
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('ulSpeed')}>UL SPEED</button></th>
                    <th scope="col" className="px-3 py-2"><button type="button" onClick={() => handleSort('eta')}>ETA</button></th>
                    <th scope="col" className="px-3 py-2" title="Seeds / leechers in the swarm (tracker scrape)">SEEDS/LEECH</th>
                    <th scope="col" className="px-3 py-2" title="Peers connected / known to this client">PEERS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 bg-obsidian-950/80">
                  {sortedTorrents.map((t) => (
                    <TorrentRow
                      key={t.id}
                      torrent={t}
                      viewMode="table"
                      isSelected={selectedTorrent?.id === t.id}
                      isMultiSelected={selectedIds.has(t.id)}
                      onSelect={onSelectTorrent}
                      onToggleSelect={toggleSelect}
                      onContextMenu={onContextMenu}
                      onStart={onStart}
                      onPause={onPause}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            sortedTorrents.map((t) => (
              <TorrentRow
                key={t.id}
                torrent={t}
                viewMode="cards"
                isSelected={selectedTorrent?.id === t.id}
                isMultiSelected={selectedIds.has(t.id)}
                onSelect={onSelectTorrent}
                onToggleSelect={toggleSelect}
                onContextMenu={onContextMenu}
                onStart={onStart}
                onPause={onPause}
              />
            ))
          )
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center p-8 space-y-4">
            <div className="p-5 rounded-full bg-obsidian-900 border border-dashed border-slate-800 text-slate-600">
              <Inbox className="w-12 h-12 stroke-[1.5]" />
            </div>
            <div>
              <div className="text-sm font-mono font-bold text-slate-300 uppercase tracking-widest">
                NO SACRED SWARMS IN THIS QUARRY
              </div>
              <div className="text-xs font-mono text-slate-500 mt-1 max-w-sm">
                Drop a .torrent file or paste a magnet link to initiate peer discovery across Rapa Nui.
              </div>
            </div>
            <button
              onClick={onOpenAddModal}
              className="cyber-button px-5 py-2 bg-cyber-cyan text-black font-bold font-mono text-xs uppercase tracking-wider shadow-glow-cyan"
            >
              INGEST NEW TORRENT
            </button>
          </div>
        )}
      </div>
    </main>
  );
};
