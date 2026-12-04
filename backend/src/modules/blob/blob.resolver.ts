import {
  Resolver,
  Mutation,
  Query,
  Args,
  ObjectType,
  Field,
  Int,
  registerEnumType,
} from '@nestjs/graphql';
import { ForbiddenException, UseGuards } from '@nestjs/common';
import { BlobService } from './blob.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { WorkspaceMemberGuard } from '../../common/guards/workspace-member.guard';
import {
  WORKSPACE_ROLE_RANK,
  WorkspaceRole,
} from '../../common/decorators/workspace-role.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { WorkspaceService } from '../workspace/workspace.service';
import GraphQLJSON from 'graphql-type-json';
import GraphQLUpload from 'graphql-upload/GraphQLUpload.mjs';

interface FileUpload {
  filename: string;
  mimetype: string;
  encoding: string;
  createReadStream: () => NodeJS.ReadableStream;
}

@ObjectType()
export class ListedBlob {
  @Field()
  key: string;

  @Field()
  mime: string;

  @Field(() => Int)
  size: number;

  @Field()
  createdAt: string;
}

enum BlobUploadMethod {
  GRAPHQL = 'GRAPHQL',
  PRESIGNED = 'PRESIGNED',
  MULTIPART = 'MULTIPART',
}

registerEnumType(BlobUploadMethod, { name: 'BlobUploadMethod' });

@ObjectType()
class BlobUploadedPart {
  @Field(() => Int)
  partNumber: number;

  @Field()
  etag: string;
}

@ObjectType()
class BlobUploadInit {
  @Field(() => BlobUploadMethod)
  method: BlobUploadMethod;

  @Field()
  blobKey: string;

  @Field({ nullable: true })
  alreadyUploaded?: boolean;

  @Field({ nullable: true })
  uploadUrl?: string;

  @Field(() => GraphQLJSON, { nullable: true })
  headers?: Record<string, string>;

  @Field({ nullable: true })
  expiresAt?: Date;

  @Field({ nullable: true })
  uploadId?: string;

  @Field(() => Int, { nullable: true })
  partSize?: number;

  @Field(() => [BlobUploadedPart], { nullable: true })
  uploadedParts?: BlobUploadedPart[];
}

// #285: ⚠️ WorkspaceMemberGuard が要る。JwtAuthGuard だけだと、ログインさえすれば
// 他のワークスペースの Blob を一覧・書き込み・完全削除できた（H-1 の漏れ）
@Resolver()
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard)
export class BlobResolver {
  constructor(
    private blobService: BlobService,
    // #313: 完全な削除は、ワークスペースの実効の役割で断る
    private workspaceService: WorkspaceService,
  ) {}

  @Query(() => [ListedBlob])
  @WorkspaceRole('reader')
  async listBlobs(
    @Args('workspaceId', { type: () => String }) workspaceId: string,
  ) {
    const blobs = await this.blobService.listBlobs(workspaceId);
    return blobs.map((b) => ({
      key: b.key,
      mime: b.mime || 'application/octet-stream',
      size: b.size ? Number(b.size) : 0,
      createdAt: b.createdAt.toISOString(),
    }));
  }

  @Mutation(() => BlobUploadInit)
  @WorkspaceRole('member')
  async createBlobUpload(
    @Args('workspaceId', { type: () => String }) workspaceId: string,
    @Args('key') key: string,
    @Args('size', { type: () => Int }) size: number,
    @Args('mime') mime: string,
  ): Promise<BlobUploadInit> {
    // Check if blob already exists
    const existing = await this.blobService.getBlob(workspaceId, key);
    if (existing) {
      return {
        method: BlobUploadMethod.GRAPHQL,
        blobKey: key,
        alreadyUploaded: true,
      };
    }

    // For selfhost, use GRAPHQL method (direct setBlob mutation)
    return {
      method: BlobUploadMethod.GRAPHQL,
      blobKey: key,
      alreadyUploaded: false,
    };
  }

  @Mutation(() => Boolean)
  @WorkspaceRole('member')
  async completeBlobUpload(
    @Args('workspaceId', { type: () => String }) workspaceId: string,
    @Args('key') key: string,
  ): Promise<boolean> {
    // No-op for GRAPHQL upload method - blob is already saved by setBlob
    return true;
  }

  @Mutation(() => String)
  @WorkspaceRole('member')
  async setBlob(
    @Args('workspaceId', { type: () => String }) workspaceId: string,
    @Args('blob', { type: () => GraphQLUpload }) blob: FileUpload,
  ): Promise<string> {
    const { filename, createReadStream, mimetype } = blob;
    const chunks: Buffer[] = [];
    const stream = createReadStream();
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    const data = Buffer.concat(chunks);
    // filename はフロントエンドが設定した blob key（例: base64 SHA256）を使用
    return this.blobService.setClientBlob(workspaceId, data, mimetype, filename || undefined);
  }

  @Mutation(() => Boolean)
  @WorkspaceRole('member')
  async deleteBlob(
    @CurrentUser() user: { id: string },
    @Args('workspaceId', { type: () => String }) workspaceId: string,
    @Args('key') key: string,
    @Args('permanently', { type: () => Boolean, nullable: true }) permanently?: boolean,
  ) {
    if (!permanently) {
      return this.blobService.deleteBlob(workspaceId, key);
    }

    // #313: 戻せないため、画面で隠すだけでなくここで断る（ワークスペース管理者以上）
    await this.requireManager(workspaceId, user.id);
    return this.blobService.deleteBlobPermanently(workspaceId, key);
  }

  /** #313: 完全な削除は戻せないため、ワークスペース管理者以上 */
  @Mutation(() => Boolean)
  @WorkspaceRole('admin')
  async releaseDeletedBlobs(
    @Args('workspaceId', { type: () => String }) workspaceId: string,
  ): Promise<boolean> {
    return this.blobService.releaseDeletedBlobs(workspaceId);
  }

  /** ワークスペース管理者以上か。共有のシステム管理者は owner で返る（effectiveRole） */
  private async requireManager(workspaceId: string, userId: string) {
    const role = await this.workspaceService.effectiveRole(workspaceId, userId);
    const rank = WORKSPACE_ROLE_RANK[role ?? ''] ?? 0;
    if (rank < WORKSPACE_ROLE_RANK.admin) {
      throw new ForbiddenException("Requires 'admin' role in this workspace");
    }
  }
}
