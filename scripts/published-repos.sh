#!/bin/sh
# Copy the apt and dnf repositories GitHub Pages serves now into a new site,
# byte for byte, so the landing page can be published again without signing
# them again (docs/releasing.md#the-landing-page):
#
#   scripts/published-repos.sh <url> <site>
#
# <url> is where the site is served, as https://skint007.github.io/wikistow.
# <site> must not exist yet. Prints the version the repositories hold, as
# 0.36.0-1. The files are the ones scripts/package-repos.sh writes, under the
# names it gives them. Nothing here checks a signature: the workflow's check
# job installs from the copy with apt and dnf, which do.
set -eu
url=${1%/}
site=$2
mkdir "$site"
site=$(cd "$site" && pwd)

get() {
  mkdir -p "$site/$(dirname "$1")"
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 10 -o "$site/$1" "$url/$1"
}

index=apt/dists/stable/main/binary-amd64/Packages
for file in wikistow.asc wikistow.sources wikistow.repo \
  apt/dists/stable/InRelease apt/dists/stable/Release apt/dists/stable/Release.gpg \
  "$index" "$index.gz" rpm/repodata/repomd.xml rpm/repodata/repomd.xml.asc; do
  get "$file"
done

# The one .deb the index names, and its version, which the .rpm shares.
deb=$(sed -n 's/^Filename: //p' "$site/$index")
version=$(sed -n 's/^Version: //p' "$site/$index")
case "$deb$version" in
  '' | *[!A-Za-z0-9._/~+-]*)
    echo "$url/$index doesn't name one package" >&2
    exit 1
    ;;
esac
get "apt/$deb"
get "rpm/wikistow-desktop-$version.x86_64.rpm"

# The indexes repomd.xml names.
grep -o 'href="repodata/[A-Za-z0-9._-]*"' "$site/rpm/repodata/repomd.xml" | cut -d'"' -f2 |
  while read -r file; do
    get "rpm/$file"
  done

echo "$version"
