# gitGator 操作手册

怎么装、怎么用、出了问题怎么办。为什么这么设计见 [design.md](design.md)。

下文的 `bin/gitgator` 都在本仓根目录下跑。带 `sudo` 的命令要在真终端里跑（agent 的 shell 通常没有 tty，sudo 会报 `a terminal is required`）。

## 1. 安装

前提：macOS、CommandLineTools（`xcode-select --install`）、一个 GitHub 账号。

一键安装（推荐）：

```sh
bin/gitgator install --init   # 用你自己的账号跑；需要 root 的阶段它会调 sudo，届时输一次密码
```

它按下面第 1、2 步的顺序全部跑完：缺 `~/.config/gitgator/config` 时问登录名、owners、提交身份并写好；关键字表还是示例时打开让你改；root 阶段自己调 `sudo`（第一次带 `-k`，结束时 `sudo -k` 作废缓存）；问你要不要签只读 PAT；两次 probe 也由它跑。中断后重跑同一条命令，从没完成的阶段续。

想逐步控制时，按下面手动跑：

1. 写配置：

   ```sh
   mkdir -p ~/.config/gitgator
   cp examples/config examples/keywords examples/allow ~/.config/gitgator/
   ```

   改 `config` 里的 `owners`、`login`、`identity`；把 `keywords` 换成你自己的词（公司名、内网域名、客户名）。这份关键字表是私有的，不要提交到任何公开仓。

2. 按顺序跑七步：

   | 步 | 命令 | 你要做的 |
   | --- | --- | --- |
   | 1 | `sudo -k bin/gitgator install 1` | 签 classic PAT：只勾 `repo`、`workflow`，No expiration，粘贴进提示。脚本建用户、装 libexec、建 canary 仓并跑拦截用例 |
   | 2 | `bin/gitgator read-token` | 可选：签 fine-grained PAT（Public repositories，不加权限），给 `bin/gh-read` 用 |
   | 3 | `sudo -k bin/gitgator install 2` | 确认扫出的仓清单 |
   | 4 | `bin/gitgator probe allow` | 撤权前正控：证明你的旧凭据此刻还能写 |
   | 5 | `sudo -k bin/gitgator install 3` | 网页撤旧授权：OAuth Apps 撤 GitHub CLI，删 GitHub 上的 SSH 公钥，删其他带写权限的 PAT |
   | 6 | `bin/gitgator probe deny` | 确认 SSH、HTTPS、API 三条直写路径全被拒 |
   | 7 | `sudo -k bin/gitgator install 4` | 收尾 |

   中断后重跑 `sudo -k bin/gitgator install` 会从没完成的阶段续跑。

3. 挂每日自检（可选）：用 launchd 或任何调度器每天跑一次 `bin/gitgator check`，非 0 退出时通知你。

## 2. 日常推送

接入网关的仓照常 `git push` / `git pull`，remote 是 `file:///Users/gitgator/repos/<owner>/<repo>.git`。一次推送约 6 秒。

被拒时按网关输出处理：

| 网关输出 | 原因 | 处理 |
| --- | --- | --- |
| `author / committer 不是 …` | 提交身份不对（多见于接入前的旧提交） | 本仓已配好身份；对未推的提交 `git rebase -r --exec "git commit --amend --no-edit --reset-author" <基点>` 后重推 |
| `先停下当前操作，git pull --rebase 后再推` | GitHub 上有你本地没有的提交（网页改过、别的设备推过） | 停下手上的事，`git pull --rebase`，解决冲突后再推 |
| `[push-scan] 拦截 … kw:<词>` | 公开仓里出现了关键字表里的词 | 改掉内容；确属误报见 §4 |
| `[push-scan] 拦截 … secret:<类型>` | 出现密钥格式（公开、私有仓都拦） | 删掉密钥并轮换它；测试夹具里的假 key 见 §4 |
| `读不到 GitHub 上 … 的 refs，未转推` | 网络或 GitHub 故障 | 稍后重推 |
| `转推结果未知` | 转推后读回对不上 | **不要直接重推**：先 `git fetch` 看 GitHub 上是否已生效 |

## 3. 接入 / 退出一个仓

```sh
sudo -k bin/gitgator add <仓目录>      # 接入：建网关缓存仓、登记、改 remote 与本仓身份
sudo -k bin/gitgator remove <仓目录>   # 退出：按接入前的快照恢复 remote 与身份
```

只接受 owner 在 `owners` 里的 GitHub 仓。有 `upstream` remote 的 fork 仓会自动登记上游，上游已有的提交不查身份。

你的账号没有 GitHub 凭据，私有仓不能直接 `git clone`。新仓这样拿：

```sh
git init <目录> && git -C <目录> remote add origin https://github.com/<owner>/<repo>.git
sudo -k bin/gitgator add <目录>
git -C <目录> pull origin <默认分支>
```

## 4. 改规则、放行误报

网关只认 root 所有的 `policy/allow`，不认文件里的行内放行标记，也不认环境变量。

1. 改 `~/.config/gitgator/allow`（一行 `github.com/<owner>/<repo> <路径通配> <规则通配>`）或 `keywords`
2. `bin/gitgator update`：显示与已装版本的差异和清单哈希
3. 核对差异只有预期改动后，`sudo -k bin/gitgator activate <哈希>`

升级 gitGator 本身（`git pull` 本仓后）也走这三步。只改了 `bin/gitgator` 不用 update。

## 5. 自检与凭据

| 事 | 命令 |
| --- | --- |
| 自检（执行链、各仓 hooksPath、写 PAT 有效且 scope 恰为 `repo, workflow`、待吊销的旧 PAT） | `bin/gitgator check` |
| 换写 PAT | `sudo -k bin/gitgator rotate`，再到 https://github.com/settings/tokens 删旧的 `gitgator`，`check` 确认旧 PAT 已 401 |
| 读 GitHub（issue / PR / API GET） | `bin/gh-read <gh 子命令>`，只读公开仓；换只读 PAT 跑 `bin/gitgator read-token` |
| GitHub 上的写操作（建仓、改设置、合 PR） | 网页 |

`ssh -T git@github.com` 被拒是预期。别的 Git 平台（GitLab、公司内网）不经网关，不受影响。

## 6. 客户端提前报错（可选）

网关的判决已经不可绕过。如果你还想在推之前就看到拦截（省一次往返），在 pre-push hook 里调同一个扫描器：

```sh
#!/bin/sh
exec perl /path/to/gitgator/libexec/push-scan.pl "$@"
```

客户端模式读 `~/.config/gitgator/` 的同一份规则；推往网关的 remote 直接放行（判决交给网关），推往 `skip-hosts` 里主机的不扫。客户端模式认行内 `push-scan:allow` 和 `GITGATOR_SCAN_ALLOW=<规则>`，网关不认。

## 7. 卸载

```sh
sudo -k bin/gitgator uninstall
```

有待吊销的旧 PAT 时拒绝；否则让你在网页删掉写 PAT 并确认 401，再恢复各仓 remote、删 sudoers 和用户。卸载后要推 GitHub，得重新给你的账号配凭据。

## 8. 排障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `sudo: a terminal is required` | 在没有 tty 的 shell 里跑了 sudo | 换到自己的终端 |
| 弹「找不到用于存储的钥匙串」 | gitgator 的 git 用上了系统的 osxkeychain | 点取消；重跑 `sudo -k bin/gitgator install 1`（会重写 credential.helper） |
| `fatal: Unable to read current working directory` | gitgator 读不了调用方的当前目录 | 已在脚本里先 `cd /`；若自己手动以 gitgator 身份跑命令，也先 `cd /` |
| `check` 报执行链 | 网关会执行的某个文件或祖先目录变得非 root 可写（如 CommandLineTools 被重装） | 按输出的路径修权限，或重装 CommandLineTools 后再 `check` |
| `check` 报写 PAT 认证失败 | PAT 被删或过期 | `sudo -k bin/gitgator rotate` |
| canary 上留下一个 `gg-probe-*` 分支 | 空 canary 第一次推的分支成了 GitHub 默认分支，删不掉 | 不用管，只此一条 |

## 9. 测试

```sh
bash test/gitgator.test.sh    # 网关：不用 sudo，GitHub 用本地裸仓代替
bash test/push-scan.test.sh   # 扫描器
```
