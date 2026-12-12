#!/usr/bin/env bash
# Publish the current package.json version as a GitHub Release with the packed tarball attached.
# Consumers install the release asset by URL (public, no token, integrity-pinned in their lockfile):
#   npm i https://github.com/faridonfire/feedback-widget/releases/download/vX.Y.Z/faridonfire-feedback-widget-X.Y.Z.tgz
# Usage: bump "version" in package.json (npm version minor --no-git-tag-version), commit, then npm run release.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./package.json").version')
tag="v$version"
tgz="faridonfire-feedback-widget-$version.tgz"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "release: commit your changes first (the tag must match what is built)" >&2; exit 1
fi
if gh release view "$tag" >/dev/null 2>&1; then
  echo "release: $tag already exists; bump the version in package.json" >&2; exit 1
fi

pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
rm -rf dist "$tgz"
pnpm build
npm pack --ignore-scripts >/dev/null
tar -tzf "$tgz" | grep -q 'package/dist/index.d.ts'

git tag -a "$tag" -m "$tag" 2>/dev/null || [ "$(git rev-parse "$tag^{commit}")" = "$(git rev-parse HEAD)" ]
git push origin "$tag"
gh release create "$tag" "$tgz" --verify-tag --title "$tag" --notes "Install: \`npm i https://github.com/faridonfire/feedback-widget/releases/download/$tag/$tgz\`"
rm -f "$tgz"
echo "released $tag"
