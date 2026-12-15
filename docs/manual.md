# gitGator 操作手册

怎么装、怎么用、被拒了怎么办、出了问题怎么查。为什么这么设计见 [design.md](design.md)。

## 0. 约定

- 下文的 `gitgator <子命令>` 指装好之后 PATH 上的 `gitgator`。装好之前（首装、从旧版迁移的头几步），在本仓根目录用 `mise exec -- node src/entry/cli/main.ts <子命令>` 代替，参数完全相同。
- 一律用你自己的账号跑，不要加 `sudo`：CLI 以 root 运行会直接退出；需要 root 的步骤它自己调 `sudo -k`（每次要密码）。
- 要输 sudo 密码的命令在你自己的终端里跑。agent 的 shell 通常没有终端，sudo 会报 `a terminal is required`。
- 每条命令都能加 `--help` 看用法；顶层 `gitgator --help` / `-h` 等同 `gitgator help`；`gitgator help --all` 列出全部命令。

## 1. 安装

前提：macOS（arm64 或 x64）、CommandLineTools（`xcode-select --install`）、Node.js 24.22.2 或更新、一个 GitHub 账号。

```sh
npm i -g gitgator
gitgator install
```

从源码装：`git clone https://github.com/cognirail/gitgator`，在仓里跑 `mise exec -- node src/entry/cli/main.ts install`。两种装法之后的步骤相同；`source` 记下的是包目录或源码仓。

每次只问一件事；每步做完记状态（第 1–3 步看 `~/.config/gitgator/` 里的文件，第 4–7 步看 `/var/db/gitgator/stage4`…`stage7` 标记），中断了重跑同一条命令从断点续。第 4–7 步输完 sudo 密码后转圈，每项验证结束各打一行 ✓（过）或 ✗（没过），超过 1 秒的带耗时；✗ 那一项就是停下的地方，下面接着给原因和下一步。

| 步           | 做什么                                                                                                                                                                                                                                                                                                                                  | 你要做的                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1 写配置     | 先选界面语言（`1 中文 / 2 English`）；再依次问 GitHub 登录名、owners（默认是登录名加本地仓 remote 里你公开加入的组织）、提交身份（默认 noreply 邮箱）；整份按运行时同一判据校验过才写 `~/.config/gitgator/config`（600），并记下本仓位置 `source`                                                                                       | 回车接受默认值或改写；owners 里必须有登录名                                                                                      |
| 2 关键字表   | 从 `examples/keywords` 拷一份到 `~/.config/gitgator/keywords` 并打开编辑器；保存后校验（格式错、没有有效行都回去改；还是示例时问重编还是继续）                                                                                                                                                                                          | 填你自己的词（§6.2）                                                                                                             |
| 3 放行 host  | 列出本地仓推往的 GitHub 以外的 host 供多选，再问补充项，列出之后会被拒推的仓，确认后写 `pass_hosts`                                                                                                                                                                                                                                     | 勾选要原样放行的 host                                                                                                            |
| 首次激活     | 一键 `install` 或点名第 4 步时，固定入口还不在（或是旧版的真目录）就在第 4 步之前先做一次与 `gitgator update` 相同的激活：导出本仓 HEAD（npm 装的：从 registry 下载这一版并核对 sha512），展示版本、提交与说明首行、确认后 sudo 激活第一个网关版本                                                                                      | 确认；输登录密码                                                                                                                 |
| 4 建网关     | 展示计划并确认；建隐藏的系统用户 gitgator 与家目录、写 `/etc/sudoers.d/gitgator`（`visudo -c` 校验）、给 gitgator 配 git credential store、建推送日志目录                                                                                                                                                                               | 确认；输登录密码（这一次之后沿用到本次运行结束）                                                                                 |
| 5 网关写令牌 | 打开预填签发页；核令牌属主与 scope 后存进 gitgator 家目录；每个 owner 建一个私有 canary（同名已存在就换名，写回 config 的 `canary`）；以你的账号经网关推每个 canary；闸门：形似 AWS 密钥的文件必须被拦、workflow 文件必须推得上；把 login 本人的 canary 记进 root 的可信状态                                                            | 签 classic PAT：只勾 `repo`、`workflow`，粘贴进提示（不回显）                                                                    |
| 6 撤写留读   | `probe allow`（撤权前，确认旧路径此刻能写）→ `read-token`（每个 owner 签一枚只读令牌存 Keychain、写拉取配置、过发放门）→ root 退出本机 gh 登录 → 打开撤权页面等你撤完 → 经网关再推每个 canary                                                                                                                                           | 每个 owner 签一枚 fine-grained PAT（Contents: Read-only、Repository access 选 All repositories）；在网页撤本机写授权（§5），回车 |
| 7 开全局改写 | `probe deny`（本机直写 GitHub 的路必须全拒，不过就指出哪一路、等你处理后重验）→ 展示计划并确认 → 建 `/usr/local/bin` 下的三个链接 `git-remote-gitgator`、`gitgator`、`gh-read`（各指向 `<入口>/<同名启动器>`）→ 首次改写前备份 `~/.gitconfig` → 写四条 `pushInsteadOf` 并读回 → 新 clone 私有 canary 实推：干净提交要过、含密钥的要被拦 | `probe deny` 不过时按提示处理后重验；确认                                                                                        |

撤完旧授权到第 7 步开好改写之间，直接推 GitHub 会报认证失败；这几步在同一次运行里接续。

单独跑某一步：`gitgator install 5`（数字 4–7）。点名的步照跑，不看完成标记；只有不带数字的一键续跑才跳过已完成的步。单点第 5–7 步不做首次激活：固定入口还不是当前版本时，这几步（以及 `rotate`、`uninstall` 等其他要 root 的命令）直接拒，提示先 `gitgator update`；只有激活本身可以用本仓代码以 root 运行。

预演：`gitgator install --dry-run` 读真实现状、走同一套编排与判断，把每个写动作打成一行「将执行」，只有 root 读得到的项标「看不到」；不 sudo、不写文件、不改 gitconfig、不调 GitHub 写接口。要求第 1–3 步的配置已经在。依赖真推送、真签发才能下的结论（如 canary 闸门）显示「判不了（…要真跑才知道）」，不计入退出码。

## 2. 日常

新 clone 的仓、已有的仓都不用做任何事，照常 `git push` / `git pull`。

| 推往哪                                  | 怎么走                                      |
| --------------------------------------- | ------------------------------------------- |
| github.com，owner 在 `owners` 里        | 经网关扫描后转推                            |
| github.com，owner 不在 `owners` 里      | 拒绝                                        |
| `gitlab_hosts` 里的 host                | 经网关判 tag 与自动合并、扫描后转推（§6.5） |
| `pass_hosts` 里的 host                  | 原样放行，用你原有的凭据，不扫描            |
| 其他 host                               | 拒绝，提示加进 `pass_hosts`                 |
| 本地路径（`/path/repo.git`、`file://`） | 不改写、不拦                                |

拉取（fetch / pull / clone）不经网关：`git@github.com:` 地址经全局 `insteadOf` 改走 HTTPS，`git-credential-gitgator` 按请求路径的 owner 从 Keychain 取只读令牌。

日常四个动作：

| 想做什么             | 命令                                                     |
| -------------------- | -------------------------------------------------------- |
| 误报放行             | 照抄拒绝输出里的 `gitgator allow add …`（§6.3）          |
| 加关键字 / 放行 host | `gitgator keywords add <词>`、`gitgator pass add <host>` |
| 自检                 | `gitgator doctor`（§8）                                  |
| 看最近的推送         | `gitgator log`（§4）                                     |

## 3. 推送被拒时

输出以 `[gitgator] 拒绝：`（英文界面 `[gitgator] refused:`）开头，后面是下表「输出」列的原文（取自 `src/i18n/zh.ts`、`gateway-zh.ts`、`helper-zh.ts`；英文对照在同目录的 `*-en.ts`）。

### 3.1 分流阶段（你的账号里的 helper，还没到网关）

| 输出                                                                                                                        | 原因                                   | 处理                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `<owner> 不在 owners：gitGator 只经网关写 owners 里的 GitHub 仓；要写它的仓就在 ~/.config/gitgator/config 的 owners 加上它` | 推别人的仓（如 fork 的上游）           | 推自己的 fork；确要经网关写该 owner，加进 `owners` 后 `gitgator update`                            |
| `<host> 不在放行名单：要放行就在 ~/.config/gitgator/config 的 pass_hosts 加上它`                                            | host 既不是 GitHub 也不在 `pass_hosts` | `gitgator pass add <host>`                                                                         |
| `本仓还有 <host> 的 remote（<remote>），按 refuse_remote_hosts 拒推 GitHub；…`                                              | 混合仓防手滑                           | 确认没推错仓；确要推就删掉那个 remote，或从 `refuse_remote_hosts` 去掉该 host 后 `gitgator update` |
| `认不出的推送地址：…` / `认不出的 GitHub 仓：…`                                                                             | 地址解析不出 host 或 `owner/repo`      | 检查 remote 地址                                                                                   |
| `<host> 经 SSH 配置实际连到 <目的地>：GitHub 只经网关，不能走放行分支`                                                      | 放行 host 是指向 GitHub 的 SSH 别名    | 别用别名推 GitHub                                                                                  |
| `… 的 SSH 命令带引号或 shell 元字符：…，不放行` / `… 的 SSH 命令不是 ssh，…` / `ssh -G 解析不出 … 的实际目的地，不放行`     | 放行 host 走 SSH 时核不了实际目的地    | `GIT_SSH_COMMAND` / `core.sshCommand` 写成不带引号、绝对路径的 ssh 命令                            |
| `gitGator 只管推送，不接 <服务>` / `放行分支只接推送（git-receive-pack），不接 <服务>`                                      | 拉取走到了 `gitgator::` 地址           | 拉取不要用 `gitgator::` 前缀的地址                                                                 |

### 3.2 网关阶段

| 输出                                                                                                                                                                         | 原因                                             | 处理                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `<owner> 不在 owners：网关按已激活的策略判（…）；加上它后跑 gitgator update 生效`                                                                                            | 你改了 config 的 `owners` 但还没激活             | `gitgator update`                                                                                                                         |
| `<ref> 有提交的 author / committer 不是 <身份>：…`                                                                                                                           | 提交身份不对                                     | `git config user.name / user.email` 设好后，对未推的提交 `git rebase -r --exec "git commit --amend --no-edit --reset-author" <基点>` 再推 |
| `<ref> 在 GitHub 上已存在（…），网关缓存落后：先停下当前操作，git pull --rebase 后再推` / `<ref> 在 GitHub 上是 …，不是你基于的 …：先停下当前操作，git pull --rebase 后再推` | GitHub 上有你本地没有的提交                      | 停下手上的事，`git pull --rebase`，解决冲突后再推                                                                                         |
| `拦截：推往 <仓> 的内容命中 N 处敏感规则`，下一行 `仓可见性：公开` 或 `仓可见性：私有（只查密钥格式）`                                                                       | 公开仓里有关键字，或任意仓有密钥格式             | 改掉内容（真密钥要轮换）；确属误报照抄下面列出的 `gitgator allow add …`（§6.3）                                                           |
| 同上，下一行 `仓可见性：未能确认（GitHub API 重试 3 次仍失败），按公开处理。网络恢复后重推会重新查询。`                                                                      | GitHub API 查不到可见性                          | 私有仓：网络恢复后重推；先 `gitgator visibility <owner>/<repo>` 看判断                                                                    |
| 命中行带 `lfs-unreadable  本地没有 LFS 对象 …，无法检查`                                                                                                                     | 网关读不到 LFS 对象的内容                        | 需要扫的内容不要放 LFS                                                                                                                    |
| `命中在提交说明、文件名或 ref 名里，allow 放不了：改掉后重推`                                                                                                                | 命中不在文件内容里                               | 改掉后重推                                                                                                                                |
| `从 GitHub 刷新 <仓> 的缓存失败（网络？仓不存在？），未推送` / `读不到 GitHub 上 <仓> 的 refs，未转推`                                                                       | 网络或 GitHub 故障，或仓不存在                   | 稍后重推                                                                                                                                  |
| `GitHub 拒收，GitHub 与网关都未更新：…`                                                                                                                                      | GitHub 拒了（分支保护等）                        | 按后面附的 GitHub 原文处理                                                                                                                |
| `转推结果未知（…）：稍后 git fetch 核对，不要直接重推`                                                                                                                       | 转推后读回对不上或读不回                         | **不要直接重推**：先 `git fetch` 看 GitHub 上是否已生效                                                                                   |
| `执行链校验未过（跑 gitgator doctor 看明细）` / `网关部件缺失或为空：…`                                                                                                      | 网关会执行或读入的文件被改得非 root 可写，或缺了 | `gitgator doctor` 看是哪个路径                                                                                                            |
| `关键字表第 N 行：word: 后面是空的，写成 word:<词>` / `allow 第 N 行要三列：<仓> <路径通配> <规则通配>` / `读不到网关规则文件 …`                                             | 已激活的规则文件坏了                             | 改 `~/.config/gitgator/` 下对应文件后 `gitgator update`                                                                                   |
| `<项目> 在 deny_tags 里，网关不推 tag（<ref>）：…`                                                                                                                           | 往部署类项目推 tag                               | tag 在 GitLab 页面上建，或经你自己的凭据推                                                                                                |
| `<项目> 不在 allow_auto_merge 里，不接受 push option <选项>：…`                                                                                                              | 建 MR 时带了「流水线通过后自动合并」             | 去掉该 `-o` 重推，合并在 GitLab 页面上点                                                                                                  |
| `网关凭据文件 … 里没有 <host> 的写令牌：…`                                                                                                                                   | 没放 GitLab 写令牌                               | 按 §6.5 放好                                                                                                                              |
| `网关内部出错，按拦截处理：…`                                                                                                                                                | 网关意外异常                                     | 附原文报 issue；`gitgator doctor`                                                                                                         |

不中断推送、只提示的两句：`查 <仓> 是否 fork 没拿到 200（…）：本次不豁免上游提交的身份校验`、`取 fork 上游 <仓> 失败：本次不豁免上游提交的身份校验`。fork 仓里 GitHub 上游已有的提交平时不查身份，这两种情况下照查。

## 4. 推送日志

`gitgator log` 把两份日志（连同轮转出的 `.1`）合在一起，按时间倒序打印最近 20 条；`gitgator log 50` 打印 50 条。

| 日志                                  | 谁写                                                                     | 用途                                 |
| ------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ |
| `/var/log/gitgator/push.jsonl`        | gitgator 用户在网关 pre-receive 里写，每次经网关的推送一行；你能读不能写 | 可信的推送记录                       |
| `~/.local/state/gitgator/route.jsonl` | helper 在你的账号里写，每次分流一行                                      | 你的账号能改，只用来查功能，不作证据 |

每行一个 JSON 对象，`ts` 在最前（本地时间加时区，如 `2026-12-07T10:00:00+0800`），其余键按字典序：

| 键        | 出现在 | 含义                                                                                                                       |
| --------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| `route`   | 两份   | `gateway` / `pass` / `refuse`                                                                                              |
| `host`    | route  | 推送地址的 host                                                                                                            |
| `repo`    | 两份   | `owner/repo`（route 里是地址路径去掉 `.git`）                                                                              |
| `reason`  | route  | 拒绝时的拒因原文（界面语言）                                                                                               |
| `verdict` | push   | `allow` / `deny`                                                                                                           |
| `stage`   | push   | 停在哪一步：`snapshot` / `identity` / `scan` / `forward` / `readback`；放行为 `done`                                       |
| `commits` | push   | 身份校验看过的新提交数                                                                                                     |
| `forward` | push   | 转推结果：`ok` / `rejected` / `unknown` / `ok-readback`（读回确认成功）；没走到转推为空                                    |
| `secs`    | push   | 耗时（秒）                                                                                                                 |
| `ref`     | push   | 更新的 ref 名（数组）                                                                                                      |
| `vis`     | push   | 可见性：`private` / `public` / `unknown`；没查到这一步时没有这个键                                                         |
| `hit`     | push   | 命中（数组，至多 50 条）：`<规则> <位置>:<行号>`，规则是密钥规则名或 `keyword`（不记是哪个词），位置是文件路径加短提交哈希 |

不记：令牌、认证头、URL 里的 userinfo、命中的原文、关键词本身、文件内容、邮箱；ref 名、路径里形似密钥的部分打码后才写。每份超过 5 MB 时先轮转成 `<文件>.1`；写日志失败不影响推送。

## 5. 撤旧授权

标准是「这台机器上的账号（和 agent）碰不到 GitHub 写凭据」，不要求删光账号下的凭据。第 6 步按 `probe deny` 实测还写得进的那几路打开对应页面：

- SSH keys（`https://github.com/settings/keys`）：删本机公钥那条（`ssh-keygen -lf ~/.ssh/<key>.pub` 看指纹），其他设备的保留；本机私钥不用删（别的平台可能在用）。
- Personal access tokens（`https://github.com/settings/tokens` 与 `https://github.com/settings/personal-access-tokens`）：删存在本机的带写权限令牌（钥匙串、`.netrc`、环境变量、脚本）；别的设备、CI 在用的保留；`gitgator`、`gitgator-read-*` 不动。
- Authorized OAuth Apps（`https://github.com/settings/applications`）：本机 gh 已被退出登录；GitHub CLI 授权若别的设备在用可保留。

以后也不要把写令牌拷到这台机器。

## 6. 配置与规则

### 6.1 config 键

`~/.config/gitgator/config`，权限 600，一行一个 `key = value`，`#` 开头为注释，同一个键写多次以最后一次为准。只认下表的键，未知键或解析不了的行整份拒绝（`src/domain/config.ts`）。示例见 `examples/config`。

| 键                    | 来源                                                                                                 | 含义                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lang`                | 安装第 1 步第一问                                                                                    | 界面语言，`zh` 或 `en`，没写按 `zh`。改了要 `gitgator update`，网关的拒因才换语言                                                                                                |
| `login`               | 安装第 1 步，必填                                                                                    | 网关写令牌所属账号；必须在 `owners` 里                                                                                                                                           |
| `owners`              | 安装第 1 步，必填                                                                                    | 哪些账号 / 组织的 GitHub 仓可以经网关写，空格分隔                                                                                                                                |
| `identity`            | 安装第 1 步，必填                                                                                    | 提交身份，如 `Your Name <12345+your-login@users.noreply.github.com>`                                                                                                             |
| `pass_hosts`          | 安装第 3 步                                                                                          | 放行 host，空格分隔：`git.example.com` 只匹配这个 host；`*.example.com` 匹配它下面任意层子域，不匹配 `example.com` 本身；不能匹配 github.com；`pass_hosts =` 表示不放行任何 host |
| `canary`              | 安装第 5 步自动写                                                                                    | 每个 owner 至多一个私有 canary 仓（`owner/repo`），owner 必须在 `owners` 里                                                                                                      |
| `scan_root`           | 可选                                                                                                 | 找本地仓的起点（往下 5 层），`~` 或绝对路径，默认 `~`                                                                                                                            |
| `refuse_remote_hosts` | 可选                                                                                                 | 同时有 GitHub 与这些 host remote 的仓拒推 GitHub（防手滑）                                                                                                                       |
| `gitlab_hosts`        | 可选                                                                                                 | 经网关写的 GitLab host，空格分隔，只收精确 host；先于 `pass_hosts` 判，同时出现时按 `gitlab_hosts` 走（§6.5）                                                                    |
| `deny_tags`           | 可选                                                                                                 | 拒推 tag 的项目，空格分隔，`<host>/<路径通配>`（通配同 allow 清单），host 必须在 `gitlab_hosts` 里；对 tag 的新建、移动、删除都拒                                                |
| `allow_auto_merge`    | 可选                                                                                                 | 允许带「流水线通过后自动合并」push option 的项目，写法同 `deny_tags`；不写即所有项目都拒                                                                                         |
| `source`              | 安装第 1–3 步结束时，以及在源码 checkout 里跑 `update` / 一键 `install` 激活成功后自动写（同值不写） | 本仓（gitGator 源码 checkout）的绝对路径；装好后的 `gitgator` 从这里导出版本                                                                                                     |

### 6.2 关键字表

`~/.config/gitgator/keywords`，私有，不要提交到任何公开仓。只对公开仓生效。

| 写法           | 含义                                                                          |
| -------------- | ----------------------------------------------------------------------------- |
| `example-corp` | 子串命中：任何位置出现就算，`my-example-corp-app` 也命中                      |
| `word:acme`    | 整词命中：前后都不是字母或数字；`acme-api`、`"acme"` 命中，`acmeville` 不命中 |
| `#` 开头       | 注释                                                                          |
| 空行           | 忽略                                                                          |

不分大小写；按字面匹配（`. * ?` 没有特殊含义）；行首尾空白去掉，词中间空格保留；`word:` 后为空是格式错误；至少要有一个有效行，否则 `update` 在出哈希前就拒。

### 6.3 误报清单 allow

`~/.config/gitgator/allow`，一行三列，空白分隔：

```
github.com/<owner>/<repo>  <路径通配>  <规则通配>
```

只放过该仓这些路径的**文件内容**命中；提交说明、文件名、ref 名里的命中放不了。通配里 `**` 跨目录，`*` 与 `?` 不跨 `/`；规则名是 `secret:<类型>`（如 `secret:aws`）或 `kw:<小写关键字>`；仓名不分大小写；任何一行不是三列，整份不可用（推送按 `allow 第 N 行要三列` 拒）。网关不认文件里的行内放行标记，也不认环境变量；这里是唯一的放行口。

### 6.4 改规则

helper 和网关只读固定入口下已激活的那份规则，改 `~/.config/gitgator/` 不会直接生效。两种改法：

- **一步改规则**：`gitgator allow add …`、`gitgator keywords add …`、`gitgator pass add …` 校验格式、写进你的文件（已有同一条就不重复写），再从已装版本照拷代码、换上新规则组一份暂存目录（不碰源码仓也不碰 npm），展示已装提交，确认后 sudo 激活（`--rules-only`：root 核对只有 `policy/` 变了）。不带 `add` 列出每条是否已生效（`✓` / `✗`）。`allow add` 可加 `-m <说明>`，写成带日期的注释。
- **其他改动**（`owners`、`identity`、`lang`、`refuse_remote_hosts`、手改的文件，或升级 gitGator 本身）：`gitgator update`，导出 HEAD（或 `gitgator update <rev>` 指定提交）连同你的规则，展示提交与说明首行，确认后 sudo 激活（不打 diff：终端里读不了；哈希由 root 复算比对）。从 npm 包装的：先 `npm update -g gitgator`，再 `gitgator update`；它从 registry 重新下载这一版、核对 sha512 后导出，确认页多一个版本号，不收 `<rev>`。

### 6.5 GitLab 写网关

`gitlab_hosts` 里的 host 和 github.com 一样经网关：推送经 sudo 进网关，按项目判 tag 与自动合并，扫描新增内容（可见性用 GitLab API 的 `visibility`：只有 `public` 再查关键字，`internal` / `private` 只查密钥格式，查不到按公开），全过才用 gitgator 名下的令牌带着原样的 push options `git push --atomic` 转推。不校验提交身份（`identity` 是 GitHub noreply 身份）。拉取不经网关，照旧用你自己的凭据。

一次性准备，每个 host 一枚令牌：

1. 在 GitLab 建 personal access token，scope 恰为 `read_api` + `write_repository`（不要 `api`：它能直接调写 API 合并 MR）。
2. 在你自己的终端写进 gitgator 名下（不要经 agent，令牌不进命令行历史）：`sudo -u gitgator sh -c 'umask 077; cat >> ~/.gitlab-credentials'`，粘贴一行 `https://oauth2:<令牌>@<host>` 后 Ctrl-D。
3. config 写 `gitlab_hosts`（以及按需的 `deny_tags` / `allow_auto_merge`），`gitgator update`；`gitgator doctor` 里网关自检会核每个 host 的令牌有效、未停用、scope 恰为这两个。

适用范围：GitLab 部署在 `https://<host>/` 根路径、默认 443 端口（带别的端口的 http(s) 地址按认不出拒；SSH 地址照样经网关，转推走 HTTPS）；令牌自检用的 `GET /personal_access_tokens/self` 要 GitLab 15.5 起；自动合并的 push option 在 17.11 前叫 `merge_when_pipeline_succeeds`，之后加了 `auto_merge`，两个都拒。凭据行的用户名 GitLab 不校验，示例写 `oauth2`。`deny_tags` / `allow_auto_merge` 的路径写项目路径本身，不带 `.git`、不以 `/` 结尾，否则 `update` 按格式错误拒。

建 MR 走推送：`git push -o merge_request.create -o merge_request.target=<分支> -o merge_request.title=<标题> origin <分支>`，GitLab 回的 MR 链接原样显示。不防：你账号里留着带 `api` 的 GitLab 令牌或浏览器登录态时，网关只是推荐路径，agent 直接调 API 或网页操作都能越过它。

## 7. 命令

命令表在 `src/entry/cli/commands.ts`，`src/docs.test.ts` 核对本手册与 README 里出现的每个子命令与选项都在表里。全部以你的账号跑，要 root 的步骤自己调 `sudo -k`。

| 命令                                                                                          | 做什么                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gitgator status`                                                                             | 装机第 4–7 步做到哪、已装版本目录与提交（旧版安装显示「装的是旧版（bash），还没迁移到当前版本」）；只读本机文件，不联网、不 sudo。不带子命令时也打印它        |
| `gitgator doctor [--fix]`                                                                     | 自检（§8）；`--fix` 逐项问过后修能修的                                                                                                                        |
| `gitgator log [n]`                                                                            | 两份推送日志合并，倒序打印最近 n 条，默认 20（§4）                                                                                                            |
| `gitgator allow [add <github.com/owner/repo> <path-glob> <kw:word\|secret:kind> [-m <note>]]` | 误报放行（§6.3、§6.4）                                                                                                                                        |
| `gitgator visibility [owner/repo]`                                                            | 经网关问 GitHub API，输出 `private` / `public` / `unknown`（推送时 unknown 按公开）；不带参数取当前目录仓的 origin                                            |
| `gitgator update [<rev>]`                                                                     | 导出并激活网关版本（§6.4）；默认 HEAD                                                                                                                         |
| `gitgator install [4-7] [--dry-run]`                                                          | 安装（§1）；不带数字从没完成的那步续                                                                                                                          |
| `gitgator keywords [add <word\|word:whole-word>]`                                             | 加关键字（§6.2、§6.4）                                                                                                                                        |
| `gitgator pass [add <host\|*.domain>]`                                                        | 加放行 host（§6.4）                                                                                                                                           |
| `gitgator rotate`                                                                             | 换网关写令牌（下面）                                                                                                                                          |
| `gitgator read-token`                                                                         | 每个 owner 签 / 续签只读令牌，过发放门：读私有 canary 得 200、API 与 git 都写不进；已有令牌过得了发放门且剩余不少于 30 天就保留                               |
| `gitgator probe allow\|deny`                                                                  | 不经网关、用你平时的凭据直写每个 owner 的 canary：allow（撤权前）每一路要么写得进、要么没配；deny（撤权后）每一路都写不进，且只读令牌过发放门、经网关仍推得上 |
| `gitgator uninstall [--dry-run] [--purge]`                                                    | 还原（§9）                                                                                                                                                    |
| `gitgator help [--all \| <command>]`                                                          | 用法；默认只列日常 6 个                                                                                                                                       |
| `gitgator completion zsh`                                                                     | 输出 zsh 补全脚本                                                                                                                                             |

`gitgator rotate`：打开写令牌签发页，读入新令牌（不回显，只经 stdin 交给 root），root 先用新令牌核令牌属主，再现查第 5 步记下的 canary 仍是 login 本人的私有仓，然后在 root 自己的临时仓里造一个无父提交，只用新凭据直推到这个 canary 的 `gg-rotate-<时间>` 分支（推完删掉），通过才把旧令牌移进待吊销区、换上新令牌。直推失败新令牌不留、正式文件不动。旧令牌到 `https://github.com/settings/tokens` 删掉后，`gitgator doctor` 核到 401 才清掉记录。

读 GitHub 用 `gh-read <gh 子命令>`（第 7 步链到 PATH 上，你的账号和 agent 都能用）；GitHub 上的写操作（建仓、改设置、合 PR）走网页。

- 只放行这些子命令：`api`、`search`（二级任意）；`repo view|list`、`issue list|view`、`pr list|view|diff|checks`、`release list|view`。`api` 带 `-X`、`--method`、`-f`、`-F`、`--field`、`--raw-field`、`--input` 一律拒，只能 GET。其余子命令被拒、退出 2。
- 用哪个 owner 的只读令牌：最前面写了 `--owner <owner>` 就用它，否则取当前目录 `origin` 的 GitHub owner（`git@github.com:`、`ssh://git@github.com/`、`https://[user@]github.com/` 三种写法）；owner 必须在 config 的 `owners` 里（不分大小写）。令牌从 Keychain 取，只放进 gh 子进程的 `GH_TOKEN`，不进命令行、不打印。
- 子命令清单只让误用当场报错，权限边界是 GitHub 服务端的只读令牌。

例：`gh-read pr list`、`gh-read --owner <owner> api /user/repos`。

## 8. doctor

`gitgator doctor` 先全量检测，每项检测结束各打一行 ✓ / ⚠ / ✗（超过 1 秒的带耗时），最后列出没过的项与下一步；有失败退出 1。要碰 GitHub 的几项（网关自检、只读令牌、`probe deny`）会真的联网；`probe deny` 会真的尝试写 GitHub 来证明写不进，写被拒才算通过。

| 检查                                                                                                                                                                              | 失败时                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 网关自检（以 gitgator 身份 `sudo -n` 跑 `gitgator-serve check`）：执行链只有 root 可写、每个缓存仓 hooksPath 钉住、写令牌有效且 scope 恰为 `repo, workflow`、待吊销的旧令牌已失效 | 按输出处理；写令牌问题用 `gitgator rotate`                    |
| 第 7 步之后：全局 `pushInsteadOf` 四条都在；`/usr/local/bin` 下的三个链接 `git-remote-gitgator`、`gitgator`、`gh-read`都指向固定入口                                              | `--fix` 会问是否跑第 7 步                                     |
| 第 6 步之后：拉取配置在；每个 owner 的只读令牌过发放门；剩余不到 30 天提示续签；`probe deny` 通过                                                                                 | `--fix` 会问是否跑 `read-token`；canary 不在时问是否跑第 5 步 |
| `scan_root` 下 5 层内的本地仓（含 worktree）：推送目的地没被改写到 `gitgator::` 的（显式 `pushurl`、`host:path`），本地路径与放行 host 除外                                       | 不自动修：删掉 `pushurl` 或改回 https / ssh 地址              |
| 有 GitHub remote 的本地仓：`git var` 算出的作者与提交者身份等于网关身份                                                                                                           | 不自动修：设好 `user.name` / `user.email`                     |
| 推送确实到了网关：route 日志近期有分流到网关的推送，网关日志却一条没有                                                                                                            | 按输出处理                                                    |
| 固定入口还是旧版（bash）的真目录：只报这一条「还是旧版（bash）安装，没迁移到当前版本」，不再报 PATH 链接缺失                                                                      | 按 §10 迁移（下一步 `gitgator update`）                       |
| 状态目录里有旧版逐仓接入留下的快照                                                                                                                                                | 不自动修                                                      |

`gitgator doctor --fix` 先做同样的检查，再按固定顺序（第 7 步 → 第 5 步 → `read-token`）逐项问 [y/N]，前两项经 sudo 跑 root 入口，修完重跑一遍 doctor。

## 9. 卸载

```sh
gitgator uninstall --dry-run   # 先看会删什么：以你的账号跑同一个入口、同一份判据，不写任何东西
gitgator uninstall             # 列清单 → 打开令牌页提示撤写令牌 → 确认 → sudo 实跑；加 --purge 连 ~/.config/gitgator 一起删
```

按顺序还原：网关写令牌（提示你到网页删掉，核到 401）→ 全局 gitconfig 里 gitGator 写的键 → Keychain 只读令牌 → 网关凭据与缓存 → sudoers → PATH 上的三个链接（只删指向固定入口同名启动器的）、固定入口与版本目录 → 状态目录与两份推送日志（含 `.1`，不管加不加 `--purge`）→ macOS 用户 gitgator 最后。每项先认是不是 gitGator 建的，不是就跳过并说明原因；某项失败接着做后面的，结尾逐项列出结果，有失败时退出 1，处理后重跑。

canary 仓 gitGator 不删（网关写令牌没有 `delete_repo` scope）：到 `https://github.com/<owner>/<repo>/settings` 页面底部 Danger Zone 手动删。安装时你撤掉的写授权无法自动恢复：卸载后要直推 GitHub，自己重新加。

## 10. 从旧版迁移

旧版指 bash 实现：固定入口 `/usr/local/libexec/gitgator` 是一个真目录，里面有 `gitgator-chain`、`i18n/` 等。新版第一次激活时把这个目录整体挪到 `/usr/local/libexec/gitgator-releases/legacy`，换上指向新版本目录的链接；下一次激活成功后删掉 `legacy`。sudoers、`/usr/local/bin/git-remote-gitgator`、全局 gitconfig、gitgator 用户与写令牌、`/var/db/gitgator/stage4`…`stage7` 都沿用，不重建；`gitgator`、`gh-read` 两个链接由第 4 步补跑第 7 步时建。

下面每步给出命令、预期结果、失败时怎么回退。`<仓>` 是你的 gitGator checkout。迁移全程在 `<仓>` 里用 `mise exec -- node src/entry/cli/main.ts`。旧版配置没有 `source` 键，不用手工补：第 3 步那次 `update` 激活成功后会自动把 `source = <仓的真实路径>` 记进 config（§6.1），之后从 PATH 上的 `gitgator` 跑 `update`、规则命令也找得到源码。

**1. 更新源码、记下回退点**

```sh
git -C <仓> rev-parse HEAD > ~/gitgator-pre-migration-commit
git -C <仓> pull
cd <仓> && mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm check
```

预期：`pnpm check` 全部通过（只为跑测试；网关运行不需要 `node_modules`）。失败：不往下走，`git -C <仓> checkout "$(cat ~/gitgator-pre-migration-commit)"` 回到旧提交。

**2. 只读预检**

```sh
cd <仓>
ls -ld /usr/local/libexec/gitgator /usr/local/libexec/gitgator-releases
ls ~/.config/gitgator/
mise exec -- node src/entry/cli/main.ts status
```

预期：固定入口是目录（`drwxr-xr-x root wheel`），`gitgator-releases` 不存在；`~/.config/gitgator/` 下有 `config`、`keywords`、`allow` 三个文件（缺 `allow` 时 `cp examples/allow ~/.config/gitgator/allow`，否则下一步报缺规则文件）；`status` 显示第 4–7 步已完成，版本一行是「装的是旧版（bash），还没迁移到当前版本」。只读，不需要回退。

**3. 激活新版（迁移）**

```sh
mise exec -- node src/entry/cli/main.ts update
```

预期：打印 `<40 位提交> <说明首行>`，问是否激活；确认后要 sudo 密码。成功后：

```sh
ls -l /usr/local/libexec/gitgator            # 链接 → gitgator-releases/<哈希>-<随机后缀>
ls /usr/local/libexec/gitgator-releases      # <哈希>-<随机后缀> 与 legacy
sudo cat /var/db/gitgator/release            # 刚才的 40 位提交
grep '^source' ~/.config/gitgator/config     # source = <仓的真实路径>
```

失败：激活在换入口之前的任何一步失败都不碰入口，旧版照常工作，按拒因处理后重跑本步。换完之后要退回旧版：

```sh
sudo rm /usr/local/libexec/gitgator          # 只删链接（不带结尾斜杠）
sudo mv /usr/local/libexec/gitgator-releases/legacy /usr/local/libexec/gitgator
git -C <仓> checkout "$(cat ~/gitgator-pre-migration-commit)"
```

**4. 补跑第 5、7 步**

这一步必须在第 3 步之后：入口还是旧版目录时，`install 5` / `install 7` 会拒并提示先 `gitgator update`。第 5 步要把 canary 记进 root 的可信状态（`gitgator rotate` 只认它，旧版没有），第 7 步按新版判据重验 `probe deny`、改写，并补建 `gitgator`、`gh-read` 链接。点名的步不看完成标记，直接跑：

```sh
mise exec -- node src/entry/cli/main.ts install 5
mise exec -- node src/entry/cli/main.ts install 7
mise exec -- node src/entry/cli/main.ts doctor
```

预期：第 5 步沿用已登记的写令牌，不再要你粘贴；核 canary、经网关推 canary、过闸门，`/var/db/gitgator/canary` 出现；第 7 步 `probe deny` 通过、旧版的 helper 链接被认作自己的（readlink 恰为 `<入口>/git-remote-gitgator`）、`ls -l /usr/local/bin/gitgator /usr/local/bin/gh-read` 都指向 `/usr/local/libexec/gitgator/` 下的同名文件、新克隆闸门过；`doctor` 没有 FAIL。失败：按拒因处理后重跑同一步；第 7 步报「… 已存在且不是 gitGator 的链接」时，看清那个文件归属再处理。

**5. 实推验证**

在任一私有 canary 的 clone 里各推一次：

```sh
git clone https://github.com/<login>/<canary 仓名> /tmp/gg-migrate && cd /tmp/gg-migrate
git switch -c gg-migrate-check
date > ok.txt && git add ok.txt && git commit -m ok && git push -u origin gg-migrate-check
printf 'AKIA%s\n' "$(printf 'Q%.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16)" > key.txt
git add key.txt && git commit -m key && git push
git push origin --delete gg-migrate-check
```

预期：第一次推成功；第二次被拒，输出 `[gitgator] 拒绝：拦截：推往 github.com/… 的内容命中 1 处敏感规则`，命中行带 `secret:aws`；`cd <仓> && mise exec -- node src/entry/cli/main.ts log 3` 能看到一条 `allow` 与一条 `deny`。失败：第一次被拒或第二次没被拒，回到第 3 步的退回办法，附 `log` 的输出报 issue。

**6. 清掉 legacy**

```sh
cd <仓>
mise exec -- node src/entry/cli/main.ts update
ls /usr/local/libexec/gitgator-releases
```

预期：与上次同一个提交，确认后激活；`gitgator-releases` 下只剩一个 `<哈希>-<随机后缀>`，`legacy` 没了。从这一步起退回旧版只能重装旧版。失败：激活失败不碰入口，按拒因处理后重跑；`legacy` 删不掉会在结果里列出，不影响入口。

## 11. 排障

| 现象                                                                                             | 原因                                                                              | 处理                                                                   |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `sudo: a terminal is required`                                                                   | 在没有终端的 shell 里跑了 sudo                                                    | 换到自己的终端                                                         |
| `gitgator: run as your own account, not root …`                                                  | 用 sudo 跑了 CLI                                                                  | 去掉 sudo                                                              |
| 推 GitHub 报认证失败                                                                             | 全局改写不在，或仓里有显式 `pushurl` / `host:path`，推送绕开 gitGator 直连 GitHub | `gitgator doctor` 看是哪一项；改写或链接不在就 `gitgator doctor --fix` |
| `git: 'remote-gitgator' is not a git command` 或 `command not found: gitgator` / `gh-read`       | PATH 上的链接被删                                                                 | `gitgator doctor --fix`                                                |
| `git pull` 私有仓认证失败                                                                        | 只读令牌过期或被删，或拉取配置不在                                                | `gitgator read-token`                                                  |
| 推放行 host 被拒                                                                                 | host 不在 `pass_hosts`                                                            | `gitgator pass add <host>`                                             |
| 私有仓含关键字被拦，可见性写「未能确认」                                                         | GitHub API 4 次请求都失败                                                         | 网络恢复后重推；`gitgator visibility <owner>/<repo>` 先看判断          |
| `doctor` 报某 owner 的只读令牌读不到私有 canary                                                  | Repository access 没选 All repositories，或 Contents 不是 Read-only               | 删掉重签：`gitgator read-token`                                        |
| `doctor` 报执行链                                                                                | 网关会执行的某个文件或祖先目录变得非 root 可写（如 CommandLineTools 被重装）      | 按输出的路径修权限，或重装 CommandLineTools 后再 `gitgator doctor`     |
| `doctor` 报写令牌认证失败                                                                        | 写令牌被删或失效                                                                  | `gitgator rotate`                                                      |
| `rotate` 报没有第 5 步登记的 canary                                                              | 从旧版迁移后没补跑第 5 步                                                         | 按 §10 第 4 步                                                         |
| `… 还不是当前版本的安装（没装，或还是旧版 bash 安装）：除 activate 外的 root 命令不用本仓代码跑` | 没装或还是旧版时跑了要 root 的命令                                                | `gitgator update`（或一键 `gitgator install`），再重跑                 |
| CLI 报固定入口在、但 runtime 或入口文件缺了                                                      | 版本目录被破坏                                                                    | `gitgator doctor`；不退回用本仓代码                                    |

## 12. 测试

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check   # 类型检查、编译、lint、格式、全部测试；不用 sudo，GitHub 用本地裸仓代替
```

## 13. 发布到 npm

`.github/workflows/release.yml`：push 到 main 且改了 `package.json` 时（或手动触发）跑；`package.json` 还是 `private` 或没写 `version`，或 registry 上已有这一版，就整条跳过。否则在 macOS 上 `pnpm check`，写 `release.json`（版本、当前提交、说明首行），`npm publish`（`prepack` 编译出 `dist/`）。走 npm trusted publishing：不存长期令牌，公开仓自动带 provenance。

- 发新版：改 `package.json` 的 `version`，提交并推 main。漏发的版本手动触发一次就补上（判据是 registry 有没有这一版，不是 git diff）。
- 首发：npm 要求包先存在才能登记 trusted publisher，所以第一版在本机手动发：去掉 `private`、写 `version`、按上面的办法写 `release.json`，`npm publish` 后到 npmjs.com 的包设置里登记 GitHub Actions：仓库 `cognirail/gitgator`、workflow 文件名 `release.yml`。之后的版本都走 CI。
