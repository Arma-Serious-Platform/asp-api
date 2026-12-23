import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import { buildObjectKey, isNotFoundError } from './storage.config';

/**
 * One side of a migration. With `bucket` every folder is a prefix inside it;
 * without `bucket` every folder is a bucket of its own (the old MinIO layout).
 */
export type StorageSide = { client: S3Client; bucket?: string };

export type StoredObject = {
  folder: string;
  filename: string;
  size: number;
  etag: string;
  lastModified: number;
};

export type MigrationReport = {
  copied: string[];
  unchanged: number;
  /** Differ on both sides and the target is newer: never overwritten. */
  conflicts: string[];
  failed: { key: string; error: string }[];
};

const locate = (side: StorageSide, folder: string, filename: string) =>
  side.bucket
    ? { Bucket: side.bucket, Key: buildObjectKey(folder, filename) }
    : { Bucket: folder, Key: filename };

const normalizeEtag = (etag?: string) => (etag ?? '').replace(/"/g, '');

/** Objects of one folder; empty when the folder has no bucket of its own. */
export async function listFolder(
  side: StorageSide,
  folder: string,
): Promise<StoredObject[]> {
  const prefix = side.bucket ? `${folder}/` : '';
  const objects: StoredObject[] = [];
  let ContinuationToken: string | undefined;

  do {
    const page = await side.client
      .send(
        new ListObjectsV2Command({
          Bucket: side.bucket ?? folder,
          Prefix: prefix || undefined,
          ContinuationToken,
        }),
      )
      .catch((error) => {
        if (!side.bucket && isNotFoundError(error)) {
          return null;
        }
        throw error;
      });
    if (!page) {
      return objects;
    }

    for (const item of page.Contents ?? []) {
      const filename = item.Key!.slice(prefix.length);
      if (!filename || filename.endsWith('/')) {
        continue;
      }
      objects.push({
        folder,
        filename,
        size: item.Size ?? 0,
        etag: normalizeEtag(item.ETag),
        lastModified: item.LastModified?.getTime() ?? 0,
      });
    }
    ContinuationToken = page.IsTruncated
      ? page.NextContinuationToken
      : undefined;
  } while (ContinuationToken);

  return objects;
}

async function copyObject(
  source: StorageSide,
  target: StorageSide,
  object: StoredObject,
) {
  const { folder, filename } = object;
  const response = await source.client.send(
    new GetObjectCommand(locate(source, folder, filename)),
  );
  // Uploads are capped at 10MB, so objects are small enough to buffer.
  const body = await response.Body!.transformToByteArray();

  await target.client.send(
    new PutObjectCommand({
      ...locate(target, folder, filename),
      Body: body,
      ContentLength: body.length,
      // The target rejects the upload if the bytes were damaged on the way.
      ContentMD5: createHash('md5').update(body).digest('base64'),
      ContentType: response.ContentType,
      ContentDisposition: response.ContentDisposition,
      CacheControl: response.CacheControl,
      ContentEncoding: response.ContentEncoding,
      ContentLanguage: response.ContentLanguage,
      Metadata: response.Metadata,
    }),
  );

  const head = await target.client.send(
    new HeadObjectCommand(locate(target, folder, filename)),
  );
  if (head.ContentLength !== body.length) {
    throw new Error(
      `size mismatch after copy: ${head.ContentLength} instead of ${body.length}`,
    );
  }
}

/** Copies what is missing or outdated in the target. Never deletes anything. */
export async function migrateObjects(options: {
  source: StorageSide;
  target: StorageSide;
  folders: string[];
  dryRun?: boolean;
  concurrency?: number;
  onProgress?: (message: string) => void;
}): Promise<MigrationReport> {
  const { source, target, folders, dryRun, concurrency = 8 } = options;
  const report: MigrationReport = {
    copied: [],
    unchanged: 0,
    conflicts: [],
    failed: [],
  };

  for (const folder of folders) {
    const [sourceObjects, targetObjects] = await Promise.all([
      listFolder(source, folder),
      listFolder(target, folder),
    ]);
    const existing = new Map(targetObjects.map((o) => [o.filename, o]));
    const queue: StoredObject[] = [];

    for (const object of sourceObjects) {
      const twin = existing.get(object.filename);
      if (!twin) {
        queue.push(object);
      } else if (twin.size === object.size && twin.etag === object.etag) {
        report.unchanged++;
      } else if (twin.lastModified > object.lastModified) {
        report.conflicts.push(buildObjectKey(folder, object.filename));
      } else {
        queue.push(object);
      }
    }

    options.onProgress?.(
      `${folder}: ${sourceObjects.length} in source, ${queue.length} to copy`,
    );

    const worker = async () => {
      for (let object = queue.shift(); object; object = queue.shift()) {
        const key = buildObjectKey(folder, object.filename);
        try {
          if (!dryRun) {
            await copyObject(source, target, object);
          }
          report.copied.push(key);
        } catch (error) {
          report.failed.push({
            key,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  return report;
}
