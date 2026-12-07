// 规则零 override：全部来自 @cognirail/eslint-config。
// 旧 bash / perl 实现（bin、libexec、test）在重写完成那一批整体删除，迁移期间不进 lint。
import { defineConfig } from '@cognirail/eslint-config';

export default defineConfig({
  tsconfigRootDir: import.meta.dirname,
  ignores: ['bin/**', 'libexec/**', 'test/**'],
});
