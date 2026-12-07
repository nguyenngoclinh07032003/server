import { createHash } from 'node:crypto';

const SOURCE_REFERENCE = /^cloudinary:v(\d+)\/([A-Za-z0-9_\-/]+)\.([a-z0-9]+)$/;
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

// Read-only access to the authenticated assets created before VPS storage.
export function createCloudinaryAttachmentSource({ cloudName, apiSecret, fetchImpl = globalThis.fetch }) {
  if (!/^[a-z0-9_-]+$/i.test(cloudName ?? '') || !apiSecret) {
    throw new Error('Set CLOUDINARY_CLOUD_NAME and CLOUDINARY_API_SECRET for the migration.');
  }

  return async (reference) => {
    const match = SOURCE_REFERENCE.exec(reference);
    if (!match) throw new Error('Unrecognized Cloudinary reference.');
    const [, version, publicId, format] = match;
    const filename = `${publicId}.${format}`;
    const signature = createHash('sha1').update(filename + apiSecret).digest('base64url').slice(0, 8);
    const encoded = filename.split('/').map(encodeURIComponent).join('/');
    const url = `https://res.cloudinary.com/${cloudName}/image/authenticated/s--${signature}--/v${version}/${encoded}`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Source download failed (HTTP ${response.status}).`);
    }

    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_SOURCE_BYTES) throw new Error('Source image exceeds 10 MB.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  };
}
