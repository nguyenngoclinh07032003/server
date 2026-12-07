import { env } from '../src/config/env.js';
import { sequelize } from '../src/config/sequelize.js';
import { migrateAttachmentMedia } from '../src/modules/uploads/attachment-migration.service.js';
import { createUploadsRepository } from '../src/modules/uploads/uploads.repository.js';
import { createImageStorage } from '../src/shared/utils/image-storage.js';
import { createCloudinaryAttachmentSource } from './cloudinary-attachment-source.js';

try {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node scripts/migrate-attachment-media.js [--check]');
  const repository = createUploadsRepository();
  const remaining = await repository.countCloudinaryAttachments();

  if (check || remaining === 0) {
    console.log(JSON.stringify({ remaining }));
    if (remaining > 0) process.exitCode = 1;
  } else {
    const download = createCloudinaryAttachmentSource({
      cloudName: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
      apiSecret: process.env.CLOUDINARY_API_SECRET?.trim(),
    });
    const result = await migrateAttachmentMedia({
      repository,
      storage: createImageStorage({ rootDir: env.UPLOAD_DIR }),
      download,
      onFailure: (id) => console.error(`Attachment ${id}: migration failed; it remains eligible for retry.`),
    });
    console.log(JSON.stringify(result));
    if (result.remaining || result.failed) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.name === 'Error' ? error.message : error.name);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
