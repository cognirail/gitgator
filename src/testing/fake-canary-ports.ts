// read gate / probe / 第 6 步用的端口替身：按 slug 预设 API 与推送结果，记下每次调用（不记令牌本身，只记是否带了令牌）。
import type { UserConfig } from '../domain/config.ts';
import { parseGithubRepository, type GithubRepository } from '../domain/github.ts';
import type { CanaryRead } from '../domain/read-token.ts';
import type { CanaryPush, PushAttempt } from '../port/canary-push.ts';
import type { ContentsWrite, GithubContents } from '../port/github-contents.ts';
import type { LocalFiles } from '../port/local-files.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';
import type { ReadTokenKeychain } from '../port/read-token-keychain.ts';
import type { ReadTokenStore } from '../port/read-token-store.ts';

export const READABLE: CanaryRead = { status: 200, isPrivate: true, expiry: { state: 'missing' } };
/** ssh、https、read gate 三种判据都认作「权限被拒」的输出 */
export const DENIED: PushAttempt = {
  isPushed: false,
  output: 'ERROR: Permission to halo/gitgator-canary.git denied to someone. (403)',
};
export const PUSHED: PushAttempt = { isPushed: true, output: '' };

export const TEST_NOW = new Date('2026-12-07T00:00:00Z');

export function canaryRepository(slug: string): GithubRepository {
  const parsed = parseGithubRepository(slug);
  if (parsed === undefined) {
    throw new Error(`bad test repository ${slug}`);
  }
  return parsed;
}

/** owner halo、canary halo/gitgator-canary 的配置 */
export const TEST_USER_CONFIG: UserConfig = {
  owners: ['halo'],
  login: 'halo',
  identity: { name: 'Halo', email: 'halo@example.com' },
  language: 'en',
  scanRoot: undefined,
  refuseRemoteHosts: [],
  passHosts: [],
  canaries: [canaryRepository('halo/gitgator-canary')],
  gitlabHosts: [],
  denyTags: [],
  allowAutoMerge: [],
};

/** read gate 要的一组替身，gate 字段可直接交给 runReadGate */
export function fakeGate(): {
  readonly tokens: MemoryReadTokens;
  readonly contents: FakeGithubContents;
  readonly push: FakeCanaryPush;
  readonly gate: {
    readonly tokens: ReadTokenStore;
    readonly contents: (token: string) => GithubContents;
    readonly push: CanaryPush;
    readonly now: () => Date;
  };
} {
  const tokens = new MemoryReadTokens();
  const contents = new FakeGithubContents();
  const push = new FakeCanaryPush();
  return {
    tokens,
    contents,
    push,
    gate: {
      tokens,
      contents: (token: string): GithubContents => contents.forToken(token),
      push,
      now: (): Date => TEST_NOW,
    },
  };
}

/** 每把令牌一套行为；没登记的令牌读 canary 得 401 */
export class FakeGithubContents {
  readonly behaviors = new Map<string, { read: CanaryRead; write: ContentsWrite }>();
  readonly calls: string[] = [];

  forToken(token: string): GithubContents {
    const behavior = this.behaviors.get(token) ?? {
      read: { status: 401, isPrivate: false, expiry: { state: 'missing' } },
      write: { status: 401, isRateLimited: false },
    };
    return {
      readCanary: (slug): Promise<CanaryRead> => {
        this.calls.push(`read ${slug}`);
        return Promise.resolve(behavior.read);
      },
      writeFile: (slug, file): Promise<ContentsWrite> => {
        this.calls.push(`write ${slug} ${file}`);
        return Promise.resolve(behavior.write);
      },
    };
  }
}

export class FakeCanaryPush implements CanaryPush {
  tokenPush: PushAttempt = DENIED;
  readonly directPush: Record<'ssh' | 'https', PushAttempt> = { ssh: DENIED, https: DENIED };
  readonly calls: string[] = [];

  withToken(slug: string): Promise<PushAttempt> {
    this.calls.push(`token ${slug}`);
    return Promise.resolve(this.tokenPush);
  }

  direct(slug: string, transport: 'ssh' | 'https'): Promise<PushAttempt> {
    this.calls.push(`${transport} ${slug}`);
    return Promise.resolve(this.directPush[transport]);
  }
}

/** Keychain 替身：save 写进同一个 Map，find 从它读 */
export class MemoryReadTokens implements ReadTokenStore, ReadTokenKeychain {
  readonly tokens = new Map<string, string>();
  isSaveFailing = false;

  find(owner: string): Promise<string | undefined> {
    return Promise.resolve(this.tokens.get(owner));
  }

  save(owner: string, token: string): Promise<boolean> {
    if (this.isSaveFailing) {
      return Promise.resolve(false);
    }
    this.tokens.set(owner, token);
    return Promise.resolve(true);
  }
}

export class MemoryGitConfig implements UserGitConfig {
  readonly values = new Map<string, string[]>();

  getAll(key: string): Promise<readonly string[] | undefined> {
    return Promise.resolve(this.values.get(key));
  }

  replaceAll(key: string, value: string): Promise<void> {
    this.values.set(key, [value]);
    return Promise.resolve();
  }

  add(key: string, value: string): Promise<void> {
    this.values.set(key, [...(this.values.get(key) ?? []), value]);
    return Promise.resolve();
  }

  drop(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }
}

export class MemoryLocalFiles implements LocalFiles {
  readonly files = new Map<string, string>();

  exists(file: string): Promise<boolean> {
    return Promise.resolve(this.files.has(file));
  }

  writeText(file: string, text: string): Promise<void> {
    this.files.set(file, text);
    return Promise.resolve();
  }

  copyOnce(from: string, to: string): Promise<boolean> {
    if (this.files.has(to)) {
      return Promise.resolve(true);
    }
    const source = this.files.get(from);
    if (source === undefined) {
      return Promise.resolve(false);
    }
    this.files.set(to, source);
    return Promise.resolve(true);
  }
}
