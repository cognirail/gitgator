<div align="center">

<img src="docs/assets/gitgator.png" alt="gitGator 吉祥物：一只守门的鳄鱼在审一次推送" width="160">

# gitGator

[English](README.md) · 中文

**一个绕不过去的 GitHub 推送网关：个人开发者也能用上自定义关键字拦截，连同账号下的 AI agent 一起拦。**

</div>

## 为什么要它

GitHub 有服务端 push protection，但：

- 免费版只查 GitHub 内置的密钥格式，只覆盖公开仓。
- **想拦自己的关键字**（公司名、内网域名、客户名），要买 GitHub Secret Protection：**每个活跃提交者每月 19 美元，而且只卖给组织**。个人账号花钱也买不到。

本地工具（gitleaks、pre-commit、pre-push hook）能查自定义关键字，可它们都跑在你的账号里：

- `git push --no-verify` 一下就跳过了。
- 和你同账号的 AI agent 能做你能做的一切：跳过 hook、改 hooksPath，或者直接拿你的 gh token 调 API。

gitGator 换了个位置做检查：**写凭据不在你的账号里**。

## 怎么做到的

```
任何 git push（任意 host）
  → 全局 pushInsteadOf 改写成 gitgator::<地址>；你的 remote 一字不改
  → git-remote-gitgator 按 host 分流：
     github.com      → sudo 免密入口 → 系统用户 gitgator
                       查可见性（GitHub API）→ 身份 → 密钥格式 → 关键字（公开仓）
                       全过 → git push --atomic 到 GitHub（持有唯一的写 PAT）；任一不过 → 整次推送失败
     pass_hosts      → 原样放行，用你原有的凭据
     其他 host       → 拒绝，提示加进 pass_hosts
git fetch / pull / clone → 用只读令牌直连 GitHub，网关不参与
```

- 写 PAT 只存在 `/Users/gitgator`（权限 700）。安装时撤掉这台机器上的写权限（本机的 gh 登录、本机在 GitHub 上的 SSH 公钥、存在本机的写 PAT），再给你的账号每个 owner 签一枚只读令牌（fine-grained、Contents 只读、有效期随你选，可以不限期；有到期日的，到期前 30 天每日 `doctor` 提醒续签），拉取照常。别的设备和 CI 上的凭据不动。
- 以后新 clone 的仓不用做任何事：全局改写接住所有推送。
- 网关代码和规则在 root 所有的 `/usr/local/libexec/gitgator`，你的账号改不了；改规则要 `sudo -k` 输密码，并核对清单哈希。
- 客户端怎么折腾都没用：`--no-verify`、改 `core.hooksPath`、换 GUI，判决都在 gitgator 的进程里做。agent 删掉改写规则或 helper，推 GitHub 照样因没有写凭据失败，每日 `doctor` 会报出来。
- 网关缓存落后、GitHub 拒收、网络超时，都按 fail-closed 处理：不确定就不放行，也不误报成功。

## 拦什么

| 规则 | 公开仓 | 私有仓 |
| --- | --- | --- |
| 密钥格式：私钥、AWS、GitHub、OpenAI、Anthropic、Slack、Google | 拦 | 拦 |
| 你的关键字表（子串或整词） | 拦 | 放行 |
| 提交身份（author 与 committer 必须是你配置的身份） | 校验 | 校验 |
| 目标仓 owner 不在你的 `owners` 里 | 拒绝 | 拒绝 |

扫的是本次推送新增的全部对象：提交说明、作者、文件名、文件内容（含二进制和 Git LFS 实体）、附注 tag、ref 名。GitHub 上已有的内容不重复拦。

仓是否私有，每次推送时实时问 GitHub API，不缓存：仓一转公开，下一次推送就全查。只有 API 明确返回 `"private": true` 才按私有；3 次请求都失败就按公开处理，拦截信息会写明。不做关键字白名单、不做可见性手动覆盖，唯一的例外是按仓、按路径登记的误报清单（`allow`）。

## 和别的方案比

| | gitGator | GitHub Secret Protection | gitleaks / pre-commit |
| --- | --- | --- | --- |
| 自定义关键字 | 有 | 有 | 有 |
| 个人账号可用 | 可以 | 不行，只卖给组织 | 可以 |
| 价格 | 免费 | 19 美元 / 活跃提交者 / 月 | 免费 |
| `--no-verify` 能绕过 | 不能 | 不能 | 能 |
| 同账号 agent 能绕过 | 不能 | 不能 | 能 |
| 平台 | macOS 单机 | GitHub 服务端 | 任意 |

## 支持的平台

| 代码托管平台 | 状态 |
| --- | --- |
| GitHub（github.com） | 已支持 |
| GitLab（gitlab.com 与自建） | 计划中 |
| Gitee（码云） | 计划中 |
| `install --init` 时选择平台 | 计划中 |

每个平台都要 gitgator 用户单独持有写凭据、单独判断可见性，所以逐个平台加。还没接入网关的平台可以加进放行名单 `pass_hosts`，原样放行。

## 快速开始

```sh
git clone https://github.com/cognirail/gitgator && cd gitgator
bin/gitgator install --init   # 用你自己的账号跑；需要 root 的步骤它自己调 sudo
```

`--init` 分七步，每次只问一件事：先选界面语言（中文或英文），再问 GitHub 登录名、owners 和提交身份；关键字表；GitHub 以外放行哪些 host；然后建网关、配写 PAT、把你的写权限换成只读令牌、开全局推送改写。只在需要 root 的步骤调 `sudo`。有三件事仍要你亲手做，这是故意的：签写 PAT、签只读令牌、在浏览器里撤掉本机的写凭据。中途停了就再跑同一条命令，从断点续。加 `--dry-run` 可以先看它会做的每个动作（打印「将执行：…」），不改任何东西。

每一步的细节见 [docs/manual.md](docs/manual.md)。

装完后 `bin/gitgator doctor` 做自检（加 `--fix` 逐项问过后修能自动修的），`bin/gitgator log` 看最近的推送，来自两份脱敏日志：网关的 `/var/log/gitgator/push.jsonl` 和分流日志 `~/.local/state/gitgator/route.jsonl`。网关拦下文件内容里的误报时，拒绝输出直接给出可执行的 `bin/gitgator allow add …`：它登记放行并跑 `update`，再由你 `activate`。

## 代价

- 每次推送多几次到 GitHub 的往返（刷新缓存、查可见性、转推）。
- 网关坏了，GitHub 仓全部推不出去（fail-closed）；`sudo -k bin/gitgator uninstall` 一键还原 gitGator 加的全部东西，包括 macOS 用户 gitgator（`--dry-run` 先列出来）；安装时你撤掉的写授权要自己重新加。
- 你的账号不再有可写的 gh：建仓、改设置、合 PR 走网页；拉取和读 API 用只读令牌（`bin/gh-read`）。
- 只支持 macOS，依赖系统自带的 bash 3.2、CommandLineTools git、curl、perl，没有其他依赖。

## 文档

运行时提示有中文和英文两套：`--init` 第一问选，或在 config 里写 `lang = zh|en`。

- [docs/manual.md](docs/manual.md)：安装、日常、改规则、排障
- [docs/design.md](docs/design.md)：威胁模型、架构、为什么这么设计；已知边界见第 13 节

## 测试

```sh
bash test/gitgator.test.sh    # 网关全链路，不用 sudo，GitHub 用本地裸仓代替
bash test/push-scan.test.sh   # 扫描器
```

## License

MIT
