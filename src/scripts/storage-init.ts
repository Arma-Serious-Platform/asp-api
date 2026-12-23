import 'dotenv/config';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
} from '@aws-sdk/client-s3';
import {
  createS3Client,
  getStorageConfig,
  isNotFoundError,
} from '../infrastructure/storage/storage.config';

/**
 * Creates `S3_BUCKET` and opens it for anonymous reads. For local RustFS only:
 * on Cloudflare R2 the bucket and its public domain are set up in the dashboard
 * (R2 does not implement bucket policies).
 */
async function main() {
  const config = getStorageConfig();
  const client = createS3Client(config);
  const Bucket = config.bucket;

  try {
    await client.send(new HeadBucketCommand({ Bucket }));
    console.log(`Bucket "${Bucket}" already exists`);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
    await client.send(new CreateBucketCommand({ Bucket }));
    console.log(`Bucket "${Bucket}" created`);
  }

  await client.send(
    new PutBucketPolicyCommand({
      Bucket,
      Policy: JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${Bucket}/*`],
          },
        ],
      }),
    }),
  );
  console.log(`Public read enabled: ${config.publicUrl}/<folder>/<file>`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
