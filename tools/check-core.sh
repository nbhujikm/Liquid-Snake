#!/bin/sh
# Read-only after "git fetch origin core". Run in a platform checkout.
set -eu
cd "$(git rev-parse --show-toplevel)"
base=$(git rev-parse --verify 'refs/remotes/origin/core^{commit}') || {
    echo "Не найдена origin/core. Выполните git fetch origin core." >&2
    exit 1
}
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
