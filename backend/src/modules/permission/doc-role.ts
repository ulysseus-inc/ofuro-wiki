/**
 * #97: ドキュメントのロールと権限マトリクス（docs/doc-permission.md 4・5章）。
 *
 * ⚠️ **ここが権限の唯一の定義。**
 * 「Owner なら」「Manager 以上なら」という判断を、**他の場所に書かないこと。**
 * 経路側が知ってよいのはアクション名（`Doc_Read` 等）だけである。
 */

/** `frontend/.../schema.ts` の `DocRole` に合わせる。 */
export const DOC_ROLES = [
  'Owner',
  'Manager',
  'Editor',
  'Commenter',
  'Reader',
  'External',
  'None',
] as const;

export type DocRole = (typeof DOC_ROLES)[number];

/** `doc-role-permissions.gql` のアクション17種。 */
export const DOC_ACTIONS = [
  'Doc_Read',
  'Doc_Update',
  'Doc_Delete',
  'Doc_Trash',
  'Doc_Restore',
  'Doc_Copy',
  'Doc_Duplicate',
  'Doc_Publish',
  'Doc_TransferOwner',
  'Doc_Properties_Read',
  'Doc_Properties_Update',
  'Doc_Users_Read',
  'Doc_Users_Manage',
  'Doc_Comments_Create',
  'Doc_Comments_Read',
  'Doc_Comments_Delete',
  'Doc_Comments_Resolve',
] as const;

export type DocAction = (typeof DOC_ACTIONS)[number];

/**
 * ロール × アクションの対応（docs/doc-permission.md 5章の表がそのまま入る）。
 *
 * ⚠️ **`None` は必ず空。** これが「アクセス不可」の定義である。
 */
const MATRIX: Record<DocRole, readonly DocAction[]> = {
  Owner: DOC_ACTIONS,

  Manager: [
    'Doc_Read',
    'Doc_Update',
    'Doc_Trash',
    'Doc_Restore',
    'Doc_Copy',
    'Doc_Duplicate',
    'Doc_Publish',
    'Doc_Properties_Read',
    'Doc_Properties_Update',
    'Doc_Users_Read',
    'Doc_Users_Manage',
    'Doc_Comments_Create',
    'Doc_Comments_Read',
    'Doc_Comments_Delete',
    'Doc_Comments_Resolve',
  ],

  Editor: [
    'Doc_Read',
    'Doc_Update',
    'Doc_Trash',
    'Doc_Restore',
    'Doc_Copy',
    'Doc_Duplicate',
    'Doc_Properties_Read',
    'Doc_Properties_Update',
    'Doc_Comments_Create',
    'Doc_Comments_Read',
    'Doc_Comments_Resolve',
  ],

  Commenter: [
    'Doc_Read',
    'Doc_Copy',
    'Doc_Properties_Read',
    'Doc_Comments_Create',
    'Doc_Comments_Read',
    'Doc_Comments_Resolve',
  ],

  Reader: ['Doc_Read', 'Doc_Copy', 'Doc_Properties_Read', 'Doc_Comments_Read'],

  // 公開共有からの閲覧者。読むだけ。
  // 公開ページから社内の運用情報（誰が権限を持つか等）が漏れるのを防ぐ。
  External: ['Doc_Read'],

  // ⚠️ ここに何かを足してはいけない。「アクセス不可」でなくなる。
  None: [],
};

/** そのロールがアクションを行えるか。 */
export function roleCan(role: DocRole, action: DocAction): boolean {
  return MATRIX[role].includes(action);
}

/** ロール名を正規化する。未知の値は `None`（安全側）に倒す。 */
export function toDocRole(value: string | null | undefined): DocRole {
  if (!value) return 'None';
  const found = DOC_ROLES.find(
    (r) => r.toLowerCase() === String(value).toLowerCase(),
  );
  // ⚠️ 未知の値を「読める」側に倒さない。
  // DB に想定外の文字列が入っていたら、アクセスを許すより拒む方が安全。
  return found ?? 'None';
}

/**
 * ワークスペースのロール → ドキュメントのロール（docs/doc-permission.md 4.3）。
 *
 * 非メンバーは `null` を返す。**`None` ではなく `null`。**
 * 「ワークスペースに居ない」と「居るがアクセス不可」を区別するため。
 */
export function fromWorkspaceRole(
  workspaceRole: string | null | undefined,
): DocRole | null {
  switch (String(workspaceRole ?? '').toLowerCase()) {
    case 'owner':
    case 'admin':
      return 'Owner';
    case 'member':
      return 'Editor';
    case 'reader':
      return 'Reader';
    default:
      return null;
  }
}

/**
 * ワークスペースのメンバー経路で使うロール変換。
 *
 * ⚠️ **`External` を通さない。** `External` は公開共有トークンによる
 * **別の認証経路**専用であり、ワークスペースのメンバーシップを前提にしない。
 * 実効ロールの計算に混ぜると、4.2 の⓪「非メンバーは不許可」を
 * **回避する抜け道**になる（DB に `External` を書けば誰でも読める）。
 */
export function toMemberDocRole(value: string | null | undefined): DocRole {
  const role = toDocRole(value);
  return role === 'External' ? 'None' : role;
}

/**
 * v0.3.1 #315: 使う層（member / reader）の人に当てるロール（docs/permission-matrix.md 3 章）。
 *
 * 共有の設定を変えられるのは管理する層だけ。使う層に既に付いた `Manager` は
 * `Editor` として扱う（データは書き換えない）。
 */
export function toUseLayerRole(role: DocRole): DocRole {
  return role === 'Manager' ? 'Editor' : role;
}

/**
 * v0.3.1 #315: reader に一般アクセス（`defaultRole`）を当てたときのロール。
 *
 * ⚠️ **一般アクセスでは reader を上げない。** 一般アクセスはほぼ全ページで
 * `Editor` のため、上げると reader がほぼ全ページで書けてしまう。
 * 下げる向き（`None`）はそのまま効く。
 */
export function capForReader(role: DocRole): DocRole {
  return roleCan(role, 'Doc_Read') ? 'Reader' : 'None';
}

/**
 * v0.3.1 #315: reader に個別の `Editor` を付けたとき、通す操作（ページの中だけ）。
 *
 * ⚠️ **ここに無い操作は断る（許可を列挙する）。** ゴミ箱・複製（新しいページ）は
 * ページの外に出るため入れない（docs/permission-matrix.md 3.2）。
 */
const READER_PAGE_ACTIONS: readonly DocAction[] = [
  'Doc_Read',
  'Doc_Update',
  'Doc_Restore',
  'Doc_Copy',
  'Doc_Properties_Read',
  'Doc_Properties_Update',
  'Doc_Comments_Create',
  'Doc_Comments_Read',
  'Doc_Comments_Resolve',
];

/** ワークスペースの層。reader はページの外の操作を通さない */
export enum UseLayer {
  Member = 'member',
  Reader = 'reader',
}

/** v0.3.1 #346: 実効ロールが何で決まったか（「メンバーを管理」の理由の表示） */
export enum AccessReason {
  /** 管理する層。ページの権限が効かない */
  Admin = 'admin',
  /** 一般アクセス（無ければワークスペースの役割） */
  General = 'general',
  /** その人だけの設定 */
  Individual = 'individual',
  /** reader で、一般アクセスが読み取り専用より強いため、読み取り専用に抑えた（3.1） */
  ReaderLimit = 'reader-limit',
}

/** 実効ロールと層から、その操作を行えるか */
export function layerCan(
  role: DocRole,
  layer: UseLayer | null,
  action: DocAction,
): boolean {
  if (!roleCan(role, action)) {
    return false;
  }
  if (layer !== UseLayer.Reader) {
    return true;
  }
  return READER_PAGE_ACTIONS.includes(action);
}

/**
 * ワークスペースのメンバー経路で「読める」ロール名（小文字）。
 *
 * ⚠️ `External` を含めない（上記と同じ理由）。
 */
export const MEMBER_READABLE_ROLE_NAMES: string[] = DOC_ROLES.filter(
  (r) => r !== 'External' && roleCan(r, 'Doc_Read'),
).map((r) => r.toLowerCase());

/**
 * ドキュメントの**既定ロール**として保存してよい値。
 *
 * ⚠️ **読み出し側で値を寄せてはいけない。** 寄せると保存した値と読み出した値が
 * 食い違い、画面はその表示値をそのまま保存に使うため、
 * **メニューを開いて保存しただけで権限が下がる**。往復で変わらないよう、
 * **保存できる値のほうを制限する。**
 *
 * | 除外するもの | 理由 |
 * |---|---|
 * | `Owner` | ワークスペース全員をドキュメントの所有者にする意味になる |
 * | `External` | 公開共有トークン専用の別経路。メンバーの既定にはならない |
 * | `Commenter` | 画面に選択肢が無く、保存されると**ロール名が空欄**になる |
 */
export const DOC_DEFAULT_ROLES = [
  // v0.3.1 #315: Manager は保存しない（共有の設定を変えるのは管理する層だけ）
  'Editor',
  'Reader',
  'None',
] as const satisfies readonly DocRole[];

/**
 * v0.3.1 #315: ページの「共有する」で人に配れるロール（docs/permission-matrix.md 3 章）。
 *
 * ⚠️ `Manager` は配らない。配ると、その人がさらに別の人へ見せられ、広がりを追えない。
 */
const PAGE_GRANT_ROLES: readonly DocRole[] = ['Editor', 'Reader', 'None'];

export function isPageGrantRole(role: DocRole): boolean {
  return PAGE_GRANT_ROLES.includes(role);
}

export function isDocDefaultRole(role: DocRole): boolean {
  return (DOC_DEFAULT_ROLES as readonly DocRole[]).includes(role);
}

/**
 * ロールの強さ（大きいほど強い）。**権限昇格の判定にだけ使う。**
 *
 * ⚠️ 通常の可否判定に順序を持ち込まないこと。可否は
 * 権限マトリクス（`roleCan`）が唯一の正である。
 */
const RANK: Record<DocRole, number> = {
  Owner: 60,
  Manager: 50,
  Editor: 40,
  Commenter: 30,
  Reader: 20,
  External: 10,
  None: 0,
};

/**
 * `actor` が `target` のロールを**他人に配ってよいか**。
 *
 * ⚠️ **自分より強いロールは配れない。** `Doc_Users_Manage` を持つだけで
 * `Owner`（`Doc_TransferOwner` / `Doc_Delete` を含む）を配れると、
 * doc の Manager が**自分を Owner に昇格できてしまう**。
 *
 * ⚠️ `External` は公開共有トークン専用の別経路であり、
 * メンバーへ配るものではない（[[toMemberDocRole]] と同じ理由）。
 */
export function canGrantDocRole(actor: DocRole, target: DocRole): boolean {
  if (target === 'External') return false;
  return RANK[target] <= RANK[actor];
}
