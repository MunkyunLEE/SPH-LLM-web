#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
REMOTE="${1:-origin}"
BRANCH="${2:-gh-pages}"
git diff --quiet && git diff --cached --quiet || { echo "커밋하지 않은 변경이 있습니다. 먼저 커밋해 주세요."; exit 1; }
SHA=$(git subtree split --prefix static HEAD)
git push -f "$REMOTE" "$SHA:refs/heads/$BRANCH"
echo "$REMOTE/$BRANCH 에 static/ 내용을 올렸습니다 ($SHA)"
