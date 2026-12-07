// 可信 canary 状态（root 写在 /var/db/gitgator/canary，你的账号改不了）：第 5 步验收过的、login 本人的私有 canary。
// rotate 只推到这个仓，不用配置里你能改的 canary。
import path from 'node:path';

import { parseGithubRepository, type GithubRepository } from '../domain/github.ts';
import type { ReleaseStore } from '../port/release-store.ts';

const STATE_FILE = 'canary';
const STATE_MODE = 0o644;

export async function writeCanaryState(
  store: ReleaseStore,
  stateDirectory: string,
  canary: GithubRepository,
): Promise<void> {
  const text = `${canary.owner}/${canary.name}\n`;
  await store.writeFile(path.join(stateDirectory, STATE_FILE), text, STATE_MODE);
}

/** 没有或格式不对返回 undefined */
export async function readCanaryState(
  store: ReleaseStore,
  stateDirectory: string,
): Promise<GithubRepository | undefined> {
  const file = path.join(stateDirectory, STATE_FILE);
  return (await store.kind(file)) === 'file'
    ? parseGithubRepository(new TextDecoder().decode(await store.readRegularFile(file)).trim())
    : undefined;
}
