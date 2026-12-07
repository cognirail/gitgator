// 网关收推送的判据：receive 输入、GitHub refs 快照、租约（old 必须等于 GitHub 当前值）、提交身份、转推读回对账。
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const ZERO_OID = /^0+$/;

export interface RefUpdate {
  readonly oldOid: string;
  readonly newOid: string;
  readonly ref: string;
}

export function isZeroOid(oid: string): boolean {
  return ZERO_OID.test(oid);
}

/** receive-pack 交给 hook 的 stdin：一行 <old> <new> <ref>；任何一行不合格整份拒 */
export function parseReceiveInput(text: string): readonly RefUpdate[] | undefined {
  const updates: RefUpdate[] = [];
  for (const line of text.split('\n')) {
    if (line === '') {
      continue;
    }
    const [oldOid, newOid, ref, ...rest] = line.split(' ');
    if (
      oldOid === undefined ||
      newOid === undefined ||
      ref === undefined ||
      ref === '' ||
      rest.length > 0
    ) {
      return undefined;
    }
    if (!OID.test(oldOid) || !OID.test(newOid)) {
      return undefined;
    }
    updates.push({ oldOid, newOid, ref });
  }
  return updates;
}

/** git ls-remote 的输出：<oid>\t<ref>；ref → oid */
export function parseRefSnapshot(text: string): ReadonlyMap<string, string> {
  const references = new Map<string, string>();
  for (const line of text.split('\n')) {
    const [oid, ref] = line.split('\t', 2);
    if (oid !== undefined && ref !== undefined && OID.test(oid) && !references.has(ref)) {
      references.set(ref, oid);
    }
  }
  return references;
}

export type LeaseIssue =
  | { readonly code: 'refAlreadyExists'; readonly ref: string; readonly current: string }
  | {
      readonly code: 'staleBase';
      readonly ref: string;
      readonly current: string | undefined;
      readonly base: string;
    };

export interface ForwardPlan {
  /** git push 的 --force-with-lease=<ref>:<快照值>，快照里没有就是空值（要求 GitHub 上不存在） */
  readonly leases: readonly string[];
  readonly refspecs: readonly string[];
}

export type LeaseDecision =
  | { readonly ok: true; readonly plan: ForwardPlan }
  | { readonly ok: false; readonly issue: LeaseIssue };

/** 每个更新的 old 必须等于 GitHub 当前值：网关缓存落后时拒「先 pull」，不覆盖别人的推送 */
export function planForward(
  updates: readonly RefUpdate[],
  snapshot: ReadonlyMap<string, string>,
): LeaseDecision {
  const leases: string[] = [];
  const refspecs: string[] = [];
  for (const { oldOid, newOid, ref } of updates) {
    const current = snapshot.get(ref);
    if (current !== undefined && isZeroOid(oldOid)) {
      return { ok: false, issue: { code: 'refAlreadyExists', ref, current } };
    }
    if (current !== oldOid && !isZeroOid(oldOid)) {
      return { ok: false, issue: { code: 'staleBase', ref, current, base: oldOid } };
    }
    leases.push(`--force-with-lease=${ref}:${current ?? ''}`);
    refspecs.push(isZeroOid(newOid) ? `:${ref}` : `${newOid}:${ref}`);
  }
  return { ok: true, plan: { leases, refspecs } };
}

export const IDENTITY_FIELD_SEPARATOR = '\u{1F}';

/**
 * git log --format=%h%x1f%an <%ae>%x1f%cn <%ce> 的每一行；字段数不是 3（身份里夹了分隔符）
 * 整行算不符，不能靠在名字里嵌分隔符凑出相等
 */
export function findIdentityMismatches(logText: string, wanted: string): readonly string[] {
  return logText
    .split('\n')
    .filter((line) => line !== '')
    .filter((line) => {
      const fields = line.split(IDENTITY_FIELD_SEPARATOR);
      return fields.length !== 3 || fields[1] !== wanted || fields[2] !== wanted;
    })
    .map((line) => line.replaceAll(IDENTITY_FIELD_SEPARATOR, ' | '));
}

export function countLogLines(logText: string): number {
  return logText.split('\n').filter((line) => line !== '').length;
}

/** git push --porcelain 的输出里有 Done 行或以 ! 开头的拒收行，就是 GitHub 给了明确结果 */
export function isDefiniteRejection(pushOutput: string): boolean {
  return pushOutput.split('\n').some((line) => line === 'Done' || line.startsWith('!'));
}

/** 转推结果不明时读回 GitHub：每个 ref 都已是目标值（删除即不存在）才算成功 */
export function isForwardApplied(
  updates: readonly RefUpdate[],
  after: ReadonlyMap<string, string>,
): boolean {
  return updates.every(({ newOid, ref }) =>
    isZeroOid(newOid) ? !after.has(ref) : after.get(ref) === newOid,
  );
}
