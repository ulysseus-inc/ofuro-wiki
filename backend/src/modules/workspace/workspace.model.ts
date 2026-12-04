import {
  ObjectType,
  Field,
  ID,
  Int,
  registerEnumType,
} from '@nestjs/graphql';
import { WorkspaceKind } from '../../common/workspace-kind';
// #97: 権限まわりの型（docs/doc-permission.md 8章）
import {
  DocRoleEnum,
  PaginatedGrantedDocUserType,
  PageAccessType,
} from '../permission/permission.model';

export enum Permission {
  Owner = 'Owner',
  Admin = 'Admin',
  Write = 'Write',
  Read = 'Read',
}

registerEnumType(Permission, { name: 'Permission' });

export enum WorkspaceInviteLinkExpireTime {
  OneDay = 'OneDay',
  ThreeDays = 'ThreeDays',
  OneWeek = 'OneWeek',
  OneMonth = 'OneMonth',
}

registerEnumType(WorkspaceInviteLinkExpireTime, {
  name: 'WorkspaceInviteLinkExpireTime',
});

/**
 * #210: メンバー・招待の状態。フロントエンドが値として比べる（`status === WorkspaceMemberStatus.Accepted`）。
 * 返すのは `Accepted` / `Pending`。それ以外はフロントエンドの分岐が参照しているため残す。
 */
export enum WorkspaceMemberStatus {
  Accepted = 'Accepted',
  AllocatingSeat = 'AllocatingSeat',
  NeedMoreSeat = 'NeedMoreSeat',
  NeedMoreSeatAndReview = 'NeedMoreSeatAndReview',
  Pending = 'Pending',
  UnderReview = 'UnderReview',
}

registerEnumType(WorkspaceMemberStatus, { name: 'WorkspaceMemberStatus' });

// #297: GraphQL では Private / Shared（値は 'private' / 'shared'）
registerEnumType(WorkspaceKind, { name: 'WorkspaceKind' });

/**
 * #299: メールで招待したとき、宛先ごとに何が起きたか。画面の通知はこれで数える。
 * ⚠️ `sentSuccess`（メールを送れたか）で成否を数えない（docs/workspace-invitation.md 4.1）
 */
export enum InviteOutcome {
  /** アカウントがあり、その場でメンバーにした */
  Added = 'Added',
  /** もともとメンバーだった（何も変えない） */
  AlreadyMember = 'AlreadyMember',
  /** アカウントが無く、招待だけを作った */
  Invited = 'Invited',
}

registerEnumType(InviteOutcome, { name: 'InviteOutcome' });

@ObjectType('InviteUserType')
export class InviteUserType {
  @Field(() => ID)
  id: string;

  @Field(() => Permission)
  permission: Permission;

  @Field()
  inviteId: string;

  @Field({ nullable: true })
  email?: string;

  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  avatarUrl?: string;

  @Field()
  accepted: boolean;

  @Field({ nullable: true })
  emailVerified?: boolean;

  @Field(() => WorkspaceMemberStatus, { nullable: true })
  status?: WorkspaceMemberStatus;

  @Field({ deprecationReason: 'Notification will be sent asynchronously' })
  sentSuccess: boolean;

  @Field(() => InviteOutcome)
  outcome: InviteOutcome;
}

@ObjectType('InvitationWorkspaceType')
export class InvitationWorkspaceType {
  @Field(() => ID)
  id: string;

  @Field()
  name: string;

  @Field()
  avatar: string;
}

@ObjectType('WorkspaceUserType')
export class WorkspaceUserType {
  @Field(() => ID)
  id: string;

  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  email?: string;

  @Field({ nullable: true })
  avatarUrl?: string;
}

@ObjectType('InvitationType')
export class InvitationType {
  @Field(() => InvitationWorkspaceType)
  workspace: InvitationWorkspaceType;

  @Field(() => WorkspaceUserType)
  user: WorkspaceUserType;

  @Field(() => WorkspaceUserType)
  invitee: WorkspaceUserType;

  @Field(() => WorkspaceMemberStatus, { nullable: true })
  status?: WorkspaceMemberStatus;
}

@ObjectType()
class WorkspaceOwnerType {
  @Field(() => ID)
  id: string;
}

@ObjectType()
class WorkspacePermissionsType {
  @Field() Workspace_Administrators_Manage: boolean;
  @Field() Workspace_Blobs_List: boolean;
  @Field() Workspace_Blobs_Read: boolean;
  @Field() Workspace_Blobs_Write: boolean;
  @Field() Workspace_Copilot: boolean;
  @Field() Workspace_CreateDoc: boolean;
  @Field() Workspace_Delete: boolean;
  @Field() Workspace_Organize_Read: boolean;
  @Field() Workspace_Payment_Manage: boolean;
  @Field() Workspace_Properties_Create: boolean;
  @Field() Workspace_Properties_Delete: boolean;
  @Field() Workspace_Properties_Read: boolean;
  @Field() Workspace_Properties_Update: boolean;
  @Field() Workspace_Read: boolean;
  @Field() Workspace_Settings_Read: boolean;
  @Field() Workspace_Settings_Update: boolean;
  @Field() Workspace_Sync: boolean;
  @Field() Workspace_TransferOwner: boolean;
  @Field() Workspace_Users_Manage: boolean;
  @Field() Workspace_Users_Read: boolean;
}

export function buildPermissions(role: string): WorkspacePermissionsType {
  const isOwner = role === 'owner';
  const isAdmin = isOwner || role === 'admin';
  const isWriter = isAdmin || role === 'member' || role === 'write';
  return {
    Workspace_Administrators_Manage: isOwner,
    Workspace_Blobs_List: true,
    Workspace_Blobs_Read: true,
    Workspace_Blobs_Write: isWriter,
    Workspace_Copilot: isWriter,
    Workspace_CreateDoc: isWriter,
    Workspace_Delete: isOwner,
    Workspace_Organize_Read: true,
    Workspace_Payment_Manage: isOwner,
    Workspace_Properties_Create: isAdmin,
    Workspace_Properties_Delete: isAdmin,
    Workspace_Properties_Read: true,
    Workspace_Properties_Update: isAdmin,
    Workspace_Read: true,
    Workspace_Settings_Read: true,
    Workspace_Settings_Update: isAdmin,
    Workspace_Sync: true,
    Workspace_TransferOwner: isOwner,
    Workspace_Users_Manage: isAdmin,
    Workspace_Users_Read: true,
  };
}

@ObjectType('InviteLink')
export class InviteLinkType {
  @Field()
  link: string;

  @Field()
  expireTime: Date;
}

@ObjectType()
class DocPermissionsType {
  @Field() Doc_Copy: boolean;
  @Field() Doc_Delete: boolean;
  @Field() Doc_Duplicate: boolean;
  @Field() Doc_Properties_Read: boolean;
  @Field() Doc_Properties_Update: boolean;
  @Field() Doc_Publish: boolean;
  @Field() Doc_Read: boolean;
  @Field() Doc_Restore: boolean;
  @Field() Doc_TransferOwner: boolean;
  @Field() Doc_Trash: boolean;
  @Field() Doc_Update: boolean;
  @Field() Doc_Users_Manage: boolean;
  @Field() Doc_Users_Read: boolean;
  @Field() Doc_Comments_Create: boolean;
  @Field() Doc_Comments_Delete: boolean;
  @Field() Doc_Comments_Read: boolean;
  @Field() Doc_Comments_Resolve: boolean;
}


@ObjectType('DocType')
export class DocType {
  @Field()
  id: string;

  @Field({ nullable: true })
  title?: string;

  @Field({ nullable: true })
  summary?: string;

  @Field()
  mode: string;

  @Field()
  public: boolean;

  // #97: 値は DocTypeResolver が解決する（Doc_Users_Read が要る）。
  // ⚠️ String にするとフロントの契約（DocRole 列挙）とずれる
  @Field(() => DocRoleEnum)
  defaultRole: string;

  @Field(() => PaginatedGrantedDocUserType)
  grantedUsersList: PaginatedGrantedDocUserType;

  // v0.3.1 #346: 値は DocTypeResolver が解決する（Doc_Users_Manage が要る）
  @Field(() => [PageAccessType])
  pageAccessList: PageAccessType[];

  @Field({ nullable: true })
  createdAt?: Date;

  @Field({ nullable: true })
  updatedAt?: Date;

  @Field({ nullable: true })
  creatorId?: string;

  @Field({ nullable: true })
  lastUpdaterId?: string;

  @Field()
  workspaceId: string;

  @Field(() => DocPermissionsType, { nullable: true })
  permissions?: DocPermissionsType;
}

@ObjectType()
class HumanReadableQuotaType {
  @Field()
  name: string;

  @Field()
  blobLimit: string;

  @Field()
  storageQuota: string;

  @Field()
  historyPeriod: string;

  @Field()
  memberLimit: string;

  @Field(() => Int)
  memberCount: number;

  @Field(() => Int)
  overcapacityMemberCount: number;
}

@ObjectType()
class WorkspaceQuotaType {
  @Field()
  name: string;

  @Field()
  blobLimit: number;

  @Field()
  storageQuota: number;

  @Field()
  historyPeriod: number;

  @Field()
  memberLimit: number;

  @Field(() => Int)
  usedSize: number;

  @Field(() => Int)
  memberCount: number;

  @Field(() => Int)
  overcapacityMemberCount: number;

  @Field(() => Int)
  usedStorageQuota: number;

  @Field(() => HumanReadableQuotaType)
  humanReadable: HumanReadableQuotaType;
}

@ObjectType('DocHistoryEditorType')
export class DocHistoryEditorType {
  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  avatarUrl?: string;
}

@ObjectType('WorkspaceDocHistoryType')
export class WorkspaceDocHistoryType {
  @Field()
  id: string;

  @Field()
  timestamp: Date;

  @Field(() => DocHistoryEditorType, { nullable: true })
  editor?: DocHistoryEditorType;
}

@ObjectType('WorkspaceType')
export class WorkspaceType {
  @Field(() => ID)
  id: string;

  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  avatar?: string;

  @Field()
  public: boolean;

  @Field()
  initialized: boolean;

  /** #297: プライベート（本人だけ）か共有か。画面はこれで招待などを出し分ける */
  @Field(() => WorkspaceKind)
  kind: WorkspaceKind;

  @Field()
  createdAt: Date;

  @Field(() => Permission)
  permission: Permission;

  @Field(() => Int)
  memberCount: number;

  @Field(() => [InviteUserType])
  members: InviteUserType[];

  @Field()
  isOwner: boolean;

  @Field()
  team: boolean;

  @Field(() => WorkspaceOwnerType)
  owner: WorkspaceOwnerType;

  @Field(() => String)
  role: string;

  @Field(() => WorkspacePermissionsType, { nullable: true })
  permissions?: WorkspacePermissionsType;

  @Field()
  enableAi: boolean;

  @Field()
  enableSharing: boolean;

  @Field()
  enableUrlPreview: boolean;

  @Field()
  enableDocEmbedding: boolean;

  @Field(() => InviteLinkType, { nullable: true })
  inviteLink?: InviteLinkType;

  @Field(() => WorkspaceQuotaType, { nullable: true })
  quota?: WorkspaceQuotaType;

  @Field(() => [DocType])
  publicDocs: DocType[];
}
