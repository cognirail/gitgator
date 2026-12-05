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
你的账号（含 agent）                     系统用户 gitgator
  git push origin  ──sudo 免密入口──▶   pre-receive：身份 → 密钥格式 → 关键字（公开仓）
  （没有任何 GitHub 写凭据）              通过 → git push --atomic 到 GitHub（持有唯一的写 PAT）
                                         GitHub 不收 → 整次推送失败
```

- 写 PAT 只存在 `/Users/gitgator`（权限 700）。你的账号的 gh、SSH 公钥、其他 PAT 在安装时全部撤掉。
- 网关代码和规则在 root 所有的 `/usr/local/libexec/gitgator`，你的账号改不了；改规则要 `sudo -k` 输密码，并核对清单哈希。
- 客户端怎么折腾都没用：`--no-verify`、改 `core.hooksPath`、换 GUI，判决都在 gitgator 的进程里做。
- 网关缓存落后、GitHub 拒收、网络超时，都按 fail-closed 处理：不确定就不放行，也不误报成功。

## 拦什么

| 规则 | 公开仓 | 私有仓 |
| --- | --- | --- |
| 密钥格式：私钥、AWS、GitHub、OpenAI、Anthropic、Slack、Google | 拦 | 拦 |
| 你的关键字表（子串或整词） | 拦 | 放行 |
| 提交身份（author 与 committer 必须是你配置的身份） | 校验 | 校验 |

扫的是本次推送新增的全部对象：提交说明、作者、文件名、文件内容（含二进制和 Git LFS 实体）、附注 tag、ref 名。GitHub 上已有的内容不重复拦。仓是否私有，每次推送时实时问 GitHub。

## 和别的方案比

| | gitGator | GitHub Secret Protection | gitleaks / pre-commit |
| --- | --- | --- | --- |
| 自定义关键字 | 有 | 有 | 有 |
| 个人账号可用 | 可以 | 不行，只卖给组织 | 可以 |
| 价格 | 免费 | 19 美元 / 活跃提交者 / 月 | 免费 |
| `--no-verify` 能绕过 | 不能 | 不能 | 能 |
| 同账号 agent 能绕过 | 不能 | 不能 | 能 |
| 平台 | macOS 单机 | GitHub 服务端 | 任意 |

## 快速开始

```sh
git clone https://github.com/cognirail/gitgator && cd gitgator
bin/gitgator install --init   # 用你自己的账号跑；需要 root 的阶段它会调 sudo，届时输一次密码
```

`--init` 先问你的 GitHub 登录名（owners 和提交身份默认由它推出），打开关键字表让你改，然后按顺序跑完整个安装，只在 root 阶段调 `sudo`。有三件事仍要你亲手做，这是故意的：粘贴新签的写 PAT、在浏览器里撤掉旧授权、确认要接入哪些仓。中途停了就再跑同一条命令，从断点续。

每个阶段也能单独跑，见 [docs/manual.md](docs/manual.md)。

## 代价

- 每次推送多两次到 GitHub 的往返，实测约 6 秒。
- 网关坏了，GitHub 仓全部推不出去（fail-closed）；`bin/gitgator uninstall` 可以完整回退。
- 你的账号不再有可写的 gh：建仓、改设置、合 PR 走网页；读 API 用 `bin/gh-read`（只读 PAT）。
- 只支持 macOS，依赖系统自带的 bash 3.2、CommandLineTools git、curl、perl，没有其他依赖。

## 文档

- [docs/manual.md](docs/manual.md)：安装、日常、改规则、排障
- [docs/design.md](docs/design.md)：威胁模型、架构、为什么这么设计

## 测试

```sh
bash test/gitgator.test.sh    # 网关全链路，不用 sudo，GitHub 用本地裸仓代替
bash test/push-scan.test.sh   # 扫描器
```

## License

MIT
