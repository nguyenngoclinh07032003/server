import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createCloudinaryAttachmentSource } from '../scripts/cloudinary-attachment-source.js';
import { migrateAttachmentMedia } from '../src/modules/uploads/attachment-migration.service.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { isAttachmentKey } from '../src/shared/utils/attachment-media.js';

test('Attachment migration: reads authenticated source images and rejects oversized responses', async () => {
  const source = createCloudinaryAttachmentSource({
    cloudName: 'demo', apiSecret: 'test-secret',
    async fetchImpl(url) {
      assert.match(url, /^https:\/\/res\.cloudinary\.com\/demo\/image\/authenticated\/s--[\w-]{8}--\/v1\/hrmss\/requests\/1\/source\.png$/);
      return new Response(Buffer.from('image bytes'));
    },
  });
  const reference = 'cloudinary:v1/hrmss/requests/1/source.png';
  assert.equal((await source(reference)).toString(), 'image bytes');
  await assert.rejects(source('https://example.test/image.png'), /Unrecognized/);

  const oversizedSource = createCloudinaryAttachmentSource({
    cloudName: 'demo', apiSecret: 'test-secret',
    async fetchImpl() { return new Response(Buffer.alloc(10 * 1024 * 1024 + 1)); },
  });
  await assert.rejects(oversizedSource(reference), /exceeds 10 MB/);
});

async function fixture(t) {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'hrmss-media-migration-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const storage = createImageStorage({ rootDir });
  const rows = [
    { attachment_id: '1', storage_reference: 'cloudinary:v1/hrmss/requests/1/source.png', description: 'Hiện trạng' },
    { attachment_id: '2', storage_reference: 'cloudinary:v1/hrmss/visits/2/source.png' },
  ];
  const pending = () => rows.filter((row) => row.storage_reference.startsWith('cloudinary:'));
  const repository = {
    async listCloudinaryAttachments(afterId) {
      return pending().filter((row) => Number(row.attachment_id) > Number(afterId)).slice(0, 1);
    },
    async countCloudinaryAttachments() { return pending().length; },
    async findAttachmentById(id) { return rows.find((row) => row.attachment_id === id); },
    async replaceAttachmentStorage(row, stored) {
      const current = await this.findAttachmentById(row.attachment_id);
      if (current.storage_reference !== row.storage_reference) return false;
      Object.assign(current, {
        storage_reference: stored.storage_key, mime_type: stored.mime_type, file_size: stored.file_size,
      });
      return true;
    },
  };
  const image = await sharp({
    create: { width: 2400, height: 1200, channels: 3, background: 'blue' },
  }).png().toBuffer();
  return { rootDir, storage, repository, rows, image };
}

test('Attachment migration: moves legacy rows to resized local files and retries only pending rows', async (t) => {
  const { rootDir, storage, repository, rows, image } = await fixture(t);
  const failed = [];
  const download = async (reference) => {
    if (reference.includes('/visits/')) throw new Error('Source unavailable');
    return image;
  };
  const result = await migrateAttachmentMedia({
    repository, storage, download, onFailure: (id) => failed.push(id),
  });
  assert.deepEqual(result, { migrated: 1, failed: 1, remaining: 1 });
  assert.deepEqual(failed, ['2']);
  assert.equal(rows[1].storage_reference, 'cloudinary:v1/hrmss/visits/2/source.png');

  const firstKey = rows[0].storage_reference;
  assert.equal(isAttachmentKey(firstKey), true);
  const file = await readFile(path.join(rootDir, firstKey));
  const { format, width, height } = await sharp(file).metadata();
  assert.deepEqual([format, width, height], ['webp', 1600, 800]);
  assert.equal(rows[0].attachment_id, '1');
  assert.equal(rows[0].description, 'Hiện trạng');
  assert.equal(rows[0].mime_type, 'image/webp');
  assert.equal(rows[0].file_size, file.length);

  const retried = await migrateAttachmentMedia({ repository, storage, download: async () => image });
  assert.deepEqual(retried, { migrated: 1, failed: 0, remaining: 0 });
  assert.equal(rows[0].storage_reference, firstKey);
});

test('Attachment migration: keeps original reference and removes local output if the database update fails', async (t) => {
  const { rootDir, storage, repository, rows, image } = await fixture(t);
  rows.pop();
  repository.replaceAttachmentStorage = async () => { throw new Error('Write failed'); };
  const result = await migrateAttachmentMedia({ repository, storage, download: async () => image });
  assert.deepEqual(result, { migrated: 0, failed: 1, remaining: 1 });
  assert.equal(rows[0].storage_reference, 'cloudinary:v1/hrmss/requests/1/source.png');
  assert.deepEqual(await readdir(path.join(rootDir, 'attachments', 'migrated', '1')), []);
});
