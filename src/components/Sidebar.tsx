import React, { useMemo, useState } from 'react';
import {
  Layers,
  ArrowDownCircle,
  CheckCircle2,
  PauseCircle,
  Archive,
  Compass,
  Clock,
  Folder,
  Tag,
  Bookmark,
  BookmarkPlus,
  X,
} from 'lucide-react';
import { SwarmAstrolabe } from './gizmos/SwarmAstrolabe';
import { RongorongoConsole } from './gizmos/RongorongoConsole';
import { SystemStats, TorrentItem } from '../types/torrent';

export type TorrentFilter =
  | 'all'
  | 'active'
  | 'completed'
  | 'paused'
  | 'backedUp'
  | 'recent'
  | `category:${string}`
  | `tag:${string}`;

export interface SavedFilter {
  id: string;
  label: string;
  filter: TorrentFilter;
  search: string;
}

/** Torrents completed within this window show up under "Recently Completed". */
export const RECENT_COMPLETION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface SidebarProps {
  currentFilter: TorrentFilter;
  onSelectFilter: (filter: TorrentFilter) => void;
  counts: {
    all: number;
    active: number;
    completed: number;
    paused: number;
    backedUp: number;
  };
  selectedTorrentName?: string;
  activePeers?: number;
  torrents?: TorrentItem[];
  stats?: SystemStats;
  savedFilters?: SavedFilter[];
  currentSearch?: string;
  onSaveFilter?: (label: string) => void;
  onSelectSavedFilter?: (saved: SavedFilter) => void;
  onDeleteSavedFilter?: (id: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentFilter,
  onSelectFilter,
  counts,
  selectedTorrentName,
  activePeers = 0,
  torrents = [],
  stats,
  savedFilters = [],
  currentSearch = '',
  onSaveFilter,
  onSelectSavedFilter,
  onDeleteSavedFilter,
}) => {
  const [savedLabel, setSavedLabel] = useState('');

  const recentCount = useMemo(
    () =>
      torrents.filter(
        (t) =>
          t.completedAt != null &&
          Date.now() - t.completedAt <= RECENT_COMPLETION_WINDOW_MS &&
          (t.progress >= 100 || t.status === 'Seeding'),
      ).length,
    [torrents],
  );

  const { categories, tags } = useMemo(() => {
    const categoryCounts = new Map<string, number>();
    const tagCounts = new Map<string, number>();
    for (const torrent of torrents) {
      const category = (torrent.category ?? '').trim();
      if (category) categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
      for (const rawTag of torrent.tags ?? []) {
        const tag = rawTag.trim();
        if (tag) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }
    return {
      categories: Array.from(categoryCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])),
      tags: Array.from(tagCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])),
    };
  }, [torrents]);

  const navItems = [
    { id: 'all' as TorrentFilter, label: 'All Monoliths', icon: Layers, count: counts.all, color: 'text-cyber-cyan' },
    { id: 'active' as TorrentFilter, label: 'Active Swarms', icon: ArrowDownCircle, count: counts.active, color: 'text-cyber-cyan' },
    { id: 'completed' as TorrentFilter, label: 'Completed (Seeding)', icon: CheckCircle2, count: counts.completed, color: 'text-cyber-green' },
    { id: 'paused' as TorrentFilter, label: 'Dormant (Paused)', icon: PauseCircle, count: counts.paused, color: 'text-slate-400' },
    { id: 'backedUp' as TorrentFilter, label: 'Archived Backups', icon: Archive, count: counts.backedUp, color: 'text-cyber-gold' },
    { id: 'recent' as TorrentFilter, label: 'Recently Completed', icon: Clock, count: recentCount, color: 'text-cyber-green' },
  ];

  const handleSaveFilter = () => {
    if (!onSaveFilter) return;
    onSaveFilter(savedLabel.trim());
    setSavedLabel('');
  };

  return (
    <aside className="w-80 shrink-0 border-r border-slate-800/80 bg-obsidian-950 flex flex-col justify-between p-3 select-none overflow-y-auto">
      {/* Top Filter Navigation */}
      <div className="space-y-4">
        <div>
          <div className="px-2 py-1 text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest flex items-center justify-between">
            <span>SWARM REGISTRY</span>
            <span className="text-cyber-cyan">RAPA NUI</span>
          </div>

          <div className="mt-1 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = currentFilter === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onSelectFilter(item.id)}
                  className={`w-full px-3 py-2 rounded-lg flex items-center justify-between text-xs font-mono transition-all ${
                    isActive
                      ? 'bg-cyber-cyan/15 text-cyber-cyan border border-cyber-cyan/40 shadow-glow-cyan/20 font-bold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-obsidian-900/60'
                  }`}
                >
                  <div className="flex items-center space-x-2.5">
                    <Icon className={`w-4 h-4 ${isActive ? 'text-cyber-cyan' : item.color}`} />
                    <span>{item.label}</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      isActive ? 'bg-cyber-cyan text-black' : 'bg-obsidian-900 text-slate-400'
                    }`}
                  >
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Dynamic category registry */}
        {categories.length > 0 && (
          <div>
            <div className="px-2 py-1 text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
              <Folder className="w-3 h-3 text-cyber-cyan" />
              <span>CATEGORIES</span>
            </div>
            <div className="mt-1 space-y-0.5">
              {categories.map(([category, count]) => {
                const id = `category:${category}` as TorrentFilter;
                const isActive = currentFilter === id;
                return (
                  <button
                    key={category}
                    onClick={() => onSelectFilter(id)}
                    className={`w-full px-3 py-1.5 rounded flex items-center justify-between text-[11px] font-mono transition-all ${
                      isActive
                        ? 'bg-cyber-cyan/15 text-cyber-cyan border border-cyber-cyan/40 font-bold'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-obsidian-900/60'
                    }`}
                    title={`Show torrents in the "${category}" category`}
                  >
                    <span className="truncate">{category}</span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-obsidian-900 text-slate-400">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Dynamic tag registry */}
        {tags.length > 0 && (
          <div>
            <div className="px-2 py-1 text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
              <Tag className="w-3 h-3 text-cyber-gold" />
              <span>TAGS</span>
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5 px-1">
              {tags.map(([tag, count]) => {
                const id = `tag:${tag}` as TorrentFilter;
                const isActive = currentFilter === id;
                return (
                  <button
                    key={tag}
                    onClick={() => onSelectFilter(id)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-mono border transition-colors ${
                      isActive
                        ? 'bg-cyber-gold/20 border-cyber-gold text-cyber-gold font-bold'
                        : 'bg-obsidian-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                    title={`Show torrents tagged #${tag}`}
                  >
                    #{tag} <span className="text-slate-500">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Saved filters / views */}
        {onSaveFilter && (
          <div>
            <div className="px-2 py-1 text-[10px] font-mono font-bold text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
              <Bookmark className="w-3 h-3 text-cyber-cyan" />
              <span>SAVED QUERIES</span>
            </div>
            {savedFilters.length > 0 && (
              <div className="mt-1 space-y-0.5">
                {savedFilters.map((saved) => (
                  <div
                    key={saved.id}
                    className="group flex items-center gap-1 rounded hover:bg-obsidian-900/60 pr-1"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectSavedFilter?.(saved)}
                      className="flex-1 min-w-0 px-3 py-1.5 text-left text-[11px] font-mono text-slate-300 hover:text-cyber-cyan truncate"
                      title={`${saved.filter}${saved.search ? ` · "${saved.search}"` : ''}`}
                    >
                      {saved.label}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSavedFilter?.(saved.id)}
                      aria-label={`Delete saved query ${saved.label}`}
                      className="p-1 text-slate-600 hover:text-cyber-red opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-1.5 flex items-center gap-1.5 px-1">
              <input
                type="text"
                value={savedLabel}
                onChange={(e) => setSavedLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSaveFilter();
                  }
                }}
                placeholder="Name this view…"
                aria-label="Saved query label"
                className="flex-1 min-w-0 px-2 py-1 rounded bg-obsidian-950 border border-slate-800 font-mono text-[10px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-cyber-cyan"
              />
              <button
                type="button"
                onClick={handleSaveFilter}
                disabled={!savedLabel.trim()}
                title={`Save the current view (${currentFilter}${currentSearch ? ` · "${currentSearch}"` : ''})`}
                className="p-1.5 rounded bg-obsidian-900 border border-slate-800 text-slate-400 hover:text-cyber-cyan hover:border-cyber-cyan/50 transition-colors disabled:opacity-40 disabled:hover:text-slate-400 disabled:hover:border-slate-800"
                aria-label="Save current view as a filter"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Swarm Astrolabe Radar Gizmo (real per-swarm telemetry) */}
        <div>
          <SwarmAstrolabe
            activeTorrentName={selectedTorrentName}
            activePeers={activePeers}
            torrents={torrents}
            stats={stats}
          />
        </div>
      </div>

      {/* Bottom Rongorongo Event Console */}
      <div className="mt-4 pt-3 border-t border-slate-800/80">
        <RongorongoConsole
          torrents={torrents}
          stats={
            stats ?? {
              globalDownloadSpeed: 0,
              globalUploadSpeed: 0,
              totalActivePeers: activePeers,
              dhtNodes: 0,
              totalTorrents: torrents.length,
              activeTorrents: 0,
              pausedTorrents: 0,
              completedTorrents: 0,
              totalDownloadedAllTime: 0,
              restoredTorrents: 0,
              resumedTorrents: 0,
              checkpointAt: 0,
            }
          }
        />
        <div className="mt-2 px-1 text-[9px] font-mono text-slate-500 flex items-center justify-between">
          <span>MOTU NUI / 27°07′S</span>
          <span className="flex items-center gap-1 text-cyber-cyan">
            <Compass className="w-3 h-3" />
            <span>PEERS: {activePeers}</span>
          </span>
        </div>
      </div>
    </aside>
  );
};
