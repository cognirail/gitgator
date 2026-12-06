# gitGator 设计

本文是 gitGator 唯一的设计说明：要解决什么、防谁不防谁、怎么做、为什么这么做、出错时会怎样。怎么装、怎么用见 [manual.md](manual.md)。目前只覆盖 GitHub。

## 1. 要解决的问题

只靠客户端 hook 做推送前检查，有两个问题：

1. 绕过太容易。`git push --no-verify`、改 `core.hooksPath`、换个 GUI 客户端，检查都不会跑。
2. 拦不住同账号的 agent。agent 在你的账号下跑 shell，你能绕过的它都能绕过。它还能直接读你的 gh token 和 SSH key。

GitHub 的服务端 push protection 是官方解法，但对个人开发者的可用面很窄：

- 免费部分只查 GitHub 内置的密钥格式，私有仓不查。
- 自定义关键字（公司名、内网域名、客户名）要 GitHub Secret Protection：每个活跃提交者每月 19 美元，只卖给组织（Team / Enterprise）。个人账号买不到。

gitGator 的思路：把 GitHub 写凭据从你的账号拿走，交给一个独立的系统用户 gitgator。推送必须经过这个用户运行的网关，判决在它的进程里做。你的账号拿不到它的凭据，也改不了它要执行的代码。你的账号只留只读凭据，拉取照常。

一句话：所有 push 先到 gitGator。推 GitHub 由 gitgator 系统用户扫描后转推（你的账号能读、不能写）；推放行 host 原样放行；推其他 host 拒绝。新 clone 的仓不用做任何事。

## 2. 威胁模型

### 防谁

| 对象 | 典型动作 | 怎么防住 |
| --- | --- | --- |
| 同账号的 AI agent | 跳过 hook、改 hooksPath、换客户端、读你的令牌直接调 API、改 gitGator 配置 | 你的账号没有 GitHub 写凭据；判决在 gitgator 进程里；规则与代码在 root 所有的 libexec，改动要你 sudo 激活并核哈希 |
| 手滑 | 往公开仓推了带公司名的提交、提交里夹了密钥、用错提交身份、推错 owner | 每次推 GitHub 都扫；不在 `owners` 的仓直接拒 |
| 忘了接入 | 新 clone 的仓、临时建的仓直接 push | 全局 `pushInsteadOf` 让所有 push 先到 gitGator，不需要逐仓接入 |

### 不防谁

| 对象 | 为什么不防 |
| --- | --- |
| 拿到 root 或你本人密码的人 | 本机管理员能改 libexec、sudoers、gitgator 的家目录，gitGator 的所有边界都靠 root 维持 |
| 其他设备上的凭据 | 撤权只保证「这台机器」碰不到写凭据；别的设备、CI 上的写凭据不在本机，本机 agent 拿不到，也不归 gitGator 管 |
| GitHub 服务端本身 | gitGator 信任 GitHub 返回的 refs 和可见性；GitHub 出错或被攻破不在范围内 |

### 具体场景

| 场景 | 结果 |
| --- | --- |
| 用任何客户端手段绕过（`--no-verify`、改 hooksPath、GUI） | 拦：判决在 gitgator 进程里，客户端参数与配置影响不到 |
| agent 删掉全局 `pushInsteadOf` 或 helper，或给仓写显式 `pushurl` | 推 GitHub 仍因没有写凭据失败；每日 `doctor` 报出 |
| 网关的 hook、扫描器、规则文件缺失或不可执行 | 拦：入口先预检，不齐全就不启动 receive-pack |
| agent 读 gitgator 的 GitHub 令牌 | 读不到：`/Users/gitgator` 权限 700；sudo 只对三个入口免密（见第 4 节） |
| agent 直接调网关入口，传伪造的仓标识（`..`、链接、不在 owners 的 owner） | 拒：入口严格校验仓标识（见第 4 节「入口校验」），不合格不建任何目录 |
| agent 替换网关会执行的程序 | 拦：网关只调 CommandLineTools 的 git、`/usr/bin/curl`、`/usr/bin/perl` 和 root 所有的 libexec；执行链校验逐个断言文件及全部祖先目录只有 root 可写（`/usr/bin/git` 是转发壳，可能转到 admin 组可写的 Xcode.app，所以不用它） |
| agent 借你刚输过的 sudo 授权 | 管理命令一律 `sudo -k`：每次要密码，不读也不留缓存 |
| agent 改 `~/.config/gitgator/` | 不生效：helper 和网关只读 root 所有的那份，要你 `update` + `sudo -k activate` 并核哈希 |
| agent 用你浏览器里的 GitHub 登录会话签发令牌或加 SSH key | **残余风险**：GitHub 对这些操作要求 sudo mode 再认证，但认证后 2 小时内免认证。缓解：agent 的浏览器用独立、无 GitHub 登录的 profile |
| agent 用只读令牌 | 只能读：只读令牌是 fine-grained、Contents 只读，安装时的发放门实测写不进 |

硬边界只在 GitHub 一侧：你的账号没有写凭据。helper 与全局改写在你的账号里，用来分流和防手滑，被删由 `doctor` 报出。

## 3. 两条路径

```
读：git fetch / pull / clone
  → 本地 git 直连 GitHub（git@github.com: 经全局 insteadOf 改走 HTTPS）
  → git-credential-gitgator 按 owner 从 Keychain 取只读令牌
  → gitGator 网关不参与

写：git push（任意 host）
  → 全局 pushInsteadOf，每个前缀一条：url."gitgator::<前缀>".pushInsteadOf = <前缀>
     （前缀 git@ · http:// · https:// · ssh://；地址变成 gitgator::<原地址>，origin 不变）
  → git-remote-gitgator 按 host 分三路：
     ① github.com → sudo -n -u gitgator gitgator-serve receive github.com/<owner>/<repo>
        → owner 在 owners 里？→ 首次见到就建缓存仓 → 从 GitHub 刷新缓存
        → 可见性：GitHub API（网关令牌）→ 身份 → 密钥格式 → 关键字（仅公开）
        → 全过：git push --atomic 到 GitHub；任一不过：整次拒绝
     ② 放行 host（pass_hosts）→ 原样交还 git 的传输（https → git-remote-https；ssh → helper 起 ssh）
     ③ 其他 host → 拒绝，提示加进放行名单
  本地路径（/path/repo.git、file://）不改写、不拦
```

## 4. 网关架构

```
 你的账号（含 agent）                              系统用户 gitgator（home 700）
 git push origin                                   /usr/local/libexec/gitgator/（root 所有，只读）
   pushInsteadOf → gitgator::<原地址>                gitgator-serve · pre-receive · push-scan.pl
   git-remote-gitgator（helper）                     policy/{keywords,allow,identity,owners,pass_hosts,…} · conf
     github.com → sudo -n -u gitgator ─▶ gitgator-serve receive github.com/<owner>/<repo>
                                          1 env -i 重进，只留固定 PATH / HOME；模式只认 receive / check / visibility
                                          2 入口校验仓标识（见下）
                                          3 首次见到就建缓存仓（钉 core.hooksPath，HEAD 跟 GitHub 默认分支）
                                          4 预检：部件齐全、hooksPath 钉住、执行链只有 root 可写
                                          5 从 GitHub 刷新缓存；fork 仓把上游分支拉到 refs/upstream/*
                                          6 exec git receive-pack（refs/upstream 对客户端隐藏）
                                        pre-receive：
                                          a 取 GitHub 当前 refs 快照；每个更新的 old 必须等于快照值，否则拒并提示 pull --rebase
                                          b 身份：新提交的 author 与 committer 都必须是 policy/identity
                                          c 内容：push-scan.pl --server（先查可见性；密钥格式全查；关键字只查公开仓）
                                          d git push --atomic --force-with-lease=<ref>:<快照值> 到 GitHub
                                          e d 没有明确结果 → 读回对账：全部 ref 等于目标记成功，否则报「结果未知」并拒
```

- **接管方式**：全局 gitconfig 对每个前缀写一条 `url."gitgator::<前缀>".pushInsteadOf = <前缀>`，前缀是 `git@`、`http://`、`https://`、`ssh://`。推送地址变成 `gitgator::<原地址>`，git 因此调用 remote helper `git-remote-gitgator`。origin 一字不改，新 clone 的仓自动生效。每个前缀单写一条，是因为 insteadOf 会吃掉匹配的前缀，目标里要原样补回，helper 才拿得到完整原地址、分得开 https 与 http。
- **helper 只分流不判决**：helper 跑在你的账号里，能被删、被改，所以它只决定走哪一路；判决全部在 gitgator 进程里。helper 用 remote helper 协议的 `connect` 把 `git-receive-pack` 桥到网关，只接推送。放行 host 的 https / http 交给 git 自带的 `git-remote-https`，ssh 与 `git@` 写法由 helper 起 ssh（认 `GIT_SSH_COMMAND` 与 `core.sshCommand`，不经 shell）：放行前先用同一条 ssh 命令加 `-G` 取实际连到的主机，是 `github.com` 或 `*.github.com` 就拒绝，解析不出也拒绝。helper 另做一项防手滑检查：同一仓同时有 GitHub 与 `refuse_remote_hosts` 里 host 的 remote 时，拒推 GitHub。helper 只读 root 所有的 libexec 里的规则，`git-remote-gitgator --route <地址>` 输出与真推送同一判据的分流结果，安装和 `doctor` 都用它。
- **sudoers**：`NOPASSWD` 只有三条：`gitgator-serve receive *`、`gitgator-serve check`、`gitgator-serve visibility *`；`env_reset`。没有 upload：拉取不经网关。
- **入口校验**：sudoers 不限参数，所以 `gitgator-serve` 自己校验 receive 与 visibility 的仓标识：完整匹配 `github.com/<owner>/<repo>`（owner 只认 `[A-Za-z0-9-]` 且不超过 39 字符，仓名只认 `[A-Za-z0-9._-]` 且不以 `.` 开头）；owner 在 `policy/owners` 里（不分大小写）；缓存仓路径已存在的部分（可能是链接）解析后必须仍在 `repos/github.com/` 下。不合格就拒，不建任何目录，报错只回显转义后的原值。网关也不读调用方的任何环境变量。仓标识按小写建缓存仓、比 allow、转推（GitHub 不分大小写）；日志和拦截输出保留推送地址里的原大小写。
- **缓存仓**：按 `repos/github.com/<owner>/<repo>.git` 首次见到时建，不需要登记。GitHub 的 refs 是唯一事实源，网关裸仓只是缓存，每次推送前从 GitHub 刷新；仍落后时由第 a 步的快照比对拒掉。扫描器复用同一份快照判断哪些提交 GitHub 上已有。
- **fork 上游**：每次推送用网关令牌问 GitHub API，仓是 fork 就把 `parent.full_name` 的分支拉到缓存仓的 `refs/upstream/*`，这些提交豁免身份校验（内容照扫）。API 失败、不是 fork、拉上游失败，都清空 `refs/upstream/*`，本次不豁免。
- **为什么不用 post-receive 转推**：post-receive 的退出码被 Git 忽略，转推失败没法回传给客户端。在 pre-receive 里转推，GitHub 不收则整次推送失败，网关缓存也不更新。
- **网关仓钉住 hooksPath**：每个网关仓写仓级 `core.hooksPath=<libexec>/hooks`。不钉时，进程若继承了全局 `core.hooksPath`，pre-receive 不会运行。
- **gitgator 的 git 凭据**：HTTPS + git 内置的 `credential-store`（文件 600）。CommandLineTools 自带的 gitconfig 配了 osxkeychain，gitgator 没有钥匙串会弹窗，所以先放一个空值清掉再加 store。
- **fail-closed**：部件缺失、缓存落后、可见性不明、GitHub 拒收、网络超时，一律不放行，也不误报成功。

### 推送日志

用来看功能在实际推送里有没有起作用，已脱敏。两份，每次推送各写一行 JSON：

| 日志 | 谁写 | 记什么 | 可信度 |
|---|---|---|---|
| `/var/log/gitgator/push.jsonl` | gitgator 用户在 pre-receive 里写；目录归 gitgator、755，文件 644 | 每次经网关的推送 | 你的账号能读不能写，可作记录 |
| `~/.local/state/gitgator/route.jsonl` | helper 在你的账号里写 | 每次推送的分流结果（gateway / pass / refuse） | 你的账号能改，只用来查功能，不作证据 |

- 字段：时间、分流、host 与 owner/repo、ref 名、提交数、网关判决（allow / deny）与停在哪一步（snapshot / identity / scan / forward / readback）、扫描命中类别（密钥规则名，关键字只记 `keyword`，不记是哪个词）及文件路径:行号与短提交哈希、仓可见性、转推结果、耗时。
- 不记：令牌、认证头、URL 里的 userinfo、命中的原文、文件内容、author / committer 邮箱、本地仓的绝对路径。
- 每份到 5 MB 轮转成 `<文件>.1`。写日志失败不影响推送。
- `bin/gitgator log [N]` 把两份合在一起，按时间倒序打印最近 N 条（默认 20）；`install --init` 结尾告诉你两份的位置。
- `doctor` 多一项：route 日志里 7 天内有分流到网关的推送，网关日志却一条没有，报 FAIL（推送没到网关）。

## 5. 规则

| 规则 | 公开仓 | 私有仓 |
| --- | --- | --- |
| 密钥格式：私钥、AWS、GitHub、OpenAI、Anthropic、Slack、Google | 拦 | 拦 |
| 关键字表 | 拦 | 放行 |
| 提交身份（author 与 committer 必须是配置的身份） | 校验 | 校验 |
| 目标仓 owner 不在 `owners` | 拒绝 | 拒绝 |

- **扫描范围**：本次推送新增的全部对象：提交说明、作者、文件名、文件内容（含二进制与 LFS 实体）、附注 tag、ref 名。文件内容只报 GitHub 上旧版本没有的行，已公开的内容不反复拦。
- **可见性**：每次推送用网关令牌调 `GET /repos/<owner>/<repo>` 读 `private` 字段（单次超时 8 秒）；非 200、超时、解析不出就隔 1、2、4 秒重试 3 次（共 4 次请求），仍失败按公开处理。只有 API 明确返回 `"private": true` 才按私有。不缓存：公私互转后下一次推送即按新状态。私有转公开前已推上去的内容不回溯。`bin/gitgator visibility [owner/repo]` 经网关的 visibility 入口走同一个判断，只读。
- **拦截信息写明可见性来源**：`仓可见性：公开`，或 `仓可见性：未能确认（GitHub API 重试 3 次仍失败），按公开处理。网络恢复后重推会重新查询。`
- **唯一的放行口**是 root 所有的 `policy/allow` 误报清单：一行 `<仓> <路径通配> <规则通配>`，只放过该仓这些路径的文件内容命中。服务端不认文件里的行内放行标记（那是被审内容自己写的），也不认任何环境变量。登记走 `bin/gitgator allow add`（网关拦截时给出现成命令）：只是往你的 `~/.config/gitgator/allow` 追加一行再跑 update，生效仍要 root activate，放行口的权限边界不变。
- **fork 仓**：GitHub 上游已有的提交豁免身份校验，内容照扫（见第 4 节「fork 上游」）。

### 关键字表写法（全部就这四种）

| 写法 | 含义 |
| --- | --- |
| `example-corp` | 子串命中：任何位置出现就算，`my-example-corp-app` 也命中 |
| `word:acme` | 整词命中：前后都不是字母或数字；`acme-api`、`"acme"` 命中，`acmeville` 不命中 |
| `#` 开头 | 注释 |
| 空行 | 忽略 |

共同规则：不分大小写；按字面匹配（`. * ?` 无特殊含义，不是正则也不是通配）；行首尾空格去掉，词中间空格保留。`word:` 后为空是格式错误。

## 6. 配置

`~/.config/gitgator/config`，权限 600：

| 键 | 来源 | 含义 |
| --- | --- | --- |
| `lang` | 安装第 1 步第一问 | 界面语言，`zh` 或 `en`，没写按 `zh` |
| `login` | 安装第 1 步 | 网关写令牌所属账号 |
| `owners` | 安装第 1 步，默认从本地仓扫出 | 哪些账号 / 组织的 GitHub 仓可以经网关写 |
| `identity` | 安装第 1 步，默认 noreply 邮箱 | 提交身份 |
| `pass_hosts` | 安装第 3 步 | 放行 host，空格分隔；`*.example.com` 匹配它下面任意层子域，不匹配 `example.com` 本身；只认 host、不带路径，不能放行 GitHub；写成空值表示不放行任何 host |
| `canary` | 安装第 5 步自动写 | gitGator 建的 canary 仓；只认这里列出的，GitHub 上同名但不在这里的视为你自己的仓 |
| `scan_root` | 可选 | 扫本地仓的范围，默认 `~` 往下 5 层 |
| `refuse_remote_hosts` | 可选 | 同时有 GitHub 与这些 host remote 的仓拒推 GitHub（helper 里检查，防手滑） |

**为什么严格解析**：config 归你的账号所有，install / update 以 root 身份读它。如果 `source` 它，agent 往里写一行命令就能以 root 执行。所以 bin/gitgator 只认白名单键，按键用正则校验取值，未知键、解析不了的行一律拒。

### 界面语言

- 文案在 `libexec/i18n/zh` 与 `libexec/i18n/en`，一行一条 `key=value`；随 libexec 装进网关，bash 与 perl 共用同一份。
- `bin/gitgator` 与 `bin/gh-read` 以 config 的 `lang` 为准，不看环境变量。网关侧（serve、pre-receive、扫描器、服务端 check、helper）读 update 时写进 libexec 的 `policy/lang`，所以改了 `lang` 要 `update` + `activate` 网关才跟上。客户端 pre-push 里的扫描器先认 `GG_LANG` 环境变量，再认 config 的 `lang`。
- 回落顺序：所选语言 → `zh` → key 本身。缺的文案不会输出空串。
- 文案文件本身也在执行链里：`gitgator-chain` 先不读任何文案，只核 `i18n.sh`、`i18n.pl`、`i18n/zh`、`i18n/en`（`policy/lang` 存在时连它一起核；它可缺，缺了按中文）只有 root 可写；没过就用固定双语句报错、退出码 2，调用方不再加载这些文件。
- 不翻译的：给程序读的词（remote helper 协议、`--route` 输出的 `gateway` / `pass` / `refuse`、`doctor` 行首的 `FAIL`）和 sudoers 首行标记 `# gitGator：`（uninstall 凭它认归属，改了就认不出旧装）；还有文案加载器不可信时用的 5 句固定双语拒因：`gitgator-chain` 的用法错、文案文件权限不对、文案文件缺失，`gitgator-serve` 的读不到 conf、执行链校验未过。

### 改规则：update / activate

规则和网关代码都在 root 所有的 `/usr/local/libexec/gitgator` 里，helper 和网关只读这一份，你的账号改不了。更新分两步：

1. `bin/gitgator update [<rev>]`（不提权）：导出本仓该版本的 `libexec/` 和你的 `~/.config/gitgator/` 规则到 `/tmp`，显示与已装版本的差异和清单哈希。
2. `sudo -k bin/gitgator activate <哈希>`：root 把临时目录拷进 root 所有的暂存区，在暂存区重算哈希，等于你确认的值才替换 libexec。导出后被改过就拒。

确认与安装的是同一份字节，而不只是同一个版本号。

## 7. 凭据边界

| 凭据 | 在哪 | 能做什么 |
| --- | --- | --- |
| 网关写令牌（classic PAT，`repo` + `workflow`，No expiration） | 只在 `/Users/gitgator`（700） | 网关转推、查可见性与 fork 上游 |
| 只读令牌（每个 owner 一枚 fine-grained，Contents 只读，有效期 1 年） | 你的 Keychain（服务名 `gitgator-gh-read`，账号 = owner），`git-credential-gitgator` 按请求路径的 owner 取 | 本地 fetch / pull / clone；读 API（`bin/gh-read`） |

写令牌用 classic：网关一枚令牌要转推所有 owner，fine-grained 只能有一个 resource owner。只读令牌的发放门：读私有 canary 得 200、API 写得 403（真实环境另验 git 写被拒）。有效期不限：签发时 Expiration 随你选（含 No expiration）；有到期日的，每日 `doctor` 在剩余不到 30 天时提示续签，过期即 FAIL。
| 你的其他写凭据 | 你自己保管 | 见下 |

撤旧授权的标准是「**这台机器**上的账号（和 agent）碰不到写凭据」，不要求删光账号下所有凭据：

- SSH keys：GitHub 按账号存公钥、不分设备；删本机公钥那条，其他设备的保留；本机私钥不用删（别的平台可能在用）。
- Personal access tokens：删存在本机的带写权限令牌（钥匙串、.netrc、环境变量、脚本）；别的设备、CI 在用的保留。
- OAuth Apps：本机 gh 自动退出；GitHub CLI 授权若别的设备在用可保留。
- 不要把写令牌拷到这台机器，不要让 agent 读到令牌与私钥。
- 判定看 `probe deny` 实测：本机仍能直写时，指出是哪把私钥（指纹）或哪条路径，二选一处理（GitHub 上删，或移出本机）后回车重验。

fine-grained PAT 一枚只属于一个 owner，`owners` 有几个签几枚。组织是否允许 fine-grained PAT 取决于组织设置（未验证，以安装时发放门的实测为准）。

## 8. 首次安装：`bin/gitgator install --init`

用你自己的账号跑，不加 sudo；需要 root 的步骤它自己调 sudo（第 4 步前 `sudo -k` 当场要密码，后面几步沿用这个终端的授权，结束时 `sudo -k` 作废）。每次只问一件事；每步做完记状态，中断后重跑从断点续。第 4–7 步也能单独以 `sudo -k bin/gitgator install <4|5|6|7>` 跑。

| 步 | 做什么 | 结束时改了什么 |
| --- | --- | --- |
| 1 写配置 | 环境检查（macOS、CLT git、不是 root）；先选界面语言（双语提示 `语言 / Language：1 中文 / 2 English`，之后的提问与输出都用它）；再三问逐个出现：`[1/3]` 登录名、`[2/3]` owners（默认 = 登录名 + 本地仓 remote 里你公开加入的组织；登录名必须在内）、`[3/3]` 提交身份（默认 noreply 邮箱），每问前一行说明为什么要填；写完按运行时同一判据校验 | config |
| 2 关键字表 | 列出四种写法后打开编辑器（`$VISUAL` / `$EDITOR`，没有就用系统文本编辑器）；保存后校验：格式错按行号指出、没有有效行不给继续、还是示例时问重编还是继续 | keywords |
| 3 放行 host | 扫本地仓的推送目的地；`[1/2]` 复选框勾选 GitHub 以外要放行的 host（↑↓ 移动、空格选中 / 取消、回车下一步）；`[2/2]` 补充 host 或通配；列出之后会被拒推的仓，确认写入 | config 的 `pass_hosts` |
| 4 建网关 | 先说明三件事等确认：建隐藏、不能登录的系统用户 gitgator；写 sudoers（只能免密调推送入口、只读自检与可见性查询）；这一步要输登录密码。然后建用户、导出 libexec 并核清单哈希后激活、写 sudoers（`visudo -c` 校验）、给 gitgator 配 credential store、校验执行链 | 系统用户、libexec、sudoers |
| 5 网关写令牌 | 打开预填签发页（classic PAT，`repo` + `workflow`，No expiration）；读入后核属主与 scope，存进 gitgator 家目录；每个 owner 建私有 canary（同名已存在就换名，写进 `canary`）；经网关实推每个 canary；门禁实测：密钥必须被网关扫描器拒、workflow 文件必须能写 | 网关可写 GitHub；每个 owner 下多一个私有 canary |
| 6 撤写留读 | 以你的账号跑 `probe allow`（撤权前正控）与 `read-token`（每个 owner 签只读令牌存 Keychain，写拉取配置，过发放门）；再以 root 退出本机 gh、打开撤权页面等你撤完本机写授权，撤完立刻经网关对每个 canary 各推一次 | 你的账号能读；本机写授权已撤 |
| 7 开全局改写 | 先跑 `probe deny`（本机三条直写路径全拒；不过就指出私钥指纹或路径，处理后回车重验）；说明要写的四条键与会被拒推的仓等确认；链接 helper；写四条 pushInsteadOf 并读回核对（改前备份）；列出本地每个仓的分流；新 clone 私有 canary 实推：干净提交成功、假密钥被网关拒；打印日常用法和两份推送日志的位置 | `~/.gitconfig` |

顺序是「先验证新链路，再撤旧授权」：第 5 步证明网关能写，`probe allow` 证明旧路径此刻能写，撤完再用 `probe deny` 证明旧路径写不进。撤完到第 7 步开好改写之间你直接推 GitHub 会报认证失败，这几步在同一次运行里接续。

**预演**：`install --init --dry-run`（`--dry-run` 可写在 install 后任何位置）读真实现状、走同一套判断，每个写动作只打印「将执行：…」；真跑时同一说明打印「已执行：…」，两边逐行对得上。预演不写文件、不调 sudo、不改 gitconfig、不调 GitHub 写接口，要求第 1–3 步的配置已经存在。

人工步骤省不掉：建系统用户要管理员；GitHub 凭据的签发与撤销只能由账号所有者在浏览器里做。agent 能自动完成，就说明隔离失效了。

## 9. 场景表

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 新 clone 一个私有仓，改完直接 push | 自动经网关扫描后转推 |
| 2 | 公开仓，内容含关键字 | 拒绝，`[push-scan] 拦截` + 命中位置 + 可见性来源 |
| 3 | 私有仓，含关键字 | 放行 |
| 4 | 任意仓，含密钥 | 拒绝 |
| 5 | 提交身份不对 | 拒绝 |
| 6 | 推不在 `owners` 的 GitHub 仓（fork 的上游等） | 拒绝 |
| 7 | GitHub API 查不到可见性 | 重试 3 次（共 4 次请求）后按公开处理；重推重新查 |
| 8 | 本地 `git pull` / `clone` 私有仓（含 `git@github.com:` 地址） | 正常，只读令牌经 HTTPS |
| 9 | 推 `git.example.com`（`*.example.com` 在放行名单） | 原样放行，用你原有的凭据，不扫描 |
| 10 | 推 gitlab.com 等未放行、未支持的 host | 拒绝，提示加放行名单 |
| 11 | 推本地路径 | 不改写、不拦 |
| 12 | 显式 `pushurl`、`host:path` 写法 | 不吃改写；推 GitHub 因无写凭据失败；每日 `doctor` 报出 |
| 13 | agent 删掉全局 pushInsteadOf | 推 GitHub 仍因无写凭据失败；推其他 host 不再经过 gitGator；每日 `doctor` 报 `FAIL 全局 pushInsteadOf 不全` |
| 14 | `--no-verify`、改 `core.hooksPath`、换 GUI | 无影响 |
| 15 | agent 改 `~/.config/gitgator/` | 不生效，要你 sudo 激活并核哈希 |
| 16 | 仓公私互转 | 下一次推送即按新状态 |
| 17 | 网络断开 | 转推失败，整次失败，不误报成功 |
| 18 | 误报 | `bin/gitgator allow add`（拦截输出里照抄）→ activate |

## 10. 失败模式

| 故障 | 会怎样 | 谁报出来 |
| --- | --- | --- |
| 断网 | 推 GitHub：刷新缓存失败（`从 GitHub 刷新 … 的缓存失败（网络？仓不存在？），未推送`）或转推失败，整次拒绝，不误报成功；拉取失败；推放行 host 不受 gitGator 影响 | `git push` 的输出 |
| GitHub API 失败（限流、5xx、超时） | 可见性 4 次请求都失败后按公开处理：公开规则全查，私有仓含关键字时被拦；重推会重新查询。fork 上游查不到则本次不豁免上游提交的身份校验 | 拦截信息里的 `仓可见性：未能确认（GitHub API 重试 3 次仍失败），按公开处理。…`；`bin/gitgator visibility` 可单独查 |
| 全局改写被删 | 推 GitHub：直连，因账号无写凭据而认证失败；推其他 host：直连，不再经过放行 / 拒绝分流 | 每日 `doctor`：`FAIL 全局 pushInsteadOf 不全（要 git@ http:// https:// ssh://）…`；`doctor --fix` 问过后跑 `sudo -k bin/gitgator install 7` |
| helper 被删或被换 | 改写还在时，所有非本地 push 因找不到 helper 失败；helper 被换成别的程序也拿不到写凭据，推 GitHub 仍失败 | 每日 `doctor`：`FAIL /usr/local/bin/git-remote-gitgator 不在或不指向 /usr/local/libexec/gitgator`；`doctor --fix` 问过后跑 `sudo -k bin/gitgator install 7` |
| 显式 `pushurl`、`host:path` | 不吃改写：推 GitHub 认证失败；推其他 host 直连 | 每日 `doctor` 按 `git remote get-url --push --all` 逐个查：指向 GitHub 的报 `FAIL 未经 gitGator：<仓>（<remote> → <地址>）`，指向既不是 github.com 也不在 `pass_hosts` 的 host 按拒绝报 FAIL，指向 `pass_hosts` 里的 host 不报（反正原样放行）；`doctor --fix` 不改这一项，按提示删掉 `pushurl` 或改回 https / ssh 地址 |
| 网关写令牌被删 | 转推失败，整次拒绝；可见性查询也失败 | 每日 `doctor`：`FAIL 写 PAT 认证失败`；`sudo -k bin/gitgator rotate` |
| 只读令牌快到期 / 已过期 / 被删 | 过期或被删：本地 fetch / pull / clone 私有仓认证失败；推送不受影响 | 每日 `doctor`：剩余不到 30 天提示续签；过期或读不了私有 canary 报 `FAIL <owner> 的只读令牌：…`；`bin/gitgator read-token`（`doctor --fix` 问过后跑） |
| 网关部件缺失、执行链被改 | 入口预检不过（`网关部件缺失：…`、`执行链校验未过`），不启动 receive-pack，推 GitHub 全部失败 | `git push` 的输出；每日 `doctor` 报执行链 |
| 转推结果不明 | 读回对账对不上就报 `转推结果未知（…）：稍后 git fetch 核对，不要直接重推` 并拒 | `git push` 的输出 |

## 11. 设计取舍与否决的方案

| 取舍 | 理由 |
| --- | --- |
| 只管 push，不管 fetch / pull / clone | clone 时还没有仓配置可改写，接管要处理的情况太多；读权限不是风险源，只读令牌给本地 git 用就够 |
| 可见性不缓存，每次推送实时查 | 私转公后，缓存窗口内会把公开仓当私有，漏查关键字 |
| 查不到可见性按公开处理 | 宁可误拦一次（重推即重查），不放过公开仓里的关键字 |
| 不做关键字白名单、不做可见性手动覆盖 | 私有仓已自动免查；覆盖名单会让「公开仓一律全查」靠不住 |
| 用全局 `pushInsteadOf` + remote helper 接管，不逐仓 `add` | origin 不改，新 clone 的仓自动生效，不会因为忘了接入而漏 |
| 每个前缀单写一条 `url."gitgator::<前缀>".pushInsteadOf` | insteadOf 改写会吃掉匹配的前缀；目标里补回前缀，helper 才能区分 https / http / ssh |
| fork 上游以 GitHub API 为准，API 失败不豁免 | 不再有逐仓登记；豁免只能来自 GitHub 明确说的上游，查不到宁可多查身份 |
| 不做迁移命令：旧版先 `uninstall` 再 `install --init` | 只有一条安装路径要维护和测试；uninstall 已能还原旧版 add 接入的仓 |
| install / uninstall 的 `--dry-run` 走同一执行路径 | 预演打印的就是真跑要做的事，不另写一份会走偏的说明 |
| 否决：全局 `remote.*.receivepack` | SSH 传输时 receivepack 在远端执行，全局设置会打断自建 GitLab 等其他 host 的推送 |
| 否决：建公开 canary 做可见性门 | 关键字逻辑由测试覆盖；可见性改由 API 判断后，公开 canary 不再验证额外的东西 |
| 否决：匿名访问 GitHub 页面、404 算私有 | 404 与限流、网络故障难区分；网关令牌调 API 能明确拿到 `private` 字段 |
| 撤权按「这台机器」，不删光账号凭据 | 一个账号常在多台设备与 CI 上用；本机 agent 碰不到的凭据不构成本机风险 |
| 撤写留读 | 撤光读权限让私有仓本地拉不下来，日常代价大，又不换来安全 |
| 不拦显式 `pushurl` 与 `host:path`，只检测 | 前缀改写匹配不到它们；GitHub 一侧没有写凭据已是硬边界，`doctor` 报出即可 |
| 放行 host 不扫描 | GitHub 以外的平台接入网关要单独的写凭据与可见性判断，逐个平台加 |
| 规则在 root 所有的 libexec，激活核清单哈希 | 你的账号里的任何文件 agent 都能改；确认的必须是将被安装的同一份字节 |
| config 严格解析，不 `source` | config 归你的账号所有却被 root 读，`source` 会让 agent 以 root 执行命令 |
| 管理命令一律 `sudo -k` | 不让 agent 借用你刚输过的 sudo 授权 |
| 转推放在 pre-receive，不放 post-receive | post-receive 的退出码被忽略，转推失败没法回传 |

## 12. 代价

- 每次推 GitHub 多几次到 GitHub 的往返（刷新缓存、查可见性、转推），比直推慢几秒。
- 网关坏了，GitHub 仓全部推不出去（fail-closed）。`uninstall` 是退路。
- 你的账号不再有可写的 gh。写操作（建仓、改设置、合 PR）走网页；读用只读令牌（`bin/gh-read`）。
- 只支持 macOS（dscl 建用户、CommandLineTools 路径、Keychain）。

## 13. 已知边界

下面这些是已知、不打算在本版处理的边界：触发条件少见，或修它的代价大于收益。撞上时按右列处理。

| 边界 | 撞上时怎么办 |
|---|---|
| 安装往全局 gitconfig 写拉取键写到一半失败，或 `uninstall` 还原拉取键还原到一半失败，都不做事务回滚 | 重跑 `uninstall`，它会处理剩下的键 |
| 旧版 add 接入后，把 origin 手改成另一条同样合法的旧缓存仓路径，`uninstall` 仍当成安装写入，按写前快照还原；读快照时「字段读失败」与「键不存在」没有区分 | 卸载后核一遍这类仓的 origin，不对就手改回 |
| `rotate` 中途断掉会留下 `~gitgator/.gh-auth-header.new`；`uninstall` 不对它核 401 | 重跑 `rotate`，会覆盖它；卸载前先把 rotate 跑完 |
| `uninstall` 在 `scan_root` 里找旧版接入的仓时，`find` 的权限类报错（Permission denied / Operation not permitted）直接忽略，那些目录里的仓不会被处理 | 有放在受保护目录里的旧版仓，手动核它的 origin |
| `pass_hosts` 只按推送地址的 host 放行，HTTP 重定向到别的 host 不再校验 | `pass_hosts` 只填你信任的 host |
| Git LFS 的大文件实体不经网关，只有指针文件过规则 | 需要扫的内容不要放 LFS |
| `doctor` 里跑 `probe deny`，会真的尝试写 GitHub（API 写、经网关推分支）来验证你的账号写不进去，不是纯只读 | 无需处理，写被拒才算通过 |
| `read-token` 的 git 写探针只隔离到不读系统级、全局与环境变量注入的 Git 配置；探针克隆自己的仓配置照读 | 无需处理，那份配置是 gitGator 刚建的 |
| 只认 `GIT_SSH_COMMAND` 与 `core.sshCommand`，不认旧变量 `GIT_SSH` / `GIT_SSH_VARIANT` | 改用 `GIT_SSH_COMMAND` |
| `pass_hosts` 走 SSH 时，`GIT_SSH_COMMAND` / `core.sshCommand` 只按空白切成参数直接执行，不经 shell：值里有 `'` `"` `\` `$` `` ` `` `;` `&` `\|` `<` `>` `(` `)` `{` `}` 或换行就拒绝放行（拒因只说来源，不回显值）；`~` 与通配符不展开；带空格的可执行路径因此会被拒 | 写成不带引号的形式，路径用绝对路径；ssh 在带空格的路径下就建一个不带空格的软链 |
| URL 路径本身是 `x.git.git` 时，`.git` 后缀被剥两次，按 `x` 选缓存与上游 | 不要给仓起以 `.git` 结尾的名字 |
| `--dry-run` 会在 `$TMPDIR` 放 gitconfig 的临时副本 | 无需处理，预演结束即删 |

## 14. 与旧版的差异与卸载

### 差异

| 旧版 | 现在 |
| --- | --- |
| 逐仓 `add` / `remove`，改写 origin 为 `file://` + `receivepack`，网关登记在 `registry` | 全局 `pushInsteadOf` + `git-remote-gitgator` 接管所有 push，origin 不改；删掉 `add`、`remove`、`registry` |
| fetch 也经网关（`gitgator-serve upload`） | 只管 push；fetch / pull / clone 用只读令牌直连 GitHub |
| 撤掉账号在本机的全部 GitHub 凭据，私有仓本地拉不下来 | 撤写留读：每个 owner 一枚只读令牌 |
| 匿名访问 GitHub、404 算私有 | 网关令牌调 API，只认 `"private": true`，失败按公开 |
| 关键字白名单 `trusted`、客户端 `skip-hosts`、公开 canary | 全部删掉 |
| 未接入的仓推其他 host 不经 gitGator | 所有 push 归 gitGator：GitHub 经网关、`pass_hosts` 放行、其余拒绝 |

### 已装旧版的机器

不做迁移命令。旧版装过的机器先 `sudo -k bin/gitgator uninstall`，再 `bin/gitgator install --init` 从头装。旧版 add 接入的仓还在时，`doctor` 会报 `FAIL 还有旧版 add 接入的仓`。旧版建的公开 canary 不再使用，删不删由你在网页上决定。

### 卸载：`sudo -k bin/gitgator uninstall [--dry-run] [--purge]`

一键还原，清单与判断只有一份：

- **顺序**：网关写 PAT 吊销 → 各仓 origin 与全局 gitconfig → probe 标记 → Keychain 只读令牌 → 网关凭据与缓存 → sudoers → helper 链接、libexec、状态目录、两份推送日志 → macOS 用户 gitgator 最后。
- **推送日志**：`/var/log/gitgator/push.jsonl` 与 `~/.local/state/gitgator/route.jsonl` 连同各自的 `.1` 全部删掉，不管加不加 `--purge`。
- **canary 仓**：gitGator 不删 GitHub 上的仓（网关写令牌没有 `delete_repo` scope）。卸载对 config 里 `canary` 列出的每个仓打印删除链接 `https://github.com/<owner>/<repo>/settings`，你在页面底部 Danger Zone → Delete 手动删。
- **先认归属再删**：全局 gitconfig 只删 gitGator 写的值，备份与还原后一致才删备份；sudoers 首行是 gitGator 的标记才删；helper 链接指向 gitGator 的 libexec 才删；用户 gitgator 的属性（RealName、家目录、shell、UID 400–499、隐藏）与安装时写的一致才删，否则说明原因跳过。
- **网关写 PAT**：不能自动吊销，提示你到网页删掉所有名为 gitgator 的 PAT，回车后逐个认证头核 401。
- **旧版 add 接入的仓**：在 `scan_root` 里找 origin 指向网关缓存仓或 receivepack / uploadpack 调网关的仓，有写前快照按快照还原，没有就按缓存仓路径推回 GitHub 地址。
- **失败不中断**：某项失败记下原因接着做后面的，结尾逐项列出结果（状态词见下表）；有失败时非 0 退出，处理后重跑。
- `--dry-run` 走同一份清单与判断，只记「会删 / 会还原」，不写任何东西、不调 sudo，要 root 才读得到的项标「需 root 才能确认」；`--purge` 连 `~/.config/gitgator` 一起删，不加则保留。

| 状态词 | 含义 |
|---|---|
| 会删 / 会还原 | 预演：真跑时会删掉这项 / 会还原这项（旧版 add 接入的仓的 origin 用「还原」） |
| 已删 / 已还原 | 真跑：已删掉 / 已还原 |
| 已核 | 网关写 PAT 在 GitHub 上已吊销（认证头核到 401） |
| 保留 | 归属或吊销核不了，不删，留着供重跑；不算失败 |
| 跳过 | 不是 gitGator 建的或不存在，附原因 |
| 失败 | 删或还原出错，附原因与退出码；整体非 0 退出 |
- 结尾提示：安装时你撤掉的写授权无法自动恢复，要直推 GitHub 自己重新加（`gh auth login`、SSH key、token）。

## 15. 之后：平台接口

GitHub 以外的平台（GitLab、Gitee）接入时，内部按平台拆成同一组子命令，行为不变：

```
libexec/platform/github <子命令>
  match <url>          地址 → 仓标识 github.com/owner/repo；不是本平台退出 1
  upstream <仓标识>     网关转推地址
  visibility <仓标识>   public | private | unknown（unknown 按公开）
  token-check          网关写令牌是否健康
```

- config 加 `hosts = github.com`（经网关的平台），与 `pass_hosts` 互斥，其余拒绝；平台接入后从 `pass_hosts` 挪到 `hosts`。
- 网关缓存仓按 `repos/<host>/<owner>/<repo>.git` 建。
