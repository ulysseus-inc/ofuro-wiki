import type { SettingTab } from '@ofuro/core/modules/dialogs/constant';
import { WorkspacePermissionService } from '@ofuro/core/modules/permissions';
import { useI18n } from '@ofuro/i18n';
import {
  CollaborationIcon,
  PropertyIcon,
  SaveIcon,
  SettingsIcon,
} from '@blocksuite/icons/rc';
import { useLiveData, useService } from '@toeverything/infra';
import { useEffect, useMemo } from 'react';

import type { SettingSidebarItem, SettingState } from '../types';
import { MembersPanel } from './members';
import { WorkspaceSettingDetail } from './preference';
import { WorkspaceSettingProperties } from './properties';
import { WorkspaceSettingStorage } from './storage';

export const WorkspaceSetting = ({
  activeTab,
  onCloseSetting,
  onChangeSettingState,
}: {
  activeTab: SettingTab;
  onCloseSetting: () => void;
  onChangeSettingState: (settingState: SettingState) => void;
}) => {
  switch (activeTab) {
    case 'workspace:preference':
      return <WorkspaceSettingDetail onCloseSetting={onCloseSetting} />;
    case 'workspace:properties':
      return <WorkspaceSettingProperties />;
    case 'workspace:members':
      return (
        <MembersPanel
          onCloseSetting={onCloseSetting}
          onChangeSettingState={onChangeSettingState}
        />
      );
    case 'workspace:storage':
      return <WorkspaceSettingStorage onCloseSetting={onCloseSetting} />;
    default:
      return null;
  }
};

export const useWorkspaceSettingList = (): SettingSidebarItem[] => {

  const t = useI18n();

  // #313: 「ストレージ」（画像の一覧・完全な削除）は、ワークスペース管理者以上だけ
  // （共有のシステム管理者は Owner で返る。プライベートは本人が Owner）
  const permission = useService(WorkspacePermissionService).permission;
  const canManage = !!useLiveData(permission.isOwnerOrAdmin$);
  useEffect(() => {
    permission.revalidate();
  }, [permission]);

  const items = useMemo<SettingSidebarItem[]>(() => {
    const storage: SettingSidebarItem = {
      key: 'workspace:storage',
      title: t['Storage'](),
      icon: <SaveIcon />,
      testId: 'workspace-setting:storage',
    };
    return [
      {
        key: 'workspace:preference',
        title: t['com.affine.settings.workspace.preferences'](),
        icon: <SettingsIcon />,
        testId: 'workspace-setting:preference',
      },
      {
        key: 'workspace:properties',
        title: t['com.affine.settings.workspace.properties'](),
        icon: <PropertyIcon />,
        testId: 'workspace-setting:properties',
      },
      {
        key: 'workspace:members',
        title: t['Members'](),
        icon: <CollaborationIcon />,
        testId: 'workspace-setting:members',
      },
      ...(canManage ? [storage] : []),
    ];
  }, [t, canManage]);

  return items;
};
