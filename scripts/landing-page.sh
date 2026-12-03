#!/bin/sh
# Put the landing page (landing/, docs/releasing.md#the-landing-page) into
# the site GitHub Pages serves, beside the apt and dnf repositories that
# scripts/package-repos.sh built there:
#
#   scripts/landing-page.sh <site> <version>
#
# <site> is that built site, or a folder that doesn't exist yet, to look at
# the page alone. <version> is the stable release the page names, such as
# 0.36.0, in place of each @VERSION@ in landing/index.html.
set -eu
landing=$(cd "$(dirname "$0")/../landing" && pwd)
site=$1
version=$2
if ! printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+'; then
  echo "$version isn't a stable release" >&2
  exit 1
fi

mkdir -p "$site"
# The repositories' files keep their addresses: installed systems read them.
for file in "$landing"/* "$landing"/.[!.]*; do
  name=${file##*/}
  if [ ! -e "$file" ]; then continue; fi
  if [ -e "$site/$name" ] || [ -L "$site/$name" ]; then
    echo "$site already has $name, which the page would replace" >&2
    exit 1
  fi
  cp -R "$file" "$site/$name"
done
sed "s/@VERSION@/$version/g" "$landing/index.html" > "$site/index.html"
if ! grep -q "v$version" "$site/index.html" || grep -q '@VERSION@' "$site/index.html"; then
  echo "landing/index.html doesn't name the release as v@VERSION@" >&2
  exit 1
fi

# The page loads nothing from another server. Its links may lead away; its
# pictures, fonts, styles and scripts may not.
away='(src|srcset)="[a-z]*:?//|url\(.?[a-z]*:?//|@import|rel="(stylesheet|preconnect|preload|dns-prefetch)"'
if grep -En "$away" "$site/index.html" >&2; then
  echo "landing/index.html loads from another server" >&2
  exit 1
fi
# And each file it does load is there: what a src or a url() names, and the
# icon.
grep -Eo '(src="|url\(|rel="icon" href=")[^"):]+["\)]' "$site/index.html" | sed -E 's/^(src="|url\(|rel="icon" href=")//; s/["\)]$//' | sort -u |
  while read -r file; do
    if [ ! -f "$site/$file" ]; then
      echo "landing/index.html loads $file, which landing/ doesn't have" >&2
      exit 1
    fi
  done
