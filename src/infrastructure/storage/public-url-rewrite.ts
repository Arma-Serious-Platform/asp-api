import { Prisma, PrismaClient } from '@prisma/client';
import { normalizePublicUrl } from './storage.config';

/** Every column that may hold a link to a stored file. */
const TEXT_COLUMNS = [
  ['File', 'url'],
  ['User', 'avatarUrl'],
  ['GamePlan', 'planUrl'],
] as const;

const JSON_COLUMNS = [
  ['News', 'content'],
  ['News', 'shortDescription'],
  ['Message', 'content'],
  ['MissionComment', 'message'],
  ['GamePlanComment', 'message'],
  ['Mission', 'description'],
  ['MissionVersion', 'changelog'],
  ['Squad', 'description'],
  ['SiteSetting', 'value'],
] as const;

// Arbitrary constant: keeps two API instances from rewriting at the same time.
const LOCK_ID = 7_203_114;

export type UrlRewriteConfig = { current: string; legacy: string[] };

/** Null when there is nothing to rewrite (`S3_LEGACY_PUBLIC_URLS` is empty). */
export const getUrlRewriteConfig = (
  env: Record<string, string | undefined> = process.env,
): UrlRewriteConfig | null => {
  const legacyRaw = (env.S3_LEGACY_PUBLIC_URLS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (legacyRaw.length === 0) {
    return null;
  }

  const current = normalizePublicUrl(env.S3_PUBLIC_URL ?? '', 'S3_PUBLIC_URL');
  const legacy = [
    ...new Set(
      legacyRaw.map((url) => normalizePublicUrl(url, 'S3_LEGACY_PUBLIC_URLS')),
    ),
  ]
    .filter((url) => url !== current)
    // Longest first, so that one legacy URL inside another is matched whole.
    .sort((a, b) => b.length - a.length);

  // Otherwise every start would prepend the path to already rewritten links.
  const nested = legacy.find((url) => current.startsWith(`${url}/`));
  if (nested) {
    throw new Error(
      `S3_PUBLIC_URL (${current}) must not be located inside the legacy URL ${nested}`,
    );
  }

  return legacy.length > 0 ? { current, legacy } : null;
};

/**
 * Text replacements: plain links, and links URL-encoded into a query string
 * (arma-plan-maker.com?file=...). The trailing slash keeps `https://s3.x.ua`
 * from matching `https://s3.x.ua.example.com`.
 */
export const buildReplacements = ({ current, legacy }: UrlRewriteConfig) =>
  legacy.flatMap((url) => [
    { from: `${url}/`, to: `${current}/` },
    {
      from: encodeURIComponent(`${url}/`),
      to: encodeURIComponent(`${current}/`),
    },
  ]);

/**
 * Points stored links from the legacy public URLs to the current one. Only the
 * beginning of the link changes. Running it again changes nothing.
 * Returns the number of affected rows per column.
 */
export async function rewritePublicUrls(
  prisma: PrismaClient,
  config: UrlRewriteConfig,
  { dryRun = false } = {},
): Promise<Record<string, number>> {
  const replacements = buildReplacements(config);

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_ID}::bigint)`;
      const result: Record<string, number> = {};

      for (const [table, column, isJson] of [
        ...TEXT_COLUMNS.map(([t, c]) => [t, c, false] as const),
        ...JSON_COLUMNS.map(([t, c]) => [t, c, true] as const),
      ]) {
        const tableSql = Prisma.raw(`"${table}"`);
        const columnSql = Prisma.raw(`"${column}"`);
        const text = Prisma.sql`${columnSql}::text`;
        const matches = Prisma.join(
          replacements.map(({ from }) => Prisma.sql`strpos(${text}, ${from}) > 0`),
          ' OR ',
        );

        if (dryRun) {
          const [{ count }] = await tx.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM ${tableSql} WHERE ${matches}`;
          result[`${table}.${column}`] = count;
          continue;
        }

        const replaced = replacements.reduce(
          (sql, { from, to }) => Prisma.sql`replace(${sql}, ${from}, ${to})`,
          text,
        );
        result[`${table}.${column}`] = await tx.$executeRaw`
          UPDATE ${tableSql}
          SET ${columnSql} = ${isJson ? Prisma.sql`(${replaced})::jsonb` : replaced}
          WHERE ${matches}`;
      }

      return result;
    },
    { maxWait: 30_000, timeout: 300_000 },
  );
}

/**
 * Runs on every API start. Invalid settings stop the start; a database error is
 * only logged, because the old links keep working while the old domain is up.
 */
export async function rewriteLegacyPublicUrlsOnStart(logger: {
  log: (message: string) => void;
  error: (message: string, error?: unknown) => void;
}) {
  const config = getUrlRewriteConfig();
  if (!config) {
    return;
  }

  const prisma = new PrismaClient();
  try {
    const changed = Object.entries(
      await rewritePublicUrls(prisma, config),
    ).filter(([, count]) => count > 0);
    if (changed.length > 0) {
      logger.log(
        `File links moved to ${config.current}: ${changed.map(([column, count]) => `${column} ${count}`).join(', ')}`,
      );
    }
  } catch (error) {
    logger.error('Failed to rewrite legacy file links', error);
  } finally {
    await prisma.$disconnect();
  }
}
