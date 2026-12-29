#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
test "$(git rev-parse origin/core)" = e95de29873c3ce09188df27d02afaa46464e9962
candidate=5b704db58491032b1a5356689783201c08baf97c
git merge-base --is-ancestor origin/core "$candidate"
git merge-base --is-ancestor "$candidate" HEAD
# The only approved change to AGENTS.md is the final-report section in §9.
report=5b10220234e0e0456fd5fa1bcf2721f6641bb590
git merge-base --is-ancestor "$report" HEAD
git diff --exit-code origin/core "$report^" -- AGENTS.md
git diff --exit-code "$report" HEAD -- AGENTS.md
git diff --exit-code origin/core HEAD -- ACCEPTANCE.md tools/check-core.sh gradle gradlew gradlew.bat gradle.properties
git diff --stat origin/core "$candidate" -- shared
git diff --exit-code "$candidate" HEAD -- shared
git diff --exit-code HEAD -- shared AGENTS.md ACCEPTANCE.md tools/check-core.sh
test -z "$(git ls-files --others --exclude-standard -- shared)"
echo "SABR candidate $candidate, upstream $(git rev-parse origin/core)"
