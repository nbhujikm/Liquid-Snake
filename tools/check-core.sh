#!/bin/sh
# Explicit refspec also updates origin/core in a single-branch clone.
set -eu
cd "$(git rev-parse --show-toplevel)"
git fetch --no-tags origin refs/heads/core:refs/remotes/origin/core || {
    echo "Не удалось обновить origin/core. Актуальность сверки не подтверждена." >&2
    exit 1
}
base=$(git rev-parse --verify 'refs/remotes/origin/core^{commit}')
printf 'origin/core %s\nHEAD        %s\n' "$base" "$(git rev-parse HEAD)"
status=0
if ! git merge-base --is-ancestor "$base" HEAD; then
    echo "Ветка платформы не включает актуальную ревизию core." >&2
    status=1
fi
set -- shared AGENTS.md ACCEPTANCE.md tools/check-core.sh gradle gradlew gradlew.bat gradle.properties
if ! git diff --exit-code --name-status "$base" HEAD -- "$@"; then
    echo "Общие файлы в коммите платформы отличаются от core." >&2
    status=1
fi
dirty=$(git status --porcelain --untracked-files=all -- "$@")
if [ -n "$dirty" ]; then
    printf 'Общие файлы имеют локальные изменения.\n%s\n' "$dirty" >&2
    status=1
fi
if [ "$status" -eq 0 ]; then
    echo "Общие файлы соответствуют origin/core. Поведение адаптеров проверяется отдельно."
fi
exit "$status"
