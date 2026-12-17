#!/usr/bin/env bash
# Builds dist/edge-mcp-platform.zip: the whole skill in one top-level folder, ready to upload as a claude.ai skill
# (Settings > Capabilities > Skills > Upload skill).
#
# claude.ai and the Skills API accept exactly one SKILL.md per upload, so the package flattens each sub-workflow
# workflows/<cmd>/SKILL.md into workflows/<cmd>.md and rewrites the links to match. The repository keeps the
# workflow-blueprint layout. The worked example is left out: it stays in this repository.
set -euo pipefail
cd "$(dirname "$0")/.."
name=edge-mcp-platform
out=dist/$name
rm -rf "$out" "dist/$name.zip"
mkdir -p "$out/workflows"
cp -R SKILL.md RUNBOOK.md template.json reference "$out/"

for dir in workflows/*/; do
  cmd=$(basename "$dir")
  perl -pe '
    s{\]\(\.\./\.\./}{](../}g;                              # ../../SKILL.md, ../../reference/ -> one level up
    s{\[\.\./([a-z-]+)/SKILL\.md\]\(\.\./\1/SKILL\.md\)}{[$1.md]($1.md)}g;
    s{\]\(\.\./([a-z-]+)/SKILL\.md\)}{]($1.md)}g;
  ' "$dir/SKILL.md" > "$out/workflows/$cmd.md"
done

perl -pi -e '
  s{\[([a-z-]+)/SKILL\.md\]\(workflows/\1/SKILL\.md\)}{[$1.md](workflows/$1.md)}g;
  s{\[example/mcp-platform/\]\(example/mcp-platform/\)}{`example/mcp-platform/` in the skill'"'"'s source repository}g;
' "$out/SKILL.md"
perl -pi -e 's{"workflows/([a-z-]+)/SKILL\.md"}{"workflows/$1.md"}g' "$out/template.json"

# Every SKILL.md other than the root one would make the upload fail.
extra=$(find "$out" -name SKILL.md ! -path "$out/SKILL.md")
[ -z "$extra" ] || { echo "nested SKILL.md left: $extra" >&2; exit 1; }
# Every relative link must point at a file in the package.
fail=0
while IFS= read -r f; do
  while IFS= read -r link; do
    target="$(dirname "$f")/${link%%#*}"
    [ -e "$target" ] || { echo "broken link in ${f#dist/}: $link" >&2; fail=1; }
  done < <(grep -oE '\]\([^)#][^)]*\)' "$f" | sed -E 's/^\]\((.*)\)$/\1/' | grep -vE '^(https?:|mailto:)')
done < <(find "$out" -name '*.md')
[ "$fail" = 0 ] || exit 1

(cd dist && zip -qr "$name.zip" "$name" -x '*.DS_Store')
echo "dist/$name.zip"
