#!/usr/bin/env bash
# Private machine-local additions. The repository name is public; its contents
# are not. No credentials are stored here.

OVERLAY_DIR="${DOTFILES_OVERLAY_DIR:-$HOME/.config/dotfiles-overlay}"
OVERLAY_KEY="${DOTFILES_OVERLAY_KEY:-/run/secrets/dotfiles-overlay/id_ed25519}"
OVERLAY_REPO_HTTPS="${DOTFILES_OVERLAY_REPO_HTTPS:-https://github.com/shalinkpatel/dotfiles-private}"
OVERLAY_REPO_SSH="${DOTFILES_OVERLAY_REPO_SSH:-git@github.com:shalinkpatel/dotfiles-private.git}"
OVERLAY_KNOWN_HOSTS="${DOTFILES_OVERLAY_KNOWN_HOSTS:-$DOTFILES_DIR/ssh/github_known_hosts}"

overlay_info() { printf '%s\n' "$*"; }

overlay_git() {
  if [ -f "$OVERLAY_KEY" ]; then
    GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -i $OVERLAY_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$OVERLAY_KNOWN_HOSTS" \
      git "$@"
  else
    GIT_TERMINAL_PROMPT=0 git -c credential.helper= \
      -c credential.helper='!gh auth git-credential' "$@"
  fi
}

overlay_sync() {
  [ "${DOTFILES_OVERLAY_SKIP:-0}" = "1" ] && return 0

  if [ -f "$OVERLAY_KEY" ]; then
    [ -f "$OVERLAY_KNOWN_HOSTS" ] || {
      overlay_info "WARN: overlay known-hosts file is missing: $OVERLAY_KNOWN_HOSTS"
      return 1
    }
  elif command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    :
  elif [ -d "$OVERLAY_DIR/.git" ]; then
    overlay_info "GitHub authentication unavailable; using existing overlay"
    return 0
  else
    overlay_info "No overlay credentials; skipping private overlay"
    return 0
  fi

  if [ -d "$OVERLAY_DIR/.git" ]; then
    if [ -f "$OVERLAY_KEY" ]; then
      overlay_git -C "$OVERLAY_DIR" remote set-url origin "$OVERLAY_REPO_SSH" || return 1
    fi
    overlay_info "Updating private overlay"
    overlay_git -C "$OVERLAY_DIR" pull --ff-only || {
      overlay_info "WARN: overlay update failed; using existing checkout"
      return 1
    }
  elif [ -e "$OVERLAY_DIR" ]; then
    overlay_info "WARN: overlay path exists but is not a git checkout: $OVERLAY_DIR"
    return 1
  else
    mkdir -p "$(dirname "$OVERLAY_DIR")"
    if [ -f "$OVERLAY_KEY" ]; then
      overlay_info "Cloning private overlay with its read-only key"
      overlay_git clone "$OVERLAY_REPO_SSH" "$OVERLAY_DIR" || {
        rm -rf "$OVERLAY_DIR"
        return 1
      }
    else
      overlay_info "Cloning private overlay with GitHub authentication"
      overlay_git clone "$OVERLAY_REPO_HTTPS" "$OVERLAY_DIR" || {
        rm -rf "$OVERLAY_DIR"
        return 1
      }
    fi
  fi
}

overlay_install() {
  [ "${DOTFILES_OVERLAY_SKIP:-0}" != "1" ] || return 0
  [ -f "$OVERLAY_DIR/install.sh" ] || return 0
  overlay_info "Installing private overlay"
  OVERLAY_INSTALLING=1
  export OVERLAY_INSTALLING
  # shellcheck disable=SC1091
  . "$OVERLAY_DIR/install.sh"
  overlay_status=$?
  unset OVERLAY_INSTALLING
  return "$overlay_status"
}

overlay_owns_target() {
  [ "${OVERLAY_INSTALLING:-0}" != "1" ] || return 1
  [ -d "$OVERLAY_DIR" ] || return 1
  case "$(readlink "$1" 2>/dev/null)" in
    "$OVERLAY_DIR"/*) return 0 ;;
    *) return 1 ;;
  esac
}
