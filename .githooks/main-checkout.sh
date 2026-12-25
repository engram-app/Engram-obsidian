# Sourced. main_checkout: the clone's own folder, which every worktree shares.
main_checkout="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
