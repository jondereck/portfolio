'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';

function MobileGoogleInner() {
  const params = useSearchParams();
  const ticket = params.get('ticket') || '';
  const [error, setError] = useState('');

  useEffect(() => {
    if (!ticket) {
      setError('This sign-in link is missing.');
      return;
    }

    let cancelled = false;
    (async () => {
      const response = await fetch('/api/neon/session/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callbackUrl: `/mobile/complete?ticket=${encodeURIComponent(ticket)}`,
          mode: 'sign-in',
        }),
      });
      const payload = await response.json().catch(() => null);
      if (cancelled) return;
      if (!response.ok || !payload?.redirectTo) {
        setError(payload?.error || 'Unable to start Google sign-in.');
        return;
      }
      window.location.href = payload.redirectTo;
    })().catch(() => {
      if (!cancelled) setError('Unable to start Google sign-in.');
    });

    return () => {
      cancelled = true;
    };
  }, [ticket]);

  return (
    <main style={{ minHeight: '100vh', background: '#0D0E1A', color: '#F5F6FA', display: 'grid', placeItems: 'center', fontFamily: 'sans-serif' }}>
      <p>{error || 'Continue with Google'}</p>
    </main>
  );
}

export default function MobileGooglePage() {
  return (
    <Suspense fallback={null}>
      <MobileGoogleInner />
    </Suspense>
  );
}
