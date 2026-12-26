# Changelog

## 0.4.1

从 0.4.0 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。本版只修管理命令，推送的拦截与放行判据没变。

### 修复

- `gitgator uninstall`：写令牌没核到已撤销时停在第一项，什么都不删。此前会接着删掉固定入口，令牌撤销后没法重跑。其他项失败时留下 PATH 链接、固定入口与版本目录，修好后可以直接重跑。
- `gitgator doctor --fix` 跑第 5 步时，只在还没登记写令牌时才要你粘贴。此前已登记也会问，粘贴的新令牌不会被使用，也没有提示。
- `gitgator doctor` 会报安装第 4–7 步里第一个没做的步，退出 1。此前第 6、7 步没做时跳过相关检查，仍报「全部通过」。

## 0.4.0

从 0.3.x 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。本版只多拦、不少拦：原有规则的判据没变，新增的规则命中同样会拒，公开仓和私有仓都拒。确属误报的照抄拒绝输出里的 `gitgator allow add …`；`allow` 里已有的条目继续有效。

### 新增

- 密钥规则加入 [betterleaks](https://github.com/betterleaks/betterleaks) 里标为高置信度的几百条，例如 Azure 存储密钥、带密码的 MongoDB 连接串、JWT、写在 `curl` 命令里的认证头和密码、DigitalOcean、Grafana。完整清单见 [betterleaks-rules.ts](https://github.com/cognirail/gitgator/blob/main/src/domain/gator-rules/betterleaks-rules.ts)。按其 MIT 许可使用，许可原文随包附带；它的联网校验没有带进来，判断全在本机做。
- 密钥检测的代码改由独立的 gator-rules 仓维护，这里放一份副本（`src/domain/gator-rules/`）。副本被手改，测试会失败。

### 变更

- 拒绝信息和日志里的密钥不再露出前 6 个字符，改成占位符，例如 `AKIAFA***` 变成 `mock_aws_masked`。
- 一批内容（约 1 MB，单独一行更长时按整行算）5 秒内查不完就拒推，不放过没查完的内容。实测一个 125 MB 的文件约 3 秒查完。

## 0.3.0

从 0.2.x 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。本版只多拦、不少拦：升级后，推送里带下面这些格式会被拒，公开仓和私有仓都拒。确属误报的照抄拒绝输出里的 `gitgator allow add …`。

### 新增

- 四条新的密钥规则：`secret:npm`（`npm_` 访问令牌）、`secret:pypi`（pypi.org 的上传令牌，`pypi-AgEI` 开头；TestPyPI 的令牌不拦）、`secret:huggingface`（`hf_` 令牌）、`secret:stripe`（`sk_live_` 与 `rk_live_` 线上密钥；`sk_test_` 测试密钥不拦）。
- 已有规则补上此前漏掉的格式：
  - `secret:private-key`：PGP 私钥头（`PRIVATE KEY BLOCK`）。
  - `secret:aws`：`ASIA` 开头的 STS 临时凭据。
  - `secret:gitlab`：`gldt-` 部署令牌、`glrt-` runner 令牌、`glptt-` 流水线触发令牌。
  - `secret:slack`：`xapp-` 应用级令牌、`hooks.slack.com` 的 webhook 地址。
  - `secret:google`：`ya29.` 开头的 OAuth access token。

### 测试

- `src/domain/scan/rules.test.ts` 改成每条密钥规则都有正例，本版新增与改动的规则另有反例；规则表里缺了某条规则，测试直接失败。

### 文档

- 英文手册首行的版本标记跟到本版（内容此前已与中文手册同步，标记停在 0.2.2）。

## 0.2.4

从 0.2.x 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。本版会多拦一类内容，见「修复」第一条。

### 修复

- OpenAI 密钥规则漏检。`sk-proj-`、`sk-svcacct-`、`sk-admin-` 开头的新格式密钥，正文是 base64url，含 `_` 与 `-`；原规则要求前缀后连续 32 个字母数字。按 gitleaks 的格式定义随机生成 2 万个样例，`sk-proj-` 只命中 36%，另两种几乎不命中。现在这三种前缀后接 32 个以上的字母、数字、`_`、`-` 就拦；无前缀的旧格式判据不变。升级后，推送里带这类密钥会被拒，公开仓和私有仓都拒。
- 推送到 `.github` 这类以点开头的仓不再在解析阶段被拒。0.2.3 及更早的版本把所有点开头的仓名当成非法，组织的 `.github` 主页仓推不上。字面的 `.` 与 `..` 仍然拒。

### 文档

- 中文 README 改名为 `README-zh-CN.md`。npm 发布时把包目录里遍历到的第一个 `README.*` 当作页面正文，此前每一版在 npmjs.com 上显示的都是中文版；改名后显示英文版，与 GitHub 首页一致。
- README 链到在线实验台与项目主页（中英文）。
- README 新增一节，把 gitGator 和 GitHub 免费的 push protection、付费的 Secret Protection 并排对比（中英文）。

## 0.2.3

从 0.2.1 或 0.2.2 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。装了 0.2.2 的请升级。

### 修复

- 撤回 0.2.2 对扫描字节转换（`src/domain/scan/byte-text.ts`）的改写，恢复用 Node 的 `Buffer`。0.2.2 的纯 JS 实现结果与原实现一致，但慢约 200 倍（50MB 推送内容多花约 1.2 秒）。推送结果与拦截判据不变。

## 0.2.2

从 0.2.1 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。推送结果与拦截判据不变。

### 新增

- 英文操作手册 [docs/manual.en.md](docs/manual.en.md)，章节与中文手册一一对应；README 链到中英两版。

### 改动

- 扫描用的字节与文本互转（`src/domain/scan/byte-text.ts`）不再依赖 Node 的 `Buffer`，改用标准的 `TextDecoder` / `String.fromCodePoint`，浏览器里也能直接运行；新增等价测试逐字节对照原实现（全部 256 个单字节、非法 UTF-8、BOM、孤立代理项、5MB 长输入）。
- 中文手册两句提示改成与运行时实际输出一致（缓存刷新失败、不要用 root 运行）。

## 0.2.1

从 0.2.0 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。

### 修复

- 推送到仓名含大写的 GitHub 仓（如 `Owner/Repo`）时，GitHub 不再提示 `This repository moved. Please use the new location`。网关之前用全小写的地址转推和拉取，GitHub 不区分大小写照样收下，但每次都会打这条提示；现在改为按 remote 里的原大小写转推。推送结果与拦截判据不变。

## 0.2.0

### 从 0.1.x 升级：先卸载再重装

0.1.x 不能用 `gitgator update` 直接升到 0.2.0。升级时由已装的 0.1.x 写网关配置与规则，它不认识 0.2.0 新增的 GitLab 项，0.2.0 读到缺项会拒绝激活（失败即关，0.1.x 照常生效）。

1. `gitgator uninstall`（[手册 §9](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#9-卸载)：按提示到网页删掉网关写令牌）
2. `npm i -g gitgator@0.2.0`
3. `gitgator install`，按[手册 §1](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#1-安装)重新走一遍（会重新建网关写令牌）

卸载后到重装完成前，GitHub 推送会失败（安装时已撤掉你账号的直推授权），不会绕过网关直推。

### 新增

- GitLab 写网关：`gitlab_hosts` 里的主机和 github.com 一样经网关扫描后转推，凭据只在 gitgator 账号；`deny_tags` 按项目拒推 tag；自动合并的 push option 一律拒；可用 push options 建 MR（手册 §6.5）。

### 修复与收紧

- 配置不合格时，`update` 报出是哪一条，不再误报找不到源码 checkout。
- 配置报错只报行号与键名，不回显原行和值，误贴进配置的凭据不会打到终端。
