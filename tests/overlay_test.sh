#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

export HOME="$TMP/home"
export DOTFILES_DIR="$ROOT"
export DOTFILES_OVERLAY_DIR="$HOME/.config/dotfiles-overlay"
export DOTFILES_OVERLAY_REPO_HTTPS="$TMP/origin.git"
export DOTFILES_OVERLAY_REPO_SSH="$TMP/origin.git"
export DOTFILES_OVERLAY_KEY="$TMP/no-key"
mkdir -p "$HOME" "$TMP/bin" "$TMP/work"

cat > "$TMP/bin/gh" <<'EOF'
#!/usr/bin/env bash
exit "${MOCK_GH_AUTH:-1}"
EOF
chmod +x "$TMP/bin/gh"
export PATH="$TMP/bin:/usr/bin:/bin:/usr/local/bin"

# shellcheck disable=SC1091
. "$ROOT/overlay.sh"

# No credentials means no clone and no prompt.
overlay_sync
[ ! -e "$DOTFILES_OVERLAY_DIR" ]

# Build a local private-overlay stand-in.
git init --bare -q "$DOTFILES_OVERLAY_REPO_HTTPS"
git init -q "$TMP/work/overlay"
cd "$TMP/work/overlay"
git config user.name Test
git config user.email test@example.invalid
cat > install.sh <<'EOF'
marker="$HOME/overlay-installed"
[ -f "$marker" ] || printf 'installed\n' > "$marker"
EOF
git add install.sh
git commit -qm initial
git branch -M main
git remote add origin "$DOTFILES_OVERLAY_REPO_HTTPS"
git push -q origin main
git --git-dir="$DOTFILES_OVERLAY_REPO_HTTPS" symbolic-ref HEAD refs/heads/main

# Existing GitHub authentication on macOS clones and installs the overlay.
export MOCK_GH_AUTH=0
overlay_sync
[ -f "$DOTFILES_OVERLAY_DIR/install.sh" ]
overlay_install
overlay_install
[ "$(cat "$HOME/overlay-installed")" = installed ]

# A fast-forward update is pulled on the next install.
cd "$TMP/work/overlay"
printf 'updated\n' > updated
git add updated
git commit -qm update
git push -q origin main
overlay_sync
[ "$(cat "$DOTFILES_OVERLAY_DIR/updated")" = updated ]

# Expired auth keeps the existing checkout usable.
export MOCK_GH_AUTH=1
overlay_sync
overlay_install

# A mounted key takes the deploy-key path. A local remote lets this test avoid
# real SSH while still exercising clone, update, and installer behavior.
export OVERLAY_KEY="$TMP/deploy-key"
printf 'test-only-not-a-key\n' > "$OVERLAY_KEY"
export OVERLAY_KNOWN_HOSTS="$TMP/known_hosts"
printf 'test-only\n' > "$OVERLAY_KNOWN_HOSTS"
rm -rf "$DOTFILES_OVERLAY_DIR"
overlay_sync
overlay_install
[ -f "$DOTFILES_OVERLAY_DIR/install.sh" ]

# Public relinking leaves overlay-owned links alone, except while the overlay
# itself is installing.
ln -s "$DOTFILES_OVERLAY_DIR/install.sh" "$HOME/config"
overlay_owns_target "$HOME/config"
export OVERLAY_INSTALLING=1
if overlay_owns_target "$HOME/config"; then
  echo 'overlay-owned link blocked its own installer' >&2
  exit 1
fi
unset OVERLAY_INSTALLING

# Skip disables both update and installation.
export DOTFILES_OVERLAY_SKIP=1
rm -f "$HOME/overlay-installed"
overlay_install
[ ! -e "$HOME/overlay-installed" ]
unset DOTFILES_OVERLAY_SKIP

printf 'overlay tests passed\n'
