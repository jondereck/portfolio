export const GOOGLE_DRIVE_WRITE_SCOPE = 'https://www.googleapis.com/auth/drive';

export function hasGoogleDriveWriteScope(scope?: string | null): boolean {
  if (typeof scope !== 'string' || !scope.trim()) return false;
  const tokens = scope.trim().split(/\s+/);
  return tokens.includes(GOOGLE_DRIVE_WRITE_SCOPE);
}
