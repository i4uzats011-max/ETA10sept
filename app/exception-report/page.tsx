'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import SalesExceptionReport from '@/components/SalesExceptionReport';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';

export default function ExceptionReportPage() {
  const router = useRouter();
  const [user, setUser] = useState<{ username: string; role: string; name?: string } | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    verifyOrRestoreAuthSession().then((session) => {
      const allowed = ['staff', 'admin', 'developer', 'operations_head', 'sales_head', 'sales_person'];
      if (!session.authenticated || !allowed.includes(session.role || '')) {
        router.replace('/admin/login');
        return;
      }
      setUser({
        username: session.username || session.role || 'user',
        role: session.role || 'staff',
        name: session.name || session.username || undefined,
      });
      setChecking(false);
    }).catch(() => router.replace('/admin/login'));
  }, [router]);

  const logout = async () => {
    await clearMobileSession();
    document.cookie = 'admin_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0';
    router.replace('/admin/login');
  };

  if (checking || !user) {
    return <div className="min-h-screen flex items-center justify-center text-slate-600">Verifying access…</div>;
  }

  return (
    <main className="min-h-screen bg-slate-100 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white shadow-sm">
        <div className="mx-auto flex max-w-screen-2xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2 font-black">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            <span>Exception Report</span>
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] uppercase text-blue-700">View only</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <Link href={user.role === 'operations_head' ? '/operations' : user.role === 'staff' ? '/admin/view' : '/admin'} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 font-bold hover:bg-slate-50">
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </Link>
            <button onClick={logout} className="rounded-lg bg-red-50 px-3 py-2 font-bold text-red-700 hover:bg-red-100">Sign out</button>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-screen-2xl p-4 sm:p-6">
        <SalesExceptionReport currentUser={user} />
      </div>
    </main>
  );
}
