import net from 'node:net';

const ALLOWED_EXACT_HOSTS = new Set([
  'res.cloudinary.com',
  'lh3.googleusercontent.com',
  'drive.google.com',
  'www.googleapis.com',
]);

const ALLOWED_SUFFIXES = [
  '.neon.tech',
  '.aws.neon.tech',
  '.googleusercontent.com',
  '.r2.cloudflarestorage.com',
  '.r2.dev',
  '.amazonaws.com',
  '.cloudinary.com',
];

function isPrivateOrLoopbackIp(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (clean === '::1' || clean === '::' || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrLoopbackIp(clean.slice('::ffff:'.length));
    }
  }
  return false;
}

function getConfiguredStorageHosts(): Set<string> {
  const hosts = new Set<string>();
  const envUrls = [
    process.env.NEON_STORAGE_PUBLIC_BASE_URL,
    process.env.S3_PUBLIC_BASE_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.MOBILE_AUTH_ORIGIN,
  ];
  for (const raw of envUrls) {
    if (!raw?.trim()) continue;
    try {
      hosts.add(new URL(raw.trim()).hostname.toLowerCase());
    } catch {
      // ignore malformed env
    }
  }
  return hosts;
}

export function isAllowedRemoteMediaUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (!host || isPrivateOrLoopbackIp(host)) return false;

  if (ALLOWED_EXACT_HOSTS.has(host)) return true;
  if (getConfiguredStorageHosts().has(host)) return true;
  return ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function isUnsafeInlineContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes('text/html') ||
    lower.includes('application/xhtml') ||
    lower.includes('image/svg') ||
    lower.includes('text/javascript') ||
    lower.includes('application/javascript')
  );
}
