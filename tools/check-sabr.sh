#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
test "$(git rev-parse origin/core)" = e95de29873c3ce09188df27d02afaa46464e9962
candidate=f90d6ac796ab9ef167528c385113b93df59f0fe9
git merge-base --is-ancestor origin/core "$candidate"
git merge-base --is-ancestor "$candidate" HEAD
git diff --exit-code origin/core HEAD -- AGENTS.md ACCEPTANCE.md tools/check-core.sh gradle gradlew gradlew.bat gradle.properties
git diff --stat origin/core "$candidate" -- shared
git diff --exit-code "$candidate" HEAD -- shared
git diff --exit-code HEAD -- shared AGENTS.md ACCEPTANCE.md tools/check-core.sh
test -z "$(git ls-files --others --exclude-standard -- shared)"
echo "SABR candidate $candidate, upstream $(git rev-parse origin/core)"
