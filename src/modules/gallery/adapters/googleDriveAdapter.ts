import { createHash } from 'node:crypto';

export type ImportedDrivePhoto = {
  sourceId: string;
  imageUrl: string;
  caption?: string;
  dateTaken?: string;
  mimeType?: string;
  /** Prefer Drive metadata sha256 when present (avoids full-file download). */
  contentHash?: string;
};

/** A Drive item that was listed for import but could not be read. */
export type SkippedDriveMedia = {
  sourceId: string;
  caption?: string;
  reason: string;
};

export type DriveMediaListing = {
  media: ImportedDrivePhoto[];
  skipped: SkippedDriveMedia[];
};

export type GoogleDriveFolderEntry = {
  id: string;
  name: string;
  parentId: string | null;
  mediaCount: number | null;
  modifiedTime: string | null;
};

export type GoogleDriveFolderContext = {
  currentFolder: GoogleDriveFolderEntry | null;
  breadcrumbs: Array<{ id: string; name: string }>;
  folders: GoogleDriveFolderEntry[];
  files: GoogleDriveMediaPreviewEntry[];
  nextPreviewPageToken: string | null;
};

export type GoogleDriveMediaPreviewEntry = {
  id: string;
  name: string;
  mimeType: string;
  previewUrl: string;
  kind: 'image' | 'video';
};

type GoogleErrorPayload = {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{
      reason?: string;
      message?: string;
    }>;
  };
};

type GoogleFileResponse = {
  id: string;
  name: string;
  mimeType: string;
  trashed?: boolean;
  parents?: string[];
  modifiedTime?: string;
  imageMediaMetadata?: {
    time?: string;
  };
  createdTime?: string;
  sha256Checksum?: string;
  md5Checksum?: string;
};

function normalizeDriveSha256Checksum(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(normalized) ? normalized : undefined;
}

function toImportedDrivePhoto(file: GoogleFileResponse): ImportedDrivePhoto {
  return {
    sourceId: file.id,
    imageUrl: `https://drive.google.com/thumbnail?id=${encodeURIComponent(file.id)}&sz=w2000`,
    caption: file.name,
    dateTaken: file.imageMediaMetadata?.time || file.createdTime,
    mimeType: file.mimeType,
    contentHash: normalizeDriveSha256Checksum(file.sha256Checksum),
  };
}

type GoogleFilesListResponse = {
  files?: GoogleFileResponse[];
  nextPageToken?: string;
};

const ALLOWED_MEDIA_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const PREVIEW_MIME_PREFIXES = ['image/', 'video/'];
const GOOGLE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

function describeUnreadableDriveFile(status: number): string {
  if (status === 404) {
    return 'This Google Drive file was not found.';
  }
  if (status === 403) {
    return 'The connected Google account does not have permission to read this file.';
  }
  if (status === 401) {
    return 'Google Drive access expired. Reconnect and try again.';
  }
  return `Unable to read this Google Drive file (HTTP ${status}).`;
}

async function createGoogleDriveRequestError(response: Response) {
  const text = await response.text();
  let payload: GoogleErrorPayload | null = null;

  try {
    payload = text ? (JSON.parse(text) as GoogleErrorPayload) : null;
  } catch {
    payload = null;
  }

  const googleMessage = payload?.error?.message?.trim();
  const googleReasons = (payload?.error?.errors ?? []).map((entry) => entry.reason).filter(Boolean);

  if (
    response.status === 403 &&
    (googleReasons.includes('accessNotConfigured') ||
      payload?.error?.status === 'PERMISSION_DENIED' ||
      /Drive API has not been used|SERVICE_DISABLED/i.test(googleMessage ?? ''))
  ) {
    return new Error('Google Drive API is not enabled for this Google Cloud project. Enable the Drive API and try again in a few minutes.');
  }

  if (response.status === 404) {
    return new Error('Google Drive folder not found, or the connected Google account does not have access to it.');
  }

  if (response.status === 403) {
    return new Error('The connected Google account does not have permission to read that Google Drive folder.');
  }

  if (googleMessage) {
    return new Error(`Google Drive error: ${googleMessage}`);
  }

  return new Error('Failed to load photos from Google Drive folder.');
}

export class GoogleDriveAdapter {
  private async fetchFilesList(args: { accessToken: string; params: URLSearchParams }) {
    const response = await fetch(`https://www.googleapis.com/drive/v3/files?${args.params.toString()}`, {
      headers: {
        Authorization: `Bearer ${args.accessToken}`,
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    return (await response.json()) as GoogleFilesListResponse;
  }

  private async getFolderInfo(args: { accessToken: string; folderId: string }): Promise<GoogleDriveFolderEntry> {
    const params = new URLSearchParams({
      fields: 'id,name,mimeType,parents,modifiedTime',
      supportsAllDrives: 'true',
    });

    const response = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(args.folderId)}?${params.toString()}`,
      {
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
        },
        cache: 'no-store',
      },
    );

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    const folder = (await response.json()) as GoogleFileResponse;
    if (!folder?.id || folder.mimeType !== GOOGLE_FOLDER_MIME_TYPE) {
      throw new Error('Google Drive folder not found, or the connected Google account does not have access to it.');
    }

    return {
      id: folder.id,
      name: folder.name || 'Untitled folder',
      parentId: Array.isArray(folder.parents) && folder.parents.length > 0 ? folder.parents[0] : null,
      mediaCount: null,
      modifiedTime: typeof folder.modifiedTime === 'string' ? folder.modifiedTime : null,
    };
  }

  async listFolders(args: {
    accessToken: string;
    parentId?: string | null;
    sort?: 'recent' | 'name';
  }): Promise<GoogleDriveFolderEntry[]> {
    const parentId = args.parentId || 'root';
    const sortMode = args.sort === 'name' ? 'name' : 'recent';
    const orderBy = sortMode === 'name' ? 'name_natural' : 'modifiedTime desc,name_natural';
    const params = new URLSearchParams({
      q: `'${parentId}' in parents and trashed = false and mimeType = '${GOOGLE_FOLDER_MIME_TYPE}'`,
      pageSize: '100',
      fields: 'files(id,name,mimeType,parents,modifiedTime)',
      orderBy,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });

    const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
    const files = Array.isArray(data.files) ? data.files : [];

    return files
      .filter((file) => file?.id && file?.mimeType === GOOGLE_FOLDER_MIME_TYPE)
      .map((file) => ({
        id: file.id,
        name: file.name || 'Untitled folder',
        parentId: Array.isArray(file.parents) && file.parents.length > 0 ? file.parents[0] : null,
        mediaCount: null,
        modifiedTime: typeof file.modifiedTime === 'string' ? file.modifiedTime : null,
      }));
  }

  async getFolderMediaCount(args: { accessToken: string; folderId: string }): Promise<number> {
    let total = 0;
    let pageToken: string | null = null;

    do {
      const params = new URLSearchParams({
        q: `'${args.folderId}' in parents and trashed = false and (mimeType contains 'image/' or mimeType contains 'video/')`,
        pageSize: '1000',
        fields: 'files(id),nextPageToken',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });

      if (pageToken) {
        params.set('pageToken', pageToken);
      }

      const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
      total += Array.isArray(data.files) ? data.files.length : 0;
      pageToken = data.nextPageToken || null;
    } while (pageToken);

    return total;
  }

  async listFolderPreviewFiles(args: {
    accessToken: string;
    parentId?: string | null;
    limit?: number;
    pageToken?: string | null;
    includeAll?: boolean;
    sort?: 'recent' | 'name';
  }): Promise<{ files: GoogleDriveMediaPreviewEntry[]; nextPageToken: string | null }> {
    const parentId = args.parentId || 'root';
    const previewLimit = Math.max(1, Math.min(100, args.limit ?? 50));
    const sortMode = args.sort === 'name' ? 'name' : 'recent';
    const orderBy = sortMode === 'name' ? 'name_natural' : 'modifiedTime desc,name_natural';
    const mapPreviewFile = (file: GoogleFileResponse): GoogleDriveMediaPreviewEntry => ({
      id: file.id,
      name: file.name || 'Untitled media',
      mimeType: file.mimeType,
      previewUrl: `/api/admin/integrations/google-drive/files/${encodeURIComponent(file.id)}`,
      kind: file.mimeType.startsWith('video/') ? 'video' : 'image',
    });

    if (args.includeAll) {
      const aggregated: GoogleDriveMediaPreviewEntry[] = [];
      let pageToken = args.pageToken ?? null;
      let safetyCounter = 0;

      do {
        const params = new URLSearchParams({
          q: `'${parentId}' in parents and trashed = false and (mimeType contains 'image/' or mimeType contains 'video/')`,
          pageSize: '1000',
          fields: 'files(id,name,mimeType),nextPageToken',
          orderBy,
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });

        if (pageToken) {
          params.set('pageToken', pageToken);
        }

        const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
        const files = Array.isArray(data.files) ? data.files : [];
        aggregated.push(
          ...files
            .filter((file) => file?.id && typeof file?.mimeType === 'string' && PREVIEW_MIME_PREFIXES.some((prefix) => file.mimeType.startsWith(prefix)))
            .map(mapPreviewFile),
        );

        pageToken = data.nextPageToken || null;
        safetyCounter += 1;
      } while (pageToken && safetyCounter < 100);

      return {
        files: aggregated,
        nextPageToken: null,
      };
    }

    const params = new URLSearchParams({
      q: `'${parentId}' in parents and trashed = false and (mimeType contains 'image/' or mimeType contains 'video/')`,
      pageSize: String(previewLimit),
      fields: 'files(id,name,mimeType)',
      orderBy,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });

    if (args.pageToken) {
      params.set('pageToken', args.pageToken);
    }

    const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
    const files = Array.isArray(data.files) ? data.files : [];

    return {
      files: files
        .filter((file) => file?.id && typeof file?.mimeType === 'string' && PREVIEW_MIME_PREFIXES.some((prefix) => file.mimeType.startsWith(prefix)))
        .map(mapPreviewFile),
      nextPageToken: data.nextPageToken || null,
    };
  }

  async getFolderContext(args: {
    accessToken: string;
    parentId?: string | null;
    previewPageToken?: string | null;
    previewLimit?: number;
    folderSort?: 'recent' | 'name';
    includeAllPreviews?: boolean;
  }): Promise<GoogleDriveFolderContext> {
    const breadcrumbs: Array<{ id: string; name: string }> = [{ id: 'root', name: 'My Drive' }];
    let currentFolder: GoogleDriveFolderEntry | null = null;

    if (args.parentId && args.parentId !== 'root') {
      const chain: GoogleDriveFolderEntry[] = [];
      const visited = new Set<string>();
      let cursorId: string | null = args.parentId;

      while (cursorId && cursorId !== 'root' && !visited.has(cursorId)) {
        visited.add(cursorId);
        const folder = await this.getFolderInfo({
          accessToken: args.accessToken,
          folderId: cursorId,
        });
        chain.unshift(folder);
        cursorId = folder.parentId;
      }

      currentFolder = chain[chain.length - 1] ?? null;
      breadcrumbs.push(...chain.map((folder) => ({ id: folder.id, name: folder.name })));
      if (currentFolder) {
        currentFolder = {
          ...currentFolder,
          mediaCount: await this.getFolderMediaCount({
            accessToken: args.accessToken,
            folderId: currentFolder.id,
          }),
        };
      }
    }

    const folders = await this.listFolders({
      accessToken: args.accessToken,
      parentId: args.parentId,
      sort: args.folderSort,
    });
    const preview = await this.listFolderPreviewFiles({
      accessToken: args.accessToken,
      parentId: args.parentId,
      limit: args.previewLimit,
      pageToken: args.previewPageToken,
      includeAll: args.includeAllPreviews,
      sort: args.folderSort,
    });

    return {
      currentFolder,
      breadcrumbs,
      folders,
      files: preview.files,
      nextPreviewPageToken: preview.nextPageToken,
    };
  }

  async listFolderMediaIds(args: {
    accessToken: string;
    folderId: string;
    excludedFolderIds?: string[];
    mediaTypeFilter?: 'all' | 'images' | 'videos';
  }): Promise<string[]> {
    const mediaTypeFilter = args.mediaTypeFilter || 'all';
    const allowedMimePrefixes =
      mediaTypeFilter === 'images'
        ? ['image/']
        : mediaTypeFilter === 'videos'
          ? ['video/']
          : ['image/', 'video/'];
    const excluded = new Set(
      (args.excludedFolderIds ?? [])
        .map((id) => id.trim())
        .filter((id) => Boolean(id) && id !== args.folderId),
    );

    const queue: string[] = [args.folderId];
    const visited = new Set<string>();
    const fileIds: string[] = [];

    while (queue.length > 0) {
      const folderId = queue.shift();
      if (!folderId || visited.has(folderId) || excluded.has(folderId)) {
        continue;
      }

      visited.add(folderId);

      let pageToken: string | null = null;
      do {
        const mediaQueryPart =
          mediaTypeFilter === 'images'
            ? "mimeType contains 'image/'"
            : mediaTypeFilter === 'videos'
              ? "mimeType contains 'video/'"
              : "(mimeType contains 'image/' or mimeType contains 'video/')";
        const query = `'${folderId}' in parents and trashed = false and (mimeType = '${GOOGLE_FOLDER_MIME_TYPE}' or ${mediaQueryPart})`;
        const params = new URLSearchParams({
          q: query,
          pageSize: '1000',
          fields: 'files(id,mimeType),nextPageToken',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });

        if (pageToken) {
          params.set('pageToken', pageToken);
        }

        const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
        const files = Array.isArray(data.files) ? data.files : [];
        for (const file of files) {
          if (!file?.id || typeof file?.mimeType !== 'string') {
            continue;
          }

          if (file.mimeType === GOOGLE_FOLDER_MIME_TYPE) {
            if (!excluded.has(file.id)) {
              queue.push(file.id);
            }
            continue;
          }

          if (!allowedMimePrefixes.some((prefix) => file.mimeType.startsWith(prefix))) {
            continue;
          }

          fileIds.push(file.id);
        }

        pageToken = data.nextPageToken || null;
      } while (pageToken);
    }

    return fileIds;
  }

  async listFolderMedia(args: {
    accessToken: string;
    folderId: string;
    selectedFileIds?: string[];
    excludedFolderIds?: string[];
    mediaTypeFilter?: 'all' | 'images' | 'videos';
  }): Promise<DriveMediaListing> {
    const selectedIds = Array.isArray(args.selectedFileIds)
      ? Array.from(new Set(args.selectedFileIds.filter(Boolean)))
      : [];
    const mediaTypeFilter = args.mediaTypeFilter || 'all';
    const allowedMimePrefixes =
      mediaTypeFilter === 'images'
        ? ['image/']
        : mediaTypeFilter === 'videos'
          ? ['video/']
          : ['image/', 'video/'];
    const excluded = new Set(
      (args.excludedFolderIds ?? [])
        .map((id) => id.trim())
        .filter((id) => Boolean(id) && id !== args.folderId),
    );

    if (selectedIds.length > 0) {
      const media: ImportedDrivePhoto[] = [];
      const skipped: SkippedDriveMedia[] = [];
      for (const fileId of selectedIds) {
        const params = new URLSearchParams({
          fields: 'id,name,mimeType,trashed,imageMediaMetadata(time),createdTime,sha256Checksum',
          supportsAllDrives: 'true',
        });

        const response = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${args.accessToken}`,
            },
            cache: 'no-store',
          },
        );

        if (!response.ok) {
          skipped.push({
            sourceId: fileId,
            reason: describeUnreadableDriveFile(response.status),
          });
          continue;
        }

        const file = (await response.json()) as GoogleFileResponse;
        if (!file?.id || file.trashed || typeof file.mimeType !== 'string') {
          skipped.push({
            sourceId: fileId,
            caption: file?.name,
            reason: file?.trashed
              ? 'This file is in the Google Drive trash.'
              : 'This Google Drive file is no longer available.',
          });
          continue;
        }
        if (!allowedMimePrefixes.some((prefix) => file.mimeType.startsWith(prefix))) {
          skipped.push({
            sourceId: fileId,
            caption: file.name,
            reason: `Unsupported file type for this import (${file.mimeType}).`,
          });
          continue;
        }

        media.push(toImportedDrivePhoto(file));
      }

      return { media, skipped };
    }

    const queue: string[] = [args.folderId];
    const visited = new Set<string>();
    const media: ImportedDrivePhoto[] = [];

    while (queue.length > 0) {
      const folderId = queue.shift();
      if (!folderId || visited.has(folderId)) {
        continue;
      }

      visited.add(folderId);

      let pageToken: string | null = null;
      do {
        const mediaQueryPart =
          mediaTypeFilter === 'images'
            ? "mimeType contains 'image/'"
            : mediaTypeFilter === 'videos'
              ? "mimeType contains 'video/'"
              : "(mimeType contains 'image/' or mimeType contains 'video/')";
        const query = `'${folderId}' in parents and trashed = false and (mimeType = '${GOOGLE_FOLDER_MIME_TYPE}' or ${mediaQueryPart})`;
        const params = new URLSearchParams({
          q: query,
          pageSize: '1000',
          fields: 'files(id,name,mimeType,imageMediaMetadata(time),createdTime,sha256Checksum),nextPageToken',
          orderBy: 'createdTime desc,name_natural',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });

        if (pageToken) {
          params.set('pageToken', pageToken);
        }

        const data = await this.fetchFilesList({ accessToken: args.accessToken, params });
        const files = Array.isArray(data.files) ? data.files : [];
        for (const file of files) {
          if (!file?.id || typeof file?.mimeType !== 'string') {
            continue;
          }

          if (file.mimeType === GOOGLE_FOLDER_MIME_TYPE) {
            if (!excluded.has(file.id)) {
              queue.push(file.id);
            }
            continue;
          }

          if (!allowedMimePrefixes.some((prefix) => file.mimeType.startsWith(prefix))) {
            continue;
          }

          media.push(toImportedDrivePhoto(file));
        }

        pageToken = data.nextPageToken || null;
      } while (pageToken);
    }

    return { media, skipped: [] };
  }

  async getFileContentHash(args: { accessToken: string; fileId: string }): Promise<string> {
    const metaParams = new URLSearchParams({
      fields: 'id,sha256Checksum',
      supportsAllDrives: 'true',
    });
    const metaResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(args.fileId)}?${metaParams.toString()}`,
      {
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
        },
        cache: 'no-store',
      },
    );

    if (metaResponse.ok) {
      const meta = (await metaResponse.json()) as GoogleFileResponse;
      const fromMeta = normalizeDriveSha256Checksum(meta?.sha256Checksum);
      if (fromMeta) {
        return fromMeta;
      }
    } else if (metaResponse.status !== 404) {
      // Fall through to media download for transient/partial metadata failures.
    } else {
      throw await createGoogleDriveRequestError(metaResponse);
    }

    const response = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(args.fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
        },
        cache: 'no-store',
      },
    );

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    if (!response.body) {
      throw new Error('Failed to load file content from Google Drive.');
    }

    const reader = response.body.getReader();
    const hash = createHash('sha256');

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        hash.update(value);
      }
    } finally {
      reader.releaseLock();
    }

    return hash.digest('hex');
  }

  async verifyFolderHierarchy(args: {
    accessToken: string;
    rootFolderId: string;
    targetFolderId?: string | null;
  }): Promise<{ rootFolder: GoogleDriveFolderEntry; targetFolder: GoogleDriveFolderEntry }> {
    const rootFolder = await this.getFolderInfo({
      accessToken: args.accessToken,
      folderId: args.rootFolderId,
    });

    if (!args.targetFolderId || args.targetFolderId === args.rootFolderId) {
      return { rootFolder, targetFolder: rootFolder };
    }

    const targetFolder = await this.getFolderInfo({
      accessToken: args.accessToken,
      folderId: args.targetFolderId,
    });

    let cursorParentId = targetFolder.parentId;
    let hops = 0;
    const seen = new Set<string>([targetFolder.id]);
    while (cursorParentId && hops < 8) {
      if (cursorParentId === rootFolder.id) {
        return { rootFolder, targetFolder };
      }
      if (seen.has(cursorParentId)) break;
      seen.add(cursorParentId);
      const parentInfo = await this.getFolderInfo({
        accessToken: args.accessToken,
        folderId: cursorParentId,
      });
      cursorParentId = parentInfo.parentId;
      hops += 1;
    }

    throw new Error('Target upload subfolder must be inside the album’s linked Google Drive folder.');
  }

  async createSubfolder(args: {
    accessToken: string;
    parentFolderId?: string | null;
    name: string;
  }): Promise<GoogleDriveFolderEntry> {
    const cleanName = args.name.trim().slice(0, 180);
    if (!cleanName) {
      throw new Error('Folder name is required.');
    }

    if (args.parentFolderId) {
      await this.getFolderInfo({ accessToken: args.accessToken, folderId: args.parentFolderId });
    }

    const response = await fetch(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,mimeType,parents,modifiedTime',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({
          name: cleanName,
          mimeType: GOOGLE_FOLDER_MIME_TYPE,
          ...(args.parentFolderId ? { parents: [args.parentFolderId] } : {}),
        }),
        cache: 'no-store',
      },
    );

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    const folder = (await response.json()) as GoogleFileResponse;
    return {
      id: folder.id,
      name: folder.name || cleanName,
      parentId:
        Array.isArray(folder.parents) && folder.parents.length > 0
          ? folder.parents[0]
          : (args.parentFolderId ?? null),
      mediaCount: 0,
      modifiedTime: typeof folder.modifiedTime === 'string' ? folder.modifiedTime : null,
    };
  }

  async listFolderChecksumMap(args: {
    accessToken: string;
    folderId: string;
    excludedFolderIds?: string[];
  }): Promise<Map<string, ImportedDrivePhoto>> {
    const listing = await this.listFolderMedia({
      accessToken: args.accessToken,
      folderId: args.folderId,
      excludedFolderIds: args.excludedFolderIds,
      mediaTypeFilter: 'all',
    });

    const map = new Map<string, ImportedDrivePhoto>();
    for (const item of listing.media) {
      if (item.contentHash && !map.has(item.contentHash)) {
        map.set(item.contentHash, item);
      }
    }
    return map;
  }

  async createResumableUploadSession(args: {
    accessToken: string;
    folderId: string;
    filename: string;
    mimeType: string;
    sizeBytes?: number;
  }): Promise<{ uploadUrl: string; targetFolderId: string }> {
    const safeName =
      (args.filename || 'upload').replace(/[\r\n\0]/g, '').trim().slice(0, 240) || 'upload';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${args.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': args.mimeType,
    };
    if (typeof args.sizeBytes === 'number' && Number.isFinite(args.sizeBytes) && args.sizeBytes > 0) {
      headers['X-Upload-Content-Length'] = String(Math.trunc(args.sizeBytes));
    }

    const response = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,parents,size,sha256Checksum,createdTime,imageMediaMetadata(time)',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: safeName,
          parents: [args.folderId],
        }),
        cache: 'no-store',
      },
    );

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    const uploadUrl = response.headers.get('location')?.trim();
    if (!uploadUrl || !uploadUrl.startsWith('https://www.googleapis.com/upload/drive/')) {
      throw new Error('Google Drive did not return a valid resumable upload URL.');
    }

    return { uploadUrl, targetFolderId: args.folderId };
  }

  async uploadBufferToFolder(args: {
    accessToken: string;
    folderId: string;
    filename: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<ImportedDrivePhoto & { sizeBytes: number | null }> {
    const session = await this.createResumableUploadSession({
      accessToken: args.accessToken,
      folderId: args.folderId,
      filename: args.filename,
      mimeType: args.mimeType,
      sizeBytes: args.buffer.byteLength,
    });

    const putResponse = await fetch(session.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': args.mimeType,
        'Content-Length': String(args.buffer.byteLength),
      },
      body: new Uint8Array(args.buffer),
      cache: 'no-store',
    });

    if (!putResponse.ok) {
      throw await createGoogleDriveRequestError(putResponse);
    }

    const uploaded = (await putResponse.json()) as GoogleFileResponse & { size?: string };
    if (!uploaded?.id) {
      throw new Error('Google Drive upload completed without a file ID.');
    }

    return this.verifyUploadedFileInFolder({
      accessToken: args.accessToken,
      fileId: uploaded.id,
      expectedParentId: args.folderId,
    });
  }

  async verifyUploadedFileInFolder(args: {
    accessToken: string;
    fileId: string;
    expectedParentId: string;
  }): Promise<ImportedDrivePhoto & { sizeBytes: number | null }> {
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(args.fileId.trim())) {
      throw new Error('Invalid Google Drive file ID.');
    }

    const params = new URLSearchParams({
      fields: 'id,name,mimeType,trashed,parents,size,sha256Checksum,createdTime,imageMediaMetadata(time)',
      supportsAllDrives: 'true',
    });

    const response = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(args.fileId.trim())}?${params.toString()}`,
      {
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
        },
        cache: 'no-store',
      },
    );

    if (!response.ok) {
      throw await createGoogleDriveRequestError(response);
    }

    const file = (await response.json()) as GoogleFileResponse & { size?: string };
    if (!file?.id || file.trashed) {
      throw new Error('Uploaded Google Drive file is missing or in trash.');
    }

    const parents = Array.isArray(file.parents) ? file.parents : [];
    if (!parents.includes(args.expectedParentId)) {
      throw new Error('Uploaded Google Drive file does not belong to the album’s linked folder.');
    }

    if (
      typeof file.mimeType !== 'string' ||
      !ALLOWED_MEDIA_MIME_PREFIXES.some((prefix) => file.mimeType.startsWith(prefix))
    ) {
      throw new Error(`Unsupported media MIME type in Google Drive (${file.mimeType || 'unknown'}).`);
    }

    const contentHash =
      normalizeDriveSha256Checksum(file.sha256Checksum) ||
      (await this.getFileContentHash({ accessToken: args.accessToken, fileId: file.id }));
    const parsedSize = typeof file.size === 'string' ? Number.parseInt(file.size, 10) : Number.NaN;

    return {
      ...toImportedDrivePhoto({ ...file, sha256Checksum: contentHash }),
      contentHash,
      sizeBytes: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : null,
    };
  }

  /**
   * Best-effort read of SocioDL's `.sociodl_links.json` inside a Drive folder
   * (or up to 2 ancestor parent folders, e.g. when importing a subfolder like `sexy/`)
   * so imported albums automatically populate `profileLinks` without importing parent media.
   */
  async readSocioDlLinks(args: {
    accessToken: string;
    folderId: string;
  }): Promise<Array<{ platform: 'instagram' | 'facebook' | 'tiktok' | 'youtube' | 'x' | 'linkedin' | 'website' | 'other'; url: string }>> {
    const allowedPlatforms = new Set([
      'instagram',
      'facebook',
      'tiktok',
      'youtube',
      'x',
      'linkedin',
      'website',
      'other',
    ]);
    try {
      let currentFolderId: string | null = args.folderId.trim();
      let fileId: string | undefined;
      const visited = new Set<string>();

      for (let depth = 0; depth <= 2 && currentFolderId; depth += 1) {
        if (visited.has(currentFolderId)) break;
        visited.add(currentFolderId);

        const safeFolderId = currentFolderId.replace(/'/g, "\\'");
        const params = new URLSearchParams({
          q: `'${safeFolderId}' in parents and name = '.sociodl_links.json' and trashed = false`,
          fields: 'files(id,name)',
          pageSize: '1',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        const listData = await this.fetchFilesList({ accessToken: args.accessToken, params });
        if (listData.files?.[0]?.id) {
          fileId = listData.files[0].id;
          break;
        }

        if (depth >= 2) break;

        // Walk up one parent folder to look for `.sociodl_links.json`
        const metaParams = new URLSearchParams({
          fields: 'parents',
          supportsAllDrives: 'true',
        });
        const metaRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(currentFolderId)}?${metaParams.toString()}`,
          {
            headers: { Authorization: `Bearer ${args.accessToken}` },
            cache: 'no-store',
          },
        );
        if (!metaRes.ok) break;
        const meta = (await metaRes.json()) as { parents?: unknown };
        const nextParent =
          Array.isArray(meta.parents) && typeof meta.parents[0] === 'string' && meta.parents[0].trim()
            ? meta.parents[0].trim()
            : null;
        currentFolderId = nextParent;
      }

      if (!fileId) {
        return [];
      }

      const contentRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${args.accessToken}` },
          cache: 'no-store',
        },
      );
      if (!contentRes.ok) {
        return [];
      }
      const raw = (await contentRes.json()) as { profileLinks?: unknown };
      const items = Array.isArray(raw?.profileLinks) ? raw.profileLinks : [];
      const out: Array<{
        platform: 'instagram' | 'facebook' | 'tiktok' | 'youtube' | 'x' | 'linkedin' | 'website' | 'other';
        url: string;
      }> = [];
      const seen = new Set<string>();
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { platform?: unknown; url?: unknown };
        const url = typeof rec.url === 'string' ? rec.url.trim() : '';
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const norm = url.replace(/\/+$/, '').toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        const rawPlat = typeof rec.platform === 'string' ? rec.platform.trim().toLowerCase() : 'website';
        const platform = (allowedPlatforms.has(rawPlat) ? rawPlat : 'website') as
          | 'instagram'
          | 'facebook'
          | 'tiktok'
          | 'youtube'
          | 'x'
          | 'linkedin'
          | 'website'
          | 'other';
        out.push({ platform, url });
        if (out.length >= 12) break;
      }
      return out;
    } catch {
      return [];
    }
  }
}
