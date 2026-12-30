import { getPlayableMediaUrl, isPhotoAudio, isPhotoVideo } from '@/lib/gallery-media';
import { isAllowedRemoteMediaUrl } from '@/lib/mobile/safe-media-url';

export type MobileMediaType = 'photo' | 'video' | 'audio';

export function resolveMobileMediaType(photo: { mimeType?: string | null; imageUrl?: string | null }): MobileMediaType {
  if (isPhotoAudio(photo)) return 'audio';
  if (isPhotoVideo(photo)) return 'video';
  return 'photo';
}

function versionStamp(photo: { contentHash?: string | null; updatedAt?: Date | string | null; id: number }) {
  if (photo.contentHash) return photo.contentHash.slice(0, 12);
  if (photo.updatedAt instanceof Date) return String(photo.updatedAt.getTime());
  if (typeof photo.updatedAt === 'string') return String(new Date(photo.updatedAt).getTime() || photo.id);
  return String(photo.id);
}

export function toMobilePhoto(photo: {
  id: number;
  albumId: number;
  imageUrl?: string | null;
  mimeType: string | null;
  caption: string | null;
  originalFilename?: string | null;
  fileSizeBytes?: number | null;
  dateTaken?: Date | string | null;
  uploadedAt?: Date | string | null;
  sortOrder?: number | null;
  sourceType?: string | null;
  nsfwDetected?: boolean | null;
  blurOverride?: string | null;
  contentHash?: string | null;
  updatedAt?: Date | string | null;
}) {
  const mediaType = resolveMobileMediaType(photo);
  const v = versionStamp(photo);
  const toIso = (value?: Date | string | null) => {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    return value;
  };

  const isGdrive = (photo.sourceType ?? 'upload') === 'gdrive';
  const rawImageUrl = typeof photo.imageUrl === 'string' ? photo.imageUrl.trim() : '';
  const playableDirect =
    !isGdrive && rawImageUrl && isAllowedRemoteMediaUrl(rawImageUrl)
      ? getPlayableMediaUrl(rawImageUrl)
      : null;
  const directMediaUrl =
    playableDirect && isAllowedRemoteMediaUrl(playableDirect) ? playableDirect : null;
  const directThumbUrl =
    directMediaUrl &&
    mediaType === 'photo' &&
    directMediaUrl.includes('res.cloudinary.com') &&
    directMediaUrl.includes('/image/upload/')
      ? directMediaUrl.replace('/image/upload/', '/image/upload/w_512,c_limit,f_webp,q_78/')
      : null;

  return {
    id: photo.id,
    albumId: photo.albumId,
    mimeType: photo.mimeType,
    mediaType,
    caption: photo.caption,
    originalFilename: photo.originalFilename ?? null,
    fileSizeBytes: photo.fileSizeBytes ?? null,
    dateTaken: toIso(photo.dateTaken),
    uploadedAt: toIso(photo.uploadedAt),
    sortOrder: photo.sortOrder ?? 0,
    sourceType: photo.sourceType ?? 'upload',
    nsfwDetected: photo.nsfwDetected === true,
    blurOverride: photo.blurOverride ?? 'auto',
    version: v,
    thumbPath: `/api/mobile/media/${photo.albumId}/${photo.id}?variant=thumb&v=${encodeURIComponent(v)}`,
    mediaPath: `/api/mobile/media/${photo.albumId}/${photo.id}?variant=full&v=${encodeURIComponent(v)}`,
    directThumbUrl,
    directMediaUrl,
  };
}

function normalizeExcludedFolderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim());
}

export function toMobileAlbum(album: {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  isPublished: boolean;
  shareLinkEnabled?: boolean;
  shareToken?: string | null;
  profileLinks?: unknown;
  driveFolderId?: string | null;
  driveFolderName?: string | null;
  driveUploadFolderId?: string | null;
  driveExcludedFolderIds?: unknown;
  unpushedUploadCount?: number;
  coverPhotoId: number | null;
  coverPhoto?: Parameters<typeof toMobilePhoto>[0] | null;
  activityAt?: Date | string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
  mediaCount?: { photos: number; videos: number; audio: number; unpushedUploads?: number };
}) {
  const toIso = (value?: Date | string | null) => {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    return value;
  };

  const driveFolderId = typeof album.driveFolderId === 'string' && album.driveFolderId.trim()
    ? album.driveFolderId.trim()
    : null;
  const rawUnpushed =
    typeof album.unpushedUploadCount === 'number'
      ? album.unpushedUploadCount
      : (album.mediaCount?.unpushedUploads ?? 0);

  return {
    id: album.id,
    name: album.name,
    slug: album.slug,
    description: album.description,
    isPublished: album.isPublished,
    shareLinkEnabled: Boolean(album.shareLinkEnabled),
    shareToken: album.shareLinkEnabled ? (album.shareToken ?? null) : null,
    profileLinks: Array.isArray(album.profileLinks) ? album.profileLinks : [],
    driveFolderId,
    driveFolderName:
      driveFolderId && typeof album.driveFolderName === 'string' && album.driveFolderName.trim()
        ? album.driveFolderName.trim()
        : null,
    driveUploadFolderId:
      driveFolderId && typeof album.driveUploadFolderId === 'string' && album.driveUploadFolderId.trim()
        ? album.driveUploadFolderId.trim()
        : null,
    driveExcludedFolderIds: driveFolderId ? normalizeExcludedFolderIds(album.driveExcludedFolderIds) : [],
    unpushedUploadCount: driveFolderId ? Math.max(0, rawUnpushed) : 0,
    coverPhotoId: album.coverPhotoId,
    coverPhoto: album.coverPhoto ? toMobilePhoto(album.coverPhoto) : null,
    activityAt: toIso(album.activityAt),
    updatedAt: toIso(album.updatedAt),
    createdAt: toIso(album.createdAt),
    mediaCount: {
      photos: album.mediaCount?.photos ?? 0,
      videos: album.mediaCount?.videos ?? 0,
      audio: album.mediaCount?.audio ?? 0,
    },
  };
}
