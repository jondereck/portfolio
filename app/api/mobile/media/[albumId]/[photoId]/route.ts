import { PhotoSourceType } from '@prisma/client';
import sharp from 'sharp';
import { getGoogleDriveAccessTokenForUserOrAny } from '@/lib/auth/google-drive';
import { getPlayableMediaUrl, getVideoPosterUrl, isPhotoAudio, isPhotoVideo } from '@/lib/gallery-media';
import { prisma } from '@/lib/prisma';
import { isAllowedRemoteMediaUrl, isUnsafeInlineContentType } from '@/lib/mobile/safe-media-url';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ albumId: string; photoId: string }> };

const parseId = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

function makeEtag(photo: { id: number; contentHash: string | null; updatedAt: Date }, variant: string) {
  const stamp = photo.contentHash ? photo.contentHash.slice(0, 16) : String(photo.updatedAt.getTime());
  return `"m-${photo.id}-${variant}-${stamp}"`;
}

function buildCacheControl(hasVersionParam: boolean, isThumb: boolean) {
  if (hasVersionParam) {
    return isThumb ? 'private, max-age=604800, immutable' : 'private, max-age=86400, immutable';
  }
  return 'private, max-age=3600, stale-while-revalidate=86400';
}

async function fetchDriveThumbUrl(fileId: string, accessToken: string) {
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=thumbnailLink,hasThumbnail&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    },
  );
  if (!metaRes.ok) return null;
  const meta = (await metaRes.json().catch(() => null)) as { thumbnailLink?: string } | null;
  if (!meta?.thumbnailLink) return null;
  return meta.thumbnailLink.replace(/=s\d+.*$/, '=s512');
}

function buildCloudinaryThumbUrl(url: string): string | null {
  if (!url.includes('res.cloudinary.com') || !url.includes('/image/upload/')) return null;
  if (url.includes('/image/upload/w_512,')) return url;
  return url.replace('/image/upload/', '/image/upload/w_512,c_limit,f_webp,q_78/');
}

const MAX_THUMB_CACHE_BYTES = 32 * 1024 * 1024;
const thumbCache = new Map<string, { buf: Buffer; contentType: string }>();
let thumbCacheBytes = 0;

function getCachedThumb(key: string) {
  const hit = thumbCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  thumbCache.delete(key);
  thumbCache.set(key, hit);
  return hit;
}

function setCachedThumb(key: string, buf: Buffer, contentType: string) {
  if (buf.byteLength > 2 * 1024 * 1024) return;
  const prev = thumbCache.get(key);
  if (prev) {
    thumbCacheBytes -= prev.buf.byteLength;
    thumbCache.delete(key);
  }
  while (thumbCacheBytes + buf.byteLength > MAX_THUMB_CACHE_BYTES && thumbCache.size > 0) {
    const oldestKey = thumbCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = thumbCache.get(oldestKey);
    if (oldest) thumbCacheBytes -= oldest.buf.byteLength;
    thumbCache.delete(oldestKey);
  }
  thumbCache.set(key, { buf, contentType });
  thumbCacheBytes += buf.byteLength;
}

async function resizeToThumbBuffer(input: Buffer) {
  return sharp(input, { failOn: 'none' })
    .rotate()
    .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 76, effort: 1 })
    .toBuffer();
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    const { albumId: albumParam, photoId: photoParam } = await context.params;
    const albumId = parseId(albumParam);
    const photoId = parseId(photoParam);
    if (!albumId || !photoId) {
      return Response.json({ error: 'Invalid media id.', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await prisma.album.findFirst({
      where: { id: albumId, profileId: actor.profile.id },
      select: { id: true },
    });
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const photo = await prisma.albumPhoto.findFirst({
      where: { id: photoId, albumId },
      select: {
        id: true,
        imageUrl: true,
        mimeType: true,
        sourceType: true,
        sourceId: true,
        contentHash: true,
        updatedAt: true,
      },
    });
    if (!photo) {
      return Response.json({ error: 'Media not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const url = new URL(request.url);
    const variant = url.searchParams.get('variant') === 'thumb' ? 'thumb' : 'full';
    const hasVersion = Boolean(url.searchParams.get('v'));
    const etag = makeEtag(photo, variant);
    const cacheControl = buildCacheControl(hasVersion, variant === 'thumb');

    if (request.headers.get('if-none-match') === etag && !request.headers.get('range')) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, 'Cache-Control': cacheControl },
      });
    }

    const isAudio = isPhotoAudio(photo);
    const isVideo = isPhotoVideo(photo);

    if (variant === 'thumb') {
      if (isAudio) {
        return new Response(null, { status: 204, headers: { 'Cache-Control': cacheControl } });
      }

      const memHit = getCachedThumb(etag);
      if (memHit) {
        return new Response(new Uint8Array(memHit.buf), {
          status: 200,
          headers: {
            'Content-Type': memHit.contentType,
            'Content-Length': String(memHit.buf.byteLength),
            'Cache-Control': cacheControl,
            ETag: etag,
            'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      if (photo.sourceType === PhotoSourceType.gdrive && photo.sourceId) {
        const accessToken = await getGoogleDriveAccessTokenForUserOrAny(actor.user.id);
        const thumbUrl = await fetchDriveThumbUrl(photo.sourceId, accessToken);
        if (thumbUrl) {
          const thumbRes = await fetch(thumbUrl, {
            headers: { Authorization: `Bearer ${accessToken}` },
            cache: 'no-store',
          });
          if (thumbRes.ok && thumbRes.body) {
            return new Response(thumbRes.body, {
              status: 200,
              headers: {
                'Content-Type': thumbRes.headers.get('content-type') || 'image/jpeg',
                'Cache-Control': cacheControl,
                ETag: etag,
                'Content-Disposition': 'inline',
              },
            });
          }
        }
        if (isVideo) {
          return new Response(null, { status: 204, headers: { 'Cache-Control': cacheControl } });
        }
        // Fallback: fetch Drive image and shrink via sharp so mobile never downloads raw 10MB for a grid tile.
        const rawRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(photo.sourceId)}?alt=media&supportsAllDrives=true`,
          { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' },
        );
        if (!rawRes.ok) {
          const status = rawRes.status === 404 || rawRes.status === 403 ? rawRes.status : 502;
          return Response.json({ error: 'Unable to load Google Drive media.', errorCode: 'DRIVE_MEDIA_FAILED' }, { status });
        }
        try {
          const rawBuf = Buffer.from(await rawRes.arrayBuffer());
          const resized = await resizeToThumbBuffer(rawBuf);
          setCachedThumb(etag, resized, 'image/webp');
          return new Response(new Uint8Array(resized), {
            status: 200,
            headers: {
              'Content-Type': 'image/webp',
              'Content-Length': String(resized.byteLength),
              'Cache-Control': cacheControl,
              ETag: etag,
              'Content-Disposition': 'inline',
            },
          });
        } catch {
          return Response.json({ error: 'Unable to generate thumbnail.', errorCode: 'THUMB_FAILED' }, { status: 502 });
        }
      }

      if (!photo.imageUrl || !isAllowedRemoteMediaUrl(photo.imageUrl)) {
        return Response.json({ error: 'Media not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
      }

      if (isVideo) {
        const posterUrl = getVideoPosterUrl(photo.imageUrl);
        if (!posterUrl || !isAllowedRemoteMediaUrl(posterUrl)) {
          return new Response(null, { status: 204, headers: { 'Cache-Control': cacheControl } });
        }
        const posterRes = await fetch(posterUrl, { cache: 'no-store' });
        if (!posterRes.ok || !posterRes.body) {
          return new Response(null, { status: 204, headers: { 'Cache-Control': cacheControl } });
        }
        return new Response(posterRes.body, {
          status: 200,
          headers: {
            'Content-Type': posterRes.headers.get('content-type') || 'image/jpeg',
            'Cache-Control': cacheControl,
            ETag: etag,
            'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      const cloudinaryThumb = buildCloudinaryThumbUrl(photo.imageUrl);
      if (cloudinaryThumb && isAllowedRemoteMediaUrl(cloudinaryThumb)) {
        const edgeRes = await fetch(cloudinaryThumb, { cache: 'no-store' });
        if (edgeRes.ok) {
          const edgeBuf = Buffer.from(await edgeRes.arrayBuffer());
          const edgeType = edgeRes.headers.get('content-type') || 'image/webp';
          setCachedThumb(etag, edgeBuf, edgeType);
          return new Response(new Uint8Array(edgeBuf), {
            status: 200,
            headers: {
              'Content-Type': edgeType,
              'Content-Length': String(edgeBuf.byteLength),
              'Cache-Control': cacheControl,
              ETag: etag,
              'Content-Disposition': 'inline',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
      }

      const upstream = await fetch(photo.imageUrl, { cache: 'no-store' });
      if (!upstream.ok) {
        return Response.json({ error: 'Unable to load media.', errorCode: 'MEDIA_FAILED' }, { status: 502 });
      }
      try {
        const rawBuf = Buffer.from(await upstream.arrayBuffer());
        const resized = await resizeToThumbBuffer(rawBuf);
        setCachedThumb(etag, resized, 'image/webp');
        return new Response(new Uint8Array(resized), {
          status: 200,
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': String(resized.byteLength),
            'Cache-Control': cacheControl,
            ETag: etag,
            'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      } catch {
        const retry = await fetch(photo.imageUrl, { cache: 'no-store' });
        if (!retry.ok || !retry.body) {
          return Response.json({ error: 'Unable to load media.', errorCode: 'MEDIA_FAILED' }, { status: 502 });
        }
        const rawType = retry.headers.get('content-type') || photo.mimeType || 'application/octet-stream';
        const unsafe = isUnsafeInlineContentType(rawType);
        return new Response(retry.body, {
          status: 200,
          headers: {
            'Content-Type': unsafe ? 'application/octet-stream' : rawType,
            'Cache-Control': cacheControl,
            ETag: etag,
            'Content-Disposition': unsafe ? 'attachment' : 'inline',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }

    // Full variant (supports HTTP Range for video/audio seeking)
    const rangeHeader = request.headers.get('range');

    if (photo.sourceType === PhotoSourceType.gdrive && photo.sourceId) {
      const accessToken = await getGoogleDriveAccessTokenForUserOrAny(actor.user.id);
      const upstreamHeaders = new Headers({ Authorization: `Bearer ${accessToken}` });
      if (rangeHeader) upstreamHeaders.set('Range', rangeHeader);
      const response = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(photo.sourceId)}?alt=media&supportsAllDrives=true`,
        { headers: upstreamHeaders, cache: 'no-store' },
      );
      if (!response.ok) {
        const status = response.status === 404 || response.status === 403 ? response.status : 502;
        return Response.json({ error: 'Unable to load Google Drive media.', errorCode: 'DRIVE_MEDIA_FAILED' }, { status });
      }
      const headers = new Headers();
      const rawType = response.headers.get('content-type') || photo.mimeType || 'application/octet-stream';
      const unsafe = isUnsafeInlineContentType(rawType);
      headers.set('Content-Type', unsafe ? 'application/octet-stream' : rawType);
      headers.set('Cache-Control', cacheControl);
      headers.set('ETag', etag);
      headers.set('Content-Disposition', unsafe ? 'attachment' : 'inline');
      headers.set('X-Content-Type-Options', 'nosniff');
      const contentLength = response.headers.get('content-length');
      if (contentLength) headers.set('Content-Length', contentLength);
      const acceptRanges = response.headers.get('accept-ranges') || (isVideo || isAudio ? 'bytes' : '');
      if (acceptRanges) headers.set('Accept-Ranges', acceptRanges);
      const contentRange = response.headers.get('content-range');
      if (contentRange) headers.set('Content-Range', contentRange);
      return new Response(response.body, { status: response.status === 206 ? 206 : 200, headers });
    }

    if (!photo.imageUrl || !isAllowedRemoteMediaUrl(photo.imageUrl)) {
      return Response.json({ error: 'Media not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const playableUrl = getPlayableMediaUrl(photo.imageUrl);
    if (!isAllowedRemoteMediaUrl(playableUrl)) {
      return Response.json({ error: 'Media not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }
    const upstreamHeaders = new Headers();
    if (rangeHeader) upstreamHeaders.set('Range', rangeHeader);
    const upstream = await fetch(playableUrl, { headers: upstreamHeaders, cache: 'no-store' });
    if (!upstream.ok || !upstream.body) {
      return Response.json({ error: 'Unable to load media.', errorCode: 'MEDIA_FAILED' }, { status: 502 });
    }
    const headers = new Headers();
    const rawType = upstream.headers.get('content-type') || photo.mimeType || 'application/octet-stream';
    const unsafe = isUnsafeInlineContentType(rawType);
    headers.set('Content-Type', unsafe ? 'application/octet-stream' : rawType);
    headers.set('Cache-Control', cacheControl);
    headers.set('ETag', etag);
    headers.set('Content-Disposition', unsafe ? 'attachment' : 'inline');
    headers.set('X-Content-Type-Options', 'nosniff');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) headers.set('Content-Length', contentLength);
    const acceptRanges = upstream.headers.get('accept-ranges') || (isVideo || isAudio ? 'bytes' : '');
    if (acceptRanges) headers.set('Accept-Ranges', acceptRanges);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) headers.set('Content-Range', contentRange);
    return new Response(upstream.body, { status: upstream.status === 206 ? 206 : 200, headers });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
