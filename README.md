<div align="center">

<img src="https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/gitgator.png" alt="gitGator mascot: an alligator gatekeeper reading a push" width="160">

# gitGator

English · [中文](README-zh-CN.md)

[![npm version](https://img.shields.io/npm/v/gitgator?logo=npm&color=cb3837)](https://www.npmjs.com/package/gitgator)
[![npm downloads](https://img.shields.io/npm/dm/gitgator?color=cb3837)](https://www.npmjs.com/package/gitgator)
[![node](https://img.shields.io/node/v/gitgator)](https://www.npmjs.com/package/gitgator)
[![license](https://img.shields.io/npm/l/gitgator)](LICENSE)

**Keep secrets and internal names out of GitHub, even when the push comes from an AI agent running as you.**

A push gateway for macOS that your own account cannot bypass.

</div>

## Why

You let Claude Code, Codex or Cursor commit and push from your Mac. One afternoon an agent pastes an AWS key into a test fixture, or writes your client's name into a commit message, and pushes it to a public repo before you look. Deleting the commit afterwards doesn't undo it: public pushes are scraped for secrets within minutes.

The usual guards don't stop this:

- **GitHub push protection (free)** checks only GitHub's built-in secret patterns, and only on public repos. Blocking **your own keywords** (company names, internal hostnames, customer names) needs GitHub Secret Protection: **$19 per active committer per month, sold only to organizations**. A personal account can't buy it.
- **gitleaks, pre-commit, pre-push hooks** run inside your account. `git push --no-verify` skips them, and an agent running as you can do anything you can, including reading your gh token and calling the API directly.

gitGator moves the check out of your reach: **your account holds no GitHub write credential at all.** Every push to GitHub goes through a separate macOS user that scans it first and forwards it only if it is clean. `git fetch` / `pull` / `clone` keep working with read-only tokens.

## Who it's for

- Developers on macOS who let AI agents commit and push under their own account.
- Anyone who keeps open-source or side projects next to employer or client code on one machine, and never wants a company name, internal hostname or customer name to land in a public repo.
- Individuals without GitHub Secret Protection, which personal accounts can't buy.

Not a fit if you need team-wide central policy (use GitHub Secret Protection), work on Linux or Windows, or rely on `gh` write commands from the terminal (creating repos and merging PRs move to the web).

## What you get

- A secret in any of [hundreds of formats](#built-in-secret-rules) (private keys, AWS, GitHub, OpenAI, Stripe and more) anywhere in a push: the whole push is refused, on any repo.
- Your own keyword list blocked on public repos and allowed on private ones.
- Pushes only with your configured commit identity, and only to the owners you list.
- The same rules for you, your scripts and every agent: `--no-verify`, another hooks path or a GUI client don't get around them.
- A false positive is one command away: the rejection prints a ready-to-run `gitgator allow add …`.

## See it in action

Try it in your browser: the [online lab](https://halo.xin/en/labs/gitgator/) runs gitGator's checks against a simulated Mac, git and GitHub inside the page; nothing is sent anywhere.

Recorded with the real helper, gateway and scanner against a local stand-in for GitHub (`docs/demo/record.sh` re-records them). Each scene says where its setting lives; `gitgator install` asks for all of them once.

### `--no-verify` doesn't get around it

Nothing to configure: your account holds no GitHub write token, so every push to GitHub goes through the gateway.

![git push --no-verify is still refused by the gateway](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/01-no-bypass.gif)

![git push --no-verify is still refused by the gateway (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/01-no-bypass.png)

### Your keywords: blocked on public repos, allowed on private ones

Set in `~/.config/gitgator/keywords`, one word per line (`word:<word>` matches whole words only). Add one with `gitgator keywords add <word>`.

![a keyword push is refused on a public repo and goes through on a private one](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/02-keywords.gif)

![a keyword push is refused on a public repo and goes through on a private one (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/02-keywords.png)

### Only your commit identity

Set by `identity` in `~/.config/gitgator/config`. After editing it, run `gitgator update`.

![a commit authored with a work email is refused](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/03-identity.gif)

![a commit authored with a work email is refused (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/03-identity.png)

### Only the owners you list

Set by `owners` in `~/.config/gitgator/config`, space-separated. After editing it, run `gitgator update`.

![a push to a repo outside owners is refused](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/04-owners.gif)

![a push to a repo outside owners is refused (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/04-owners.png)

### Other hosts pass through; a repo with a work remote never reaches GitHub

Set by `pass_hosts` and `refuse_remote_hosts` in `~/.config/gitgator/config`. Add a pass host with `gitgator pass add <host>`; after other edits, run `gitgator update`.

![a push to a pass host goes straight through; the same repo is refused on GitHub](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/05-hosts.gif)

![a push to a pass host goes straight through; the same repo is refused on GitHub (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/05-hosts.png)

### A false positive is one command

Nothing to set up front: `gitgator allow add` writes the exception to `~/.config/gitgator/allow`, for that one repo and path only.

![the rejection prints gitgator allow add; after it, the same push goes through](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/06-false-positive.gif)

![the rejection prints gitgator allow add; after it, the same push goes through (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/06-false-positive.png)

### Secrets are refused on any repo, private ones included

[Built-in rules](#built-in-secret-rules), nothing to configure.

![a push carrying an AWS key to a private repo is refused](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/07-secrets.gif)

![a push carrying an AWS key to a private repo is refused (full output)](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/demo/07-secrets.png)

## How it works

![sequence of a git push through gitGator: routing by host, then owners, identity and content checks on the gateway before it forwards to GitHub](https://raw.githubusercontent.com/cognirail/gitgator/main/docs/assets/how-it-works.png)

- The write token lives only in `/Users/gitgator`; your account can't read it.
- Gateway code and rules live in a root-owned release directory behind the fixed entry `/usr/local/libexec/gitgator`. Every change is exported by you, shown as the commit and its subject line, and activated with `sudo -k` only if root recomputes the same manifest hash.
- Client-side tricks don't help: `--no-verify`, another `core.hooksPath`, a GUI client. If an agent deletes the push rewrite or the helper, pushes to GitHub still fail for lack of credentials, and `gitgator doctor` reports it.
- When in doubt it fails closed: stale cache, GitHub rejection, network trouble, unknown visibility (treated as public).

## What it blocks

| Rule                                                                       | Public repo | Private repo |
| -------------------------------------------------------------------------- | ----------- | ------------ |
| Secret formats (see "Built-in secret rules" below)                         | block       | block        |
| Your keyword list (substring, or whole word with `word:`)                  | block       | allow        |
| Commit identity (author and committer must equal your configured identity) | enforce     | enforce      |
| Repo owner not in your `owners` list                                       | refuse      | refuse       |

It scans everything new in the push: commit messages, file names, file contents (a Git LFS object is scanned when the gateway can read it; if it can't, the push is blocked), annotated tags and ref names. Lines already on GitHub aren't flagged again. Visibility is asked of the GitHub API on every push and never cached; only an explicit `"private": true` counts as private. The only exception mechanism is a per-repo, per-path false-positive list (`gitgator allow`).

### Built-in secret rules

Two sets, both checked on your Mac; no key is ever sent anywhere to see whether it is live:

- gitGator's own rules: private keys, AWS, GitHub, GitLab, OpenAI, Anthropic, Slack, Google, npm, PyPI, Hugging Face, Stripe.
- Rules from [betterleaks](https://github.com/betterleaks/betterleaks) (MIT), only the ones it marks as high confidence, without its online validation. Full list: [betterleaks-rules.ts](src/domain/gator-rules/betterleaks-rules.ts); license text: [LICENSE-betterleaks](src/domain/gator-rules/LICENSE-betterleaks).

Rejections and logs never show the secret itself, only a placeholder such as `mock_aws_masked`.

## Compared with GitHub's own protection

GitHub blocks secrets too, on its servers when the push arrives. gitGator checks on your Mac before anything is sent, then forwards the push, so GitHub's check still runs where it is enabled.

|                                              | GitHub push protection (free)                                                                                                                       | GitHub Secret Protection (paid)            | gitGator                                                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Who can use it                               | public repositories                                                                                                                                 | organizations on GitHub Team or Enterprise | any account; macOS only                                                                                                                 |
| Price                                        | free                                                                                                                                                | $19 per active committer per month         | free (MIT)                                                                                                                              |
| Private repositories                         | no                                                                                                                                                  | yes                                        | yes                                                                                                                                     |
| Where the check runs                         | GitHub's servers                                                                                                                                    | GitHub's servers                           | your Mac, before the push leaves                                                                                                        |
| Vendor secret formats                        | hundreds of token types ([GitHub's list](https://docs.github.com/en/code-security/secret-scanning/introduction/supported-secret-scanning-patterns)) | more types on the same list                | hundreds of formats ([built-in secret rules](#built-in-secret-rules))                                                                   |
| Your own terms                               | no                                                                                                                                                  | custom patterns                            | keyword list, blocked on public repos                                                                                                   |
| Passwords with no fixed format               | no                                                                                                                                                  | AI detection                               | no                                                                                                                                      |
| Getting past a block                         | the pusher allows it on the web                                                                                                                     | can require a reviewer's approval          | an allow entry per repo and path, confirmed with your macOS password; a hit in a commit message, file name or ref name can't be allowed |
| Alerts for secrets already in the repository | yes                                                                                                                                                 | yes                                        | no, it only checks pushes                                                                                                               |
| Commit identity and owner allowlist          | —                                                                                                                                                   | —                                          | enforced on every push                                                                                                                  |

The two format lists are not the same: gitGator may not know a format that GitHub blocks. What gitGator adds is the part GitHub leaves open: the check can't be skipped by the person or agent pushing, it covers private repositories at no cost, and it blocks your own names and wrong identities. GitHub columns checked on 2026-12-24 against [About GitHub Advanced Security](https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security) and [GitHub Security plans](https://github.com/security/plans).

## Install

Requirements: macOS (arm64 or x64), CommandLineTools (`xcode-select --install`), Node.js 24.22.2 or later, and a GitHub account.

```sh
npm i -g gitgator
gitgator install   # steps 1-3 (language, config, keywords, pass hosts), then the first gateway release, then steps 4-7
```

From a source checkout instead: `git clone https://github.com/cognirail/gitgator`, then `mise exec -- node src/entry/cli/main.ts install` inside it.

Run as yourself, never with `sudo`: gitGator calls `sudo -k` itself where root is needed. Each step records its progress; if it stops, run the same command again. `gitgator install --dry-run` prints every action it would take without changing anything. You do three things by hand, on purpose: issue the write token, issue the read-only tokens, and remove this machine's write access on GitHub. Details: [docs/manual.en.md](docs/manual.en.md).

Upgrading from the old bash version: follow "10. Migrating from the old version" in [docs/manual.en.md](docs/manual.en.md#10-migrating-from-the-old-version).

## Daily use

1. **Push as usual.** New clones and existing repos need no setup.
2. **Blocked by a false positive?** The rejection prints a ready-to-run `gitgator allow add …`; run it, check the commit, confirm, enter your password. Add keywords or pass hosts the same way with `gitgator keywords add <word>` and `gitgator pass add <host>`.
3. **Check health:** `gitgator doctor` (`gitgator doctor --fix` offers to repair what it can, asking first).
4. **See recent pushes:** `gitgator log` merges the gateway log and your routing log.

Changed `owners`, `identity` or another config key? Run `gitgator update`. New gitGator version: `npm update -g gitgator`, then `gitgator update` (from a source checkout: pull, then `gitgator update`).

## Costs

- A few extra round trips to GitHub per push (cache refresh, visibility, forward).
- If the gateway breaks, nothing reaches GitHub (fail closed). `gitgator uninstall` reverts what gitGator added, including the `gitgator` macOS user; `gitgator uninstall --dry-run` lists it first. Write access you removed during install is yours to restore.
- Your account no longer has a writable gh: create repos, change settings and merge PRs on the web. Reads go through `gh-read <gh command>` (read-only subcommands only).
- macOS only.

## Docs

Runtime messages come in Chinese and English (`lang = zh|en` in the config, asked at the first install question). The manual is available in [English](docs/manual.en.md) and [Chinese](docs/manual.md). The [project page](https://halo.xin/en/projects/gitgator/) has the manual and changelog of the latest reviewed release.

- [docs/manual.en.md](docs/manual.en.md): install, daily use, rejection messages, logs, rules, commands, migration from the old version, troubleshooting
- [docs/design.md](docs/design.md): threat model, mechanisms, design rationale

## Tests

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check   # typecheck, build, lint, format, all tests; no sudo, local bare repos stand in for GitHub
```

## License

MIT. The rules in `src/domain/gator-rules/betterleaks-rules.ts` come from betterleaks and are used under its MIT license.
