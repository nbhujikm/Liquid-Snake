#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
test "$(git rev-parse origin/core)" = e95de29873c3ce09188df27d02afaa46464e9962
# Shared playlist occurrence handling and the optional local history source.
previous=a69d722fc01de9e1a171e0c178991d172e9ff4af
# Reviewed WATCH rollback, playback traces and diagnostic worker recovery.
candidate=a290cb8847f7eee4e1df864e233115899943e125
git merge-base --is-ancestor "$previous" "$candidate"
git diff --exit-code "$previous" "$candidate^" -- shared
git merge-base --is-ancestor 6e6541b172cb0cfeeebba57692fecdf54c7d4dc7 "$candidate"
git merge-base --is-ancestor 39d7d4b2147f29421dac114758ae8ead80ed69c6 "$candidate"
git merge-base --is-ancestor origin/core "$candidate"
git merge-base --is-ancestor "$candidate" HEAD
# Pin the reporting, module protection and iOS branch instructions independently.
report=5b10220234e0e0456fd5fa1bcf2721f6641bb590
protection=669adba8a35e894346567014b0331d0ac5e305c3
git merge-base --is-ancestor "$report" "$protection"
git merge-base --is-ancestor "$protection" HEAD
git diff --exit-code origin/core "$report^" -- AGENTS.md
git diff --exit-code "$report" "$protection^" -- AGENTS.md
ios_rules=42d87c2e08284144b92489f5920561fe67a26066
git merge-base --is-ancestor "$protection" "$ios_rules"
git merge-base --is-ancestor "$ios_rules" HEAD
git diff --exit-code "$protection" "$ios_rules^" -- AGENTS.md
git diff --exit-code "$ios_rules" HEAD -- AGENTS.md
git diff --exit-code origin/core HEAD -- ACCEPTANCE.md tools/check-core.sh gradle gradlew gradlew.bat gradle.properties
git diff --stat origin/core "$candidate" -- shared
git diff --exit-code "$candidate" HEAD -- shared
git diff --exit-code HEAD -- shared AGENTS.md ACCEPTANCE.md tools/check-core.sh
test -z "$(git ls-files --others --exclude-standard -- shared)"
echo "SABR candidate $candidate, upstream $(git rev-parse origin/core)"
