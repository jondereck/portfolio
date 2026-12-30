'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { signIn } from 'next-auth/react';

function MobileGoogleDriveConnectInner() {
  const params = useSearchParams();
  const ticket = params.get('ticket') || '';
  const [error, setError] = useState('');

  useEffect(() => {
    if (!ticket) {
      setError('Missing Google Drive connection ticket.');
      return;
    }

    let cancelled = false;
    (async () => {
      const claimRes = await fetch('/api/mobile/integrations/google-drive/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      });
      const claimPayload = await claimRes.json().catch(() => null);
      if (cancelled) return;
      if (!claimRes.ok) {
        setError(claimPayload?.error || 'Unable to verify Google Drive link ticket.');
        return;
      }

      await signIn('google', {
        callbackUrl: '/mobile/google-drive/complete?status=connected',
      });
    })().catch(() => {
      if (!cancelled) setError('Unable to start Google Drive authorization.');
    });

    return () => {
      cancelled = true;
    };
  }, [ticket]);

  return (
    <main
      style={{
        minHeight: '100vh',
        background: '#0D0E1A',
        color: '#F5F6FA',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        textAlign: 'center',
        fontFamily: 'sans-serif',
      }}
    >
      <div>
        <p style={{ fontSize: '16px', marginBottom: '12px' }}>
          {error || 'Connecting Google Drive for Velora…'}
        </p>
        {error ? (
          <a
            href="velora://callback?drive=error"
            style={{ color: '#F7C766', textDecoration: 'underline', fontSize: '14px' }}
          >
            Return to Velora
          </a>
        ) : null}
      </div>
    </main>
  );
}

export default function MobileGoogleDriveConnectPage() {
  return (
    <Suspense fallback={null}>
      <MobileGoogleDriveConnectInner />
    </Suspense>
  );
}
