<!-- manual-en-version: 0.4.1 -->

# gitGator manual

How to install, how to use it, what to do when a push is refused, and how to troubleshoot. For why it is designed this way, see [design.md](design.md).

## 0. Conventions

- `gitgator <subcommand>` below means the `gitgator` on your PATH after installation. Before it is installed (first install, the first steps of migrating from the old version), run `mise exec -- node src/entry/cli/main.ts <subcommand>` from the root of this repo instead; the arguments are identical.
- Always run as your own account, without `sudo`: the CLI exits right away when run as root; steps that need root call `sudo -k` themselves (a password every time).
- Run commands that ask for the sudo password in your own terminal. An agent's shell usually has no terminal, and sudo reports `a terminal is required`.
- Every command accepts `--help` for its usage; top-level `gitgator --help` / `-h` equals `gitgator help`; `gitgator help --all` lists every command.

## 1. Install

Prerequisites: macOS (arm64 or x64), CommandLineTools (`xcode-select --install`), Node.js 24.22.2 or newer, a GitHub account.

```sh
npm i -g gitgator
gitgator install
```

From source: `git clone https://github.com/cognirail/gitgator`, then run `mise exec -- node src/entry/cli/main.ts install` in the repo. After that the steps are the same for both install methods; `source` records the package directory or the source repo.

It asks one thing at a time; each step records its state when done (steps 1–3: the files in `~/.config/gitgator/`; steps 4–7: the markers `/var/db/gitgator/stage4`…`stage7`). If it is interrupted, run the same command again to resume from where it stopped. In steps 4–7, after you enter the sudo password a spinner runs, and each check prints one line when it ends: ✓ (passed) or ✗ (failed), with the elapsed time if over 1 second; the ✗ item is where it stopped, followed by the reason and the next step.

| Step                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | What you do                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Write config            | First picks the interface language (`1 中文 / 2 English`); then asks in turn for the GitHub login, owners (default: the login plus the organizations you publicly belong to that appear in local repo remotes), and the commit identity (default: the noreply email); writes `~/.config/gitgator/config` (600) only after the whole file passes the same validation as at runtime, and records this repo's location as `source`                                                                                                                                                                        | Press Enter to accept the default or type a new value; owners must include the login                                                                             |
| 2 Keyword list            | Copies `examples/keywords` to `~/.config/gitgator/keywords` and opens an editor; validates after you save (a format error or no valid line sends you back to edit; if it is still the example, asks whether to edit again or continue)                                                                                                                                                                                                                                                                                                                                                                 | Fill in your own words (§6.2)                                                                                                                                    |
| 3 Pass hosts              | Lists the non-GitHub hosts your local repos push to for multi-select, then asks for extra entries, lists the repos whose pushes will be refused afterwards, and writes `pass_hosts` after you confirm                                                                                                                                                                                                                                                                                                                                                                                                  | Tick the hosts to pass through as is                                                                                                                             |
| First activation          | On a one-shot `install`, or when step 4 is named, if the fixed entry is not there yet (or is the old version's real directory), does one activation before step 4, the same as `gitgator update`: exports this repo's HEAD (npm install: downloads this version from the registry and checks its sha512), shows the version, commit and first line of the message, and after you confirm activates the first gateway release through sudo                                                                                                                                                              | Confirm; enter your login password                                                                                                                               |
| 4 Build the gateway       | Shows the plan and asks for confirmation; creates the hidden system user gitgator and its home directory, writes `/etc/sudoers.d/gitgator` (validated by `visudo -c`), sets up a git credential store for gitgator, creates the push log directory                                                                                                                                                                                                                                                                                                                                                     | Confirm; enter your login password (reused until the end of this run)                                                                                            |
| 5 Gateway write token     | Opens the prefilled token page; checks the token's owner and scopes, then stores it in gitgator's home directory; creates one private canary per owner (if the name already exists, picks another and writes it back to `canary` in config); pushes each canary through the gateway as your account; gates: a file that looks like an AWS key must be blocked, and a workflow file must get through; records the login's own canary in root's trusted state                                                                                                                                            | Issue a classic PAT with only `repo` and `workflow` ticked, and paste it at the prompt (not echoed)                                                              |
| 6 Revoke write, keep read | `probe allow` (before revoking, confirms the old routes can write right now) → `read-token` (issues one read-only token per owner into Keychain, writes the pull config, passes the issuance gate) → root logs out the local gh → opens the revocation pages and waits until you have revoked → pushes each canary through the gateway again                                                                                                                                                                                                                                                           | Issue one fine-grained PAT per owner (Contents: Read-only, Repository access: All repositories); revoke this machine's write access on the web (§5), press Enter |
| 7 Turn on global rewrite  | `probe deny` (every route that writes to GitHub directly from this machine must be refused; if not, it names the route and re-checks after you deal with it) → shows the plan and asks for confirmation → creates three links in `/usr/local/bin`: `git-remote-gitgator`, `gitgator`, `gh-read` (each pointing to `<entry>/<launcher of the same name>`) → backs up `~/.gitconfig` before the first rewrite → writes four `pushInsteadOf` entries and reads them back → real pushes from a fresh clone of the private canary: a clean commit must get through, one containing a secret must be blocked | When `probe deny` fails, follow the prompt and re-check; confirm                                                                                                 |

Between revoking the old access and step 7 turning on the rewrite, pushing straight to GitHub fails with an authentication error; these steps follow each other in the same run.

Run a single step: `gitgator install 5` (number 4–7). A named step runs regardless of its completion marker; only the one-shot resume without a number skips completed steps. Running step 5–7 on its own does not do the first activation: when the fixed entry is not the current version yet, these steps (and `rotate`, `uninstall` and other commands that need root) refuse and tell you to run `gitgator update` first; only the activation itself may run this repo's code as root.

Rehearsal: `gitgator install --dry-run` reads the real current state and runs the same orchestration and checks, printing each write action as a `would run` line; items only root can read are marked `cannot see`. It does not sudo, write files, change gitconfig or call GitHub write APIs. The config from steps 1–3 must already exist. Conclusions that need a real push or a real token issue (such as the canary gates) show `cannot judge (…; a real run tells)` and do not count toward the exit code.

## 2. Daily use

New clones and existing repos need nothing; `git push` / `git pull` as usual.

| Push to                                  | Route                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| github.com, owner in `owners`            | Scanned by the gateway, then forwarded                                      |
| github.com, owner not in `owners`        | Refused                                                                     |
| A host in `gitlab_hosts`                 | Through the gateway: tag and auto-merge checks, scan, then forwarded (§6.5) |
| A host in `pass_hosts`                   | Passed as is with your existing credentials, not scanned                    |
| Any other host                           | Refused, with a hint to add it to `pass_hosts`                              |
| Local path (`/path/repo.git`, `file://`) | Not rewritten, not blocked                                                  |

Pulls (fetch / pull / clone) do not go through the gateway: `git@github.com:` URLs are switched to HTTPS by a global `insteadOf`, and `git-credential-gitgator` takes the read-only token from Keychain by the owner in the request path.

Four daily actions:

| To do                     | Command                                                        |
| ------------------------- | -------------------------------------------------------------- |
| Pass a false positive     | Copy the `gitgator allow add …` from the refusal output (§6.3) |
| Add a keyword / pass host | `gitgator keywords add <word>`, `gitgator pass add <host>`     |
| Self-check                | `gitgator doctor` (§8)                                         |
| See recent pushes         | `gitgator log` (§4)                                            |

## 3. When a push is refused

The output starts with `[gitgator] refused:` (Chinese interface: `[gitgator] 拒绝：`), followed by the text in the "Output" column below (taken from `src/i18n/en.ts`, `gateway-en.ts`, `helper-en.ts`; the Chinese originals are the `*-zh.ts` files in the same directory).

### 3.1 Routing stage (the helper in your account, before the gateway)

| Output                                                                                                                                                                                | Cause                                                                  | What to do                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<owner> is not in owners: gitGator writes via the gateway only to GitHub repos in owners; to write its repos, add it to owners in ~/.config/gitgator/config`                         | Pushing to someone else's repo (such as the upstream of a fork)        | Push to your own fork; if you really want to write to that owner through the gateway, add it to `owners`, then `gitgator update`                      |
| `<host> is not in pass_hosts: to pass it, add it to pass_hosts in ~/.config/gitgator/config`                                                                                          | The host is neither GitHub nor in `pass_hosts`                         | `gitgator pass add <host>`                                                                                                                            |
| `this repo also has a remote for <host> (<remote>); pushing to GitHub is refused per refuse_remote_hosts. …`                                                                          | Guard against slips in a mixed repo                                    | Make sure you are not pushing the wrong repo; to push anyway, remove that remote, or drop the host from `refuse_remote_hosts`, then `gitgator update` |
| `unrecognized push URL: …` / `unrecognized GitHub repo: …`                                                                                                                            | The URL does not parse into a host or `owner/repo`                     | Check the remote URL                                                                                                                                  |
| `<host> actually connects to <destination> via SSH config: GitHub goes only through the gateway, cannot take the pass route`                                                          | The pass host is an SSH alias pointing to GitHub                       | Do not push to GitHub through the alias                                                                                                               |
| `SSH command from … has quotes or shell metacharacters; …, not let through` / `SSH command from … is not ssh; …` / `ssh -G cannot resolve the real destination of …, not let through` | The pass host goes over SSH and its real destination cannot be checked | Write `GIT_SSH_COMMAND` / `core.sshCommand` as an ssh command with an absolute path and no quotes                                                     |
| `gitGator only handles pushes, not <service>` / `the pass branch only accepts pushes (git-receive-pack), not <service>`                                                               | A pull reached a `gitgator::` URL                                      | Do not pull from URLs with the `gitgator::` prefix                                                                                                    |

### 3.2 Gateway stage

| Output                                                                                                                                                                                                                                       | Cause                                                                           | What to do                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<owner> is not in owners: the gateway judges by the activated policy (…); add it there, then run gitgator update`                                                                                                                           | You changed `owners` in config but have not activated it                        | `gitgator update`                                                                                                                                                           |
| `<ref> has commits whose author / committer is not <identity>: …`                                                                                                                                                                            | Wrong commit identity                                                           | After setting `git config user.name / user.email`, run `git rebase -r --exec "git commit --amend --no-edit --reset-author" <base>` on the unpushed commits, then push again |
| `<ref> already exists on GitHub (…), the gateway cache is behind: stop what you are doing, git pull --rebase, then push again` / `<ref> on GitHub is …, not the … you based on: stop what you are doing, git pull --rebase, then push again` | GitHub has commits you do not have locally                                      | Stop what you are doing, `git pull --rebase`, resolve conflicts, then push again                                                                                            |
| `blocked: content pushed to <repo> matched N sensitive rules`, next line `repo visibility: public` or `repo visibility: private (secret formats only)`                                                                                       | A public repo contains a keyword, or any repo contains a secret format          | Change the content (rotate real secrets); if it really is a false positive, copy the `gitgator allow add …` listed below it (§6.3)                                          |
| Same as above, next line `repo visibility: unconfirmed (GitHub API still failing after 3 retries), treated as public. Push again once the network is back to re-check.`                                                                      | GitHub API could not tell the visibility                                        | Private repo: push again once the network is back; check the verdict first with `gitgator visibility <owner>/<repo>`                                                        |
| A hit line with `lfs-unreadable  LFS object … is not available locally, cannot check it`                                                                                                                                                     | The gateway cannot read the content of an LFS object                            | Do not put content that needs scanning in LFS                                                                                                                               |
| `The hits are in commit messages, file names or ref names, which allow cannot exempt: change them and push again`                                                                                                                            | The hit is not in file content                                                  | Change it and push again                                                                                                                                                    |
| `refreshing the cache of <repo> from GitHub failed (network? repo missing? token lacks access?), not pushed` / `cannot read refs of <repo> on GitHub, not forwarded`                                                                         | Network or GitHub failure, or the repo does not exist                           | Push again later                                                                                                                                                            |
| `GitHub refused; neither GitHub nor the gateway was updated: …`                                                                                                                                                                              | GitHub refused it (branch protection, etc.)                                     | Act on the GitHub text that follows                                                                                                                                         |
| `forward result unknown (…): git fetch later to check, do not push again right away`                                                                                                                                                         | After forwarding, the read-back does not match or cannot be read                | **Do not push again right away**: first `git fetch` to see whether it took effect on GitHub                                                                                 |
| `execution chain check failed (run gitgator doctor for details)` / `gateway part missing or empty: …`                                                                                                                                        | A file the gateway executes or reads became writable by non-root, or is missing | `gitgator doctor` to see which path                                                                                                                                         |
| `keyword list line N: nothing after word:, write it as word:<word>` / `allow line N needs three columns: <repo> <path glob> <rule glob>` / `cannot read gateway rule file …`                                                                 | The activated rule file is broken                                               | Fix the corresponding file under `~/.config/gitgator/`, then `gitgator update`                                                                                              |
| `<project> is in deny_tags, the gateway does not push tags (<ref>): …`                                                                                                                                                                       | Pushing a tag to a deployment-type project                                      | Create the tag on the GitLab page, or push it with your own credentials                                                                                                     |
| `the gateway does not accept merge-when-pipeline-succeeds (push option <option> for <project>): …`                                                                                                                                           | The MR was created with merge-when-pipeline-succeeds                            | Drop that `-o` and push again; merge on the GitLab page                                                                                                                     |
| `the gateway credentials file … has no write token for <host>: …`                                                                                                                                                                            | No GitLab write token in place                                                  | Put it in place as in §6.5                                                                                                                                                  |
| `gateway internal error, treated as blocked: …`                                                                                                                                                                                              | Unexpected gateway exception                                                    | File an issue with the original text; `gitgator doctor`                                                                                                                     |

Two notices that only warn and do not stop the push: `checking whether <repo> is a fork did not get 200 (…): upstream commits are not exempt from the identity check this time`, `fetching fork upstream <repo> failed: upstream commits are not exempt from the identity check this time`. In a fork, commits that already exist in the GitHub upstream are normally not identity-checked; in these two cases they are.

## 4. Push logs

`gitgator log` merges the two logs (plus their rotated `.1`) and prints the latest 20 entries, newest first; `gitgator log 50` prints 50.

| Log                                   | Written by                                                                                                            | Use                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `/var/log/gitgator/push.jsonl`        | The gitgator user in the gateway pre-receive, one line per push through the gateway; you can read it but not write it | Trusted push record                                                     |
| `~/.local/state/gitgator/route.jsonl` | The helper in your account, one line per routing decision                                                             | Your account can change it; for checking behavior only, not as evidence |

Each line is one JSON object, `ts` first (local time with time zone, such as `2026-12-07T10:00:00+0800`), the other keys in lexicographic order:

| Key       | Appears in | Meaning                                                                                                                                                                                |
| --------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route`   | Both       | `gateway` / `pass` / `refuse`                                                                                                                                                          |
| `host`    | route      | Host of the push URL                                                                                                                                                                   |
| `repo`    | Both       | `owner/repo` (in route: the URL path without `.git`)                                                                                                                                   |
| `reason`  | route      | The refusal reason text on refusal (interface language)                                                                                                                                |
| `verdict` | push       | `allow` / `deny`                                                                                                                                                                       |
| `stage`   | push       | Where it stopped: `snapshot` / `identity` / `scan` / `forward` / `readback`; `done` when allowed                                                                                       |
| `commits` | push       | Number of new commits the identity check looked at                                                                                                                                     |
| `forward` | push       | Forward result: `ok` / `rejected` / `unknown` / `ok-readback` (success confirmed by read-back); empty if it never reached forwarding                                                   |
| `secs`    | push       | Elapsed time (seconds)                                                                                                                                                                 |
| `ref`     | push       | Names of updated refs (array)                                                                                                                                                          |
| `vis`     | push       | Visibility: `private` / `public` / `unknown`; the key is absent if this step was not reached                                                                                           |
| `hit`     | push       | Hits (array, at most 50): `<rule> <location>:<line>`; the rule is a secret rule name or `keyword` (which word is not recorded); the location is the file path plus a short commit hash |

Not recorded: tokens, auth headers, userinfo in URLs, the matched text, the keywords themselves, file content, email addresses; parts of ref names and paths that look like secrets are masked before writing. Each log is rotated to `<file>.1` once it exceeds 5 MB; a failed log write does not affect the push.

## 5. Revoking old access

The standard is "the accounts (and agents) on this machine cannot reach a GitHub write credential", not deleting every credential on the account. Step 6 opens the pages for the routes that `probe deny` found can still write:

- SSH keys (`https://github.com/settings/keys`): delete the entry for this machine's public key (`ssh-keygen -lf ~/.ssh/<key>.pub` shows the fingerprint), keep the ones for other devices; you do not need to delete the local private key (other platforms may use it).
- Personal access tokens (`https://github.com/settings/tokens` and `https://github.com/settings/personal-access-tokens`): delete tokens with write access that are stored on this machine (keychain, `.netrc`, environment variables, scripts); keep the ones other devices or CI use; leave `gitgator` and `gitgator-read-*` alone.
- Authorized OAuth Apps (`https://github.com/settings/applications`): the local gh has been logged out; the GitHub CLI authorization may stay if other devices use it.

Do not copy a write token to this machine afterwards either.

## 6. Config and rules

### 6.1 config keys

`~/.config/gitgator/config`, mode 600, one `key = value` per line, lines starting with `#` are comments, and if a key appears more than once the last one wins. Only the keys in the table below are accepted; an unknown key or an unparseable line rejects the whole file (`src/domain/config.ts`). See `examples/config` for an example.

| Key                   | Source                                                                                                                                                                          | Meaning                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lang`                | Install step 1, first question                                                                                                                                                  | Interface language, `zh` or `en`; `zh` if absent. After a change, run `gitgator update` so the gateway's refusal reasons switch language                                                                               |
| `login`               | Install step 1, required                                                                                                                                                        | Account that owns the gateway write token; must be in `owners`                                                                                                                                                         |
| `owners`              | Install step 1, required                                                                                                                                                        | Accounts / organizations whose GitHub repos may be written through the gateway, space-separated                                                                                                                        |
| `identity`            | Install step 1, required                                                                                                                                                        | Commit identity, such as `Your Name <12345+your-login@users.noreply.github.com>`                                                                                                                                       |
| `pass_hosts`          | Install step 3                                                                                                                                                                  | Pass hosts, space-separated: `git.example.com` matches only that host; `*.example.com` matches any depth of subdomain under it, but not `example.com` itself; must not match github.com; `pass_hosts =` passes no host |
| `canary`              | Written automatically in install step 5                                                                                                                                         | At most one private canary repo (`owner/repo`) per owner; the owner must be in `owners`                                                                                                                                |
| `scan_root`           | Optional                                                                                                                                                                        | Where to start looking for local repos (5 levels down), `~` or an absolute path, default `~`                                                                                                                           |
| `refuse_remote_hosts` | Optional                                                                                                                                                                        | Repos that have both a GitHub remote and a remote for one of these hosts are refused when pushing to GitHub (guard against slips)                                                                                      |
| `gitlab_hosts`        | Optional                                                                                                                                                                        | GitLab hosts written through the gateway, space-separated, exact hosts only; checked before `pass_hosts`, and a host in both goes by `gitlab_hosts` (§6.5)                                                             |
| `deny_tags`           | Optional                                                                                                                                                                        | Projects where pushing tags is refused, space-separated, `<host>/<path glob>` (globs as in the allow list); the host must be in `gitlab_hosts`; creating, moving and deleting tags are all refused                     |
| `source`              | Written automatically at the end of install steps 1–3, and after a successful activation by `update` / one-shot `install` run in a source checkout (not rewritten if unchanged) | Absolute path of this repo (the gitGator source checkout); the installed `gitgator` exports releases from here                                                                                                         |

### 6.2 Keyword list

`~/.config/gitgator/keywords`, private; do not commit it to any public repo. Applies only to public repos.

| Syntax          | Meaning                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `example-corp`  | Substring match: counts wherever it appears; `my-example-corp-app` also matches                          |
| `word:acme`     | Whole-word match: no letter or digit on either side; `acme-api` and `"acme"` match, `acmeville` does not |
| Starts with `#` | Comment                                                                                                  |
| Empty line      | Ignored                                                                                                  |

Case-insensitive; matched literally (`. * ?` have no special meaning); leading and trailing whitespace on a line is stripped, spaces inside a word are kept; nothing after `word:` is a format error; there must be at least one valid line, or `update` refuses before computing the hash.

### 6.3 False-positive list: allow

`~/.config/gitgator/allow`, three columns per line, whitespace-separated:

```
github.com/<owner>/<repo>  <path glob>  <rule glob>
```

It only exempts hits in the **file content** of these paths in that repo; hits in commit messages, file names or ref names cannot be exempted. In globs, `**` crosses directories, `*` and `?` do not cross `/`; rule names are `secret:<kind>` (such as `secret:aws`) or `kw:<lowercase keyword>`; repo names are case-insensitive; if any line is not three columns, the whole file is unusable (pushes are refused with `allow line N needs three columns`). The gateway honors neither inline exemption markers in files nor environment variables; this file is the only way to exempt.

### 6.4 Changing rules

The helper and the gateway read only the activated rules under the fixed entry; changing `~/.config/gitgator/` does not take effect directly. Two ways to change them:

- **One-step rule change**: `gitgator allow add …`, `gitgator keywords add …`, `gitgator pass add …` validate the format, write to your file (an identical line is not written twice), then copy the code from the installed release, swap in the new rules to assemble a staging directory (touching neither the source repo nor npm), show the installed commit, and after you confirm activate it through sudo (`--rules-only`: root checks that only `policy/` changed). Without `add`, they list whether each entry has taken effect (`✓` / `✗`). `allow add` accepts `-m <note>`, written as a dated comment.
- **Other changes** (`owners`, `identity`, `lang`, `refuse_remote_hosts`, files you edited by hand, or upgrading gitGator itself): `gitgator update` exports HEAD (or the commit given by `gitgator update <rev>`) together with your rules, shows the commit and the first line of its message, and after you confirm activates it through sudo (no diff is printed: it cannot be read in a terminal; root recomputes and compares the hash). Installed from the npm package: first `npm update -g gitgator`, then `gitgator update`; it downloads this version from the registry again and checks its sha512 before exporting, the confirmation page shows one more line with the version, and it does not accept `<rev>`.

### 6.5 GitLab write gateway

Hosts in `gitlab_hosts` go through the gateway just like github.com: the push enters the gateway through sudo, tag and auto-merge rules are checked per project, new content is scanned (visibility comes from the GitLab API `visibility`: only `public` also checks keywords, `internal` / `private` check secret formats only, and an unknown result is treated as public), and only when everything passes does it forward with `git push --atomic` using the token owned by gitgator, carrying the push options as they were. Commit identity is not checked (`identity` is a GitHub noreply identity). Pulls do not go through the gateway and keep using your own credentials.

One-time setup, one token per host:

1. Create a personal access token in GitLab with scopes exactly `read_api` + `write_repository` (not `api`: it can merge MRs directly through the write API).
2. In your own terminal, write it into gitgator's home (not through an agent, so the token stays out of command history): `sudo -u gitgator sh -c 'umask 077; cat >> ~/.gitlab-credentials'`, paste one line `https://oauth2:<token>@<host>`, then Ctrl-D.
3. Write `gitlab_hosts` (and `deny_tags` if needed) in config, then `gitgator update`; the gateway self-check in `gitgator doctor` verifies that each host's token is valid, not deactivated, and has exactly these two scopes.

Scope: GitLab deployed at the root path `https://<host>/` on the default port 443 (http(s) URLs with any other port are refused as unrecognized; SSH URLs still go through the gateway, and forwarding uses HTTPS); the token self-check uses `GET /personal_access_tokens/self`, which needs GitLab 15.5 or later; the auto-merge push option was called `merge_when_pipeline_succeeds` before 17.11, and `auto_merge` was added afterwards; both are refused. GitLab does not check the user name in the credential line; the example uses `oauth2`. Write the `deny_tags` path as the project path itself, without `.git` and without a trailing `/`, or `update` refuses it as a format error.

Create MRs by pushing: `git push -o merge_request.create -o merge_request.target=<branch> -o merge_request.title=<title> origin <branch>`; the MR link GitLab returns is shown as is. Not covered: if your account keeps a GitLab token with `api` or a browser login session, the gateway is only the recommended path; an agent can bypass it by calling the API directly or acting on the web page.

## 7. Commands

The command table is in `src/entry/cli/commands.ts`; `src/documentation.test.ts` checks that every subcommand and option that appears in this manual and the README is in the table. Everything runs as your account; steps that need root call `sudo -k` themselves.

| Command                                                                                       | What it does                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gitgator status`                                                                             | How far install steps 4–7 have got, the installed release directory and commit (an old install shows `The legacy (bash) version is installed, not migrated to this version yet`); reads only local files, no network, no sudo. Also printed when no subcommand is given                                   |
| `gitgator doctor [--fix]`                                                                     | Self-check (§8); `--fix` asks item by item, then fixes what it can                                                                                                                                                                                                                                        |
| `gitgator log [n]`                                                                            | Merges the two push logs and prints the latest n entries, newest first, default 20 (§4)                                                                                                                                                                                                                   |
| `gitgator allow [add <github.com/owner/repo> <path-glob> <kw:word\|secret:kind> [-m <note>]]` | Pass a false positive (§6.3, §6.4)                                                                                                                                                                                                                                                                        |
| `gitgator visibility [owner/repo]`                                                            | Asks the GitHub API through the gateway and prints `private` / `public` / `unknown` (a push treats unknown as public); without an argument, uses the origin of the repo in the current directory                                                                                                          |
| `gitgator update [<rev>]`                                                                     | Exports and activates a gateway release (§6.4); default HEAD                                                                                                                                                                                                                                              |
| `gitgator install [4-7] [--dry-run]`                                                          | Install (§1); without a number, resumes from the first unfinished step                                                                                                                                                                                                                                    |
| `gitgator keywords [add <word\|word:whole-word>]`                                             | Add a keyword (§6.2, §6.4)                                                                                                                                                                                                                                                                                |
| `gitgator pass [add <host\|*.domain>]`                                                        | Add a pass host (§6.4)                                                                                                                                                                                                                                                                                    |
| `gitgator rotate`                                                                             | Replace the gateway write token (below)                                                                                                                                                                                                                                                                   |
| `gitgator read-token`                                                                         | Issues / renews a read-only token per owner and passes the issuance gate: reading the private canary returns 200, and neither the API nor git can write; an existing token that passes the issuance gate and has at least 30 days left is kept                                                            |
| `gitgator probe allow\|deny`                                                                  | Writes directly to each owner's canary with your usual credentials, bypassing the gateway: allow (before revoking) each route either writes or is not configured; deny (after revoking) no route can write, the read-only tokens pass the issuance gate, and pushes through the gateway still get through |
| `gitgator uninstall [--dry-run] [--purge]`                                                    | Revert (§9)                                                                                                                                                                                                                                                                                               |
| `gitgator help [--all \| <command>]`                                                          | Usage; by default lists only the 6 daily commands                                                                                                                                                                                                                                                         |
| `gitgator completion zsh`                                                                     | Prints the zsh completion script                                                                                                                                                                                                                                                                          |

`gitgator rotate`: opens the write-token page and reads the new token (not echoed, handed to root only through stdin); root first checks the token's owner with the new token, then checks live that the canary recorded in step 5 is still the login's own private repo, then creates a parentless commit in root's own temporary repo and pushes it directly, with only the new credentials, to the `gg-rotate-<time>` branch of that canary (deleted after the push). Only if that passes does it move the old token to the pending-revocation area and switch to the new token. If the direct push fails, the new token is not kept and the live files are untouched. After you delete the old token at `https://github.com/settings/tokens`, `gitgator doctor` clears the record once it gets a 401.

Read GitHub with `gh-read <gh subcommand>` (linked onto PATH in step 7; usable by your account and by agents); write operations on GitHub (create repos, change settings, merge PRs) go through the web.

- Only these subcommands are allowed: `api`, `search` (any second-level command); `repo view|list`, `issue list|view`, `pr list|view|diff|checks`, `release list|view`. `api` with `-X`, `--method`, `-f`, `-F`, `--field`, `--raw-field` or `--input` is always refused; only GET. Other subcommands are refused with exit code 2.
- Which owner's read-only token is used: `--owner <owner>` if given first, otherwise the GitHub owner of `origin` in the current directory (`git@github.com:`, `ssh://git@github.com/`, `https://[user@]github.com/`); the owner must be in `owners` in config (case-insensitive). The token comes from Keychain and goes only into `GH_TOKEN` of the gh child process; it never appears on the command line and is never printed.
- The subcommand list only makes misuse fail on the spot; the permission boundary is the read-only token on GitHub's side.

Examples: `gh-read pr list`, `gh-read --owner <owner> api /user/repos`.

## 8. doctor

`gitgator doctor` first runs every check, printing one line per check as it ends: ✓ / ⚠ / ✗ (with the elapsed time if over 1 second), and finally lists the failed items and the next steps; it exits 1 if anything failed. The checks that touch GitHub (gateway self-check, read-only tokens, `probe deny`) really go over the network; `probe deny` really tries to write to GitHub to prove it cannot, and passes only if the write is refused.

| Check                                                                                                                                                                                                                                                                       | On failure                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Gateway self-check (runs `gitgator-serve check` as gitgator with `sudo -n`): the execution chain is writable only by root, every cache repo has hooksPath pinned, the write token is valid with scopes exactly `repo, workflow`, and old tokens pending revocation are dead | Follow the output; for write-token problems use `gitgator rotate`                            |
| Install steps 4–7 are all done: reports only the first missing step; the checks for step 6 or 7 are skipped while that step is not done                                                                                                                                     | Not fixed automatically: `gitgator install <N>`                                              |
| After step 7: all four global `pushInsteadOf` entries exist; the three links `git-remote-gitgator`, `gitgator`, `gh-read` in `/usr/local/bin` all point to the fixed entry                                                                                                  | `--fix` asks whether to run step 7                                                           |
| After step 6: the pull config exists; each owner's read-only token passes the issuance gate; under 30 days left prompts a renewal; `probe deny` passes                                                                                                                      | `--fix` asks whether to run `read-token`; if a canary is missing, asks whether to run step 5 |
| Local repos (including worktrees) within 5 levels under `scan_root`: push destinations not rewritten to `gitgator::` (explicit `pushurl`, `host:path`), except local paths and pass hosts                                                                                   | Not fixed automatically: delete the `pushurl` or change it back to an https / ssh URL        |
| Local repos with a GitHub remote: the author and committer identities computed by `git var` equal the gateway identity                                                                                                                                                      | Not fixed automatically: set `user.name` / `user.email`                                      |
| Pushes really reach the gateway: the route log has recent pushes routed to the gateway, but the gateway log has none                                                                                                                                                        | Follow the output                                                                            |
| The fixed entry is still the old version's (bash) real directory: reports only this one item, `is still the legacy (bash) install, not migrated to this version`, and no longer reports missing PATH links                                                                  | Migrate as in §10 (next step: `gitgator update`)                                             |
| The state directory has snapshots left by the old version's per-repo setup                                                                                                                                                                                                  | Not fixed automatically                                                                      |

`gitgator doctor --fix` runs the same checks, then asks [y/N] item by item in a fixed order (step 7 → step 5 → `read-token`); the first two run the root entry through sudo; after fixing it runs doctor again. Step 5 asks for a write token only when none is registered; use `gitgator rotate` to replace one.

## 9. Uninstall

```sh
gitgator uninstall --dry-run   # see what would be removed first: runs the same entry with the same checks as your account, writes nothing
gitgator uninstall             # lists items → opens the token page and prompts you to revoke the write token → confirm → real run through sudo; add --purge to also delete ~/.config/gitgator
```

Reverts in order: the gateway write token (prompts you to delete it on the web, checks for 401; without a 401 it stops here and removes nothing) → the keys gitGator wrote in the global gitconfig → the read-only tokens in Keychain → the gateway credentials and cache → sudoers → the state directory and the two push logs (including `.1`, with or without `--purge`) → the macOS user gitgator → last, the three links on PATH (only those pointing to the launcher of the same name in the fixed entry), the fixed entry and the release directories. Each item is first checked to have been created by gitGator; if not, it is skipped with the reason. If an item fails, it carries on with the rest but keeps that last group, which a rerun needs; it lists the result of every item at the end and exits 1 if anything failed; fix it and run `gitgator uninstall` again.

gitGator does not delete the canary repos (the gateway write token has no `delete_repo` scope): delete them by hand in the Danger Zone at the bottom of `https://github.com/<owner>/<repo>/settings`. The write access you revoked during install cannot be restored automatically: to push straight to GitHub after uninstalling, add it back yourself.

## 10. Migrating from the old version

The old version is the bash implementation: the fixed entry `/usr/local/libexec/gitgator` is a real directory containing `gitgator-chain`, `i18n/` and so on. The first activation of the new version moves this directory as a whole to `/usr/local/libexec/gitgator-releases/legacy` and replaces it with a link to the new release directory; `legacy` is deleted after the next successful activation. sudoers, `/usr/local/bin/git-remote-gitgator`, the global gitconfig, the gitgator user and write token, and `/var/db/gitgator/stage4`…`stage7` are all reused, not rebuilt; the two links `gitgator` and `gh-read` are created when step 7 is rerun in step 4 below.

Each step below gives the commands, the expected result, and how to roll back on failure. `<repo>` is your gitGator checkout. Throughout the migration, use `mise exec -- node src/entry/cli/main.ts` in `<repo>`. The old config has no `source` key, and you do not need to add it by hand: after the `update` in step 3 activates successfully, it records `source = <real path of the repo>` in config (§6.1), so afterwards `update` and the rule commands run from the `gitgator` on PATH can find the source too.

**1. Update the source and record a rollback point**

```sh
git -C <repo> rev-parse HEAD > ~/gitgator-pre-migration-commit
git -C <repo> pull
cd <repo> && mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm check
```

Expected: `pnpm check` passes completely (only to run the tests; the gateway does not need `node_modules` at runtime). On failure: do not go on; `git -C <repo> checkout "$(cat ~/gitgator-pre-migration-commit)"` returns to the old commit.

**2. Read-only preflight**

```sh
cd <repo>
ls -ld /usr/local/libexec/gitgator /usr/local/libexec/gitgator-releases
ls ~/.config/gitgator/
mise exec -- node src/entry/cli/main.ts status
```

Expected: the fixed entry is a directory (`drwxr-xr-x root wheel`), `gitgator-releases` does not exist; `~/.config/gitgator/` contains the three files `config`, `keywords` and `allow` (if `allow` is missing, `cp examples/allow ~/.config/gitgator/allow`, otherwise the next step reports a missing rule file); `status` shows steps 4–7 done, and the version line reads `The legacy (bash) version is installed, not migrated to this version yet`. Read-only, nothing to roll back.

**3. Activate the new version (migration)**

```sh
mise exec -- node src/entry/cli/main.ts update
```

Expected: prints `<40-character commit> <first line of message>` and asks whether to activate; after you confirm, asks for the sudo password. On success:

```sh
ls -l /usr/local/libexec/gitgator            # link → gitgator-releases/<hash>-<random suffix>
ls /usr/local/libexec/gitgator-releases      # <hash>-<random suffix> and legacy
sudo cat /var/db/gitgator/release            # the 40-character commit from just now
grep '^source' ~/.config/gitgator/config     # source = <real path of the repo>
```

On failure: if the activation fails at any point before the entry is switched, the entry is untouched and the old version keeps working; deal with the refusal reason and rerun this step. To go back to the old version after the switch:

```sh
sudo rm /usr/local/libexec/gitgator          # removes only the link (no trailing slash)
sudo mv /usr/local/libexec/gitgator-releases/legacy /usr/local/libexec/gitgator
git -C <repo> checkout "$(cat ~/gitgator-pre-migration-commit)"
```

**4. Rerun steps 5 and 7**

This must come after step 3: while the entry is still the old version's directory, `install 5` / `install 7` refuse and tell you to run `gitgator update` first. Step 5 records the canary in root's trusted state (`gitgator rotate` trusts only that, and the old version has none); step 7 re-checks `probe deny` and the rewrite with the new version's checks, and creates the missing `gitgator` and `gh-read` links. A named step ignores the completion marker and runs directly:

```sh
mise exec -- node src/entry/cli/main.ts install 5
mise exec -- node src/entry/cli/main.ts install 7
mise exec -- node src/entry/cli/main.ts doctor
```

Expected: step 5 reuses the registered write token and does not ask you to paste it again; it checks the canary, pushes the canary through the gateway, passes the gates, and `/var/db/gitgator/canary` appears; in step 7 `probe deny` passes, the old version's helper link is recognized as its own (readlink is exactly `<entry>/git-remote-gitgator`), `ls -l /usr/local/bin/gitgator /usr/local/bin/gh-read` both point to the files of the same name under `/usr/local/libexec/gitgator/`, and the fresh-clone gates pass; `doctor` has no FAIL. On failure: deal with the refusal reason and rerun the same step; when step 7 reports `… exists and is not gitGator's link`, find out who owns that file before dealing with it.

**5. Verify with real pushes**

Push twice in a clone of any private canary:

```sh
git clone https://github.com/<login>/<canary repo name> /tmp/gg-migrate && cd /tmp/gg-migrate
git switch -c gg-migrate-check
date > ok.txt && git add ok.txt && git commit -m ok && git push -u origin gg-migrate-check
printf 'AKIA%s\n' "$(printf 'Q%.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16)" > key.txt
git add key.txt && git commit -m key && git push
git push origin --delete gg-migrate-check
```

Expected: the first push succeeds; the second is refused with the output `[gitgator] refused: blocked: content pushed to github.com/… matched 1 sensitive rules`, with a hit line containing `secret:aws`; `cd <repo> && mise exec -- node src/entry/cli/main.ts log 3` shows one `allow` and one `deny`. On failure: if the first push is refused or the second is not, use the rollback from step 3 and file an issue with the output of `log`.

**6. Remove legacy**

```sh
cd <repo>
mise exec -- node src/entry/cli/main.ts update
ls /usr/local/libexec/gitgator-releases
```

Expected: the same commit as last time, activated after you confirm; only one `<hash>-<random suffix>` remains under `gitgator-releases`, and `legacy` is gone. From this step on, the only way back to the old version is to reinstall it. On failure: a failed activation does not touch the entry; deal with the refusal reason and rerun; if `legacy` cannot be deleted it is listed in the result and does not affect the entry.

## 11. Troubleshooting

| Symptom                                                                                                                                                              | Cause                                                                                                                                        | What to do                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `sudo: a terminal is required`                                                                                                                                       | sudo was run in a shell without a terminal                                                                                                   | Switch to your own terminal                                                                                  |
| `gitgator: Run gitgator as your own account, not root …`                                                                                                             | The CLI was run with sudo                                                                                                                    | Drop the sudo                                                                                                |
| Pushing to GitHub fails with an authentication error                                                                                                                 | The global rewrite is gone, or the repo has an explicit `pushurl` / `host:path`, so the push bypasses gitGator and goes straight to GitHub   | `gitgator doctor` to see which item; if the rewrite or links are gone, `gitgator doctor --fix`               |
| `git: 'remote-gitgator' is not a git command` or `command not found: gitgator` / `gh-read`                                                                           | The links on PATH were deleted                                                                                                               | `gitgator doctor --fix`                                                                                      |
| `git pull` of a private repo fails authentication                                                                                                                    | The read-only token expired or was deleted, or the pull config is gone                                                                       | `gitgator read-token`                                                                                        |
| Pushing to a pass host is refused                                                                                                                                    | The host is not in `pass_hosts`                                                                                                              | `gitgator pass add <host>`                                                                                   |
| A private repo containing a keyword is blocked, and visibility reads "unconfirmed"                                                                                   | All 4 GitHub API requests failed                                                                                                             | Push again once the network is back; check the verdict first with `gitgator visibility <owner>/<repo>`       |
| `doctor` reports that an owner's read-only token cannot read the private canary                                                                                      | Repository access is not All repositories, or Contents is not Read-only                                                                      | Delete it and issue again: `gitgator read-token`                                                             |
| `doctor` reports the execution chain                                                                                                                                 | A file the gateway executes, or one of its ancestor directories, became writable by non-root (for example, CommandLineTools was reinstalled) | Fix the permissions of the path in the output, or reinstall CommandLineTools and run `gitgator doctor` again |
| `doctor` reports a write-token authentication failure                                                                                                                | The write token was deleted or became invalid                                                                                                | `gitgator rotate`                                                                                            |
| `rotate` reports no canary registered by step 5                                                                                                                      | Step 5 was not rerun after migrating from the old version                                                                                    | Follow §10 step 4                                                                                            |
| `… is not yet an installed release of this version (not installed, or still the legacy bash install); root commands other than activate do not run this repo's code` | A command that needs root was run when nothing is installed or the old version is still installed                                            | `gitgator update` (or one-shot `gitgator install`), then run again                                           |
| The CLI reports that the fixed entry exists but its runtime or entry file is missing                                                                                 | The release directory is damaged                                                                                                             | `gitgator doctor`; it does not fall back to this repo's code                                                 |

## 12. Tests

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check   # type check, build, lint, format, all tests; no sudo, local bare repos stand in for GitHub
```

## 13. Publishing to npm

`.github/workflows/release.yml`: runs on a push to main that changes `package.json` (or when triggered manually); if `package.json` is still `private` or has no `version`, or the registry already has this version, the whole run is skipped. Otherwise, on macOS it runs `pnpm check`, writes `release.json` (version, current commit, first line of the message), and runs `npm publish` (`prepack` compiles `dist/`). It uses npm trusted publishing: no long-lived token is stored, and public repos get provenance automatically.

- Publish a new version: change `version` in `package.json`, commit and push to main. To publish a missed version, trigger it manually once (the test is whether the registry has this version, not git diff).
- First publish: npm requires the package to exist before a trusted publisher can be registered, so the first version is published by hand on your machine: remove `private`, write `version`, write `release.json` as above, `npm publish`, then register GitHub Actions in the package settings on npmjs.com: repository `cognirail/gitgator`, workflow file name `release.yml`. All later versions go through CI.
