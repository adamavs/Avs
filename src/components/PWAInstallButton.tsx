import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  disabled?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ disabled = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => void install()}
        className="inline-flex h-7 items-center gap-1.5 rounded border border-[#f0b90b]/50 bg-[#f0b90b]/10 px-2 text-xs font-medium text-[#f0b90b] transition-colors hover:border-[#f0b90b] hover:bg-[#f0b90b]/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
      >
        <Download className="h-3 w-3" aria-hidden="true" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex h-7 items-center gap-1.5 rounded border border-[#2b3139] bg-[#0b0e11] px-2 text-xs font-medium text-[#eaecef] transition-colors hover:border-[#f0b90b]/70 hover:text-[#f0b90b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
          Install
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-lg border border-[#2b3139] bg-[#12161c] p-5 text-left shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 id="ios-install-title" className="text-sm font-semibold text-[#eaecef]">
                Install SpotBacktest on iOS
              </h3>
              <ol className="mt-2.5 list-decimal space-y-1.5 pl-4 text-xs text-[#c9d1d9]">
                <li>
                  Tap the <strong className="text-[#eaecef]">Share</strong> button in Safari&apos;s
                  toolbar.
                </li>
                <li>
                  Scroll down and tap{' '}
                  <strong className="text-[#eaecef]">Add to Home Screen</strong>.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 h-9 w-full rounded-md border border-[#2b3139] bg-[#0b0e11] text-xs font-medium text-[#eaecef] transition-colors hover:border-[#3e4756] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0b90b]"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
