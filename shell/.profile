# ALIAS
alias ls="eza -l"

# PATH — prepend so ~/.local/bin (our modern fzf, zmx, helix, claude) shadows
# any older system copies in /usr/bin, e.g. the apt fzf that's too old for
# --zsh/--with-shell.
export PATH="$HOME/.local/bin:$PATH"
export PATH="$HOME/.asdf/shims:$PATH"
# pi's managed install (official installer puts the binary here)
export PATH="$HOME/.pi/agent/bin:$PATH"

# VARS
export EDITOR="hx"

# Toolchain versions — single source of truth; install.sh reads these and
# falls back to the same defaults if they're not set here.
export ERLANG_VERSION="OTP-29.0"
export ELIXIR_VERSION="1.20.3"
export CLOJURE_VERSION="1.12.5.1664"
export BABASHKA_VERSION="1.13.219"
export ELIXIR_LS_VERSION="0.31.1"
export CLOJURE_LSP_VERSION="2026.07.06-14.34.19"
export JAVA_VERSION="21"
# Root of the dev layout: $WORKSPACE_ROOT/repos + $WORKSPACE_ROOT/workspaces.
# Defaults to $HOME/dev; override per machine (e.g. WORKSPACE_ROOT=/workspace
# on dev pods) via ~/.profile.secret or the container env.
export WORKSPACE_ROOT="${WORKSPACE_ROOT:-$HOME/dev}"

# ENVS
. "$HOME/.cargo/env"

# Non-secret machine-local additions, then secrets. Neither file is tracked.
[ -f "$HOME/.profile.local" ] && . "$HOME/.profile.local"
[ -f "$HOME/.profile.secret" ] && . "$HOME/.profile.secret"

# Dev pod keyring, so the baseten CLI can cache its Grid token instead of
# minting one per call (pi resolves that command per request behind a 10s
# timeout). Detached behind a non-blocking lock: a login shell must never wait
# on it. .zshenv sources this file, so it runs in every zsh; the marker test
# keeps a healthy shell from forking, and `disown` suppresses the job notice.
# See shell/dev-pod-keyring for why a locked keyring is not good enough.
if [ "$(id -u)" = 0 ] && [ -d /var/run/secrets/kubernetes.io ] &&
  [ -x "$HOME/.local/bin/dev-pod-keyring" ] &&
  [ ! -f /run/user/0/keyring.healthy ]; then
  ( flock -n 9 || exit 0; exec "$HOME/.local/bin/dev-pod-keyring" ) \
    9>>"$HOME/.cache/dev-pod-keyring.lock" >/dev/null 2>&1 & disown 2>/dev/null
fi
