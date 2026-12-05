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
Your account (incl. agents)                 System user "gitgator"
  git push origin  ──passwordless sudo──▶   pre-receive: identity → secret patterns → keywords (public repos)
  (no GitHub write credentials)               pass → git push --atomic to GitHub (holds the only write PAT)
                                              GitHub rejects → the whole push fails
```

- The write PAT lives only in `/Users/gitgator` (mode 700). Installation revokes your account's gh login, GitHub SSH keys and other write PATs.
- Gateway code and rules live in root-owned `/usr/local/libexec/gitgator`; your account can't change them. Changing rules needs `sudo -k` (password every time) and a manifest-hash check.
- Nothing on the client side helps: `--no-verify`, a different `core.hooksPath`, a GUI client — the verdict is made inside the gitgator process.
- Stale gateway cache, GitHub rejection, network timeouts all fail closed: when in doubt, nothing is forwarded and nothing is reported as success.

## What it blocks

| Rule | Public repo | Private repo |
| --- | --- | --- |
| Secret patterns: private keys, AWS, GitHub, OpenAI, Anthropic, Slack, Google | block | block |
| Your keyword list (substring or whole word) | block | allow |
| Commit identity (author and committer must match your configured identity) | enforce | enforce |

It scans every object new in the push: commit messages, authors, file names, file contents (including binaries and Git LFS content), annotated tags and ref names. Content already on GitHub isn't flagged again. Repo visibility is checked live against GitHub on every push.

## Compared with

| | gitGator | GitHub Secret Protection | gitleaks / pre-commit |
| --- | --- | --- | --- |
| Custom keywords | yes | yes | yes |
| Personal accounts | yes | no, organizations only | yes |
| Price | free | $19 / active committer / month | free |
| Bypassable with `--no-verify` | no | no | yes |
| Bypassable by an agent in your account | no | no | yes |
| Platform | single macOS machine | GitHub server side | any |

## Quick start

```sh
git clone https://github.com/cognirail/gitgator && cd gitgator
bin/gitgator install --init   # run as yourself; it calls sudo for the root stages and asks for your password once
```

`--init` asks for your GitHub login (owners and commit identity default from it), opens the keyword list for you to edit, then runs the whole install in order, calling `sudo` only for the root stages. You still do three things by hand, on purpose: paste a new write PAT, revoke your old credentials in the browser, and confirm which repos to onboard. If it stops halfway, run the same command again; it resumes where it left off.

Each stage can also be run on its own; see [docs/manual.md](docs/manual.md).

## Costs

- Two extra round trips to GitHub per push (snapshot + forward): about 6 seconds measured.
- If the gateway breaks, nothing reaches GitHub (fail closed); `bin/gitgator uninstall` fully reverts.
- Your account no longer has a writable gh: create repos, change settings and merge PRs on the web; read the API with `bin/gh-read` (read-only PAT).
- macOS only. Uses the system bash 3.2, CommandLineTools git, curl and perl; no other dependencies.

## Docs

The docs and runtime messages are in Chinese for now.

- [docs/manual.md](docs/manual.md): install, daily use, rule changes, troubleshooting
- [docs/design.md](docs/design.md): threat model, architecture, design rationale

## Tests

```sh
bash test/gitgator.test.sh    # full gateway path, no sudo, local bare repos stand in for GitHub
bash test/push-scan.test.sh   # scanner
```

## License

MIT
