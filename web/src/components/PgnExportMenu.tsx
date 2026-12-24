import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Share2 } from 'lucide-react';
import { copyPgn, downloadPgn } from '../services/pgnExport';

interface PgnExportMenuProps {
  getPgn: () => string;
  filename: string;
  disabled?: boolean;
  label?: string;
}

export function PgnExportMenu({
  getPgn,
  filename,
  disabled = false,
  label = 'Export PGN',
}: PgnExportMenuProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const handleCopy = async () => {
    const ok = await copyPgn(getPgn());
    if (ok) {
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 1200);
    }
  };

  const handleDownload = () => {
    downloadPgn(getPgn(), filename);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-accent" />
        ) : (
          <Share2 className="h-3.5 w-3.5" />
        )}
        <span>{copied ? 'Copied PGN' : label}</span>
      </button>

      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-44 rounded-lg border border-border-subtle bg-surface-panel p-1 shadow-lg">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-accent" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-ink-secondary" />
            )}
            <span>{copied ? 'Copied!' : 'Copy PGN'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-ink-secondary" />
            <span>Download .pgn</span>
          </button>
        </div>
      )}
    </div>
  );
}
