#!/bin/sh
# Use the same Bun for installation, builds, and child commands. Older build
# images can exit from bunx before the bun package starts its native binary.
set -eu

root=$(CDPATH="" cd "$(dirname "$0")/.." && pwd)
version=$(cat "$root/.bun-version")
if [ "$(bun --version)" = "$version" ]; then
  exec bun "$@"
fi

# Install only the pinned native package, outside the workspace dependency graph.
platform=$(bun -e '
  const arch = process.arch === "arm64" ? "aarch64" : process.arch;
  const musl = process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
  console.log(process.platform + "-" + arch + (musl ? "-musl" : ""));
')
package="@oven/bun-$platform"
dir="$root/.cache/preview-bun/$version/$platform"
bin="$dir/node_modules/$package/bin"
if [ ! -x "$bin/bun" ]; then
  mkdir -p "$dir"
  printf '%s\n' '{"private":true}' > "$dir/package.json"
  (cd "$dir" && bun install --ignore-scripts --no-save "$package@$version")
  ln -sf bun "$bin/bunx"
fi
export PATH="$bin:$PATH"
if [ "$("$bin/bun" --version)" != "$version" ]; then
  echo "Expected Bun $version in $bin" >&2
  exit 1
fi
exec "$bin/bun" "$@"
