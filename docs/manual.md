# gitGator 操作手册

怎么装、怎么用、出了问题怎么办。为什么这么设计见 [design.md](design.md)。

下文的 `bin/gitgator` 都在本仓根目录下跑。带 `sudo` 的命令要在真终端里跑（agent 的 shell 通常没有 tty，sudo 会报 `a terminal is required`）。

## 1. 安装

前提：macOS、CommandLineTools（`xcode-select --install`）、一个 GitHub 账号。

```sh
bin/gitgator install --init             # 用你自己的账号跑，不要加 sudo；需要 root 的步骤它自己调 sudo
bin/gitgator install --init --dry-run   # 预演：只打印「将执行：…」，不写任何东西（要先真跑完第 1–3 步）
```

每次只问一件事；每步做完记状态，中断后重跑同一条命令，从断点续。

| 步 | 做什么 | 你要做的 |
| --- | --- | --- |
| 1 写配置 | 环境检查；先选界面语言（`1 中文 / 2 English`）；再依次问 `[1/3]` GitHub 登录名、`[2/3]` 账号 / 组织（owners）、`[3/3]` 提交身份 | 回车接受默认值或改写；owners 默认是登录名加本地仓里你公开加入的组织，登录名必须在内 |
| 2 关键字表 | 列出四种写法（见 §4.2）后打开编辑器 | 填你自己的词（公司名、内网域名、客户名），保存；格式错会按行号指出让你重改 |
| 3 放行 host | 列出本地仓推往的 GitHub 以外的 host；`[1/2]` 复选框（↑↓ 移动、空格选中 / 取消、回车下一步）；`[2/2]` 补充项；列出之后会被拒推的仓 | 勾选要原样放行的 host，补通配，确认写入 |
| 4 建网关 | 先说明要做的三件事；建系统用户 gitgator、装 libexec、写 sudoers、校验执行链 | 确认；输登录密码（这一次之后沿用到结束） |
| 5 网关写令牌 | 打开预填的签发页；核属主与 scope；每个 owner 建一个私有 canary；经网关实推，并验密钥被拒、workflow 可写 | 签 classic PAT：只勾 `repo`、`workflow`，Expiration 选 No expiration，粘贴进提示 |
| 6 撤写留读 | `probe allow`（撤权前正控）；`read-token`：逐个 owner 打开预填签发页，存 Keychain，过发放门；退出本机 gh，打开撤权页面等你撤完，再经网关推每个 canary | 每个 owner 签一枚 fine-grained PAT（页面已预填名字、owner、Contents: Read-only；Expiration 随你选，含 No expiration；你只需把 Repository access 选成 All repositories），在 `security` 提示里粘贴两次；在网页撤本机写授权（见 §3），回车 |
| 7 开全局改写 | `probe deny`（本机三条直写路径必须全拒）；说明要写的四条键和会被拒推的仓；链接 helper，写全局 pushInsteadOf 并读回；新 clone 私有 canary 实推 | `probe deny` 不过时按提示处理后回车重验；确认 |

撤完旧授权到第 7 步开好改写之间，直接推 GitHub 会报认证失败；这几步在同一次运行里接续。

第 4–7 步也能单独跑：`sudo -k bin/gitgator install <4|5|6|7>`（不带数字从没完成的那步续）；第 6 步前要先以你的账号跑完 `bin/gitgator probe allow` 与 `bin/gitgator read-token`，第 7 步前要先跑 `bin/gitgator probe deny`。

装完最后会告诉你两份推送日志的位置（§2）。挂每日自检（可选）：用 launchd 或任何调度器每天跑一次 `bin/gitgator doctor`，非 0 退出时通知你。

装过旧版（逐仓 add 的版本）的机器：先 `sudo -k bin/gitgator uninstall`，再 `bin/gitgator install --init`。不提供迁移命令。

## 2. 日常

新 clone 的仓、已有的仓都不用做任何事，照常 `git push` / `git pull`。

| 推往哪 | 怎么走 |
| --- | --- |
| github.com，owner 在 `owners` 里 | 经网关扫描后转推 |
| github.com，owner 不在 `owners` 里 | 拒绝 |
| `pass_hosts` 里的 host | 原样放行，用你原有的凭据，不扫描 |
| 其他 host | 拒绝，提示加进 `pass_hosts` |
| 本地路径（`/path/repo.git`、`file://`） | 不改写、不拦 |

拉取（fetch / pull / clone）不经网关：`git@github.com:` 地址自动改走 HTTPS，`git-credential-gitgator` 按 owner 从 Keychain 取只读令牌。

推送被拒时按输出处理（`[gitgator] 拒绝：` 后面的原文）：

| 输出 | 原因 | 处理 |
| --- | --- | --- |
| `… 有提交的 author / committer 不是 …` | 提交身份不对 | `git config user.name / user.email` 设好后，对未推的提交 `git rebase -r --exec "git commit --amend --no-edit --reset-author" <基点>` 再推 |
| `… 先停下当前操作，git pull --rebase 后再推` | GitHub 上有你本地没有的提交（网页改过、别的设备推过） | 停下手上的事，`git pull --rebase`，解决冲突后再推 |
| `[push-scan] 拦截：…`，下一行 `仓可见性：公开` | 公开仓里出现关键字表里的词，或任意仓出现密钥格式 | 改掉内容（密钥要轮换）；确属误报见 §4.3 |
| `[push-scan] 拦截：…`，下一行 `仓可见性：未能确认（GitHub API 重试 3 次仍失败），按公开处理。…` | GitHub API 查不到可见性 | 私有仓：网络恢复后重推，会重新查询；先 `bin/gitgator visibility <owner>/<repo>` 看判断 |
| `<owner> 不在 owners：gitGator 只经网关写 owners 里的 GitHub 仓` | 推别人的仓（如 fork 的上游） | 推自己的 fork；确要经网关写该 owner，把它加进 config 的 `owners` 后 update + activate |
| `<host> 不在放行名单：要放行就在 ~/.config/gitgator/config 的 pass_hosts 加上它，再 bin/gitgator update + activate` | 推的 host 既不是 GitHub 也不在 `pass_hosts` | 按提示做 |
| `本仓还有 <host> 的 remote，按 refuse_remote_hosts 拒推 GitHub` | 混合仓防手滑 | 确认没推错仓；确要推就去掉那个 remote |
| `从 GitHub 刷新 … 的缓存失败（网络？仓不存在？），未推送` / `读不到 GitHub 上 … 的 refs，未转推` | 网络或 GitHub 故障，或仓不存在 | 稍后重推 |
| `GitHub 拒收，GitHub 与网关都未更新：…` | GitHub 拒了（分支保护等） | 按后面附的 GitHub 原文处理 |
| `转推结果未知（…）：稍后 git fetch 核对，不要直接重推` | 转推后读回对不上 | **不要直接重推**：先 `git fetch` 看 GitHub 上是否已生效 |

fork 仓：GitHub 上游已有的提交不查身份。查不到上游时推送会多一行 `[gitgator] 取 fork 上游 … 失败：本次不豁免上游提交的身份校验`。

推送日志（看功能在实际推送里有没有起作用，已脱敏）：`bin/gitgator log [N]` 把下面两份合在一起，按时间倒序打印最近 N 条（默认 20）。

| 日志 | 谁写 | 用途 |
| --- | --- | --- |
| `/var/log/gitgator/push.jsonl` | gitgator 用户在网关里写，每次推送一行；你能读不能写 | 可信的推送记录 |
| `~/.local/state/gitgator/route.jsonl` | helper 在你的账号里写，每次分流（gateway / pass / refuse）一行 | 你的账号能改，只用来查功能，不作证据 |

记的是时间、分流、host 与 owner/repo、ref 名、提交数、网关判决（allow / deny）与停在哪一步（snapshot / identity / scan / forward / readback）、扫描命中类别（密钥规则名，关键字只记 `keyword`，不记是哪个词）及文件路径:行号与短提交哈希、仓可见性、转推结果、耗时。不记令牌、认证头、URL 里的 userinfo、命中的原文、文件内容、author / committer 邮箱、本地仓的绝对路径。每份到 5 MB 轮转成 `<文件>.1`；写日志失败不影响推送。

## 3. 撤旧授权

标准是「这台机器上的账号（和 agent）碰不到 GitHub 写凭据」，不要求删光账号下的凭据：

- SSH keys：在 GitHub 上删本机公钥那条（`ssh-keygen -lf ~/.ssh/<key>.pub` 看指纹），其他设备的保留；本机私钥不用删（别的平台可能在用）。
- Personal access tokens（classic 与 fine-grained 两页）：删存在本机的带写权限令牌（钥匙串、.netrc、环境变量、脚本）；别的设备、CI 在用的保留；`gitgator`、`gitgator-read-*` 不动。
- Authorized OAuth Apps：本机 gh 已自动退出；GitHub CLI 授权若别的设备在用可保留。

`probe deny` 发现本机仍能直写时，会指出能直写的 SSH 私钥、HTTPS 凭据或 API token 来自哪里。二选一处理（GitHub 上删，或移出本机）后回车重验。以后也不要把写令牌拷到这台机器。

## 4. 配置与规则

### 4.1 config 键

`~/.config/gitgator/config`，权限 600，一行一个 `key = value`，`#` 开头为注释。只认下表的键，未知键或解析不了的行会被拒。字段说明也见 `examples/config`。

| 键 | 来源 | 含义 |
| --- | --- | --- |
| `lang` | 安装第 1 步第一问 | 界面语言，`zh` 或 `en`，没写按 `zh`。`bin/gitgator` 只看这里，不看环境变量；改了要 `bin/gitgator update` → `sudo -k bin/gitgator activate <哈希>`，网关的拒因才换语言 |
| `login` | 安装第 1 步 | 网关写令牌所属账号 |
| `owners` | 安装第 1 步 | 哪些账号 / 组织的 GitHub 仓可以经网关写，空格分隔，`login` 必须在内 |
| `identity` | 安装第 1 步，默认 noreply 邮箱 | 提交身份，如 `Your Name <12345+your-login@users.noreply.github.com>` |
| `pass_hosts` | 安装第 3 步 | 放行 host，空格分隔、小写：`git.example.com` 只匹配这个 host；`*.example.com` 匹配它下面任意层子域，不匹配 `example.com` 本身；不带路径，不能放行 GitHub；`pass_hosts =` 表示不放行任何 host |
| `canary` | 安装第 5 步自动写 | gitGator 建的私有 canary 仓（`owner/repo`）；只认这里列出的 |
| `scan_root` | 可选 | 扫本地仓的范围，默认 `~` 往下 5 层 |
| `refuse_remote_hosts` | 可选 | 同时有 GitHub 与这些 host remote 的仓拒推 GitHub（防手滑） |

### 4.2 关键字表写法

`~/.config/gitgator/keywords`，私有，不要提交到任何公开仓。只对公开仓生效。

| 写法 | 含义 |
| --- | --- |
| `example-corp` | 子串命中：任何位置出现就算，`my-example-corp-app` 也命中 |
| `word:acme` | 整词命中：前后都不是字母或数字；`acme-api`、`"acme"` 命中，`acmeville` 不命中 |
| `#` 开头 | 注释 |
| 空行 | 忽略 |

不分大小写；按字面匹配（`. * ?` 没有特殊含义）；行首尾空格去掉，词中间空格保留；`word:` 后为空是格式错误；至少要有一个有效行。

### 4.3 改规则、放行误报

helper 和网关只读 root 所有的 `/usr/local/libexec/gitgator`，改 `~/.config/gitgator/` 不会直接生效。网关不认文件里的行内放行标记，也不认环境变量；误报唯一的放行口是 `allow`。

1. 改 `~/.config/gitgator/` 下的 `config`、`keywords` 或 `allow`（`allow` 一行 `github.com/<owner>/<repo> <路径通配> <规则通配>`，只放过该仓这些路径的文件内容命中）
2. `bin/gitgator update`：显示与已装版本的差异和清单哈希
3. 核对差异只有预期改动后，`sudo -k bin/gitgator activate <哈希>`

升级 gitGator 本身（`git pull` 本仓后）也走这三步。

放行误报不用手改文件：网关拦下文件内容的命中时，拒绝输出里直接给出 `bin/gitgator allow add github.com/<owner>/<repo> <路径> <规则>`（每个文件每条规则一条，最多 5 条）。在本仓里照抄执行（可加 `-m 说明`，写成带日期的注释），它校验格式、已有同一条就不重复登记，写进 `~/.config/gitgator/allow` 后接着跑第 2 步，最后照提示 activate。`bin/gitgator allow` 列出每条是已生效还是待 activate。命中在提交说明、文件名或 ref 名里的放不了，拒绝输出会写明，只能改掉后重推。

## 5. 命令

| 命令 | 谁跑 | 做什么 |
| --- | --- | --- |
| `bin/gitgator install --init [--dry-run]` | 你 | 首次安装（§1）；`--dry-run` 只打印将执行的动作 |
| `sudo -k bin/gitgator install [4\|5\|6\|7] [--dry-run]` | 你 | 单独跑第 4–7 步；不带数字从没完成的那步续 |
| `bin/gitgator update` → `sudo -k bin/gitgator activate <哈希>` | 你 | 改规则或升级（§4.3） |
| `bin/gitgator doctor [--fix]` | 每日调度 / 你 | 自检（§6）；`--fix` 逐项问过后修能自动修的 |
| `bin/gitgator log [N]` | 你 | 两份推送日志合并，按时间倒序打印最近 N 条，默认 20（§2） |
| `bin/gitgator allow [add <仓> <路径通配> <规则> [-m 说明]]` | 你 | 误报放行：不带参数列出各条是否已生效；add 校验后登记并跑 update（§4.3） |
| `bin/gitgator visibility [owner/repo]` | 你 | 只读：经网关问 GitHub API，输出推送时按私有 / 公开 / 未能确认（按公开）哪种处理；不带参数取当前目录的 origin |
| `sudo -k bin/gitgator rotate` | 你 | 换网关写令牌，用私有 canary 验证后替换；旧令牌进待吊销区，到网页删掉后 `doctor` 核到 401 才清 |
| `bin/gitgator read-token` | 你 | 每个 owner 签 / 续签只读令牌，过发放门（读私有 canary 200、写被拒；有效期不限，有到期日就要没过期） |
| `bin/gitgator probe allow` / `probe deny` | 安装流程 | 撤权前正控 / 撤权后负验收：你的账号经 SSH、HTTPS、API 直写；deny 另验只读令牌能读、网关能写 |
| `sudo -k bin/gitgator uninstall [--dry-run] [--purge]` | 你 | 一键还原（§8） |

读 GitHub API（issue / PR / GET）用 `bin/gh-read <gh 子命令>`；GitHub 上的写操作（建仓、改设置、合 PR）走网页。

## 6. 每日 doctor

`bin/gitgator doctor` 只读，全过时最后一行是 `doctor 全部通过`（英文界面是 `doctor ok`）；任一项不过打印 `FAIL …` 并非 0 退出：

- 执行链归属与权限；每个网关缓存仓的 hooksPath 钉住；网关写令牌有效、scope 恰为 `repo, workflow`；待吊销的旧令牌已失效。
- 没有旧版 add 接入的仓。
- 全局 `pushInsteadOf` 四条都在；`/usr/local/bin/git-remote-gitgator` 在且指向 gitGator 的 libexec。
- 拉取配置（credential helper、SSH 改走 HTTPS）都在；每个 owner 的只读令牌能读私有 canary、写不进、没过期；剩余不到 30 天时提示 `bin/gitgator read-token` 续签。
- 本机不能直写 GitHub（同 `probe deny`）。
- 本地仓（含 worktree）里推送目的地没被改写到 `gitgator::` 的（显式 `pushurl`、`host:path` 写法），本地路径与 `pass_hosts` 里的 host 除外（反正原样放行）；按 `git remote get-url --push --all` 判，每个都报 `FAIL 未经 gitGator：…`：指向 GitHub 的注明「推 GitHub 会因无写凭据失败」，指向其他 host 的注明「绕过 gitGator 直推这个 host，改成 url 或加进 pass_hosts」。
- 推送确实到了网关：route 日志里 7 天内有分流到网关的推送，网关日志却一条没有，报 FAIL（推送没到网关）。

`bin/gitgator doctor --fix` 先做同样的检查，再按下面的顺序逐项问 [Y/n]，修完重跑一次 doctor：

| 问题 | 修法 |
| --- | --- |
| 全局 `pushInsteadOf` 不全，或 helper 链接不在 | `sudo -k bin/gitgator install 7`（要输密码） |
| GitHub 上的私有 canary 不在（只读令牌读到 404） | `sudo -k bin/gitgator install 5`（要输密码） |
| 只读令牌读不了 / 快到期，或拉取配置不全 | `bin/gitgator read-token` |

不自动修、只提示处理办法的：旧版 add 接入的仓、显式 `pushurl` / `host:path` 绕开改写、网关写令牌的问题（`rotate`）。

## 7. 客户端提前报错（可选）

网关的判决已经不可绕过。如果你还想在推之前就看到拦截（省一次往返），在 pre-push hook 里调同一个扫描器：

```sh
#!/bin/sh
exec perl /path/to/gitgator/libexec/push-scan.pl "$@"
```

客户端模式读 `~/.config/gitgator/` 的同一份规则，认行内 `push-scan:allow` 和 `GITGATOR_SCAN_ALLOW=<规则>`；网关不认这两样。

## 8. 卸载

```sh
bin/gitgator uninstall --dry-run           # 先看会删什么：不要 root、不写任何东西
sudo -k bin/gitgator uninstall             # 真删；加 --purge 连 ~/.config/gitgator 一起删
```

按顺序还原：提示你到网页删掉所有名为 gitgator 的写 PAT 并核到 401；还原旧版 add 接入的仓的 origin；从全局 gitconfig 删掉 gitGator 写的键；删 Keychain 只读令牌、网关凭据与缓存、sudoers、helper 链接、libexec、状态目录、两份推送日志（含 `.1`，不管加不加 `--purge`），最后删 macOS 用户 gitgator。每项先认是不是 gitGator 建的，不是就跳过并说明原因；某项失败会接着做后面的，结尾逐项列出结果，有失败时处理后重跑。

结果里的状态词：预演是「会删 / 会还原」，真跑是「已删 / 已还原」（旧版接入的仓的 origin 用「还原」）；「已核」= 写 PAT 已核到 401；「保留」= 归属或吊销核不了，留着供重跑，不算失败；「跳过」= 不是 gitGator 建的或不存在；「失败」附原因与退出码。完整表见 [design.md](design.md) 第 14 节。

canary 仓 gitGator 不删（网关写令牌没有 `delete_repo` scope）：卸载对 config 里 `canary` 列出的每个仓打印删除链接 `https://github.com/<owner>/<repo>/settings`，到页面底部 Danger Zone → Delete 手动删。

安装时你撤掉的写授权无法自动恢复：卸载后要直推 GitHub，自己重新加（`gh auth login`、SSH key、token）。

## 9. 排障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `sudo: a terminal is required` | 在没有 tty 的 shell 里跑了 sudo | 换到自己的终端 |
| 推 GitHub 报认证失败 | 全局改写不在，或仓里有显式 `pushurl` / `host:path` 写法，push 绕开了 gitGator 直连 GitHub | 跑 `doctor` 看是哪一项；改写或 helper 不在就 `sudo -k bin/gitgator install 7`（`doctor --fix` 会问过后替你跑），`pushurl` 就删掉它或改回 https / ssh 地址 |
| `git: 'remote-gitgator' is not a git command` | helper 链接被删 | `sudo -k bin/gitgator install 7` |
| `git pull` 私有仓认证失败 | 只读令牌过期或被删，或拉取配置不在 | `bin/gitgator read-token` |
| 推放行 host 被拒 | host 不在 `pass_hosts`，或改了 config 还没 activate | 加进 `pass_hosts` 后 update + activate |
| 私有仓含关键字被拦，可见性写「未能确认」 | GitHub API 4 次请求都失败 | 网络恢复后重推；`bin/gitgator visibility <owner>/<repo>` 先看判断 |
| `<owner> 的只读令牌读不到私有 canary` | Repository access 没选 All repositories，或 Contents 不是 Read-only | 删掉重签 |
| 弹「找不到用于存储的钥匙串」 | gitgator 的 git 用上了系统的 osxkeychain | 点取消；`sudo -k bin/gitgator install 4`（会重写 gitgator 的 credential.helper） |
| `fatal: Unable to read current working directory` | gitgator 读不了调用方的当前目录 | 已在脚本里先 `cd /`；若自己手动以 gitgator 身份跑命令，也先 `cd /` |
| `doctor` 报执行链 | 网关会执行的某个文件或祖先目录变得非 root 可写（如 CommandLineTools 被重装） | 按输出的路径修权限，或重装 CommandLineTools 后再 `doctor` |
| `doctor` 报 `写 PAT 认证失败` | 写令牌被删或失效 | `sudo -k bin/gitgator rotate` |
| canary 上留下一个 `gg-probe-*` 分支 | 空 canary 第一次推的分支成了 GitHub 默认分支，删不掉 | 不用管，只此一条 |

## 10. 测试

```sh
bash test/gitgator.test.sh    # 网关：不用 sudo，GitHub 用本地裸仓代替
bash test/push-scan.test.sh   # 扫描器
```
