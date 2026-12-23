import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import {
  getUrlRewriteConfig,
  rewritePublicUrls,
} from '../infrastructure/storage/public-url-rewrite';

/** Same rewrite as on API start. `--dry-run` only counts the affected rows. */
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const config = getUrlRewriteConfig();
  if (!config) {
    console.log('S3_LEGACY_PUBLIC_URLS is empty, nothing to rewrite');
    return;
  }

  const prisma = new PrismaClient();
  try {
    console.log(
      `${dryRun ? '[dry run] ' : ''}${config.legacy.join(', ')} -> ${config.current}`,
    );
    console.table(await rewritePublicUrls(prisma, config, { dryRun }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
