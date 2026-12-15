# gitGator 设计

为什么这么做、靠什么成立。怎么用见 [manual.md](manual.md)。每条机制后面括号里是实现它的文件，相对仓根。

## 1. 威胁模型

**防谁**：以你的账号运行的任何进程，包括你自己手滑和 AI agent。它们能读写你家目录里的一切、改你的 gitconfig、删 hook、调 `git push --no-verify`。

**怎么防**：你的账号里没有 GitHub 写凭据。唯一的写令牌放在独立的 macOS 系统用户 `gitgator` 家目录里（`src/domain/install-layout.ts` 的 `PRODUCTION_GATEWAY_CONFIG.home`），你的账号只能经 sudoers 免密以 gitgator 身份调网关入口的三个动词 `receive` / `check` / `visibility`，且 `env_reset` 清掉调用方环境（`src/domain/sudoers.ts`）。推送分流（helper）只是分流与防手滑，不是安全边界（`src/entry/helper/remote.ts`）：agent 删掉改写或 helper，推 GitHub 会因为没有凭据失败。

**信任根**：输 sudo 密码的你。所有改动网关代码或规则的动作都由你在自己的账号里导出、看提交、确认后 `sudo -k` 交给 root 重算哈希（§4）；agent 没有你的 sudo 密码，改不了网关。

**不防**：拿到 root 或你的 sudo 密码的攻击者；GitHub 本身；网页端（你在浏览器里登录的 GitHub 会话不经 gitGator）。

**拿不准就拒**：缓存刷新失败、GitHub 拒收、转推结果读不回、可见性查不到（按公开扫关键字）、规则文件解析失败、执行链不过，全部按拒收处理（`src/app/serve.ts`、`src/entry/gateway/pre-receive.ts`）。

## 2. 安装布局

| 路径                                                     | 是什么                                                                                                      | 依据                                                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `/usr/local/libexec/gitgator`                            | 固定入口：指向当前版本目录的符号链接；sudoers、PATH 上的链接、全局 gitconfig、缓存仓 hooksPath 都指这里     | `src/domain/install-layout.ts`                                                          |
| `/usr/local/libexec/gitgator-releases/<哈希>-<随机后缀>` | 版本目录，root 所有；`<哈希>` 是 16 位十六进制清单哈希                                                      | `src/domain/install-layout.ts`、`src/app/release-activate.ts`、`src/domain/release.ts`  |
| `/usr/local/libexec/gitgator-releases/legacy`            | 从旧版迁移时挪过来的旧入口目录，下一次激活成功后删除                                                        | `src/domain/install-layout.ts`（`LEGACY_RELEASE`）、`src/app/release-activate.ts`       |
| `/var/db/gitgator`                                       | root 的状态目录：`stage4`…`stage7` 完成标记、`release`（已装提交）、`canary`（可信 canary）                 | `src/domain/install-layout.ts`、`src/domain/release.ts`、`src/app/canary-state.ts`      |
| `/Users/gitgator`                                        | 网关用户家目录：写令牌、缓存裸仓                                                                            | `src/domain/install-layout.ts`                                                          |
| `/var/log/gitgator/push.jsonl`                           | 网关推送日志                                                                                                | `src/domain/install-layout.ts`                                                          |
| `/usr/local/bin/{git-remote-gitgator,gitgator,gh-read}`  | PATH 上的三个链接，各指向 `<入口>/<同名启动器>`；第 7 步建、doctor 核、uninstall 只删 readlink 恰为该目标的 | `src/domain/install-layout.ts`（`links`、`isOwnLink`）、`src/app/install-step-seven.ts` |

一个版本目录里有（`src/domain/release.ts`）：

- `src/` 与启动器（`gitgator-serve`、`gitgator`、`gh-read`、`hooks/pre-receive`、`git-remote-gitgator`、`git-credential-gitgator`，从仓里的 `launcher/` 挪到版本根）；
- `runtime/node`：钉值校验过的官方 node（§3.2）；
- `policy/`：由你的配置生成的 `owners`、`identity`、`lang`、`pass_hosts`、`refuse_remote_hosts`，外加原样拷入的 `keywords` 与 `allow`；
- `conf`：网关配置（gitgator 家目录、git 路径、日志路径、GitHub API 地址），一行一个 `KEY=VALUE`，不 source、不求值，缺键或多键整份不认（`src/domain/gateway-config.ts`）。

启动器的 shebang 直接写版本内 node 的绝对路径并带 `--disable-sigusr1`；`gitgator-serve` 另经 `/usr/bin/env -i` 清空环境（`launcher/`）。网关只信安装目录里的 `conf` 与 `policy`，不读调用方环境变量（`src/entry/gateway/installation.ts`）。

## 3. update / activate

### 3.1 update（你的账号）

`gitgator update [<rev>]`（`src/app/release-update.ts`）：

1. 解析来源目录（§8），由来源（`ReleaseSource`，`src/app/release-source.ts`）把代码导出到不可预测的暂存目录，启动器挪到根：
   - git 仓（`src/app/git-release-source.ts`）：`git rev-parse <rev>^{commit}` 定死一个提交，`git archive` 导出 `src` 与 `launcher`；只导出已提交的内容，不读工作区。
   - npm 包（`src/app/package-release-source.ts`）：本地包目录只用来读 `release.json` 的版本号；向 registry 取这一版的 `dist.tarball` 与 `dist.integrity`，重新下载 tarball，sha512 不符就拒（`packageIntegrity`），只解 `package/src`、`package/launcher`、`package/release.json`。确认页的版本、提交与说明取自核对过的 tarball。不读本地包目录里的代码：同账号进程改了全局 `node_modules`，update 也导不进去。npm 来源不收 `<rev>`（`revisionNotSupported`）。
   - 同一提交两种来源导出的字节相同（包里的 `src` 带测试文件，与 `git archive` 一致），清单哈希相同（`src/app/release.test.ts`）。
2. 按 `~/.config/gitgator/` 的 `config`、`keywords`、`allow` 生成 `policy/`（缺任何一个就拒）。
3. 下载 node 包，按钉在源码里的 sha256 校验。
4. 算清单哈希（`src/app/release-manifest.ts`；目录里出现链接、设备等非常规条目就拒，不算哈希）。

CLI 随后只展示版本号（npm 来源）、提交与说明首行，问你是否激活：diff 动辄上万行，终端里没人读；你确认的是「装哪个提交」，内容一致由 root 复算哈希保证（`src/entry/cli/daily-ports.ts`、`src/entry/cli/daily-wiring.ts`）。

### 3.2 node 钉值

网关解释器是安装目录里的一份官方 node。下载包按源码里钉死的 sha256 校验，不信任安装当时拿到的 SHASUMS；钉值取自 2026-12-07 用 nodejs/release-keys 的发布者公钥验签通过的 `SHASUMS256.txt.asc`（`src/domain/node-runtime.ts`）。升级 node 时按同一办法重钉。

### 3.3 activate（root）

`activate <哈希> <暂存目录> <提交> [--rules-only]`（`src/entry/admin/activate.ts`、`src/app/release-activate.ts`）：

1. 把暂存目录整份拷进 root 区，重算哈希，不等于你确认的值就拒（`hashMismatch`）。
2. `--rules-only`：root 区副本里 `policy/` 以外的文件必须与当前已装版本逐字节相同，挡住借改规则夹带代码（`rulesOnlyCodeChanged`；没有已装版本时 `rulesOnlyNothingInstalled`）。
3. 解出 node，组装版本目录 `<releases>/<哈希>-<随机后缀>`，root 所有，目录与可执行文件 755、其余 644。
4. 用候选版本自己的 `runtime/node --disable-sigusr1` 跑 `src/entry/gateway/verify-release.ts`，空环境，核候选版本的执行链（§6）；不过就拒（`candidateRejected`），入口不动。
5. 换入口：在 `<入口>.next` 建链接再 `rename` 覆盖入口，原子切换。入口是旧版真目录时先把它挪到 `releases/legacy`，`rename` 失败再挪回；入口是普通文件则拒（`entryIsFile`）。
6. 把提交 SHA 写进 `<state>/release`，删掉其他所有版本目录（含 `legacy`），删不掉的列出，不影响入口。

前 4 步任何一步失败都不碰入口。

### 3.4 一步改规则

`gitgator allow add` / `keywords add` / `pass add`（`src/entry/cli/daily-ports.ts`、`src/app/policy-edit.ts`）写你的规则文件后，从 `<state>/release` 读已装提交（读不到就要你先 `gitgator update`），从**已装版本目录**照拷代码（去掉 `conf`、`runtime/`、`policy/`；`src/app/installed-release-source.ts`），只换 `policy/`，再走 3.1–3.3 并带 `--rules-only`。不碰源码仓也不碰 npm，所以改规则不会顺带升级代码，也不依赖来源还在；root 照样逐字节核这一点。

## 4. RootRunner

所有 root 动作经同一个执行器（`src/adapter/sudo-root-runner.ts`）：

```
/usr/bin/sudo [-k] /usr/bin/env -i <可信 node> --disable-sigusr1 <可信入口>/src/entry/admin/<入口文件> <参数>
```

- **可信部件**：固定入口是链接时，用 `<入口>/runtime/node` 与 `<入口>/src/entry/admin/<入口文件>`；入口是链接但这两者缺了就报 `RootEntryBrokenError`，不退回本仓。入口不存在（首装）或是旧版真目录时，只有 `activate.ts` 用本仓代码与当前 node（§7）；其他 root 入口一律拒（`rootEntryNotInstalled`，提示先 `gitgator update`），所以本仓代码以 root 运行的面只有激活这一步（`BOOTSTRAP_ENTRY`）。
- `env -i` 清空环境；`--disable-sigusr1` 关掉 node 收到 SIGUSR1 时开调试端口的行为，同账号进程连不进 root 的 node。
- `-k`：每次激活都要你重新输密码（`isFreshPassword`）；装机一次运行里第一次 root 动作带 `-k`，之后沿用，结束时 `sudo -k` 清掉（`src/app/install-flow.ts`）。
- 终端反馈不拆 sudo：`sudo -k <命令>` 不写凭据缓存，拆成 `-v` + `-n` 会在终端留下几分钟可无密提权的缓存。入口一启动（`runAdmin`）就往 stderr 写一行 `ADMIN_STARTED_MARK`，CLI 看到它才知道 sudo 已验过、开始转圈；退出时还没看到 → `RootAuthenticationError`（sudo 没验过或入口没能启动）。要新密码前先打一行提示（`src/entry/cli/feedback-root-runner.ts`）。启动行只用于显示，伪造它最多让转圈提前出现。
- 秘密（令牌）只经 stdin 交给 root，不进参数与环境。
- stdout 至多收 1 MB，按 admin 协议解析；stderr 按行收回、去掉启动行后写在转圈动画上方（sudo 的密码提示走 /dev/tty，不经 stderr）。
- 逐项验证记录：第 4–7 步每项验证结束（过或没过）往 stderr 写一行 `gitgator-admin-check <JSON>`（`src/domain/check-record.ts`，项与字段的类型来自同一张表）；CLI 解析后按界面语言渲染成 ✓ / ✗ 一行，写在转圈上方（`src/entry/cli/feedback-root-runner.ts`）。解析不了的行（版本不一致、坏行）照普通文字显示。doctor 在你的账号里跑，同一份记录直接渲染到终端；`install --dry-run` 不输出这些记录，因为写只记不做，过没过判不了。

## 5. admin 协议

root 入口的 stdout 恰好写一行 JSON，至少带 `kind`；拒因也走这一行，人看的进度只写 stderr（`src/domain/admin-protocol.ts`）。共用外壳保证用法错误、不是 root、意外异常也各回一行（`kind` 为 `usage` / `refused` / `error`），拒绝时退出 1（`src/entry/admin/admin-main.ts`）。CLI 按 `kind` 收窄成各用例的结果类型再用界面语言渲染（`src/i18n/admin-zh.ts`、`src/i18n/admin-en.ts`）。这样 root 侧不出人话，翻译与提示都在你的账号里，改文案不必过 root 激活。

## 6. 执行链

gitgator 持写凭据时会执行或读入的每个文件（安装目录整树、正在执行的 node、git 与它带凭据时调用的子程序），解析到真实路径后，文件本身与全部祖先目录都必须 root 所有、其他人不可写、组可写只容 wheel（`src/domain/trust-chain.ts`）。git 先核本身，过了才执行它取 exec-path，没过的 git 一次都不跑（`src/app/trust-chain-verifier.ts`）。每次 `receive` / `visibility` 在任何带凭据的动作之前先核（`src/app/serve.ts`）；`check` 另核每个缓存仓 hooksPath 钉住、写令牌有效且 scope 恰为 `repo, workflow`、待吊销旧令牌已 401（`src/app/gateway-check.ts`）。

## 7. 首装信任根

首装时还没有 root 所有的版本，RootRunner 只允许用本进程自己那份 activate 入口与你当前的 node 跑 activate，其他 root 入口拒绝（`src/adapter/sudo-root-runner.ts`）。那份入口从源码跑是 `src/entry/admin/activate.ts`，从 npm 包跑是编译好的 `dist/entry/admin/activate.js`（Node 不对 `node_modules` 里的 `.ts` 做类型剥离；`src/entry/cli/source-checkout.ts` 的 `ownAdminEntry`）。这一刻信任的是：你 clone 或 `npm i -g` 下来的这份代码、你当前的 node，以及你在 update 里确认的那个提交。activate 装进去的 node 仍按源码钉值校验（§3.2），之后每次 root 动作都只用已装版本自己的 node 与入口文件。

一键 `gitgator install` 或点名第 4 步时，入口不存在或是旧版真目录就先做一次与 `gitgator update` 相同的激活（导出 HEAD），再续后面的步；单点第 5–7 步不做（`src/entry/cli/install.ts` 的 `isEntryStep`）。

## 8. 来源目录解析

PATH 上的 `gitgator` 是已装版本，没有 `.git`、没有 `examples/`；update、install 要从来源目录导出与读示例，统一经 `resolveSourceCheckout`（`src/app/source-checkout.ts`，生产接线 `src/entry/cli/source-checkout.ts`）。来源目录是 git 仓（`.git` 是目录，或 worktree 的文件），或 npm 包目录（`package.json` 的 `name` 是 `gitgator` 且带 `release.json`，只有发布包里才有）：

1. 启动器所在目录是两者之一 → 用它（真实路径）。
2. 否则读 `~/.config/gitgator/config` 的 `source`：必须是绝对路径（`src/domain/config.ts`）、本身是目录不是链接、真实路径等于写下的值、是两者之一。
3. 都不是 → `notSourceCheckout`。

改规则不经这里（§3.4）。

安装第 1–3 步结束时把 checkout 的真实路径写进 `source`（`src/app/init-config.ts`）；此外从启动器所在仓解析出 checkout、`update` 或一键 `install` 激活成功后，也把它记进 `source`，同值不写（`src/entry/cli/daily-ports.ts` 的 `rememberSource`、`src/domain/config.ts` 的 `withSourceLine`）。`source` 只决定从哪导出，不决定信任：你的账号能改它指向别的仓，但导出的提交仍要你确认，root 仍复算哈希，改规则时还有 `--rules-only` 的逐字节比对。

## 9. rotate

`gitgator rotate`（`src/app/rotate-write-token.ts`、`src/entry/admin/rotate.ts`）换网关写令牌，验证不经网关、不碰缓存仓（缓存里有从上游取回、没过扫描的对象）：

1. 新令牌经 stdin 交给 root，核令牌属主与 scope，写成两个 `.new` 文件。
2. 只推到 `/var/db/gitgator/canary` 里第 5 步验收过的、login 本人的私有 canary，不用配置里你能改的 `canary` 键（`src/app/canary-state.ts`）；推前用新令牌现查这个仓仍是 login 本人的私有仓（`canaryNotOwnPrivate`）。
3. root 在自己 700 权限的临时仓里造一个只含固定文件的无父提交，只用 `.new` 凭据直推到 canary 的 `gg-rotate-<本地时间>` 分支，再删掉这个分支。
4. 通过才把旧认证头移进待吊销区、两个 `.new` 换成正式名；直推失败删掉 `.new`，正式文件不动。切换每步查结果，失败报出停在哪一步。

## 10. 与旧版的差异

旧版指 bash / perl 实现（`git show <旧提交>:docs/design.md`）。

| 方面     | 旧版                                                       | 现在                                                                                               | 依据                                                          |
| -------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 解释器   | 系统 bash、perl，网关另调 `/usr/bin/curl`、`/usr/bin/perl` | 版本内钉值校验的 node，启动器带 `--disable-sigusr1`                                                | `src/domain/node-runtime.ts`、`launcher/`                     |
| 固定入口 | 真目录，`activate` 校验哈希后替换其中内容                  | 指向 `releases/<哈希>-<随机后缀>` 的链接，原子 `rename` 切换；旧真目录迁移时挪到 `releases/legacy` | `src/app/release-activate.ts`                                 |
| 改规则   | `allow add` 追加一行后走完整的 update + activate           | `--rules-only`：用已装提交重导出，root 核只有 `policy/` 变了                                       | `src/entry/cli/daily-ports.ts`、`src/app/release-activate.ts` |
| 文案     | `libexec/i18n/{zh,en}` 的 `key=value`，随网关装进 root 区  | TS 模块；root 入口只回一行 JSON，CLI 侧渲染                                                        | `src/i18n/`、`src/domain/admin-protocol.ts`                   |

现在新增、旧版没有的：`<state>/release` 已装提交记录（§3.3）、RootRunner 与 admin 协议（§4、§5）、可信 canary 状态与 rotate 直推验证（§9）、配置键 `source`（§8）。旧版逐仓接入在状态目录 `repos/` 下留的文件不再使用，`gitgator doctor` 发现时报失败、不自动修（`src/app/doctor.ts`）。

## 11. GitLab 写网关

**要解决什么**：很多仓里「推 tag」或「合进 main」就等于上线（tag 触发 CI/CD 部署、部署仓合并即发布）。agent 以你的身份推送时，会顺手推 tag，或在建 MR 时打开「流水线通过后自动合并」，绕过你在网页上的人工合并。放进 `pass_hosts` 的 GitLab 只是原样放行，没有任何检查。

**怎么做**：`gitlab_hosts` 里的 host 不再原样放行，而是和 github.com 一样经过网关：

```
git push（host 在 gitlab_hosts，先于 pass_hosts 判）
  → git-remote-gitgator 用 sudo 调网关 receive <host>/<项目路径>
  → 网关在 repos/<host>/<项目路径>.git 收包，push options 一并收下（receive.advertisePushOptions）
  → 按项目判定：快照与租约 → ref 规则 → push option 规则 → 内容扫描
  → 全过：带着原样的 push options，用 gitgator 名下的 GitLab 写令牌 git push --atomic 转推；GitLab 回的 remote: 行（MR 链接）转给推送者
```

- **建 MR 走推送**：agent 用 GitLab 的 push options 建 MR（`-o merge_request.create -o merge_request.target=<分支> -o merge_request.title=…`；GitLab 11.10 起支持），建 MR 也经过同一条推送路径，不代理 GitLab 的写 API。
- **按项目的两条规则**，项目用 `<host>/<路径通配>` 匹配（通配语法同 allow 清单，按小写）：
  - `deny_tags`：拒绝对匹配项目的 `refs/tags/*` 做任何改动（新建、移动、删除）。
  - 自动合并：默认拒绝 `merge_request.merge_when_pipeline_succeeds` 与 `merge_request.auto_merge`（17.11 起的新名字）；只有列进 `allow_auto_merge` 的项目才放行。
- **不校验提交身份**：`identity` 是 GitHub noreply 身份，对 GitLab 没有意义；提交数照记进推送日志。
- **内容扫描**：复用 GitHub 的扫描（§1 的拿不准就拒同样适用）。可见性用 GitLab API `projects/:path` 的 `visibility` 判断：只有 `public` 按公开仓处理，也就是再查一遍关键字；`internal` 与 `private` 只查密钥格式；查不到就按公开处理。allow 清单的仓写 `<host>/<项目路径>`。
- **写令牌**：放在 gitgator 家目录的 `.gitlab-credentials`（0600，credential-store 格式，一行一个 host），由你在自己的终端写入。网关对 GitLab 的 git 操作经环境变量配置 `credential.helper`：先清空、再接 `store --file=<该文件>`，令牌不进 argv，也不会写进 GitHub 那份凭据。API 请求的令牌只进 `PRIVATE-TOKEN` 请求头。`check` 对每个 host 调 `personal_access_tokens/self`，令牌必须有效、未停用、scope 恰为 `read_api` + `write_repository`。

- **适用范围**：只按 `https://<host>/` 根路径、默认端口转推；http(s) 地址带了别的端口按认不出拒，不猜是哪个服务。网关对 GitLab 的 git 操作关掉 HTTP 重定向（`http.followRedirects=false`），API 请求 `redirect: 'error'`：改名后的旧路径会被重定向到新项目，规则按请求路径判，所以不跟、失败即关。令牌自检要 GitLab 15.5 起（`personal_access_tokens/self`）。
- **回给推送者的上游输出**（成功时的 `remote:` 行、拒收与结果不明时的原文）先过一遍密钥打码；内置规则加了 GitLab PAT（`glpat-`）。

**配置**（`~/.config/gitgator/config`，项目名不写进代码）：

```
gitlab_hosts = code.example.com
deny_tags = code.example.com/ops/deploy-*
allow_auto_merge =
```

**不防 / 前提**：

- 你账号里还留着 GitLab 写令牌（`api` 作用域）或浏览器登录态时，网关只是推荐路径：agent 直接调 API，或绕开 pushInsteadOf，都能越过它，这时要靠你自己的其他手段兜底。只有把写令牌只放在 gitgator 名下、你的账号只留 `read_api` / `read_repository`，才和 GitHub 一样是硬拦截。
- 网页端操作不经网关，这一点和 GitHub 相同（§1）。

**测试**：`src/entry/gateway/gitlab.e2e.test.ts` 用本地 file:// 裸仓当 GitLab 上游（开 `receive.advertisePushOptions`，post-receive 记下收到的 options 并回一行 MR 链接），本机替身 API 提供 `visibility`。覆盖：push options 原样转发与 MR 链接回传、身份不校验；自动合并选项默认被拒、列进 `allow_auto_merge` 后放行；`deny_tags` 拒 tag；关键字只在 public 项目上拦。
