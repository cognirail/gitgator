# Changelog

## 0.2.1

从 0.2.0 升级：`npm update -g gitgator` 后跑 `gitgator update`（[手册 §6.4](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#64-改规则)）。

### 修复

- 推送到仓名含大写的 GitHub 仓（如 `Owner/Repo`）时，GitHub 不再提示 `This repository moved. Please use the new location`。网关之前用全小写的地址转推和拉取，GitHub 不区分大小写照样收下，但每次都会打这条提示；现在改为按 remote 里的原大小写转推。推送结果与拦截判据不变。

## 0.2.0

### 从 0.1.x 升级：先卸载再重装

0.1.x 不能用 `gitgator update` 直接升到 0.2.0。升级时由已装的 0.1.x 写网关配置与规则，它不认识 0.2.0 新增的 GitLab 项，0.2.0 读到缺项会拒绝激活（失败即关，0.1.x 照常生效）。

1. `gitgator uninstall`（[手册 §9](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#9-卸载)：按提示到网页删掉网关写令牌）
2. `npm i -g gitgator@0.2.0`
3. `gitgator install`，按[手册 §1](https://github.com/cognirail/gitgator/blob/main/docs/manual.md#1-安装)重新走一遍（会重新建网关写令牌）

卸载后到重装完成前，GitHub 推送会失败（安装时已撤掉你账号的直推授权），不会绕过网关直推。

### 新增

- GitLab 写网关：`gitlab_hosts` 里的主机和 github.com 一样经网关扫描后转推，凭据只在 gitgator 账号；`deny_tags` 按项目拒推 tag；自动合并的 push option 一律拒；可用 push options 建 MR（手册 §6.5）。

### 修复与收紧

- 配置不合格时，`update` 报出是哪一条，不再误报找不到源码 checkout。
- 配置报错只报行号与键名，不回显原行和值，误贴进配置的凭据不会打到终端。
