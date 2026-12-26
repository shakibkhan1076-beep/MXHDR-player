import { Link2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';

interface OpenStreamModalProps {
  open: boolean;
  onClose: () => void;
  onOpenStream: (url: string, title: string) => void;
}

export function OpenStreamModal({ open, onClose, onOpenStream }: OpenStreamModalProps) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError('Paste a direct video or HLS (.m3u8) stream URL.');
      return;
    }

    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('Only http:// and https:// stream URLs are supported.');
        return;
      }
      const derivedTitle =
        title.trim() ||
        decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname);
      setError('');
      setUrl('');
      setTitle('');
      onOpenStream(parsed.toString(), derivedTitle);
      onClose();
    } catch {
      setError('That does not look like a valid URL. Include https:// at the start.');
    }
  };

  return (
    <div
      className="mx-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/60 dark:bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stream-modal-title"
      onClick={onClose}
    >
      <div
        className="mx-modal-in w-full max-w-lg bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/12 rounded-xl p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-white/10">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
            <h2 id="stream-modal-title" className="font-display text-[19px] font-semibold text-slate-900 dark:text-[#F4F6FA]">
              Open Network Stream
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="mx-press w-8 h-8 flex items-center justify-center text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white rounded-md hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="stream-url" className="block text-[13px] font-medium text-slate-800 dark:text-[#F4F6FA] mb-1.5">
              Video or Stream URL
            </label>
            <input
              id="stream-url"
              type="url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError('');
              }}
              placeholder="https://example.com/movie.mp4 or stream.m3u8"
              autoFocus
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-[#0A0D12] border border-slate-300 dark:border-white/15 focus:border-[#2196F3] focus:outline-none rounded-lg text-[14px] text-slate-900 dark:text-[#F4F6FA] placeholder:text-slate-400 dark:placeholder:text-[#8E9BAE]/60"
            />
            {error && <p className="mt-1.5 text-[12px] text-red-500 dark:text-red-400">{error}</p>}
          </div>

          <div>
            <label htmlFor="stream-title" className="block text-[13px] font-medium text-slate-600 dark:text-[#8E9BAE] mb-1.5">
              Title (optional)
            </label>
            <input
              id="stream-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="My Lecture Recording"
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-[#0A0D12] border border-slate-300 dark:border-white/15 focus:border-[#2196F3] focus:outline-none rounded-lg text-[14px] text-slate-900 dark:text-[#F4F6FA] placeholder:text-slate-400 dark:placeholder:text-[#8E9BAE]/60"
            />
          </div>

          <p className="text-[12px] leading-relaxed text-slate-500 dark:text-[#8E9BAE]">
            Supports direct MP4, WebM, MOV, OGG, FLV, TS, and HLS (<span className="font-mono">.m3u8</span>) streams you own or are authorized to watch. Plain <span className="font-mono">http://</span> streams may be blocked on HTTPS pages.
          </p>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="mx-press px-4 py-2 text-[13px] font-medium text-slate-600 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="mx-press px-4 py-2 text-[13px] font-medium text-white bg-[#2196F3] hover:bg-[#1976D2] rounded-lg cursor-pointer"
            >
              Play Stream
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
