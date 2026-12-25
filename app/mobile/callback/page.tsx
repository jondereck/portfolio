export default async function MobileCallbackPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; state?: string; error?: string }>;
}) {
  const params = await searchParams;
  const code = params.code || '';
  const state = params.state || '';
  const error = params.error || '';
  const appUrl =
    code && state
      ? `velora://callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
      : '';

  return (
    <main style={{ minHeight: '100vh', background: '#0D0E1A', color: '#F5F6FA', display: 'grid', placeItems: 'center', fontFamily: 'sans-serif', padding: 24 }}>
      <div style={{ maxWidth: 360, textAlign: 'center' }}>
        <h1 style={{ letterSpacing: 6 }}>VELORA</h1>
        {error ? <p>Sign-in could not be finished.</p> : <p>Return to the Velora app to finish signing in.</p>}
        {appUrl ? (
          <p>
            <a href={appUrl} style={{ color: '#F7C766' }}>
              Open Velora
            </a>
          </p>
        ) : null}
      </div>
    </main>
  );
}
