#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
test "$(git rev-parse origin/core)" = e95de29873c3ce09188df27d02afaa46464e9962
# Shared playlist occurrence handling and the optional local history source.
candidate=a69d722fc01de9e1a171e0c178991d172e9ff4af
git merge-base --is-ancestor 6e6541b172cb0cfeeebba57692fecdf54c7d4dc7 "$candidate"
git merge-base --is-ancestor 39d7d4b2147f29421dac114758ae8ead80ed69c6 "$candidate"
git merge-base --is-ancestor origin/core "$candidate"
git merge-base --is-ancestor "$candidate" HEAD
# Pin both AGENTS.md changes: the §9 report and the iOS module protection.
report=5b10220234e0e0456fd5fa1bcf2721f6641bb590
protection=669adba8a35e894346567014b0331d0ac5e305c3
git merge-base --is-ancestor "$report" "$protection"
git merge-base --is-ancestor "$protection" HEAD
git diff --exit-code origin/core "$report^" -- AGENTS.md
git diff --exit-code "$report" "$protection^" -- AGENTS.md
git diff --exit-code "$protection" HEAD -- AGENTS.md
git diff --exit-code origin/core HEAD -- ACCEPTANCE.md tools/check-core.sh gradle gradlew gradlew.bat gradle.properties
git diff --stat origin/core "$candidate" -- shared
git diff --exit-code "$candidate" HEAD -- shared
git diff --exit-code HEAD -- shared AGENTS.md ACCEPTANCE.md tools/check-core.sh
test -z "$(git ls-files --others --exclude-standard -- shared)"
echo "SABR candidate $candidate, upstream $(git rev-parse origin/core)"
