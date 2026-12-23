import { S3Client } from '@aws-sdk/client-s3';

type Env = Record<string, string | undefined>;

export type S3Connection = {
  /** Empty for AWS S3 itself: the SDK derives the endpoint from the region. */
  endpoint?: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
};

export type StorageConfig = S3Connection & {
  bucket: string;
  /** Public address of the bucket root, without a trailing slash. */
  publicUrl: string;
};

const requireEnv = (env: Env, names: string[]) => {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Storage is not configured. Set ${missing.join(', ')}`);
  }
};

/** Absolute http(s) URL without query, fragment or trailing slash. */
export const normalizePublicUrl = (value: string, name: string): string => {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${name} must be an absolute URL, got "${value}"`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash) {
    throw new Error(
      `${name} must be an http(s) URL without query or fragment, got "${value}"`,
    );
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
};

/** Connection settings from `<prefix>_ENDPOINT`, `<prefix>_REGION`, etc. */
export const getS3Connection = (
  prefix: string,
  env: Env = process.env,
): S3Connection => {
  requireEnv(env, [`${prefix}_ACCESS_KEY_ID`, `${prefix}_SECRET_ACCESS_KEY`]);

  return {
    endpoint: env[`${prefix}_ENDPOINT`]?.trim() || undefined,
    region: env[`${prefix}_REGION`]?.trim() || 'us-east-1',
    accessKeyId: env[`${prefix}_ACCESS_KEY_ID`]!.trim(),
    secretAccessKey: env[`${prefix}_SECRET_ACCESS_KEY`]!.trim(),
    forcePathStyle: env[`${prefix}_FORCE_PATH_STYLE`]?.trim() !== 'false',
  };
};

export const getStorageConfig = (env: Env = process.env): StorageConfig => {
  requireEnv(env, [
    'S3_BUCKET',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_PUBLIC_URL',
  ]);

  return {
    ...getS3Connection('S3', env),
    bucket: env.S3_BUCKET!.trim(),
    publicUrl: normalizePublicUrl(env.S3_PUBLIC_URL!, 'S3_PUBLIC_URL'),
  };
};

export const createS3Client = (connection: S3Connection) =>
  new S3Client({
    endpoint: connection.endpoint,
    region: connection.region,
    forcePathStyle: connection.forcePathStyle,
    credentials: {
      accessKeyId: connection.accessKeyId,
      secretAccessKey: connection.secretAccessKey,
    },
    // The SDK adds CRC checksums to every request by default; S3-compatible
    // services support them unevenly.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

export const buildObjectKey = (folder: string, filename: string) =>
  `${folder}/${filename}`;

/** `x-amz-copy-source` must be URL-encoded, except for the slashes. */
export const buildCopySource = (bucket: string, key: string) =>
  [bucket, ...key.split('/')].map(encodeURIComponent).join('/');

export const buildPublicUrl = (
  publicUrl: string,
  folder: string,
  filename: string,
  cacheKey?: string,
) => {
  const base = `${publicUrl}/${buildObjectKey(folder, filename)}`;
  return cacheKey ? `${base}?v=${encodeURIComponent(cacheKey)}` : base;
};

export const isNotFoundError = (error: unknown) => {
  const { name, $metadata } = (error ?? {}) as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    name === 'NotFound' ||
    name === 'NoSuchKey' ||
    $metadata?.httpStatusCode === 404
  );
};
