#!/usr/bin/env bash
# Build the images of one release from the current commit, all with the same version and commit.
#
#   scripts/build-images.sh [options for docker build, such as --platform or --pull]
#
# The version is the one in package.json. The images are named as docker-compose.prod.yml expects
# them: $ISEKAI_IMAGE_PREFIX/isekai-<service>:<version>. Nothing is pushed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

prefix=${ISEKAI_IMAGE_PREFIX:-ghcr.io/isekai-sh}
services=(backend frontend publisher)
commit_label=org.opencontainers.image.revision

fail() {
  echo "build-images: $*" >&2
  exit 1
}

changes=$(git status --porcelain)
[[ -z $changes ]] || fail "commit or remove these changes first, the images must match a commit:
$changes"

version=$(sed -n 's/^  "version": "\([0-9A-Za-z.-]*\)",$/\1/p' package.json)
[[ -n $version ]] || fail 'no version in package.json'
commit=$(git rev-parse HEAD)
commit_date=$(git show --no-patch --format=%cI HEAD)

# A version that is already released stays what it is
tagged=$(git rev-parse --quiet --verify "refs/tags/v$version^{commit}" || true)
[[ -z $tagged || $tagged == "$commit" ]] ||
  fail "v$version is already the tag of ${tagged:0:12}, raise the version in package.json"

ids=$(mktemp -d)
trap 'rm -rf "$ids"' EXIT

for service in "${services[@]}"; do
  echo "Building isekai-$service $version (${commit:0:12})"
  # The context is the commit itself, so files that git ignores cannot get into an image
  git archive "$commit" | docker build "$@" \
    --file "apps/isekai-$service/Dockerfile" \
    --build-arg VERSION="$version" \
    --build-arg BUILD_DATE="$commit_date" \
    --build-arg VCS_REF="$commit" \
    --iidfile "$ids/$service" \
    -
done

# Name them only now: a build that fails halfway leaves no mixed release
for service in "${services[@]}"; do
  id=$(<"$ids/$service")
  built=$(docker image inspect --format "{{index .Config.Labels \"$commit_label\"}}" "$id")
  [[ $built == "$commit" ]] || fail "isekai-$service says it is from commit '$built', not $commit"
  docker tag "$id" "$prefix/isekai-$service:$version"
done

echo "Built from $commit:"
printf "  $prefix/isekai-%s:$version\n" "${services[@]}"
echo "Run them with ISEKAI_VERSION=$version in .env"
