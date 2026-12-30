import assert from 'node:assert/strict';
import test from 'node:test';

// Minimal mock check for Google Drive scope + subfolder BFS exclusion + folder hierarchy + post-upload verification
const FOLDER_MIME = 'application/vnd.google-apps.folder';

test('Google Drive write scope detection rejects drive.readonly and accepts drive', async () => {
  const { hasGoogleDriveWriteScope } = await import('../lib/auth/google-drive-scope.ts');
  assert.equal(
    hasGoogleDriveWriteScope('openid email profile https://www.googleapis.com/auth/drive.readonly'),
    false,
  );
  assert.equal(
    hasGoogleDriveWriteScope('openid email profile https://www.googleapis.com/auth/drive'),
    true,
  );
  assert.equal(hasGoogleDriveWriteScope(null), false);
});

test('GoogleDriveAdapter skips excluded SocioDL subfolders and enforces upload parent boundary', async () => {
  const { GoogleDriveAdapter } = await import('../src/modules/gallery/adapters/googleDriveAdapter.ts');
  const adapter = new GoogleDriveAdapter();

  const originalFetch = globalThis.fetch;
  try {
    const fakeTree = {
      root_charm: [
        { id: 'sub_ig', name: 'instagram', mimeType: FOLDER_MIME },
        { id: 'sub_noperson', name: 'no_person', mimeType: FOLDER_MIME },
        { id: 'sub_sexy', name: 'sexy', mimeType: FOLDER_MIME },
      ],
      sub_ig: [{ id: 'img_ig_1', name: 'ig1.jpg', mimeType: 'image/jpeg' }],
      sub_noperson: [
        { id: 'sub_noperson_nested', name: 'nested', mimeType: FOLDER_MIME },
        { id: 'img_skip_1', name: 'bg.jpg', mimeType: 'image/jpeg' },
      ],
      sub_noperson_nested: [{ id: 'img_skip_2', name: 'bg2.jpg', mimeType: 'image/jpeg' }],
      sub_sexy: [{ id: 'vid_sexy_1', name: 'clip.mp4', mimeType: 'video/mp4' }],
    };

    const folderMeta = {
      root_charm: { id: 'root_charm', name: 'charmmanicio', mimeType: FOLDER_MIME, parents: ['sociodl'] },
      sub_ig: { id: 'sub_ig', name: 'instagram', mimeType: FOLDER_MIME, parents: ['root_charm'] },
      outside_folder: { id: 'outside_folder', name: 'other', mimeType: FOLDER_MIME, parents: ['unrelated'] },
      unrelated: { id: 'unrelated', name: 'unrelated', mimeType: FOLDER_MIME, parents: [] },
    };

    const uploadedFiles = {
      valid_file_1: {
        id: 'valid_file_1',
        name: 'phone_shot.jpg',
        mimeType: 'image/jpeg',
        trashed: false,
        parents: ['root_charm'],
        size: '1048576',
        sha256Checksum: 'a'.repeat(64),
      },
      spoofed_parent_file: {
        id: 'spoofed_parent_file',
        name: 'secret.jpg',
        mimeType: 'image/jpeg',
        trashed: false,
        parents: ['outside_folder'],
        size: '1024',
        sha256Checksum: 'b'.repeat(64),
      },
      html_file: {
        id: 'html_file',
        name: 'evil.html',
        mimeType: 'text/html',
        trashed: false,
        parents: ['root_charm'],
        size: '512',
        sha256Checksum: 'c'.repeat(64),
      },
    };

    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.pathname === '/drive/v3/files') {
        const q = url.searchParams.get('q') || '';
        const match = q.match(/^'([^']+)' in parents/);
        const parentId = match ? match[1] : '';
        const files = fakeTree[parentId] || [];
        return new Response(JSON.stringify({ files }), { status: 200 });
      }

      const fileMatch = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (fileMatch) {
        const id = decodeURIComponent(fileMatch[1]);
        const hit = folderMeta[id] || uploadedFiles[id];
        if (!hit) return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
        return new Response(JSON.stringify(hit), { status: 200 });
      }

      return new Response('Unhandled URL', { status: 500 });
    };

    // 1. Recursive listing with sub_noperson excluded skips both sub_noperson and its nested folder
    const includedIds = await adapter.listFolderMediaIds({
      accessToken: 'fake_token',
      folderId: 'root_charm',
      excludedFolderIds: ['sub_noperson'],
      mediaTypeFilter: 'all',
    });
    assert.deepEqual(includedIds, ['img_ig_1', 'vid_sexy_1']);

    // 2. Folder hierarchy boundary check passes for child subfolder and rejects outside folder
    const validHierarchy = await adapter.verifyFolderHierarchy({
      accessToken: 'fake_token',
      rootFolderId: 'root_charm',
      targetFolderId: 'sub_ig',
    });
    assert.equal(validHierarchy.targetFolder.id, 'sub_ig');

    await assert.rejects(
      () =>
        adapter.verifyFolderHierarchy({
          accessToken: 'fake_token',
          rootFolderId: 'root_charm',
          targetFolderId: 'outside_folder',
        }),
      /must be inside the album’s linked Google Drive folder/,
    );

    // 3. Post-upload verification checks parent folder & media MIME allowlist
    const verified = await adapter.verifyUploadedFileInFolder({
      accessToken: 'fake_token',
      fileId: 'valid_file_1',
      expectedParentId: 'root_charm',
    });
    assert.equal(verified.sourceId, 'valid_file_1');
    assert.equal(verified.contentHash, 'a'.repeat(64));

    await assert.rejects(
      () =>
        adapter.verifyUploadedFileInFolder({
          accessToken: 'fake_token',
          fileId: 'spoofed_parent_file',
          expectedParentId: 'root_charm',
        }),
      /does not belong to the album’s linked folder/,
    );

    await assert.rejects(
      () =>
        adapter.verifyUploadedFileInFolder({
          accessToken: 'fake_token',
          fileId: 'html_file',
          expectedParentId: 'root_charm',
        }),
      /Unsupported media MIME type/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
