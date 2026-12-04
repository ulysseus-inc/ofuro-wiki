import { BadRequestException, Injectable, Inject } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma.service';
import type { BlobStorageProvider } from './storage/storage.interface';

/** base64url (RFC 4648 §5) SHA256 を生成する */
export function sha256base64url(data: Buffer): string {
  return crypto
    .createHash('sha256')
    .update(data)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

@Injectable()
export class BlobService {
  constructor(
    private prisma: PrismaService,
    @Inject('BLOB_STORAGE') private storage: BlobStorageProvider,
  ) {}

  /**
   * #313: 画面・AI エージェント用 CLI から受け取る画像。キーが中身のハッシュでなければ断る。
   *
   * 別の中身を置けると、貼ってある全ページの画像が差し替わり戻せない
   * （削除の印を付けてからの上書き・まだ無いキーの先取り）。
   * 画面・CLI のキーは、どれも中身の SHA-256（2026-12-04 開発 DB の 284 件で全件一致）。
   *
   * ⚠️ バックアップの取り込みは `setBlob` を直接使う。行き先は新しいワークスペースで
   * 上書きが起きず、古いキーが 1 つ合わないだけで取り込み全体を止めないため。
   */
  async setClientBlob(
    workspaceId: string,
    data: Buffer,
    mime?: string,
    keyHint?: string,
  ): Promise<string> {
    if (!keyHint || keyHint === sha256base64url(data)) {
      return this.setBlob(workspaceId, data, mime, keyHint);
    }

    // 既にある画像（印なし）は何も書き換えない。古い形式のキーの画像を同期が送り直しても
    // 断らない（断ると 15 秒ごとに送り直し続ける。nbstore の fullUploadLoop）
    const existing = await this.prisma.blob.findUnique({
      where: { workspaceId_key: { workspaceId, key: keyHint } },
    });
    if (existing && !existing.deleted) {
      return keyHint;
    }
    throw new BadRequestException('Blob key does not match its content');
  }

  async setBlob(
    workspaceId: string,
    data: Buffer,
    mime?: string,
    keyHint?: string,
  ): Promise<string> {
    // キーはフロントエンドが生成する base64url (RFC 4648 §5) SHA256 を使用。
    // keyHint が無い場合（コメント添付等）はサーバー側で同フォーマットのキーを生成する。
    const key = keyHint || sha256base64url(data);

    // Check if already exists
    const existing = await this.prisma.blob.findUnique({
      where: { workspaceId_key: { workspaceId, key } },
    });
    if (existing && !existing.deleted) {
      return key;
    }

    const storagePath = await this.storage.put(
      `${workspaceId}/${key}`,
      data,
      mime,
    );

    await this.prisma.blob.upsert({
      where: { workspaceId_key: { workspaceId, key } },
      create: {
        workspaceId,
        key,
        mime,
        size: BigInt(data.length),
        storagePath,
        deleted: false,
      },
      update: {
        deleted: false,
        storagePath,
        mime,
        size: BigInt(data.length),
      },
    });

    return key;
  }

  async getBlob(workspaceId: string, key: string) {
    const blob = await this.prisma.blob.findUnique({
      where: { workspaceId_key: { workspaceId, key } },
    });

    if (!blob || blob.deleted) return null;

    const data = await this.storage.get(`${workspaceId}/${blob.key}`);
    return data ? { data, mime: blob.mime, size: blob.size } : null;
  }

  async deleteBlob(workspaceId: string, key: string): Promise<boolean> {
    await this.prisma.blob.updateMany({
      where: { workspaceId, key },
      data: { deleted: true },
    });
    return true;
  }

  async deleteBlobPermanently(
    workspaceId: string,
    key: string,
  ): Promise<boolean> {
    // Delete physical file from storage
    await this.storage.delete(`${workspaceId}/${key}`);

    // Delete DB record
    await this.prisma.blob.deleteMany({
      where: { workspaceId, key },
    });
    return true;
  }

  async releaseDeletedBlobs(workspaceId: string): Promise<boolean> {
    // Find all soft-deleted blobs
    const deletedBlobs = await this.prisma.blob.findMany({
      where: { workspaceId, deleted: true },
      select: { key: true },
    });

    // Delete physical files and DB records
    for (const blob of deletedBlobs) {
      await this.storage.delete(`${workspaceId}/${blob.key}`);
    }
    await this.prisma.blob.deleteMany({
      where: { workspaceId, deleted: true },
    });

    return true;
  }

  async listBlobs(workspaceId: string) {
    return this.prisma.blob.findMany({
      where: { workspaceId, deleted: false },
      select: { key: true, mime: true, size: true, createdAt: true },
    });
  }
}
