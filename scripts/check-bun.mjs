// Older Bun versions treat `bun lint --no-script` as another call to the lint script.
const minimum = (await Bun.file(new URL('../.bun-version', import.meta.url)).text()).trim();
if (Bun.semver.order(Bun.version, minimum) < 0) {
  console.error(`Use Bun ${minimum} or later. This command runs Bun ${Bun.version}.`);
  process.exit(1);
}
