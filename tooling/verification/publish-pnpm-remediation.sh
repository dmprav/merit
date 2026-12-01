#!/usr/bin/env bash
# Run only from a trusted checkout of the exact main commit audited by CI.
set -euo pipefail

output=$1
branch=chore/pnpm-security
ref=refs/heads/$branch
bot_email='41898282+github-actions[bot]@users.noreply.github.com'
pulls="repos/$GITHUB_REPOSITORY/pulls"
pr=$(gh api "$pulls?state=open&base=main&head=$GITHUB_REPOSITORY_OWNER:$branch" --jq '.[0].number // empty')
prior=$(git rev-parse --verify -q "refs/remotes/origin/$branch" || true)

body="$output/pr.md"
{
  echo '## Why'
  echo
  echo 'The scheduled dependency audit found advisories on `main`.'
  echo
  cat "$output/report.md"
  echo
  echo 'If GitHub requests approval, select **Approve workflows to run** to start verification.'
} > "$body"

if [[ -n "$prior" ]] && [[ -n "$(git log --format=%ae "HEAD..$prior" | grep -Fvx "$bot_email" || true)" ]]; then
  echo "The security branch contains maintainer commits. See the audit summary before refreshing it." >&2
  exit 1
fi

# A failed publication must never leave a partial update marked ready.
if [[ -n "$pr" && ( "$AUDIT_STATUS" == blocked || ! -s "$output/dependencies.patch" ) ]]; then
  is_draft=$(gh pr view "$pr" --json isDraft --jq .isDraft)
  if [[ "$is_draft" != true ]]; then
    gh pr ready "$pr" --undo
  fi
fi

if [[ ! -s "$output/dependencies.patch" ]]; then
  if [[ -n "$pr" ]]; then
    gh pr edit "$pr" --body-file "$body"
  fi
  echo 'The audit found advisories but produced no dependency changes. See the audit summary.' >&2
  exit 1
fi

# The artifact originates in the read-only job. Limit the write job to dependency
# files, and never execute package scripts or hooks from the resulting tree.
git apply --index --include=package.json --include='*/package.json' \
  --include=pnpm-lock.yaml --include=pnpm-workspace.yaml "$output/dependencies.patch"
if git diff --cached --quiet; then
  echo 'The remediation patch contained no dependency changes.' >&2
  exit 1
fi

git config user.name 'github-actions[bot]'
git config user.email "$bot_email"
git config core.hooksPath /dev/null
gh auth setup-git

write_record() {
  local record="verifications/$pr.md"
  {
    echo '# Verification record'
    echo
    echo '## Checks run'
    echo
    sed -e 's/^/> /' -e 's/^> $/>/' "$output/report.md"
    echo
    echo '## Could not verify'
    echo
    if [[ "$AUDIT_STATUS" == blocked ]]; then
      echo 'The remediation stopped with the unresolved findings listed above.'
    else
      echo 'None.'
    fi
    echo
    echo '## Did not verify'
    echo
    echo 'None.'
    echo
    echo '## Dismissed review findings'
    echo
    echo 'None.'
  } > "$record"
  git add -- "$record"
}

if [[ -n "$pr" ]]; then
  write_record
fi

# Rebuild from the audited main revision. A second run with the same result
# preserves the PR head and its checks; a concurrent push fails the lease.
if [[ -z "$prior" ]] || ! git diff --cached --quiet "$prior"; then
  git commit -m 'fix(deps): remediate pnpm advisories'
  git push --force-with-lease="$ref:$prior" origin "HEAD:$ref"
else
  # Resume from this commit if an earlier run published the branch but not its PR.
  git reset --soft "$prior"
fi

if [[ -z "$pr" ]]; then
  url=$(gh pr create --base main --head "$branch" --draft \
    --title 'fix(deps): remediate pnpm advisories' --body-file "$body")
  pr=${url##*/}
  [[ "$pr" =~ ^[0-9]+$ ]]
  write_record
  git commit -m 'docs: record pnpm security verification'
  git push origin "HEAD:$ref"
else
  gh pr edit "$pr" --body-file "$body"
fi

if [[ "$AUDIT_STATUS" == blocked ]]; then
  exit 1
fi
is_draft=$(gh pr view "$pr" --json isDraft --jq .isDraft)
if [[ "$is_draft" == true ]]; then
  gh pr ready "$pr"
fi
