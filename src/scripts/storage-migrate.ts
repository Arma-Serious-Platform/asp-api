import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import {
  createS3Client,
  getS3Connection,
  getStorageConfig,
} from '../infrastructure/storage/storage.config';
import {
  listFolder,
  migrateObjects,
  StorageSide,
} from '../infrastructure/storage/storage-migration';
import { ASP_BUCKET } from '../infrastructure/storage/storage.lib';

/** Fails early and says which side refused, instead of a bare SDK error. */
async function assertReadable(
  side: StorageSide,
  prefix: 'S3' | 'S3_SOURCE',
  endpoint?: string,
) {
  try {
    await listFolder(side, ASP_BUCKET.AVATARS);
  } catch (error) {
    const { name, message } = error as Error;
    throw new Error(
      `Cannot read ${prefix}_* storage (${endpoint ?? 'AWS'}, bucket "${side.bucket ?? ASP_BUCKET.AVATARS}"): ${name}: ${message}. ` +
        `Check ${prefix}_BUCKET, ${prefix}_ENDPOINT and the permissions of ${prefix}_ACCESS_KEY_ID.`,
    );
  }
}

/**
 * Copies files between two S3 services and checks them against the File table.
 *
 *   S3_SOURCE_*  where to copy from; without S3_SOURCE_BUCKET every folder is
 *                read from a bucket of its own (the old MinIO layout)
 *   S3_*         where to copy to: the storage the API uses
 *
 * Flags: --dry-run  only report what would be copied
 *        --reverse  copy from S3_* back to S3_SOURCE_* (rollback)
 *
 * Safe to run repeatedly: unchanged files are skipped, nothing is deleted.
 */
async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !['--dry-run', '--reverse'].includes(a));
  if (unknown.length > 0) {
    throw new Error(`Unknown arguments: ${unknown.join(' ')}`);
  }
  const dryRun = args.includes('--dry-run');
  const reverse = args.includes('--reverse');

  const current = getStorageConfig();
  const other = getS3Connection('S3_SOURCE');
  const otherBucket = process.env.S3_SOURCE_BUCKET?.trim() || undefined;
  if (other.endpoint === current.endpoint && otherBucket === current.bucket) {
    throw new Error('S3_SOURCE_* and S3_* point to the same bucket');
  }

  const currentSide: StorageSide = {
    client: createS3Client(current),
    bucket: current.bucket,
  };
  const otherSide: StorageSide = {
    client: createS3Client(other),
    bucket: otherBucket,
  };
  const [source, target] = reverse
    ? [currentSide, otherSide]
    : [otherSide, currentSide];

  await assertReadable(otherSide, 'S3_SOURCE', other.endpoint);
  await assertReadable(currentSide, 'S3', current.endpoint);

  const prisma = new PrismaClient();
  try {
    const loadFiles = () =>
      prisma.file.findMany({ select: { id: true, bucket: true, filename: true } });
    const folders = [
      ...new Set<string>([
        ...Object.values(ASP_BUCKET),
        ...(await loadFiles()).map((file) => file.bucket),
      ]),
    ];

    console.log(
      `${dryRun ? '[dry run] ' : ''}${reverse ? current.endpoint : other.endpoint} -> ${reverse ? other.endpoint : current.endpoint}`,
    );
    const report = await migrateObjects({
      source,
      target,
      folders,
      dryRun,
      onProgress: console.log,
    });

    console.log(
      `\n${dryRun ? 'To copy' : 'Copied'}: ${report.copied.length}, unchanged: ${report.unchanged}, conflicts: ${report.conflicts.length}, failed: ${report.failed.length}`,
    );
    report.conflicts.forEach((key) =>
      console.log(`  conflict, target is newer, left as is: ${key}`),
    );
    report.failed.forEach(({ key, error }) =>
      console.log(`  failed: ${key}: ${error}`),
    );

    // Re-read both sides and the table: the API may have been writing meanwhile.
    const listKeys = async (side: StorageSide) =>
      new Set(
        (await Promise.all(folders.map((folder) => listFolder(side, folder))))
          .flat()
          .map((object) => `${object.folder}/${object.filename}`),
      );
    const [inSource, inTarget, files] = await Promise.all([
      listKeys(source),
      listKeys(target),
      loadFiles(),
    ]);

    const missing = files.filter(
      (file) => !inTarget.has(`${file.bucket}/${file.filename}`),
    );
    const notCopied = missing.filter((file) =>
      inSource.has(`${file.bucket}/${file.filename}`),
    );
    const lost = missing.filter((file) => !notCopied.includes(file));

    console.log(
      `\nFile rows: ${files.length}, found in target: ${files.length - missing.length}, not copied yet: ${notCopied.length}, missing on both sides: ${lost.length}`,
    );
    lost.forEach((file) =>
      console.log(
        `  missing on both sides: ${file.bucket}/${file.filename} (File ${file.id})`,
      ),
    );

    if (!dryRun && (report.failed.length > 0 || notCopied.length > 0)) {
      console.error('\nMigration is incomplete. Run it again.');
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
