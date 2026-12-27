import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useModalA11y } from '../hooks/useModalA11y';
import { Activity, Download, RefreshCw, ScrollText, X } from 'lucide-react';
import { TauriBridge } from '../api/tauriBridge';

interface DiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify: (message: string, tone?: 'info' | 'danger') => void;
}

/**
 * In-app engine log tail plus a one-click JSON diagnostics bundle
 * (settings, queue snapshot, environment and the last 4000 log lines).
 */
export const DiagnosticsModal: React.FC<DiagnosticsModalProps> = ({
  isOpen,
  onClose,
  onNotify,
}) => {
  const [logText, setLogText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalA11y(isOpen, panelRef, onClose);

  const loadLogs = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const text = await TauriBridge.readLogs(1500);
      setLogText(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) void loadLogs();
  }, [isOpen, loadLogs]);

  if (!isOpen) return null;

  const handleExport = async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const target = await TauriBridge.chooseSaveDiagnosticsPath(
        `makemake-diagnostics-${stamp}.json`,
      );
      if (!target) return;
      const saved = await TauriBridge.exportDiagnostics(target);
      onNotify(`Diagnostics bundle written to ${saved}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), 'danger');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fadeIn">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="diagnostics-title"
        tabIndex={-1}
        className="relative w-full max-w-4xl cyber-panel border border-cyber-cyan/40 p-6 rounded-lg text-slate-100 shadow-2xl flex flex-col max-h-[88vh] focus:outline-none"
      >
        <div className="flex items-center justify-between pb-4 border-b border-slate-800">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded bg-cyber-cyan/20 border border-cyber-cyan/40 text-cyber-cyan shadow-glow-cyan">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="diagnostics-title"
                className="text-lg font-bold font-cyber tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-cyber-cyan via-white to-cyber-gold"
              >
                MAKEMAKE // ORACLE DIAGNOSTICS CONSOLE
              </h2>
              <div className="text-[11px] font-mono text-slate-400">
                LIVE ENGINE LOG TAIL &amp; SUPPORT BUNDLE EXPORT
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics dialog"
            className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 py-3 text-[11px] font-mono">
          <div className="flex items-center gap-1.5 text-slate-400">
            <ScrollText className="w-3.5 h-3.5 text-cyber-cyan" />
            <span>Most recent engine/app log output (up to 1 500 lines)</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLogs()}
              disabled={isLoading}
              className="px-3 py-1.5 rounded bg-obsidian-900 border border-slate-700 text-slate-300 hover:text-cyber-cyan hover:border-cyber-cyan/50 flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{isLoading ? 'REFRESHING…' : 'REFRESH'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={isExporting}
              className="cyber-button px-4 py-1.5 bg-gradient-to-r from-cyber-cyan to-cyber-teal text-black font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExporting ? 'EXPORTING…' : 'EXPORT BUNDLE'}</span>
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-[18rem] rounded border border-slate-800 bg-obsidian-950/90 overflow-hidden flex flex-col">
          {error ? (
            <div className="p-4 text-[11px] font-mono text-red-300">
              Cannot read logs: {error}
            </div>
          ) : (
            <pre className="flex-1 overflow-auto p-3 text-[10px] leading-relaxed font-mono text-slate-300 whitespace-pre-wrap break-words select-text">
              {isLoading && !logText ? 'Reading engine log…' : logText || 'No log output yet.'}
            </pre>
          )}
        </div>

        <div className="pt-3 mt-3 border-t border-slate-800 text-[10px] font-mono text-slate-500">
          The exported bundle contains your settings, the current queue snapshot, environment
          details and the last 4 000 log lines — review it before sharing publicly.
        </div>
      </div>
    </div>
  );
};
