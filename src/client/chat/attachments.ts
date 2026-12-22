import type {
  AttachmentAdapter,
  CompleteAttachment,
  PendingAttachment,
} from '@assistant-ui/react';
import type { FileInfo } from '../../shared/api';
import { api } from '../api/client';
import { newId } from '../lib/uuid';

type Uploaded = PendingAttachment & { fileInfo?: FileInfo };

export const MAX_UPLOAD_MB = 25;

/** Uploads files as soon as they are picked, so sending is instant. */
export const attachmentAdapter: AttachmentAdapter = {
  accept: '*',

  async *add({ file }) {
    const pending: Uploaded = {
      id: newId(),
      type: file.type.startsWith('image/') ? 'image' : 'document',
      name: file.name,
      contentType: file.type,
      file,
      status: { type: 'running', reason: 'uploading', progress: 0 },
    };
    yield pending;
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024)
      throw new Error(`${file.name} is larger than ${MAX_UPLOAD_MB} MB.`);
    const form = new FormData();
    form.set('file', file);
    const fileInfo = await api<FileInfo>('/files', {
      method: 'POST',
      body: form,
    });
    yield {
      ...pending,
      contentType: fileInfo.mediaType,
      fileInfo,
      status: { type: 'requires-action', reason: 'composer-send' },
    } as Uploaded;
  },

  async send(attachment): Promise<CompleteAttachment> {
    const { fileInfo } = attachment as Uploaded;
    if (!fileInfo)
      throw new Error(`${attachment.name} did not finish uploading.`);
    return {
      ...attachment,
      status: { type: 'complete' },
      content: [
        {
          type: 'file',
          sourceType: 'id',
          data: `/api/files/${fileInfo.id}`,
          mimeType: fileInfo.mediaType,
          filename: fileInfo.name,
        },
      ],
    };
  },

  async remove(attachment) {
    const { fileInfo } = attachment as Uploaded;
    if (fileInfo)
      await api(`/files/${fileInfo.id}`, { method: 'DELETE' }).catch(() => {});
  },
};
