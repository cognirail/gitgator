<div align="center">

<img src="docs/assets/gitgator.png" alt="gitGator mascot: an alligator gatekeeper reading a push" width="160">

# gitGator

English · [中文](README.zh-CN.md)

**An unbypassable push gateway for GitHub on macOS. Custom keyword blocking for individual developers — and it stops the AI agent running under your account, too.**

</div>

## Why

GitHub has server-side push protection, but:

- The free tier only checks GitHub's built-in secret patterns, and only on public repos.
- **Blocking your own keywords** (company names, internal hostnames, customer names) requires GitHub Secret Protection: **$19 per active committer per month, sold only to organizations** (Team or Enterprise). A personal account can't buy it at any price.

Local tools (gitleaks, pre-commit, pre-push hooks) can check custom keywords, but they all run inside your account:

- `git push --no-verify` skips them.
- An AI agent running as you can do anything you can: skip the hook, change `core.hooksPath`, or just grab your gh token and call the API.

gitGator moves the check somewhere else: **your account holds no GitHub write credentials at all.**

## How it works

```
Every git push (any host)
  → global pushInsteadOf rewrites it to gitgator::<url>; your remotes stay unchanged
  → git-remote-gitgator routes by host:
     github.com      → passwordless sudo → system user "gitgator"
                       checks visibility (GitHub API) → identity → secret patterns → keywords (public repos)
                       all pass → git push --atomic to GitHub (holds the only write PAT); otherwise the whole push fails
     pass_hosts      → passed through untouched, with your own credentials
     any other host  → refused, with a hint to add it to pass_hosts
git fetch / pull / clone → straight to GitHub with a read-only token; the gateway isn't involved
```

- The write PAT lives only in `/Users/gitgator` (mode 700). Installation removes write access from this machine — your local gh login, this machine's SSH key on GitHub, write PATs stored here — and gives your account one read-only token per owner (fine-grained, Contents read-only, any expiration, none included; if it has one, the daily `doctor` reminds you 30 days before it expires), so pulls keep working. Credentials on your other devices and CI are left alone.
- Repos you clone later need no setup: the global rewrite catches every push.
- Gateway code and rules live in root-owned `/usr/local/libexec/gitgator`; your account can't change them. Changing rules needs `sudo -k` (password every time) and a manifest-hash check.
- Nothing on the client side helps: `--no-verify`, a different `core.hooksPath`, a GUI client — the verdict is made inside the gitgator process. If an agent deletes the rewrite rules or the helper, pushes to GitHub still fail for lack of credentials, and the daily `doctor` reports it.
- Stale gateway cache, GitHub rejection, network timeouts all fail closed: when in doubt, nothing is forwarded and nothing is reported as success.

## What it blocks

| Rule | Public repo | Private repo |
| --- | --- | --- |
| Secret patterns: private keys, AWS, GitHub, OpenAI, Anthropic, Slack, Google | block | block |
| Your keyword list (substring or whole word) | block | allow |
| Commit identity (author and committer must match your configured identity) | enforce | enforce |
| Repo owner not in your `owners` list | refuse | refuse |

It scans every object new in the push: commit messages, authors, file names, file contents (including binaries and Git LFS content), annotated tags and ref names. Content already on GitHub isn't flagged again.

Visibility is asked of the GitHub API on every push, never cached: a repo turned public is fully checked on its next push. Only an explicit `"private": true` counts as private; if the API can't be reached after 3 tries, the repo is treated as public and the block message says so. There is no keyword whitelist and no visibility override — the only exception is a per-repo, per-path false-positive list (`allow`).

## Compared with

| | gitGator | GitHub Secret Protection | gitleaks / pre-commit |
| --- | --- | --- | --- |
| Custom keywords | yes | yes | yes |
| Personal accounts | yes | no, organizations only | yes |
| Price | free | $19 / active committer / month | free |
| Bypassable with `--no-verify` | no | no | yes |
| Bypassable by an agent in your account | no | no | yes |
| Platform | single macOS machine | GitHub server side | any |

## Platforms

| Git host | Status |
| --- | --- |
| GitHub (github.com) | supported |
| GitLab (gitlab.com and self-hosted) | planned |
| Gitee | planned |
| Choosing hosts during `install --init` | planned |

Each host needs its own write credential held by the gitgator user and its own visibility check, so hosts are added one at a time. Hosts not yet behind the gateway can go in the pass list `pass_hosts` and are pushed to untouched.

## Quick start

```sh
git clone https://github.com/cognirail/gitgator && cd gitgator
bin/gitgator install --init   # run as yourself; it calls sudo itself where root is needed
```

`--init` walks through seven steps, one question at a time: first the interface language (Chinese or English), then your GitHub login, owners and commit identity; your keyword list; which non-GitHub hosts to pass through; then the gateway, the write PAT, swapping your write access for read-only tokens, and the global push rewrite. It calls `sudo` only where root is needed. You still do three things by hand, on purpose: issue the write PAT, issue the read-only tokens, and remove this machine's write credentials in the browser. If it stops halfway, run the same command again; it resumes where it left off. Add `--dry-run` to see every action it would take, printed as "will run", without changing anything.

See [docs/manual.md](docs/manual.md) for the steps in detail.

After install, `bin/gitgator doctor` is the self-check (`--fix` offers to repair what it can, asking first), and `bin/gitgator log` shows recent pushes from two desensitized logs: the gateway's `/var/log/gitgator/push.jsonl` and the routing log `~/.local/state/gitgator/route.jsonl`. When the gateway blocks a false positive in file content, the rejection prints a ready-to-run `bin/gitgator allow add …`; it records the exception and runs `update`, then you `activate`.

## Costs

- A few extra round trips to GitHub per push (cache refresh, visibility, forward).
- If the gateway breaks, nothing reaches GitHub (fail closed); `sudo -k bin/gitgator uninstall` reverts everything gitGator added, including the `gitgator` macOS user (`--dry-run` lists it first). Write access you removed during install is yours to restore.
- Your account no longer has a writable gh: create repos, change settings and merge PRs on the web; pull and read the API with read-only tokens (`bin/gh-read`).
- macOS only. Uses the system bash 3.2, CommandLineTools git, curl and perl; no other dependencies.

## Docs

Runtime messages come in Chinese and English: pick one at the first `--init` question, or set `lang = zh|en` in the config. The docs are in Chinese for now.

- [docs/manual.md](docs/manual.md): install, daily use, rule changes, troubleshooting
- [docs/design.md](docs/design.md): threat model, architecture, design rationale; known limits are in section 13

## Tests

```sh
bash test/gitgator.test.sh    # full gateway path, no sudo, local bare repos stand in for GitHub
bash test/push-scan.test.sh   # scanner
```

## License

MIT
