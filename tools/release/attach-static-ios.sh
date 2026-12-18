#!/usr/bin/env bash
# Attach only already-promoted, inventoried bytes to a GitHub Release.
set -euo pipefail
mode="${1:?required or legacy-ok}"
tag="${2:?release tag}"
root="${3:?promoted Apple directory}"
[[ "$mode" == required || "$mode" == legacy-ok ]]
zip=BotaAppSDK.xcframework.zip
sidecar="$zip.sha256"
if [[ "$mode" == legacy-ok && ! -e "$root/$zip" && ! -e "$root/$sidecar" ]]; then
  # Historical recovery inputs predate the standalone binary.
  exit 0
fi
test -s "$root/$zip"
test -s "$root/$sidecar"
digest="$(sha256sum "$root/$zip" | cut -d ' ' -f 1)"
# Enforce a single normalized sidecar entry (no arbitrary paths).
cmp "$root/$sidecar" <(printf '%s  %s\n' "$digest" "$zip")

temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
names="$(gh release view "$tag" --json assets --jq '.assets[].name')"
missing=()
for name in "$zip" "$sidecar"; do
  if grep -Fxq "$name" <<<"$names"; then
    gh release download "$tag" --pattern "$name" --dir "$temp"
    cmp "$root/$name" "$temp/$name"
  else
    missing+=("$root/$name")
  fi
done
# Do not use --clobber. Validate all existing files before adding any missing ones.
if (( ${#missing[@]} > 0 )); then
  gh release upload "$tag" "${missing[@]}"
  for file in "${missing[@]}"; do
    name="${file##*/}"
    gh release download "$tag" --pattern "$name" --dir "$temp"
    cmp "$file" "$temp/$name"
  done
fi
