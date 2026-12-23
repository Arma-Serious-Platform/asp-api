import { Injectable, Logger } from '@nestjs/common';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { PrismaService } from '../prisma/prisma.service';

import { Multer } from 'multer';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { v4 as uuid } from 'uuid';
import { ASP_BUCKET } from './storage.lib';
import {
  buildCopySource,
  buildObjectKey,
  buildPublicUrl,
  createS3Client,
  getStorageConfig,
  isNotFoundError,
  StorageConfig,
} from './storage.config';
import {
  buildStorageHeaders,
  resolveContentType,
} from 'src/shared/utils/file-signature';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  private readonly config: StorageConfig;
  private readonly client: S3Client;

  constructor(private readonly prisma: PrismaService) {
    this.config = getStorageConfig();
    this.client = createS3Client(this.config);
  }

  private async convertImageToWebp(file: Multer.File) {
    const buffer = await sharp(file.buffer).webp().toBuffer();

    return buffer;
  }

  private buildObjectName(file: Multer.File, id: string, extension: string, isWebpConversion: boolean): string {
    if (isWebpConversion) {
      return `${id}.${extension}`;
    }

    const safeOriginalName = (file.originalname as string)
      .replace(/[/\\]/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '_');

    return safeOriginalName;
  }

  private getExtensionFromFilename(filename: string): string | undefined {
    const parts = filename.split('.');
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : undefined;
  }

  private async resolveUploadNaming(file: Multer.File): Promise<{
    extension: string | undefined;
    isWebpConversion: boolean;
  }> {
    const detectedExtension = (await fileTypeFromBuffer(file.buffer))?.ext;
    const fileExtension =
      detectedExtension || this.getExtensionFromFilename(file.originalname as string);
    const isWebpConversion = ['png', 'jpg', 'jpeg'].includes(fileExtension || '');

    return {
      extension: isWebpConversion ? 'webp' : fileExtension,
      isWebpConversion,
    };
  }

  /**
   * Object key `uploadFile` will store. Null when the key is a generated id
   * (image converted to webp) or the file type is unsupported.
   */
  async resolveStoredObjectName(file: Multer.File): Promise<string | null> {
    const { extension, isWebpConversion } = await this.resolveUploadNaming(file);
    if (!extension || isWebpConversion) {
      return null;
    }

    return this.buildObjectName(file, '', extension, false);
  }

  /** False only when the object is missing; any other storage error is thrown. */
  private async objectExists(folder: string, filename: string) {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.config.bucket,
          Key: buildObjectKey(folder, filename),
        }),
      );
      return true;
    } catch (error) {
      if (isNotFoundError(error)) {
        return false;
      }
      throw error;
    }
  }

  private async removeObject(folder: string, filename: string) {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.config.bucket,
        Key: buildObjectKey(folder, filename),
      }),
    );
  }

  async uploadFile(bucket: ASP_BUCKET, file: Multer.File) {
    try {
      let buffer: Buffer = file.buffer as Buffer;

      const id = uuid();
      const { extension, isWebpConversion } = await this.resolveUploadNaming(file);

      if (isWebpConversion) {
        buffer = await this.convertImageToWebp(file);
      }

      if (!extension) throw new Error('Unsupported file type');

      const objectName = this.buildObjectName(file, id, extension, isWebpConversion);
      const url = buildPublicUrl(this.config.publicUrl, bucket, objectName, id);

      const contentType = isWebpConversion
        ? 'image/webp'
        : await resolveContentType(file);

      const headers = buildStorageHeaders(contentType, file.originalname);

      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: buildObjectKey(bucket, objectName),
          Body: buffer,
          ContentLength: buffer.length,
          CacheControl: 'no-cache, no-store, must-revalidate',
          ContentType: headers['Content-Type'],
          ContentDisposition: headers['Content-Disposition'],
        }),
      );

      const dbFile = await this.prisma.file.create({
        select: {
          id: true,
          url: true,
          filename: true,
          bucket: true,
        },
        data: {
          id,
          bucket,
          filename: objectName,
          url,
        },
      });

      return dbFile;
    } catch (error) {
      this.logger.error('Failed to create file record', error);
      throw new Error('Failed to create file record');
    }
  }

  /**
   * Copies the object to another folder (same file name), removes the old object,
   * and updates the File row (including `url`, which changes when the folder changes).
   */
  async moveFileToBucket(fileId: string, targetBucket: ASP_BUCKET) {
    const file = await this.prisma.file.findUnique({ where: { id: fileId } });

    if (!file) {
      throw new Error('File not found');
    }

    if (file.bucket === targetBucket) {
      return file;
    }

    if (await this.objectExists(file.bucket, file.filename)) {
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.config.bucket,
          Key: buildObjectKey(targetBucket, file.filename),
          CopySource: buildCopySource(
            this.config.bucket,
            buildObjectKey(file.bucket, file.filename),
          ),
        }),
      );
      await this.removeObject(file.bucket, file.filename);
    }

    return this.prisma.file.update({
      where: { id: fileId },
      data: {
        bucket: targetBucket,
        url: buildPublicUrl(
          this.config.publicUrl,
          targetBucket,
          file.filename,
          file.id,
        ),
      },
      select: {
        id: true,
        url: true,
        filename: true,
        bucket: true,
      },
    });
  }

  async deleteFile(fileId: string) {
    try {
      const file = await this.prisma.file.findUnique({ where: { id: fileId } });

      if (!file) {
        return true;
      }

      if (await this.objectExists(file.bucket, file.filename)) {
        await this.removeObject(file.bucket, file.filename);
      } else {
        this.logger.warn(`File object missing in storage, deleting DB row only: ${file.bucket}/${file.filename}`);
      }

      await this.prisma.file.delete({ where: { id: fileId } });

      return true;
    } catch (error) {
      this.logger.error('Failed to delete file', error);
      throw new Error('Failed to delete file');
    }
  }

  async deleteFileRecord(fileId: string) {
    await this.prisma.file.delete({ where: { id: fileId } }).catch(() => null);
    return true;
  }
}
