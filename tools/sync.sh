#!/data/data/ai.antigem/files/usr/bin/bash
# Commit local work and push it to GitHub. Safe to re-run.
# Usage: tools/sync.sh ["commit message"]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Not a git repository: $ROOT" >&2
  exit 1
fi
if ! git remote get-url origin >/dev/null 2>&1; then
  echo "No 'origin' remote. Add one with: git remote add origin <url>" >&2
  exit 1
fi

MSG="${1:-sync: $(date -u '+%Y-%m-%d %H:%M UTC')}"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"

git add -A
if git diff --cached --quiet; then
  echo "No local changes to commit."
else
  git commit -m "$MSG"
fi

# Pull remote work first when the branch already exists, then push.
if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  git pull --rebase --autostash origin "$BRANCH"
fi
git push -u origin "$BRANCH"

echo
git --no-pager log --oneline -5
echo
echo "Synced branch '$BRANCH' to $(git remote get-url origin)"
