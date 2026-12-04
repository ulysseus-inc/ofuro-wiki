import {
  Avatar,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  notify,
  Tooltip,
} from '@ofuro/component';
import { useAsyncCallback } from '@ofuro/core/components/hooks/affine-async-hooks';
import {
  DocGrantedUsersService,
  type PageAccess,
} from '@ofuro/core/modules/permissions';
import { UserFriendlyError } from '@ofuro/error';
import { DocRole, PageAccessReason } from '@ofuro/graphql';
import { useI18n } from '@ofuro/i18n';
import { useService } from '@toeverything/infra';
import clsx from 'clsx';

import * as styles from './member-item.css';

/** ページで配れる権限（docs/permission-matrix.md 3 章。管理可能は配らない） */
const PAGE_ROLES = [DocRole.Editor, DocRole.Reader, DocRole.None] as const;

/** 権限の表示名 */
function useRoleName() {
  const t = useI18n();
  return (role: DocRole) => {
    switch (role) {
      case DocRole.Editor:
        return t['com.affine.share-menu.option.permission.can-edit']();
      case DocRole.Reader:
        return t['com.affine.share-menu.option.permission.can-read']();
      case DocRole.None:
        return t['com.affine.share-menu.option.permission.no-access']();
      default:
        return '';
    }
  };
}

/** v0.3.1 #346: 「メンバーを管理」の 1 行。権限と理由を出す（docs/doc-sharing.md 7 章） */
export const MemberItem = ({ access }: { access: PageAccess }) => {
  const t = useI18n();
  const roleName = useRoleName();
  const user = access.user;
  const isAdmin = access.reason === PageAccessReason.Admin;

  const label = (() => {
    if (isAdmin) {
      return t['com.affine.share-menu.member-management.reason.admin']();
    }
    const role = roleName(access.role);
    if (access.reason === PageAccessReason.Individual) {
      return t['com.affine.share-menu.member-management.reason.individual']({
        role,
      });
    }
    if (access.reason === PageAccessReason.ReaderLimit) {
      return t['com.affine.share-menu.member-management.reason.reader-limit']({
        role,
      });
    }
    return t['com.affine.share-menu.member-management.reason.general']({
      role,
    });
  })();

  return (
    <div className={styles.memberItemStyle} data-testid="page-access-row">
      <div className={styles.memberContainerStyle}>
        <Avatar
          key={user.id}
          url={user.avatarUrl || ''}
          name={user.name ?? undefined}
          size={36}
        />
        <div className={styles.memberInfoStyle}>
          <Tooltip
            content={user.name}
            rootOptions={{ delayDuration: 1000 }}
            options={{ className: styles.tooltipContentStyle }}
          >
            <div className={styles.memberNameStyle}>{user.name}</div>
          </Tooltip>
          <Tooltip
            content={user.email}
            rootOptions={{ delayDuration: 1000 }}
            options={{ className: styles.tooltipContentStyle }}
          >
            <div className={styles.memberEmailStyle}>{user.email}</div>
          </Tooltip>
        </div>
      </div>
      {isAdmin ? (
        // 管理する層は外せない（ページの権限が効かない）
        <div
          className={clsx(styles.memberRoleStyle, 'disable')}
          data-testid="page-access-label"
        >
          {label}
        </div>
      ) : (
        <Menu
          items={<Options access={access} />}
          contentOptions={{ align: 'start' }}
        >
          <MenuTrigger
            variant="plain"
            className={styles.menuTriggerStyle}
            contentStyle={{ width: '100%' }}
            data-testid="page-access-label"
          >
            {label}
          </MenuTrigger>
        </Menu>
      )}
    </div>
  );
};

/** 行の操作: 権限を選ぶ（個別の設定になる）・個別の設定をやめる */
const Options = ({ access }: { access: PageAccess }) => {
  const t = useI18n();
  const roleName = useRoleName();
  const service = useService(DocGrantedUsersService);
  const userId = access.user.id;
  const individual = access.reason === PageAccessReason.Individual;

  /** 変えたあとは読み直す（表示はサーバーの判定をそのまま使う） */
  const apply = async (change: () => Promise<unknown>) => {
    try {
      await change();
      await service.refreshPageAccess();
      notify.success({
        title: t['com.affine.share-menu.member-management.update-success'](),
      });
    } catch (error) {
      const err = UserFriendlyError.fromAny(error);
      notify.error({ title: t[`error.${err.name}`](err.data) });
    }
  };

  const select = useAsyncCallback(
    async (role: DocRole) => {
      // 個別の設定が無い人は、配る（新しく個別の設定になる）
      await apply(() =>
        individual
          ? service.updateUserRole(userId, role)
          : service.grantUsersRole([userId], role)
      );
    },
    [individual, service, userId]
  );

  const reset = useAsyncCallback(async () => {
    await apply(() => service.revokeUsersRole(userId));
  }, [service, userId]);

  return (
    <>
      {PAGE_ROLES.map(role => (
        <MenuItem
          key={role}
          onSelect={() => select(role)}
          selected={individual && access.role === role}
        >
          {roleName(role)}
        </MenuItem>
      ))}
      {individual ? (
        <>
          <MenuSeparator />
          <MenuItem onSelect={reset} data-testid="page-access-reset">
            {t['com.affine.share-menu.member-management.reset-individual']()}
          </MenuItem>
        </>
      ) : null}
    </>
  );
};
