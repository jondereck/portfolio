const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export function noStoreJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-store');
  return Response.json(body, { ...init, headers });
}

export function mapMobileGoogleDriveError(error: unknown): Response | null {
  if (!(error instanceof Error)) return null;

  if (error.message === 'GOOGLE_DRIVE_NOT_CONNECTED') {
    return Response.json(
      {
        error: 'Connect Google Drive before using Drive sync.',
        errorCode: 'GOOGLE_DRIVE_NOT_CONNECTED',
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message === 'GOOGLE_DRIVE_RECONNECT_REQUIRED') {
    return Response.json(
      {
        error: 'Google Drive access expired. Please reconnect Google Drive.',
        errorCode: 'GOOGLE_DRIVE_RECONNECT_REQUIRED',
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message === 'GOOGLE_DRIVE_WRITE_SCOPE_REQUIRED') {
    return Response.json(
      {
        error: 'Google Drive needs write permission to sync uploads. Tap Reconnect Google Drive once to grant access.',
        errorCode: 'GOOGLE_DRIVE_WRITE_SCOPE_REQUIRED',
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message === 'GOOGLE_DRIVE_OAUTH_NOT_CONFIGURED') {
    return Response.json(
      {
        error: 'Google Drive OAuth is not configured on the server.',
        errorCode: 'DRIVE_NOT_CONFIGURED',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message === 'GOOGLE_DRIVE_TOKEN_REFRESH_FAILED') {
    return Response.json(
      {
        error: 'Unable to refresh Google Drive access. Please reconnect Google Drive.',
        errorCode: 'GOOGLE_DRIVE_TOKEN_REFRESH_FAILED',
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message.includes('Google Drive folder not found')) {
    return Response.json(
      { error: error.message, errorCode: 'DRIVE_FOLDER_NOT_FOUND' },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  if (
    error.message.includes('must be inside the album’s linked Google Drive folder') ||
    error.message.includes('does not belong to the album’s linked folder') ||
    error.message.includes('Invalid Google Drive file ID')
  ) {
    return Response.json(
      { error: error.message, errorCode: 'DRIVE_FOLDER_BOUNDARY_VIOLATION' },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (error.message.startsWith('Google Drive error:')) {
    return Response.json(
      { error: error.message, errorCode: 'DRIVE_ERROR' },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  return null;
}
