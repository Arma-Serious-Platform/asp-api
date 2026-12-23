import { buildReplacements, getUrlRewriteConfig } from './public-url-rewrite';

const S3_PUBLIC_URL = 'https://s3.example.com';

describe('public URL rewrite config', () => {
  it('is off without legacy URLs', () => {
    expect(getUrlRewriteConfig({ S3_PUBLIC_URL })).toBeNull();
    expect(
      getUrlRewriteConfig({ S3_PUBLIC_URL, S3_LEGACY_PUBLIC_URLS: ' , ' }),
    ).toBeNull();
  });

  it('ignores the current URL and puts longer legacy URLs first', () => {
    expect(
      getUrlRewriteConfig({
        S3_PUBLIC_URL,
        S3_LEGACY_PUBLIC_URLS:
          'https://old.example.com, https://s3.example.com/, https://old.example.com/asp',
      }),
    ).toEqual({
      current: S3_PUBLIC_URL,
      legacy: ['https://old.example.com/asp', 'https://old.example.com'],
    });
  });

  it('refuses a current URL inside a legacy one', () => {
    expect(() =>
      getUrlRewriteConfig({
        S3_PUBLIC_URL: 'http://localhost:9000/asp',
        S3_LEGACY_PUBLIC_URLS: 'http://localhost:9000',
      }),
    ).toThrow('must not be located inside');
  });

  it('covers plain and URL-encoded links', () => {
    expect(
      buildReplacements({
        current: S3_PUBLIC_URL,
        legacy: ['https://old.example.com'],
      }),
    ).toEqual([
      { from: 'https://old.example.com/', to: 'https://s3.example.com/' },
      {
        from: 'https%3A%2F%2Fold.example.com%2F',
        to: 'https%3A%2F%2Fs3.example.com%2F',
      },
    ]);
  });
});
