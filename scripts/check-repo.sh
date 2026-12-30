#!/usr/bin/env bash
# Checks identity, file names and content of everything in the git index.
# Usage: check-repo.sh [commit-message-file]
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

expected_name="zn920904"
expected_email="72360602+zn920904@users.noreply.github.com"
failed=0
fail() { printf 'FAIL  %s\n' "$1"; failed=1; }

# git var reports the identity a commit would really use, including environment overrides.
for who in AUTHOR COMMITTER; do
  [ -n "${GITHUB_ACTIONS:-}" ] && break # nobody commits there
  ident="$(git var "GIT_${who}_IDENT" 2>/dev/null)"
  case "$ident" in
    "$expected_name <$expected_email> "*) ;;
    *) fail "$who identity is not the expected no-reply identity" ;;
  esac
done

files="$(git -c core.quotePath=false ls-files --cached)"
bad="$(printf '%s\n' "$files" \
  | grep -iE '(^|/)\.env($|\.)|\.(pem|p12|key)$|(credentials|accesskeys)[^/]*\.csv$|(^|/)\.aws/' \
  | grep -vE '(^|/)\.env\.(example|test)$')"
[ -n "$bad" ] && fail "secret-like files are tracked:
$bad"

# Images are allowed only as test fixtures or app assets.
bad="$(printf '%s\n' "$files" | grep -iE '\.(png|jpe?g|heic|gif|webp|tiff?)$' \
  | grep -vE '(^|/)(fixtures|public)/')"
[ -n "$bad" ] && fail "images outside fixtures/ or public/:
$bad"

# Bracketed letters keep these patterns from matching this file.
patterns='/[U]sers/[A-Za-z0-9._-]+
(A[K]IA|A[S]IA)[0-9A-Z]{16}
A[B]SK[A-Za-z0-9+/=]{20,}
gh[pousr]_[A-Za-z0-9]{30,}
github_[p]at_[A-Za-z0-9_]{30,}
sk-[a]nt-[A-Za-z0-9_-]{20,}
xox[abpr]-[A-Za-z0-9-]{10,}
BEGIN [A-Z ]*PRIVATE [K]EY
aws_secret_access_[k]ey[[:space:]"]*[=:][[:space:]"]*[A-Za-z0-9/+]{40}
(^|[^A-Za-z])([L]esson|[B]ootcamp|[T]utorial|[C]oursework)s?([^A-Za-z]|$)'
while IFS= read -r p; do
  # Print locations only, so a secret is not copied into the terminal.
  hits="$(git grep --cached -IinE -e "$p" | cut -d: -f1,2)"
  [ -n "$hits" ] && fail "forbidden pattern found at:
$hits"
  if [ $# -gt 0 ] && grep -qiE -e "$p" "$1"; then fail "forbidden pattern in the commit message"; fi
done <<EOF
$patterns
EOF

denylist="$(git rev-parse --git-path info/denylist)"
if [ -s "$denylist" ]; then
  while IFS= read -r word || [ -n "$word" ]; do
    [ -z "$word" ] && continue
    hits="$(git grep --cached -IinF -e "$word" | cut -d: -f1,2)"
    [ -n "$hits" ] && fail "denylisted text found at:
$hits"
    printf '%s\n' "$files" | grep -qiF -e "$word" && fail "denylisted text in a file name"
    if [ $# -gt 0 ] && grep -qiF -e "$word" "$1"; then fail "denylisted text in the commit message"; fi
  done < "$denylist"
elif [ -z "${GITHUB_ACTIONS:-}" ]; then # the list is personal, so it is on the laptop only
  fail "$denylist is missing or empty; add personal strings, one per line"
fi

[ "$failed" -eq 0 ] && echo "OK    repository checks passed"
exit "$failed"
