#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
source_ref=${1:?Pass the source commit}
source_branch=${2:-dev-dual-webgl-backend-refactor}
source_path=src/simulation/flip/FlipSolver3D.ts
english_ref=refs/heads/english
revision=$(git rev-parse --verify --end-of-options "${source_ref}^{commit}")
scratch=$(mktemp -d "${TMPDIR:-/tmp}/aimimi-english.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

current_source() {
  git ls-remote --exit-code origin "refs/heads/$source_branch" | cut -f1
}

source_tip=$(current_source)
if [[ $source_tip != "$revision" ]]; then
  echo 'Skipped because the development branch points to a different commit.'
  exit 0
fi

english_remote=$(git ls-remote origin "$english_ref")
if [[ -n $english_remote ]]; then
  git fetch --no-tags origin "$english_ref"
  previous=$(git rev-parse FETCH_HEAD)
  previous_source=$(git show -s --format='%(trailers:key=Source-Commit,valueonly)' "$previous")
  if [[ ! $previous_source =~ ^[0-9a-f]{40}$ ]] || ! git merge-base --is-ancestor "$previous_source" "$revision"; then
    echo 'The existing english branch has no matching generated history.' >&2
    exit 1
  fi
fi

node "$script_dir/build.mjs" --ref "$revision" --english-source "$scratch/FlipSolver3D.ts"
mode=$(git ls-tree "$revision" -- "$source_path" | cut -d ' ' -f1)
blob=$(git hash-object -w -- "$scratch/FlipSolver3D.ts")

# Build a complete tree from the source commit and replace just the verified file.
export GIT_INDEX_FILE="$scratch/index"
git read-tree "$revision"
git update-index --cacheinfo "$mode,$blob,$source_path"
tree=$(git write-tree)
changed=$(git diff-tree --no-commit-id --name-only -r "$revision" "$tree")
if [[ -n $changed && $changed != "$source_path" ]]; then
  echo 'Generated tree changed a path outside the translation scope.' >&2
  exit 1
fi

parents=(-p "$revision")
if [[ -n ${previous:-} ]]; then
  if [[ $previous_source == "$revision" ]]; then
    if [[ $(git rev-parse "$previous^{tree}") != "$tree" ]]; then
      echo 'The existing English snapshot for this commit has a different tree.' >&2
      exit 1
    fi
    echo 'The English snapshot for this commit is already published.'
    exit 0
  fi
  parents=(-p "$previous" -p "$revision")
fi

source_tip=$(current_source)
if [[ $source_tip != "$revision" ]]; then
  echo 'Skipped because a newer source commit was pushed during generation.'
  exit 0
fi

generated=$(printf 'docs: Generate English FLIP comments\n\nSource-Commit: %s\n' "$revision" | \
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit-tree "$tree" "${parents[@]}")
git push origin "$generated:$english_ref"
