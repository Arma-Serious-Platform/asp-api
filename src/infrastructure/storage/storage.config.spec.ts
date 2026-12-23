import {
  buildCopySource,
  buildPublicUrl,
  getStorageConfig,
  isNotFoundError,
} from './storage.config';

const ENV = {
  S3_ENDPOINT: 'http://localhost:9100',
  S3_BUCKET: 'asp',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  S3_PUBLIC_URL: 'http://localhost:9100/asp/',
};

describe('storage config', () => {
  it('reads the settings and trims the public URL', () => {
    expect(getStorageConfig(ENV)).toEqual({
      endpoint: 'http://localhost:9100',
      region: 'us-east-1',
      bucket: 'asp',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      forcePathStyle: true,
      publicUrl: 'http://localhost:9100/asp',
    });
  });

  it('names the missing variables', () => {
    expect(() =>
      getStorageConfig({ ...ENV, S3_BUCKET: '', S3_PUBLIC_URL: undefined }),
    ).toThrow('Set S3_BUCKET, S3_PUBLIC_URL');
  });

  it.each(['s3.example.com', 'ftp://s3.example.com', 'https://a.com/?x=1'])(
    'rejects the public URL %s',
    (S3_PUBLIC_URL) => {
      expect(() => getStorageConfig({ ...ENV, S3_PUBLIC_URL })).toThrow(
        'S3_PUBLIC_URL must be',
      );
    },
  );

  it('keeps the link format of the old MinIO buckets', () => {
    expect(
      buildPublicUrl('https://s3.example.com', 'big-missions', 'a.pbo', 'id'),
    ).toBe('https://s3.example.com/big-missions/a.pbo?v=id');
  });

  it('encodes the copy source but keeps the slashes', () => {
    expect(buildCopySource('asp', 'big-missions/місія 1.pbo')).toBe(
      'asp/big-missions/%D0%BC%D1%96%D1%81%D1%96%D1%8F%201.pbo',
    );
  });

  it('tells a missing object from other errors', () => {
    expect(isNotFoundError({ $metadata: { httpStatusCode: 404 } })).toBe(true);
    expect(isNotFoundError({ $metadata: { httpStatusCode: 403 } })).toBe(false);
    expect(isNotFoundError(new Error('ECONNREFUSED'))).toBe(false);
  });
});
