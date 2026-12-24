<div align="center">

<img src="https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/gitgator.png" alt="gitGator 吉祥物：一只审阅推送的鳄鱼守门员" width="160">

# gitGator

[English](README.md) · 中文

[![npm version](https://img.shields.io/npm/v/gitgator?logo=npm&color=cb3837)](https://www.npmjs.com/package/gitgator)
[![npm downloads](https://img.shields.io/npm/dm/gitgator?color=cb3837)](https://www.npmjs.com/package/gitgator)
[![node](https://img.shields.io/node/v/gitgator)](https://www.npmjs.com/package/gitgator)
[![license](https://img.shields.io/npm/l/gitgator)](LICENSE)

**不让密钥和内部名字流到 GitHub，哪怕推送来自以你身份运行的 AI agent。**

macOS 上你自己的账号绕不过去的推送网关。

</div>

## 为什么需要它

你让 Claude Code、Codex 或 Cursor 在 Mac 上替你提交、推送。某天下午，agent 把一个 AWS 密钥贴进了测试夹具，或者在提交说明里写了客户名，你还没来得及看就推到了公开仓。事后删提交也晚了：公开仓的推送几分钟内就会被扫密钥的爬虫抓走。

常见的防线拦不住这种事：

- **GitHub 免费的 push protection** 只查 GitHub 内置的密钥格式，而且只查公开仓。**拦你自己的关键字**（公司名、内网域名、客户名）要 GitHub Secret Protection：**每个活跃提交者每月 19 美元，只卖给组织**，个人账号买不到。
- **gitleaks、pre-commit、pre-push hook** 跑在你的账号里：`git push --no-verify` 就跳过了；以你身份跑的 agent 能做你能做的一切，包括读你的 gh 令牌直接调 API。

gitGator 把检查挪到你够不着的地方：**你的账号里根本没有 GitHub 写凭据。** 每次推 GitHub 都先经过一个独立的 macOS 用户，扫干净了才转推。`git fetch` / `pull` / `clone` 用只读令牌照常工作。

## 适合谁

- 在 macOS 上让 AI agent 以自己账号提交、推送的开发者。
- 同一台机器上既有开源或个人项目、又有公司或客户代码，绝不想让公司名、内网域名、客户名出现在公开仓的人。
- 没有 GitHub Secret Protection 的个人开发者（个人账号买不到）。

不适合：要给团队统一下发策略（用 GitHub Secret Protection）、在 Linux 或 Windows 上工作、离不开终端里的 `gh` 写命令（建仓、合 PR 要改到网页上做）。

## 你得到什么

- 推送里出现私钥、AWS 密钥，或 GitHub / GitLab / OpenAI / Anthropic / Slack / Google / npm / PyPI / Hugging Face / Stripe 令牌：整次推送被拒，不论公开还是私有仓。
- 你自己的关键字表：公开仓拦，私有仓放行。
- 只能用你配置的提交身份、只能推你列出的 owner。
- 对你、你的脚本、每个 agent 一视同仁：`--no-verify`、换 hooks 路径、用 GUI 客户端都绕不过去。
- 误报一条命令解决：拒绝信息里直接给出可运行的 `gitgator allow add …`。

## 实际效果

在浏览器里直接试：[在线实验台](https://halo.xin/labs/gitgator/)在页面里模拟 Mac、git 和 GitHub，跑的是 gitGator 的真实判定，不向外发送任何内容。

用真实的 helper、网关与扫描录制，GitHub 换成本机替身（`docs/demo/record.sh` 可重录）。终端输出是英文。每段都写了对应设置在哪；`gitgator install` 会逐项问一遍。

### `--no-verify` 绕不过去

无需配置：你的账号里没有 GitHub 写令牌，推 GitHub 只能经过网关。

![git push --no-verify 照样被网关拒绝](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/01-no-bypass.gif)

![git push --no-verify 照样被网关拒绝（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/01-no-bypass.png)

### 你的关键字：公开仓拦，私有仓放行

配置在 `~/.config/gitgator/keywords`，一行一个词（`word:<词>` 只按整词命中）。加一个词：`gitgator keywords add <词>`。

![含关键字的推送在公开仓被拒，在私有仓通过](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/02-keywords.gif)

![含关键字的推送在公开仓被拒，在私有仓通过（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/02-keywords.png)

### 只认你的提交身份

配置在 `~/.config/gitgator/config` 的 `identity`，改完跑 `gitgator update`。

![用公司邮箱提交的推送被拒](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/03-identity.gif)

![用公司邮箱提交的推送被拒（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/03-identity.png)

### 只推你列出的 owner

配置在 `~/.config/gitgator/config` 的 `owners`，空格分隔，改完跑 `gitgator update`。

![推往 owners 之外的仓被拒](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/04-owners.gif)

![推往 owners 之外的仓被拒（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/04-owners.png)

### 其他 host 原样放行；挂着公司 remote 的仓推不上 GitHub

配置在 `~/.config/gitgator/config` 的 `pass_hosts` 与 `refuse_remote_hosts`。加放行 host：`gitgator pass add <host>`；改其他项后跑 `gitgator update`。

![推放行 host 直接通过；同一个仓推 GitHub 被拒](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/05-hosts.gif)

![推放行 host 直接通过；同一个仓推 GitHub 被拒（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/05-hosts.png)

### 误报一条命令解决

无需预先配置：`gitgator allow add` 把例外写进 `~/.config/gitgator/allow`，只对这个仓的这个路径生效。

![拒绝信息给出 gitgator allow add；执行后同一次推送通过](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/06-false-positive.gif)

![拒绝信息给出 gitgator allow add；执行后同一次推送通过（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/06-false-positive.png)

### 密钥：私有仓也拦

内置规则：私钥、AWS 密钥，以及 GitHub / GitLab / OpenAI / Anthropic / Slack / Google / npm / PyPI / Hugging Face / Stripe 令牌，无需配置。

![带 AWS 密钥推往私有仓被拒](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/07-secrets.gif)

![带 AWS 密钥推往私有仓被拒（完整输出）](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/07-secrets.png)

## 怎么工作

![一次 git push 经过 gitGator 的时序：按 host 分流，网关依次查 owners、提交身份、内容，全过才转推 GitHub](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/how-it-works.zh-CN.png)

- 写令牌只在 `/Users/gitgator`，你的账号读不到。
- 网关代码与规则在 root 所有的版本目录里，经固定入口 `/usr/local/libexec/gitgator` 访问。每次改动都由你导出、展示提交与说明首行，`sudo -k` 激活时 root 重算出同一个清单哈希才生效。
- 客户端手段没用：`--no-verify`、换 `core.hooksPath`、GUI 客户端。agent 删掉推送改写或 helper，推 GitHub 仍因没有凭据失败，`gitgator doctor` 会报出。
- 拿不准就拒（fail closed）：缓存落后、GitHub 拒收、网络故障、可见性不明（按公开处理）。

## 拦什么

| 规则                                                                                                   | 公开仓 | 私有仓 |
| ------------------------------------------------------------------------------------------------------ | ------ | ------ |
| 密钥格式：私钥、AWS、GitHub、GitLab、OpenAI、Anthropic、Slack、Google、npm、PyPI、Hugging Face、Stripe | 拦     | 拦     |
| 你的关键字表（子串，或用 `word:` 按整词）                                                              | 拦     | 放行   |
| 提交身份（author 与 committer 必须等于配置的身份）                                                     | 校验   | 校验   |
| 仓的 owner 不在你的 `owners` 里                                                                        | 拒绝   | 拒绝   |

扫本次推送新增的全部内容：提交说明、文件名、文件内容（Git LFS 对象网关读得到就扫，读不到就拦）、附注 tag 和 ref 名。GitHub 上已有的行不重复拦。可见性每次推送都问 GitHub API，不缓存；只有明确的 `"private": true` 才算私有。唯一的例外口是按仓、按路径登记的误报清单（`gitgator allow`）。

## 和 GitHub 自带防护的对比

GitHub 也拦密钥，在推送到达它的服务器时检查。gitGator 在你的 Mac 上、内容发出之前检查，通过后再转推，所以 GitHub 那一层只要开着就照常生效。

|                         | GitHub push protection（免费）                                                                                                          | GitHub Secret Protection（付费） | gitGator                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------- |
| 谁能用                  | 公开仓                                                                                                                                  | GitHub Team 或 Enterprise 的组织 | 任何账号；只支持 macOS                                                                       |
| 价格                    | 免费                                                                                                                                    | 每个活跃提交者每月 19 美元       | 免费（MIT）                                                                                  |
| 私有仓                  | 不支持                                                                                                                                  | 支持                             | 支持                                                                                         |
| 在哪里检查              | GitHub 服务器                                                                                                                           | GitHub 服务器                    | 你的 Mac，推送发出之前                                                                       |
| 厂商密钥格式            | 数百种令牌（[GitHub 的清单](https://docs.github.com/en/code-security/secret-scanning/introduction/supported-secret-scanning-patterns)） | 同一份清单里更多的种类           | 私钥、AWS、GitHub、GitLab、OpenAI、Anthropic、Slack、Google、npm、PyPI、Hugging Face、Stripe |
| 你自己的词              | 不支持                                                                                                                                  | 自定义 pattern                   | 关键字表，公开仓拦                                                                           |
| 没有固定格式的密码      | 不支持                                                                                                                                  | AI 识别                          | 不支持                                                                                       |
| 被拦后怎么放行          | 推送者自己在网页上放行                                                                                                                  | 可以要求审批人批准               | 按仓、按路径登记例外，要输 macOS 密码确认；命中在提交说明、文件名、ref 名里的放不了          |
| 仓里已有的密钥告警      | 有                                                                                                                                      | 有                               | 没有，只检查推送                                                                             |
| 提交身份与 owner 白名单 | —                                                                                                                                       | —                                | 每次推送都校验                                                                               |

gitGator 认识的厂商格式比 GitHub 少得多。它补的是 GitHub 没管的部分：推送的人或 agent 绕不过这道检查，私有仓不用付费，还能拦你自己的名字和错误的提交身份。GitHub 两列于 2026-12-24 对照 [About GitHub Advanced Security](https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security) 与 [GitHub Security plans](https://github.com/security/plans) 核过。

## 安装

前提：macOS（arm64 或 x64）、CommandLineTools（`xcode-select --install`）、Node.js 24.22.2 或更新、一个 GitHub 账号。

```sh
npm i -g gitgator
gitgator install   # 第 1–3 步（语言、配置、关键字、放行 host），再装第一个网关版本，再做第 4–7 步
```

也可以从源码装：`git clone https://github.com/cognirail/gitgator`，在仓里跑 `mise exec -- node src/entry/cli/main.ts install`。

用你自己的账号跑，不要加 `sudo`：需要 root 的地方 gitGator 自己调 `sudo -k`。每步记进度，中断了重跑同一条命令。`gitgator install --dry-run` 打印将执行的每个动作，不改任何东西。有三件事故意留给你手动做：签写令牌、签只读令牌、在 GitHub 上撤掉本机的写权限。细节见 [docs/manual.md](docs/manual.md)。

从旧的 bash 版升级：按 [docs/manual.md](docs/manual.md) 的「从旧版迁移」做。

## 日常

1. **照常推送。** 新 clone 的仓和已有的仓都不用设置。
2. **被误报拦了？** 拒绝输出里有现成的 `gitgator allow add …`；照抄执行，核对提交、确认、输密码。加关键字、加放行 host 同样一步：`gitgator keywords add <词>`、`gitgator pass add <host>`。
3. **自检：** `gitgator doctor`（`gitgator doctor --fix` 逐项问过后修能自动修的）。
4. **看最近的推送：** `gitgator log` 把网关日志和你的分流日志合在一起。

改了 `owners`、`identity` 等配置键：跑 `gitgator update`。升级 gitGator：`npm update -g gitgator` 后 `gitgator update`（源码装的：拉新代码后 `gitgator update`）。

## 代价

- 每次推 GitHub 多几次到 GitHub 的往返（刷新缓存、查可见性、转推）。
- 网关坏了，什么都推不上 GitHub（fail closed）。`gitgator uninstall` 还原 gitGator 加的一切，含 macOS 用户 `gitgator`；`gitgator uninstall --dry-run` 先列出来。安装时你撤掉的写权限要自己加回。
- 你的账号不再有可写的 gh：建仓、改设置、合 PR 走网页。读用 `gh-read <gh 子命令>`（只放行只读子命令）。
- 只支持 macOS。

## 文档

运行时提示有中文和英文（配置里 `lang = zh|en`，安装第一问就问）。手册有[中文](docs/manual.md)和[英文](docs/manual.en.md)两版。[项目主页](https://halo.xin/projects/gitgator/)有已审定发布版的手册和更新日志。

- [docs/manual.md](docs/manual.md)：安装、日常、拒绝输出、日志、规则、命令、从旧版迁移、排障
- [docs/design.md](docs/design.md)：威胁模型、机制、设计取舍

## 测试

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check   # 类型检查、编译、lint、格式、全部测试；不用 sudo，GitHub 用本地裸仓代替
```

## 许可

MIT
