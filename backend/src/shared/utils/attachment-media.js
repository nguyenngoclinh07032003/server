import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';

export const ATTACHMENT_MEDIA_PATH = '/api/v1/attachment-media';
const LINK_TTL_SECONDS = 15 * 60;
const ATTACHMENT_KEY = /^attachments\/(?:requests|visits|migrated)\/(?:0|[1-9]\d*)\/[0-9a-f-]{36}\.webp$/;

export const isAttachmentKey = (key) => typeof key === 'string' && ATTACHMENT_KEY.test(key);

function sign(key, expires) {
  return createHmac('sha256', env.JWT_SECRET)
    .update(`attachment-media:${expires}:${key}`)
    .digest('base64url');
}

export function attachmentMediaUrl(key) {
  const expires = Math.floor(Date.now() / 1000) + LINK_TTL_SECONDS;
  return `${ATTACHMENT_MEDIA_PATH}/${key}?expires=${expires}&sig=${sign(key, expires)}`;
}

export function verifyAttachmentMedia(key, expires, signature) {
  if (!isAttachmentKey(key) || typeof expires !== 'string' || !/^\d{1,12}$/.test(expires)
    || Number(expires) <= Math.floor(Date.now() / 1000)
    || typeof signature !== 'string' || signature.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(signature)) return false;

  return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(key, expires)));
}
