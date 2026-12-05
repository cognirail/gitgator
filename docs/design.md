# gitGator 设计

## 要解决的问题

只靠客户端 hook 做推送前检查，有两个问题：

1. 绕过太容易。`git push --no-verify`、改 `core.hooksPath`、换个 GUI 客户端，检查都不会跑。
2. 拦不住同账号的 agent。agent 在你的账号下跑 shell，你能绕过的它都能绕过。它还能直接读你的 gh token 和 SSH key。

GitHub 的服务端 push protection 是官方解法，但对个人开发者的可用面很窄：

- 免费部分只查 GitHub 内置的密钥格式，私有仓不查。
- 自定义关键字（公司名、内网域名、客户名）要 GitHub Secret Protection：每个活跃提交者每月 19 美元，只卖给组织（Team / Enterprise）。个人账号买不到。

gitGator 的思路：把写凭据从你的账号拿走，交给一个独立的系统用户。推送必须经过这个用户运行的网关，判决在它的进程里做。你的账号拿不到它的凭据，也改不了它要执行的代码。

## 威胁模型

| 场景 | 结果 |
| --- | --- |
| 你或 agent 误推敏感内容，用了任何客户端绕过（`--no-verify`、改 hooksPath、GUI） | 拦：判决在 gitgator 进程里，客户端参数与配置影响不到 |
| 网关的 hook、扫描器、规则文件缺失或不可执行 | 拦：入口先预检，不齐全就不启动 receive-pack |
| agent 读 gitgator 的 GitHub token | 读不到：`/Users/gitgator` 权限 700；sudo 只对协议入口免密 |
| agent 替换网关会执行的程序 | 拦：网关只调 CommandLineTools 的 git、`/usr/bin/curl`、`/usr/bin/perl` 和 root 所有的 libexec；执行链校验逐个断言文件及全部祖先目录只有 root 可写（`/usr/bin/git` 是转发壳，可能转到 admin 组可写的 Xcode.app，所以不用它） |
| agent 借你刚输过的 sudo 授权 | 管理命令一律 `sudo -k`：每次要密码，不读也不留缓存 |
| agent 用你浏览器里的 GitHub 登录会话签发 token 或加 SSH key | **残余风险**：GitHub 对这些操作要求 sudo mode 再认证，但认证后 2 小时内免认证。缓解：agent 的浏览器用独立、无 GitHub 登录的 profile |
| 你自己用 sudo 改 gitgator，或在网页上重加凭据 | 不防：本机管理员和账号所有者可以做任何事 |

## 架构

```
 你的账号（含 agent）                               系统用户 gitgator（home 700）
 git push origin                                    /usr/local/libexec/gitgator/（root 所有，只读）
   url = file:///Users/gitgator/repos/<o>/<r>.git     gitgator-serve · pre-receive · push-scan.pl
   receivepack = sudo -n -u gitgator gitgator-serve   policy/{keywords,allow,identity,registry}
                                                       conf
                       ─▶ gitgator-serve receive <仓路径>
                            1 env -i 重进，只留固定 PATH / HOME
                            2 仓路径必须精确等于 registry 第一列
                            3 预检：部件齐全、hooksPath 钉住、执行链只有 root 可写
                            4 exec git receive-pack
                          pre-receive：
                            a ls-remote 取 GitHub 当前 refs 快照；每个更新的 old 必须等于快照值，否则拒并提示 pull --rebase
                            b 身份：新提交的 author 与 committer 都必须是 policy/identity
                            c 内容：push-scan.pl --server（密钥格式全查；关键字只查公开仓）
                            d git push --atomic --force-with-lease=<ref>:<快照值> 到 GitHub
                            e d 没有明确结果 → 读回对账：全部 ref 等于目标记成功，否则报「结果未知」并拒
 git fetch origin      ─▶ gitgator-serve upload：同 1–3，先从 GitHub 刷新缓存，再 exec git upload-pack
```

- **传输**：`file://` 本地传输。Git 会在本机执行 remote 的 `receivepack` / `uploadpack` 命令并追加仓路径。不开 sshd。
- **sudoers**：只允许 `gitgator-serve receive *`、`upload *`、`check` 三个免密入口，`env_reset`。sudoers 不限参数，所以入口第 2 步只接受 registry 里登记的精确路径。
- **事实源**：GitHub 的 refs 是唯一事实源，网关裸仓只是缓存。fetch 时刷新；push 不刷新（省一次往返），缓存落后由 pre-receive 的快照比对拒掉。扫描器复用同一份快照判断哪些提交 GitHub 上已有，不再问第二次。
- **为什么不用 post-receive 转推**：post-receive 的退出码被 Git 忽略，转推失败没法回传给客户端。在 pre-receive 里转推，GitHub 不收则整次推送失败，网关缓存也不更新。
- **网关仓钉住 hooksPath**：每个网关仓写仓级 `core.hooksPath=<libexec>/hooks`。不钉时，进程若继承了全局 `core.hooksPath`，pre-receive 不会运行。
- **gitgator 的 git 凭据**：HTTPS + git 内置的 `credential-store`（文件 600）。CommandLineTools 自带的 gitconfig 配了 osxkeychain，gitgator 没有钥匙串会弹窗，所以先放一个空值清掉再加 store。

## 规则

| 规则 | 公开仓 | 私有仓 |
| --- | --- | --- |
| 密钥格式（私钥、AWS、GitHub、OpenAI、Anthropic、Slack、Google） | 拦 | 拦 |
| 你的关键字表 | 拦 | 不拦 |
| 提交身份 | 校验 | 校验 |

- 可见性每次推送时匿名访问 `github.com/<owner>/<repo>` 判断：404 才算私有，超时、限流一律按公开扫。不用手写清单，手写清单会和真实可见性走偏。
- 扫的是本次新增的全部对象：提交说明与作者、文件名、文件内容（含二进制、含 LFS 实体）、附注 tag、ref 名。文件内容只报 GitHub 上旧版本没有的行，已公开的内容不反复拦。
- 服务端不认文件里的行内放行标记（那是被审内容自己写的），也不认任何环境变量。例外只来自 root 所有的 `policy/allow`。
- fork 仓：上游已有的提交豁免身份校验（内容照扫）。

## 改规则：update / activate

规则和网关代码都在 root 所有的 libexec 里，你的账号改不了。更新分两步：

1. `bin/gitgator update [<rev>]`（不提权）：导出本仓该版本的 `libexec/` 和你的 `~/.config/gitgator/{keywords,allow}` 到 `/tmp`，显示与已装版本的差异和清单哈希。
2. `sudo -k bin/gitgator activate <哈希>`：root 把临时目录拷进 root 所有的暂存区，在暂存区重算哈希，等于你确认的值才替换 libexec。导出后被改过就拒。

确认与安装的是同一份字节，而不只是同一个版本号。

## 配置为什么严格解析

`~/.config/gitgator/config` 归你的账号所有，install / add / update 以 root 身份读它。如果 `source` 它，agent 往里写一行命令就能以 root 执行。所以 bin/gitgator 只认白名单键，按键用正则校验取值，未知键、解析不了的行一律拒。

## 部署：四阶段，先验证新链路再撤旧授权

| 阶段 | 内容 | 你要做的 |
| --- | --- | --- |
| 1 | 建用户、sudoers、libexec；签写 PAT 并验 scope 恰为 `repo, workflow`；每个 owner 建私有 canary，login 名下再建公开 canary；真实转推，跑可见性门与 workflow 门 | sudo 密码；网页签 PAT |
| 2 | 扫出待接入的仓，确认后逐个接入；任一失败全部回退 | 确认清单 |
| 3 | 先跑 `probe allow` 证明旧路径能写；再撤你账号的全部 GitHub 写凭据；撤完立刻经网关对每个 canary 推一次 | 网页撤授权 |
| 4 | `probe deny`：你的账号经 SSH、HTTPS、API 直写公开与私有 canary 全部失败 | 无 |

人工步骤省不掉：建系统用户要管理员；GitHub 凭据的签发与撤销只能由账号所有者在浏览器里做。agent 能自动完成，就说明隔离失效了。

## 代价

- 每次推送多两次到 GitHub 的往返（快照 + 转推），实测约 6 秒。
- 网关坏了，外部仓全部推不出去（fail-closed）。`uninstall` 是退路。
- 你的账号不再有可写的 gh。写操作（建仓、改设置、合 PR）走网页；读用 `bin/gh-read`（只读公开仓的 fine-grained PAT）。
- 只支持 macOS（dscl 建用户、CommandLineTools 路径、Keychain）。
