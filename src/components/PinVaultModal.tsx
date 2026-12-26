import { Lock, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';

interface PinVaultModalProps {
  open: boolean;
  mode: 'setup' | 'unlock';
  expectedPin: string | null;
  onClose: () => void;
  onSuccess: (pin: string) => void;
}

export function PinVaultModal({ open, mode, expectedPin, onClose, onSuccess }: PinVaultModalProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(pin)) {
      setError('Enter exactly 4 digits.');
      return;
    }
    if (mode === 'unlock' && pin !== expectedPin) {
      setError('Incorrect PIN. Try again.');
      setPin('');
      return;
    }
    const confirmed = pin;
    setPin('');
    setError('');
    onSuccess(confirmed);
    onClose();
  };

  return (
    <div
      className="mx-fade-in fixed inset-0 z-50 bg-black/60 dark:bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="mx-modal-in w-full max-w-xs bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/12 rounded-xl p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
            <h2 className="font-display text-[17px] font-semibold text-slate-900 dark:text-white">
              {mode === 'setup' ? 'Set Private PIN' : 'Unlock Vault'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PIN dialog"
            className="mx-press p-1 text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] mb-4 leading-relaxed">
          {mode === 'setup'
            ? 'Create a 4-digit PIN to hide personal videos inside your Private Folder.'
            : 'Enter your 4-digit PIN to access locked videos.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            autoFocus
            onChange={(e) => {
              setPin(e.target.value.replace(/\D/g, '').slice(0, 4));
              if (error) setError('');
            }}
            placeholder="••••"
            className="w-full text-center tracking-[0.65em] font-mono text-[22px] py-3 bg-slate-50 dark:bg-[#0A0D12] border border-slate-300 dark:border-white/15 focus:border-[#2196F3] focus:outline-none rounded-lg text-slate-900 dark:text-white"
          />
          {error && <p className="text-[12px] text-red-500 dark:text-red-400 text-center">{error}</p>}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="mx-press flex-1 py-2 text-[13px] font-medium bg-slate-100 dark:bg-white/8 hover:bg-slate-200 dark:hover:bg-white/14 text-slate-800 dark:text-[#F4F6FA] rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="mx-press flex-1 py-2 text-[13px] font-medium bg-[#2196F3] hover:bg-[#1976D2] text-white rounded-lg cursor-pointer"
            >
              {mode === 'setup' ? 'Save PIN' : 'Unlock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
