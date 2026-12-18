# dotfiles

Shalin's shell environment for macOS and Linux development hosts.

## How it works

A new host clones this repository and runs `bootstrap.sh`. The bootstrap
installs base apt packages on Linux, switches the login shell to zsh, then
runs `install.sh`. Everything is idempotent and guarded so a failure never
kills the host.

`install.sh` symlinks each config into `$HOME` and installs the toolchain.
Rust tools are compiled from source with full optimizations (release +
`opt-level=3` + `lto` + `target-cpu=native`) because the pods are
long-running — build time doesn't matter. Set `SKIP_CARGO=1` to skip the
compile-heavy steps.

## Layout

```
bootstrap.sh   entry point (apt base + chsh zsh + install.sh)
install.sh     symlinks + toolchain install, idempotent
overlay.sh     optional private overlay sync + installer
shell/         .zshrc, .zshenv, .zprofile, .profile, secret template
ssh/           pinned GitHub SSH host keys
tests/         shell self-checks
starship/      prompt config (zmx session segment)
git/           .gitconfig + global ignore
jj/            jujutsu config
helix/         editor config + languages
zed/           zed settings (macOS only)
pi/            pi (coding agent) settings
AGENTS.md      user-level agent instructions (harness-independent)
```

## Layout root

All repos and worktrees live under `$WORKSPACE_ROOT` (default `$HOME/dev`;
override per machine, e.g. `WORKSPACE_ROOT=/workspace` on dev pods, via
`~/.profile.secret` or the container env). `install.sh` creates
`$WORKSPACE_ROOT/repos` and `$WORKSPACE_ROOT/workspaces`; `~/.profile`
exports the same default so shells and agents see it. Workspaces are grouped
by session/feature under `$WORKSPACE_ROOT/workspaces/<feature>/<repo>` (see
AGENTS.md).

## Tools

| Tool | Source on Linux |
|---|---|
| eza, zoxide, starship, ripgrep, fd, just, jj, numbat, markless, tuicr | compiled via cargo (full opts) |
| zmx | GitHub release binary |
| jjui | GitHub release binary (TUI for jj) |
| zmx-picker (`zp`) | GitHub source tarball (shell script; needs fzf + zmx) |
| helix | GitHub release binary + runtime |
| fastfetch | GitHub `.deb` |
| erlang + elixir | precompiled (hex.pm OTP + elixir zip) |
| clojure | official CLI installer (`--prefix ~/.local`; needs JDK) |
| babashka | GitHub release binary |
| elixir-ls, clojure-lsp | GitHub release (LSPs; helix picks them up) |
| uv, ruff, ty | uv installer + `uv tool` |
| stack-pr | `uv tool` (git) + `gh` extension (`dukebw/gh-stack`) |
| claude | official installer (claude.ai/install.sh) |
| pi | official installer (pi.dev/install.sh, interactive); ~/.pi/agent/bin prepended in .profile; config symlinked |
| bun | official installer (bun.sh/install) into `~/.local/opt/bun` |
| nteract | official installer (sh.nteract.io) into `~/.local/share/nteract` |
| herdr | official installer (herdr.dev/install.sh); config symlinked; plugins: shalinkpatel/zoetrope (pi-capable fork of furkankly/zoetrope), plannotator/herdr-annotate (full); pi-capable zoe built via cargo from the fork |
| rex | official tarball installer |
| gh, fzf, jq, htop, zsh, git | apt (base) |

On macOS the same config files are symlinked; most tool installs are left to
Homebrew (cargo builds and Linux binaries are skipped by an OS check). pi and
its node are installed user-local by `install.sh` just like on Linux.

## Pi (coding agent)

`install.sh` installs pi via the official installer (pi.dev/install.sh,
`install_pi`) and symlinks its config into `$HOME`. The installer is
interactive and installs into pi's managed dirs — `~/.pi/agent/bin` is
prepended to PATH in `.profile` — and it migrates any legacy npm-global
install away itself. `pi update` keeps the binary current. pi >= 0.83
needs Node >= 22.19 (it uses JSON import attributes) and its dependencies
need >= 24, so `install_pi` first runs `install_node`,
which drops a Node 24 LTS binary from nodejs.org into `~/.local/opt/node`
(ahead of an old apt or /usr/local node on PATH) unless the node on PATH
is already new enough (e.g. Homebrew). Everything stays user-local — no sudo.

- `pi/.pi/agent/settings.json` — generic preferences and the installed-package
  manifest (`packages`). Private providers, models, and MCP servers belong to
  the optional overlay.

Machine-local pi state is **not** committed: `auth.json` (OAuth tokens / API
keys), `models-store.json` (remote model metadata cache), and `sessions/`.
Run `/login` in pi to populate authentication. `~/.pi/agent/` is created on
first pi run, so configuration symlinks resolve even on a fresh machine.

### Pi packages

`settings.json`'s `packages` key is the single source of truth for installed
pi packages (extensions, skills, prompt templates, themes). Because
`~/.pi/agent/settings.json` is symlinked into this repo:

- `pi install npm:...` / `pi install git:...` on any machine writes through
the symlink, so the package list lands in the repo as a git diff — commit it.
- On a fresh machine, pi auto-installs every package listed in settings on
startup (its resource loader resolves missing packages), so no extra setup is
needed after `install.sh`.
- `pi list` shows what's installed; `pi update --extensions` refreshes them.

Keep only `npm:`/`git:` sources in the shared manifest. The exceptions are
the local-path packages from basetenlabs/korte-pi (previously Stelath/pi-packages), which `install.sh`
provisions (`install_golang` + `install_pi_packages`: clone, build
`seek/bin/seek` with Go >= 1.26, npm install + tsc build of the
pi-permissions <- pi-runner <- pi-ri chain, register each adapter with pi):

- `../../dev/repos/pi-packages/seek/pi` — web search + source retrieval
- `../../dev/repos/pi-packages/pi-compaction-b` — compaction support
- `../../dev/repos/pi-packages/pi-knowledge` — memory + tasks; keyword
  search works out of the box, semantic search needs QMD +
  `PI_KNOWLEDGE_QMD_INDEX`
- `../../dev/repos/pi-packages/pi-permissions` — sandboxed execution +
  permission review for `bash`/`python`; pi-runner's permission runtime
- `../../dev/repos/pi-packages/pi-runner` — model-native subagent runner
  (replaced pi-fabric); builds against `../pi-permissions`
- `../../dev/repos/pi-packages/pi-ri` — autonomous optimization; needs
  `../pi-runner` in the same checkout
- `../../dev/repos/pi-packages/pi-auto-name` — names chats/tabs with one
  model request (automatic naming off by default; `/auto-name` manual)
- `../../dev/repos/pi-packages/pi-herdr` — `/fork` and `/clone` open new
  Herdr tabs; no-op outside Herdr
- `../../dev/repos/pi-packages/pi-btw` — `/btw <question>` side questions
  with the main chat's context, in an overlay that never enters the session
- `../../dev/repos/pi-packages/pi-cache-watch` — prompt-cache reuse
  estimates with dollar-gated footer hints and compaction suggestions
- `../../dev/repos/pi-packages/pi-settings` — `/ext` hub with one settings
  page per installed extension
- `../../dev/repos/pi-packages/pi-spend` — `/spend` spend dashboard across
  pi, Claude Code and Codex logs

pi-perf is installed directly (`git:github.com/shalinkpatel/pi-perf`).

Other local-path packages are
machine-specific — keep those in project settings (`.pi/settings.json`).

### Pi skills

Skills ship inside pi packages (`pi.skills` in a package manifest), which is
the only form pi advertises to the model. A bare directory under
`~/.pi/agent/skills/` is discovered but not advertised, so nothing is linked
there.

### MCP servers

MCP servers are pi-native (`/mcp`, `pi mcp`). Work-specific server
configuration lives only in the private overlay.

## AGENTS.md (user-level agent instructions)

`AGENTS.md` at the repo root is the single canonical copy of the user-level
agent instructions (repo/workspace workflow, external-communication
consent), independent
of any coding harness. `install.sh` symlinks it into every harness that reads
it:

- `~/.claude/AGENTS.md` — Claude Code (`~/.claude/CLAUDE.md` imports it via
  `@AGENTS.md`).
- `~/.pi/agent/AGENTS.md` — pi global instructions.

Edit the one file; all harnesses pick it up on the next install. (Because it
lives at the repo root, it also loads as project context when working inside
the dotfiles repo itself.)

## Secrets

Secrets go in `~/.profile.secret`, which `~/.profile` sources at the end.
That file is gitignored — copy `shell/.profile.secret.example` to
`$HOME/.profile.secret` and fill it in. It is never committed.

## Private overlay

The optional `shalinkpatel/dotfiles-private` repository holds machine-specific
configuration that does not belong in this public repository. Its name is
public; its contents and credentials are not.

On macOS, `install.sh` uses existing GitHub CLI authentication. On a Linux
host with a read-only deploy key mounted at
`/run/secrets/dotfiles-overlay/id_ed25519`, it uses that key and the pinned
GitHub host keys in `ssh/github_known_hosts`. Without either form of access,
setup skips the overlay without prompting. Existing checkouts are updated
with `git pull --ff-only`; a failed update leaves the checkout usable.

Set `DOTFILES_OVERLAY_SKIP=1` to disable overlay sync and installation for one
run. The `DOTFILES_OVERLAY_*` variables support test and nonstandard paths.

## Checks

```bash
bash -n bootstrap.sh install.sh overlay.sh
bash tests/overlay_test.sh
```

Run both on macOS and Linux after changing setup behavior.
