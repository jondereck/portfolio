'use client';

import { Suspense, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';

function MobileGoogleDriveCompleteInner() {
  const params = useSearchParams();
  const status = params.get('status') || 'connected';
  const deepLink = `velora://callback?drive=${encodeURIComponent(status)}`;

  useEffect(() => {
    window.location.href = deepLink;
  }, [deepLink]);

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
        <p style={{ fontSize: '16px', marginBottom: '14px' }}>
          {status === 'connected'
            ? 'Google Drive connected! Returning to Velora…'
            : 'Google Drive authorization finished. Returning to Velora…'}
        </p>
        <a
          href={deepLink}
          style={{
            display: 'inline-block',
            padding: '10px 18px',
            borderRadius: '10px',
            background: '#6A3BFF',
            color: '#FFFFFF',
            textDecoration: 'none',
            fontSize: '14px',
          }}
        >
          Return to Velora
        </a>
      </div>
    </main>
  );
}

export default function MobileGoogleDriveCompletePage() {
  return (
    <Suspense fallback={null}>
      <MobileGoogleDriveCompleteInner />
    </Suspense>
  );
}
