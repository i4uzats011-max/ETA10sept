'use client';

import React, { useEffect } from 'react';
import { AlertCircle, RefreshCw, ArrowLeft, Home } from 'lucide-react';
import Link from 'next/link';

export default function BillerError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Biller Portal client error caught by ErrorBoundary:', error);
  }, [error]);

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 text-slate-100">
      <div className="max-w-md w-full bg-slate-900 border border-red-500/40 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-5 text-center">
        <div className="inline-flex p-3.5 bg-red-500/10 border border-red-500/30 rounded-2xl text-red-400">
          <AlertCircle className="w-8 h-8" />
        </div>

        <div>
          <h2 className="text-lg font-black text-white">Biller Portal Encountered an Issue</h2>
          <p className="text-xs text-slate-400 mt-1">
            {error?.message || 'A client-side display error occurred while rendering the portal.'}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 py-3 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs transition flex items-center justify-center space-x-2 shadow-lg shadow-amber-500/20 active:scale-95"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Try Again</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') window.location.reload();
            }}
            className="flex-1 py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-xl text-xs transition flex items-center justify-center space-x-2 border border-slate-700 active:scale-95"
          >
            <Home className="w-4 h-4" />
            <span>Reload Page</span>
          </button>
        </div>

        <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-500">
          <Link href="/biller/login" className="text-amber-400 hover:underline">
            Go to Biller Login
          </Link>
          <span className="mx-2">•</span>
          <Link href="/admin" className="text-slate-400 hover:underline">
            Go to Admin
          </Link>
        </div>
      </div>
    </div>
  );
}
