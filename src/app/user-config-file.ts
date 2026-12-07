// 读用户配置文件：文件不存在与内容不合格分开报，其余读错误带路径往上抛。
import { parseConfig, type ConfigParseResult } from '../domain/config.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';

export type UserConfigLoad = ConfigParseResult | { readonly ok: false; readonly missing: string };

export async function loadUserConfig(
  fileSystem: FileSystem,
  path: string,
): Promise<UserConfigLoad> {
  try {
    return parseConfig(await fileSystem.readText(path));
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return { ok: false, missing: path };
    }
    throw new Error(`cannot read config ${path}`, { cause: error });
  }
}
