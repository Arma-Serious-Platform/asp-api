import { Multer } from 'multer';
import { resolveContentType } from './file-signature';
import { StorageService } from 'src/infrastructure/storage/storage.service';
import { ASP_BUCKET } from 'src/infrastructure/storage/storage.lib';

export type UploadedAttachmentInput = {
  fileId: string;
  originalName: string;
  mimeType: string | null;
};

export const uploadAttachmentFiles = async (
  storageService: StorageService,
  files: Multer.File[] = [],
): Promise<UploadedAttachmentInput[]> => {
  if (!files.length) {
    return [];
  }

  return Promise.all(
    files.map(async (file) => {
      const uploaded = await storageService.uploadFile(ASP_BUCKET.ATTACHMENTS, file);
      // Derived from the content; the MIME type sent by the client is not trusted.
      const mimeType = await resolveContentType(file);

      return {
        fileId: uploaded.id,
        originalName: file.originalname,
        mimeType,
      };
    }),
  );
};

export const attachmentInclude = {
  attachments: {
    include: {
      file: {
        select: {
          id: true,
          url: true,
          filename: true,
        },
      },
    },
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
};
