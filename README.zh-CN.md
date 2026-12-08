<div align="center">

<img src="docs/assets/gitgator.png" alt="gitGator 吉祥物：一只审阅推送的鳄鱼守门员" width="160">

# gitGator

[English](README.md) · 中文

**macOS 上你自己的账号绕不过去的 GitHub 推送网关。给个人开发者的自定义关键字拦截，也拦得住你账号下跑的 AI agent。**

</div>

## 是什么

这台机器上的每次 `git push` 都先到 gitGator。推 GitHub 由独立的 macOS 系统用户 `gitgator` 扫描，过了才转推；本机唯一的 GitHub 写凭据只在这个用户手里。推你信任的 host 原样放行；推其他 host 拒绝。`git fetch` / `pull` / `clone` 用只读令牌照常工作。

## 为什么

GitHub 有服务端 push protection，但：

- 免费部分只查 GitHub 内置的密钥格式，而且只查公开仓。
- **拦你自己的关键字**（公司名、内网域名、客户名）要 GitHub Secret Protection：**每个活跃提交者每月 19 美元，只卖给组织**。个人账号买不到。

本地工具（gitleaks、pre-commit、pre-push hook）能查自定义关键字，但它们跑在你的账号里：`git push --no-verify` 就跳过了；以你身份跑的 AI agent 能做你能做的一切，包括读你的 gh 令牌直接调 API。

gitGator 把检查挪出你的账号：**你的账号里根本没有 GitHub 写凭据。**

## 怎么工作

```
git push（任意 host）
  → 全局 url.gitgator::<前缀>.pushInsteadOf（前缀 git@ http:// https:// ssh://）；你的 remote 不变
  → git-remote-gitgator 按 host 分流：
     github.com      → sudo -n -u gitgator <入口>/gitgator-serve receive github.com/<owner>/<repo>
                       owner 在 owners 里？→ 提交身份 → 内容扫描（密钥格式；公开仓再查你的关键字）
                       全过 → git push --atomic 到 GitHub；任一不过整次失败
     pass_hosts      → 原样放行，用你原有的凭据
     其他 host        → 拒绝，提示加进 pass_hosts
git fetch / pull / clone → 经 HTTPS 直连 GitHub，用 Keychain 里按 owner 存的只读令牌
```

- 写令牌只在 `/Users/gitgator`，你的账号读不到。
- 网关代码与规则在 root 所有的版本目录里，经固定入口 `/usr/local/libexec/gitgator` 访问。每次改动都由你导出、展示提交与说明首行，`sudo -k` 激活时 root 重算出同一个清单哈希才生效。
- 客户端手段没用：`--no-verify`、换 `core.hooksPath`、GUI 客户端。agent 删掉推送改写或 helper，推 GitHub 仍因没有凭据失败，`gitgator doctor` 会报出。
- 拿不准就拒（fail closed）：缓存落后、GitHub 拒收、网络故障、可见性不明（按公开处理）。

## 拦什么

| 规则                                                          | 公开仓 | 私有仓 |
| ------------------------------------------------------------- | ------ | ------ |
| 密钥格式：私钥、AWS、GitHub、OpenAI、Anthropic、Slack、Google | 拦     | 拦     |
| 你的关键字表（子串，或用 `word:` 按整词）                     | 拦     | 放行   |
| 提交身份（author 与 committer 必须等于配置的身份）            | 校验   | 校验   |
| 仓的 owner 不在你的 `owners` 里                               | 拒绝   | 拒绝   |

扫本次推送新增的全部内容：提交说明、文件名、文件内容（Git LFS 对象网关读得到就扫，读不到就拦）、附注 tag 和 ref 名。GitHub 上已有的行不重复拦。可见性每次推送都问 GitHub API，不缓存；只有明确的 `"private": true` 才算私有。唯一的例外口是按仓、按路径登记的误报清单（`gitgator allow`）。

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

运行时提示有中文和英文（配置里 `lang = zh|en`，安装第一问就问）。文档暂时只有中文。

- [docs/manual.md](docs/manual.md)：安装、日常、拒绝输出、日志、规则、命令、从旧版迁移、排障
- [docs/design.md](docs/design.md)：威胁模型、机制、设计取舍

## 测试

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check   # 类型检查、lint、格式、全部测试；不用 sudo，GitHub 用本地裸仓代替
```

## 许可

MIT
