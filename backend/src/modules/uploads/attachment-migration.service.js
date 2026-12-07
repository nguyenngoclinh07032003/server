const BATCH_SIZE = 100;

async function migrateOne(repository, storage, download, row) {
  const image = await download(row.storage_reference);
  const stored = await storage.saveImage(image, `attachments/migrated/${row.attachment_id}`);
  let updated;
  try {
    updated = await repository.replaceAttachmentStorage(row, stored);
  } catch (error) {
    // If the write result is uncertain, confirm the reference before removing the local file.
    const current = await repository.findAttachmentById(row.attachment_id);
    if (current?.storage_reference === stored.storage_key) return true;
    await storage.remove(stored.storage_key);
    throw error;
  }
  if (!updated) await storage.remove(stored.storage_key);
  return updated;
}

export async function migrateAttachmentMedia({ repository, storage, download, onFailure = () => {} }) {
  let afterId = '-1';
  let migrated = 0;
  let failed = 0;

  // Page by ID so a failed source can be retried on the next run without blocking the rest.
  for (;;) {
    const rows = await repository.listCloudinaryAttachments(afterId, BATCH_SIZE);
    if (rows.length === 0) break;
    for (const row of rows) {
      afterId = row.attachment_id;
      try {
        if (await migrateOne(repository, storage, download, row)) migrated += 1;
      } catch (error) {
        failed += 1;
        onFailure(row.attachment_id, error);
      }
    }
  }

  return { migrated, failed, remaining: await repository.countCloudinaryAttachments() };
}
