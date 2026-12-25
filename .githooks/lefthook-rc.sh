# Sourced by every lefthook git hook (`rc` in lefthook.yml), in sh, from the
# root of the worktree being used.
#
# `lefthook install` writes the path of the worktree it ran in into the hooks
# all worktrees share. Once that worktree is deleted, a new one has no lefthook
# and every hook passes without checking anything. The main checkout stays, so
# use its copy, and link node_modules when this worktree has none.
main_checkout="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
lefthook_bin="$main_checkout/node_modules/lefthook-$(uname | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')/bin/lefthook"
if [ -z "${LEFTHOOK_BIN:-}" ] && [ -x "$lefthook_bin" ]; then
  export LEFTHOOK_BIN="$lefthook_bin"
fi
[ -d node_modules ] || bash .githooks/post-checkout 0 0 1 || true
