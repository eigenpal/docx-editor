// tsup.config.ts
import { defineConfig } from "tsup";

// ../../scripts/build-declarations.mjs
import { existsSync as existsSync3, mkdtempSync, readFileSync as readFileSync2, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname as dirname4, isAbsolute as isAbsolute2, join as join4, relative as relative2, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { rollup } from "rollup";
import dts from "rollup-plugin-dts";

// ../../scripts/declaration-options.mjs
import { dirname as dirname3, join as join3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import ts from "typescript";

// ../../scripts/lib/declaration-files.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}
function declarationCandidates(target) {
  const match = /(?:\.d)?\.(m|c)?(?:ts|tsx|js|jsx)$/.exec(target);
  if (!match) return [`${target}.d.ts`, join(target, "index.d.ts")];
  return [`${target.slice(0, match.index)}.d.${match[1] ?? ""}ts`];
}
function absolutePaths(paths, base) {
  return Object.fromEntries(
    Object.entries(paths).map(([specifier, targets]) => [
      specifier,
      targets.map((target) => isAbsolute(target) ? target : resolve(base, target))
    ])
  );
}
function defaultTypeRoots(dir) {
  const roots = [];
  for (let current = resolve(dir); ; current = dirname(current)) {
    const candidate = join(current, "node_modules", "@types");
    if (existsSync(candidate)) roots.push(candidate);
    if (dirname(current) === current) return roots;
  }
}
function emitOptions(packageDir, rootDir, outDir) {
  return {
    typeRoots: defaultTypeRoots(packageDir),
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    declarationMap: false,
    // A type error anywhere in the program fails the build, not only an error the
    // declaration emitter itself reports.
    noEmitOnError: true,
    rootDir,
    outDir,
    incremental: false,
    composite: false
  };
}
function typescript7Compiler(packageDir) {
  const manifest2 = createRequire(join(packageDir, "package.json")).resolve(
    "typescript7/package.json"
  );
  return join(dirname(manifest2), "bin", "tsc");
}
function runTypeScript7(packageDir, tsconfigPath) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      [typescript7Compiler(packageDir), "-p", tsconfigPath, "--pretty", "false"],
      { cwd: packageDir }
    );
    const output = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      if (status === 0) return resolvePromise();
      reject(
        new Error(
          `Declaration emit failed for ${relative(process.cwd(), packageDir) || "."}:
` + Buffer.concat(output).toString("utf8")
        )
      );
    });
  });
}
function packageDocumentationOf(source) {
  for (let start = source.indexOf("/**"); start >= 0; start = source.indexOf("/**", start + 3)) {
    const end = source.indexOf("*/", start + 3);
    if (end < 0) return null;
    const comment = source.slice(start, end + 2);
    if (comment.includes("@packageDocumentation")) return comment;
    start = end - 1;
  }
  return null;
}

// ../../scripts/check-built-siblings.mjs
import { existsSync as existsSync2, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname as dirname2, join as join2 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
var __injected_import_meta_url__ = "file:///Users/jedrzejblaszyk/t3-worktrees/docx-editor/t3-bd2b6b38-79d098731eea1639/scripts/check-built-siblings.mjs";
var packages = join2(dirname2(fileURLToPath(__injected_import_meta_url__)), "..", "packages");
var manifest = (dir) => JSON.parse(readFileSync(join2(dir, "package.json"), "utf8"));
function workspace() {
  const byName = /* @__PURE__ */ new Map();
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    const dir = join2(packages, entry.name);
    if (entry.isDirectory() && existsSync2(join2(dir, "package.json")))
      byName.set(manifest(dir).name, dir);
  }
  return byName;
}
function siblingsOf(dir, byName = workspace()) {
  const found = /* @__PURE__ */ new Map();
  const visit = (current) => {
    const { dependencies = {}, peerDependencies = {} } = manifest(current);
    for (const name of Object.keys({ ...dependencies, ...peerDependencies })) {
      const sibling = byName.get(name);
      if (!sibling || found.has(name)) continue;
      found.set(name, sibling);
      visit(sibling);
    }
  };
  visit(dir);
  return found;
}
function mtimes(dir, test) {
  const times = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      const path = join2(current, entry.name);
      if (entry.isDirectory()) {
        times.push(statSync(path).mtimeMs);
        walk(path);
      } else if (test(entry.name)) times.push(statSync(path).mtimeMs);
    }
  };
  if (existsSync2(dir)) walk(dir);
  return times;
}
function staleness(name, dir) {
  const built = mtimes(join2(dir, "dist"), (file) => file.endsWith(".d.ts"));
  if (built.length === 0) return `${name} has no built declarations`;
  const inputs = [
    ...mtimes(
      join2(dir, "src"),
      (file) => /\.(tsx?|vue|json)$/.test(file) && !/\.test\./.test(file)
    ),
    ...readdirSync(dir).filter((file) => /^(package|tsconfig.*|en)\.json$/.test(file)).map((file) => statSync(join2(dir, file)).mtimeMs)
  ];
  const oldestBuilt = built.reduce((a, b) => Math.min(a, b));
  const newestInput = inputs.reduce((a, b) => Math.max(a, b), 0);
  return newestInput > oldestBuilt ? `${name}'s built declarations are older than its source` : null;
}
if (process.argv[1] && __injected_import_meta_url__ === pathToFileURL(realpathSync(process.argv[1])).href) {
  const problems = [...siblingsOf(process.cwd())].map(([name, dir]) => staleness(name, dir)).filter(Boolean);
  if (problems.length > 0) {
    console.error(
      `${problems.join("; ")}. This package's declarations read them. Run \`bun run build:packages\`, or build those packages first.`
    );
    process.exit(1);
  }
}

// ../../scripts/declaration-options.mjs
function declarationCompilerOptions(configUrl, extra = {}) {
  const file = join3(dirname3(fileURLToPath2(configUrl)), "tsconfig.json");
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, dirname3(file));
  const siblings = siblingsOf(dirname3(file));
  const paths = Object.fromEntries(
    Object.entries(options.paths ?? {}).filter(
      ([specifier]) => !siblings.has(packageName(specifier))
    )
  );
  return { ...extra, paths, pathsBase: options.pathsBasePath ?? dirname3(file) };
}

// ../../scripts/build-declarations.mjs
function declarationExtensions(manifest2) {
  return manifest2.type === "module" ? [".d.ts", ".d.cts"] : [".d.ts", ".d.mts"];
}
function entryMap(entry) {
  if (!Array.isArray(entry)) return entry;
  return Object.fromEntries(
    entry.map((source) => [source.replace(/^src\//, "").replace(/\.[cm]?tsx?$/, ""), source])
  );
}
var JSON_MODULE = ".json.d.ts";
var IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
function jsonType(value, indent = "", siblingKeys = []) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const objects = value.filter(
      (item) => item && typeof item === "object" && !Array.isArray(item)
    );
    const keys = [...new Set(objects.flatMap((item) => Object.keys(item)))];
    const elements = [
      ...new Set(
        value.map(
          (item) => objects.includes(item) ? jsonType(item, indent, keys) : jsonType(item, indent)
        )
      )
    ];
    if (elements.length === 0) return "never[]";
    return elements.length === 1 ? `${elements[0]}[]` : `(${elements.join(" | ")})[]`;
  }
  if (typeof value === "object") {
    const inner = `${indent}    `;
    const label = (key) => IDENTIFIER.test(key) ? key : JSON.stringify(key);
    const keys = siblingKeys.length > 0 ? siblingKeys : Object.keys(value);
    const members = keys.map(
      (key) => Object.hasOwn(value, key) ? `${inner}${label(key)}: ${jsonType(value[key], inner)};` : `${inner}${label(key)}?: undefined;`
    );
    return members.length === 0 ? "{}" : `{
${members.join("\n")}
${indent}}`;
  }
  return typeof value;
}
function typesCondition(target) {
  if (typeof target !== "object" || target === null) return void 0;
  if (typeof target.types === "string") return target.types;
  for (const value of Object.values(target)) {
    const found = typesCondition(value);
    if (found) return found;
  }
  return void 0;
}
function packageDirectory(name, fromDir) {
  for (let dir = resolve2(fromDir); ; dir = dirname4(dir)) {
    const candidate = join4(dir, "node_modules", name);
    if (existsSync3(join4(candidate, "package.json"))) return candidate;
    if (dirname4(dir) === dir) throw new Error(`${name} is not installed.`);
  }
}
function publishedDeclaration(specifier, fromDir) {
  const name = packageName(specifier);
  const directory = packageDirectory(name, fromDir);
  const manifest2 = JSON.parse(readFileSync2(join4(directory, "package.json"), "utf8"));
  const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;
  const map = manifest2.exports && typeof manifest2.exports === "object" ? manifest2.exports : {};
  const subpaths = Object.keys(map).some((key) => key.startsWith("."));
  const target = subpaths ? map[subpath] : subpath === "." ? map : void 0;
  const declared = typesCondition(target) ?? (subpath === "." ? manifest2.types ?? manifest2.typings : void 0);
  if (typeof declared !== "string")
    throw new Error(`${specifier} publishes no declaration file to inline.`);
  const file = resolve2(directory, declared);
  if (!existsSync3(file))
    throw new Error(`${specifier} declares ${declared}, which is not built. Build ${name} first.`);
  return file;
}
function declarationResolver(packageDir, outDir, manifest2, selfImports = []) {
  const declared = /* @__PURE__ */ new Set([
    ...Object.keys(manifest2.dependencies ?? {}),
    ...Object.keys(manifest2.peerDependencies ?? {})
  ]);
  const emitRoot = join4(outDir, "emit");
  return {
    name: "package-declaration-resolver",
    resolveId(source, importer) {
      if (source.startsWith(".") && source.endsWith(".json") && importer) {
        if (relative2(emitRoot, importer).startsWith(".."))
          throw new Error(`${importer} imports ${source}, which cannot be inlined.`);
        const json = resolve2(packageDir, relative2(emitRoot, dirname4(importer)), source);
        if (!existsSync3(json)) throw new Error(`Cannot resolve ${source} from ${importer}.`);
        return `${json.slice(0, -".json".length)}${JSON_MODULE}`;
      }
      if (source.startsWith(".") && importer) {
        const target = resolve2(dirname4(importer), source);
        for (const candidate of declarationCandidates(target)) {
          if (existsSync3(candidate)) return candidate;
        }
        throw new Error(`Cannot resolve ${source} from ${relative2(outDir, importer)}.`);
      }
      if (!isAbsolute2(source)) {
        const name = packageName(source);
        if (name === manifest2.name) {
          if (selfImports.includes(source)) return { id: source, external: true };
          throw new Error(`The declarations import their own package through ${source}.`);
        }
        if (declared.has(name) || isBuiltin(source)) return { id: source, external: true };
        try {
          return publishedDeclaration(source, packageDir);
        } catch (error) {
          throw new Error(
            `The declarations of ${manifest2.name} import ${source}, which is not a dependency or peer dependency, and its types cannot be inlined: ${error.message} Declare it as a dependency or peer dependency.`
          );
        }
      }
      return null;
    },
    load(id) {
      if (!id.endsWith(JSON_MODULE)) return null;
      const json = `${id.slice(0, -JSON_MODULE.length)}.json`;
      const type = jsonType(JSON.parse(readFileSync2(json, "utf8")));
      const name = `${basename(json, ".json").replace(/[^A-Za-z0-9]+(.)?/g, (_, c = "") => c.toUpperCase())}Json`;
      return `declare const ${name}: ${type};
export default ${name};
`;
    }
  };
}
async function buildDeclarations(configUrl, options) {
  const packageDir = dirname4(fileURLToPath3(configUrl));
  const manifest2 = JSON.parse(readFileSync2(join4(packageDir, "package.json"), "utf8"));
  const entries = entryMap(options.entry);
  const extensions = declarationExtensions(manifest2);
  const dist = resolve2(packageDir, options.outDir ?? "dist");
  const outDir = mkdtempSync(join4(tmpdir(), "docx-declarations-"));
  try {
    const { paths, pathsBase, ...extra } = declarationCompilerOptions(
      configUrl,
      options.compilerOptions
    );
    const tsconfig = join4(outDir, "tsconfig.json");
    writeFileSync(
      tsconfig,
      JSON.stringify({
        extends: join4(packageDir, "tsconfig.json"),
        // Rooted at the entries: tests and sources no entry reaches stay out. Ambient
        // declarations are not reached by any import, so the config names them.
        files: [...Object.values(entries), ...options.ambient ?? []].map(
          (source) => resolve2(packageDir, source)
        ),
        include: [],
        compilerOptions: {
          ...extra,
          paths: absolutePaths(paths, pathsBase),
          ...emitOptions(packageDir, packageDir, join4(outDir, "emit"))
        }
      })
    );
    await runTypeScript7(packageDir, tsconfig);
    const emitted = (source) => join4(outDir, "emit", relative2(packageDir, resolve2(packageDir, source))).replace(
      /\.([cm]?)tsx?$/,
      ".d.$1ts"
    );
    const packageDocs = new Map(
      Object.entries(entries).map(([name, source]) => [
        name,
        packageDocumentationOf(readFileSync2(resolve2(packageDir, source), "utf8"))
      ])
    );
    const bundle = await rollup({
      input: Object.fromEntries(
        Object.entries(entries).map(([name, source]) => [name, emitted(source)])
      ),
      plugins: [declarationResolver(packageDir, outDir, manifest2, options.selfImports), dts()]
    });
    try {
      for (const extension of extensions) {
        await bundle.write({
          dir: dist,
          format: "es",
          // API Extractor reads the first doc comment of an entry as the package's own.
          banner: (chunk) => [options.banner, chunk.isEntry ? packageDocs.get(chunk.name) : null].filter(Boolean).join("\n"),
          entryFileNames: `[name]${extension}`,
          // A chunk takes its name from its first module, `types.d.ts`, so drop the `.d`.
          chunkFileNames: (chunk) => `${chunk.name.replace(/\.d$/, "")}-[hash]${extension}`
        });
      }
    } finally {
      await bundle.close();
    }
    const missing = Object.keys(entries).filter(
      (name) => !extensions.every((extension) => existsSync3(join4(dist, `${name}${extension}`)))
    );
    if (missing.length > 0)
      throw new Error(`No declarations written for ${missing.join(", ")} in ${manifest2.name}.`);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}
function withDeclarations(configUrl, config) {
  return (cli = {}) => {
    const wrap = ({ declarations = {}, ...options }) => {
      if (cli.dts === false) return { ...options, dts: false };
      const outDir = cli.outDir ? resolve2(process.cwd(), cli.outDir) : options.outDir;
      const previous = options.onSuccess;
      if (typeof previous === "string")
        throw new Error("withDeclarations needs `onSuccess` as a function, not a command.");
      return {
        ...options,
        dts: false,
        onSuccess: async () => {
          await previous?.();
          const programs = Array.isArray(declarations) ? declarations : [{ ...declarations, entry: options.entry }];
          for (const program of programs) {
            await buildDeclarations(configUrl, { ...program, outDir });
          }
        }
      };
    };
    return Array.isArray(config) ? config.map(wrap) : wrap(config);
  };
}

// tsup.config.ts
var __injected_import_meta_url__2 = "file:///Users/jedrzejblaszyk/t3-worktrees/docx-editor/t3-bd2b6b38-79d098731eea1639/packages/react/tsup.config.ts";
var tsup_config_default = defineConfig(
  withDeclarations(__injected_import_meta_url__2, {
    entry: {
      index: "src/index.ts"
    },
    // The adapter runs in the browser. tsup's default platform is `node`, which
    // resolves bundled deps through their `node` export condition — fflate then
    // brings its worker_threads loader, whose `createRequire("/")` runs at module
    // top level and throws in a browser (`createRequire is not a function`), so
    // the demo died before first paint. `browser` picks fflate's browser build,
    // exactly what the Vite-built vue adapter already ships; the CJS output stays
    // SSR-safe because fflate touches Worker/Blob only inside its async APIs,
    // which the editor never calls.
    //
    // fflate reaches this bundle transitively, through the contract package below.
    // It is listed in this package's devDependencies only because the tests build
    // DOCX fixtures with it; tsup externalizes `dependencies`/`peerDependencies`
    // and bundles everything else, so moving that entry into `dependencies` would
    // silently externalize fflate and change the published output. Leave it where
    // it is.
    platform: "browser",
    format: ["cjs", "esm"],
    splitting: false,
    sourcemap: false,
    clean: true,
    treeshake: true,
    minify: true,
    // `scripts/generate-third-party-notices.mjs` reads `dist/metafile-*.json` to
    // learn which third-party packages esbuild actually inlined into the shipped
    // bundles, and emits the attribution file for exactly those. Deriving it from
    // the real build output rather than from `dependencies` is what keeps the
    // notice honest when `external` below changes.
    metafile: true,
    // The engine stays external. It is a published package, and `@docx-editor.dev/pro`
    // imports it directly, so inlining a copy here would give a page running both
    // packages two engines: pro's modules would register against one instance while
    // the adapter painted from another.
    external: ["react", "react-dom"]
  })
);
export {
  tsup_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidHN1cC5jb25maWcudHMiLCAiLi4vLi4vc2NyaXB0cy9idWlsZC1kZWNsYXJhdGlvbnMubWpzIiwgIi4uLy4uL3NjcmlwdHMvZGVjbGFyYXRpb24tb3B0aW9ucy5tanMiLCAiLi4vLi4vc2NyaXB0cy9saWIvZGVjbGFyYXRpb24tZmlsZXMubWpzIiwgIi4uLy4uL3NjcmlwdHMvY2hlY2stYnVpbHQtc2libGluZ3MubWpzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJjb25zdCBfX2luamVjdGVkX2ZpbGVuYW1lX18gPSBcIi9Vc2Vycy9qZWRyemVqYmxhc3p5ay90My13b3JrdHJlZXMvZG9jeC1lZGl0b3IvdDMtYmQyYjZiMzgtNzlkMDk4NzMxZWVhMTYzOS9wYWNrYWdlcy9yZWFjdC90c3VwLmNvbmZpZy50c1wiO2NvbnN0IF9faW5qZWN0ZWRfZGlybmFtZV9fID0gXCIvVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2MzkvcGFja2FnZXMvcmVhY3RcIjtjb25zdCBfX2luamVjdGVkX2ltcG9ydF9tZXRhX3VybF9fID0gXCJmaWxlOi8vL1VzZXJzL2plZHJ6ZWpibGFzenlrL3QzLXdvcmt0cmVlcy9kb2N4LWVkaXRvci90My1iZDJiNmIzOC03OWQwOTg3MzFlZWExNjM5L3BhY2thZ2VzL3JlYWN0L3RzdXAuY29uZmlnLnRzXCI7aW1wb3J0IHsgZGVmaW5lQ29uZmlnIH0gZnJvbSAndHN1cCc7XG5pbXBvcnQgeyB3aXRoRGVjbGFyYXRpb25zIH0gZnJvbSAnLi4vLi4vc2NyaXB0cy9idWlsZC1kZWNsYXJhdGlvbnMubWpzJztcblxuZXhwb3J0IGRlZmF1bHQgZGVmaW5lQ29uZmlnKFxuICB3aXRoRGVjbGFyYXRpb25zKGltcG9ydC5tZXRhLnVybCwge1xuICAgIGVudHJ5OiB7XG4gICAgICBpbmRleDogJ3NyYy9pbmRleC50cycsXG4gICAgfSxcbiAgICAvLyBUaGUgYWRhcHRlciBydW5zIGluIHRoZSBicm93c2VyLiB0c3VwJ3MgZGVmYXVsdCBwbGF0Zm9ybSBpcyBgbm9kZWAsIHdoaWNoXG4gICAgLy8gcmVzb2x2ZXMgYnVuZGxlZCBkZXBzIHRocm91Z2ggdGhlaXIgYG5vZGVgIGV4cG9ydCBjb25kaXRpb24gXHUyMDE0IGZmbGF0ZSB0aGVuXG4gICAgLy8gYnJpbmdzIGl0cyB3b3JrZXJfdGhyZWFkcyBsb2FkZXIsIHdob3NlIGBjcmVhdGVSZXF1aXJlKFwiL1wiKWAgcnVucyBhdCBtb2R1bGVcbiAgICAvLyB0b3AgbGV2ZWwgYW5kIHRocm93cyBpbiBhIGJyb3dzZXIgKGBjcmVhdGVSZXF1aXJlIGlzIG5vdCBhIGZ1bmN0aW9uYCksIHNvXG4gICAgLy8gdGhlIGRlbW8gZGllZCBiZWZvcmUgZmlyc3QgcGFpbnQuIGBicm93c2VyYCBwaWNrcyBmZmxhdGUncyBicm93c2VyIGJ1aWxkLFxuICAgIC8vIGV4YWN0bHkgd2hhdCB0aGUgVml0ZS1idWlsdCB2dWUgYWRhcHRlciBhbHJlYWR5IHNoaXBzOyB0aGUgQ0pTIG91dHB1dCBzdGF5c1xuICAgIC8vIFNTUi1zYWZlIGJlY2F1c2UgZmZsYXRlIHRvdWNoZXMgV29ya2VyL0Jsb2Igb25seSBpbnNpZGUgaXRzIGFzeW5jIEFQSXMsXG4gICAgLy8gd2hpY2ggdGhlIGVkaXRvciBuZXZlciBjYWxscy5cbiAgICAvL1xuICAgIC8vIGZmbGF0ZSByZWFjaGVzIHRoaXMgYnVuZGxlIHRyYW5zaXRpdmVseSwgdGhyb3VnaCB0aGUgY29udHJhY3QgcGFja2FnZSBiZWxvdy5cbiAgICAvLyBJdCBpcyBsaXN0ZWQgaW4gdGhpcyBwYWNrYWdlJ3MgZGV2RGVwZW5kZW5jaWVzIG9ubHkgYmVjYXVzZSB0aGUgdGVzdHMgYnVpbGRcbiAgICAvLyBET0NYIGZpeHR1cmVzIHdpdGggaXQ7IHRzdXAgZXh0ZXJuYWxpemVzIGBkZXBlbmRlbmNpZXNgL2BwZWVyRGVwZW5kZW5jaWVzYFxuICAgIC8vIGFuZCBidW5kbGVzIGV2ZXJ5dGhpbmcgZWxzZSwgc28gbW92aW5nIHRoYXQgZW50cnkgaW50byBgZGVwZW5kZW5jaWVzYCB3b3VsZFxuICAgIC8vIHNpbGVudGx5IGV4dGVybmFsaXplIGZmbGF0ZSBhbmQgY2hhbmdlIHRoZSBwdWJsaXNoZWQgb3V0cHV0LiBMZWF2ZSBpdCB3aGVyZVxuICAgIC8vIGl0IGlzLlxuICAgIHBsYXRmb3JtOiAnYnJvd3NlcicsXG4gICAgZm9ybWF0OiBbJ2NqcycsICdlc20nXSxcbiAgICBzcGxpdHRpbmc6IGZhbHNlLFxuICAgIHNvdXJjZW1hcDogZmFsc2UsXG4gICAgY2xlYW46IHRydWUsXG4gICAgdHJlZXNoYWtlOiB0cnVlLFxuICAgIG1pbmlmeTogdHJ1ZSxcbiAgICAvLyBgc2NyaXB0cy9nZW5lcmF0ZS10aGlyZC1wYXJ0eS1ub3RpY2VzLm1qc2AgcmVhZHMgYGRpc3QvbWV0YWZpbGUtKi5qc29uYCB0b1xuICAgIC8vIGxlYXJuIHdoaWNoIHRoaXJkLXBhcnR5IHBhY2thZ2VzIGVzYnVpbGQgYWN0dWFsbHkgaW5saW5lZCBpbnRvIHRoZSBzaGlwcGVkXG4gICAgLy8gYnVuZGxlcywgYW5kIGVtaXRzIHRoZSBhdHRyaWJ1dGlvbiBmaWxlIGZvciBleGFjdGx5IHRob3NlLiBEZXJpdmluZyBpdCBmcm9tXG4gICAgLy8gdGhlIHJlYWwgYnVpbGQgb3V0cHV0IHJhdGhlciB0aGFuIGZyb20gYGRlcGVuZGVuY2llc2AgaXMgd2hhdCBrZWVwcyB0aGVcbiAgICAvLyBub3RpY2UgaG9uZXN0IHdoZW4gYGV4dGVybmFsYCBiZWxvdyBjaGFuZ2VzLlxuICAgIG1ldGFmaWxlOiB0cnVlLFxuICAgIC8vIFRoZSBlbmdpbmUgc3RheXMgZXh0ZXJuYWwuIEl0IGlzIGEgcHVibGlzaGVkIHBhY2thZ2UsIGFuZCBgQGRvY3gtZWRpdG9yLmRldi9wcm9gXG4gICAgLy8gaW1wb3J0cyBpdCBkaXJlY3RseSwgc28gaW5saW5pbmcgYSBjb3B5IGhlcmUgd291bGQgZ2l2ZSBhIHBhZ2UgcnVubmluZyBib3RoXG4gICAgLy8gcGFja2FnZXMgdHdvIGVuZ2luZXM6IHBybydzIG1vZHVsZXMgd291bGQgcmVnaXN0ZXIgYWdhaW5zdCBvbmUgaW5zdGFuY2Ugd2hpbGVcbiAgICAvLyB0aGUgYWRhcHRlciBwYWludGVkIGZyb20gYW5vdGhlci5cbiAgICBleHRlcm5hbDogWydyZWFjdCcsICdyZWFjdC1kb20nXSxcbiAgfSlcbik7XG4iLCAiY29uc3QgX19pbmplY3RlZF9maWxlbmFtZV9fID0gXCIvVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2Mzkvc2NyaXB0cy9idWlsZC1kZWNsYXJhdGlvbnMubWpzXCI7Y29uc3QgX19pbmplY3RlZF9kaXJuYW1lX18gPSBcIi9Vc2Vycy9qZWRyemVqYmxhc3p5ay90My13b3JrdHJlZXMvZG9jeC1lZGl0b3IvdDMtYmQyYjZiMzgtNzlkMDk4NzMxZWVhMTYzOS9zY3JpcHRzXCI7Y29uc3QgX19pbmplY3RlZF9pbXBvcnRfbWV0YV91cmxfXyA9IFwiZmlsZTovLy9Vc2Vycy9qZWRyemVqYmxhc3p5ay90My13b3JrdHJlZXMvZG9jeC1lZGl0b3IvdDMtYmQyYjZiMzgtNzlkMDk4NzMxZWVhMTYzOS9zY3JpcHRzL2J1aWxkLWRlY2xhcmF0aW9ucy5tanNcIjsvLyBFbWl0cyBhIHBhY2thZ2UncyBwdWJsaXNoZWQgZGVjbGFyYXRpb24gZmlsZXM6IFR5cGVTY3JpcHQgNyB3cml0ZXMgb25lIGAuZC50c2AgcGVyIHNvdXJjZVxuLy8gZmlsZSwgYW5kIHJvbGx1cC1wbHVnaW4tZHRzIGJ1bmRsZXMgdGhlbSBpbnRvIG9uZSBmaWxlIHBlciBlbnRyeSwgd2l0aCB0aGUgZGVjbGFyYXRpb25zXG4vLyB0aGF0IGVudHJpZXMgc2hhcmUgc3BsaXQgaW50byBjaHVua3MuXG4vL1xuLy8gdHN1cCdzIGBkdHNgIG9wdGlvbiBjYW5ub3QgZG8gdGhlIGZpcnN0IHN0ZXAuIEl0IGNvbXBpbGVzIHRocm91Z2ggdGhlIFR5cGVTY3JpcHQgbGlicmFyeVxuLy8gQVBJLCB3aGljaCBUeXBlU2NyaXB0IDcgZG9lcyBub3QgaGF2ZSwgYW5kIGl0IHNldHMgYGJhc2VVcmxgLCB3aGljaCBUeXBlU2NyaXB0IDcgcmVtb3ZlZC5cbi8vIFNvIGVhY2ggdHN1cCBjb25maWcgaXMgd3JhcHBlZCBpbiBgd2l0aERlY2xhcmF0aW9uc2AsIHdoaWNoIHR1cm5zIGBkdHNgIG9mZiBhbmQgYnVpbGRzIHRoZVxuLy8gZGVjbGFyYXRpb25zIGZyb20gYG9uU3VjY2Vzc2AsIGhvbm9yaW5nIHRzdXAncyBgLS1uby1kdHNgIGFuZCBgLS1vdXQtZGlyYCBmbGFncy5cbi8vXG4vLyBUaGUgb3V0cHV0IGtlZXBzIHRzdXAncyBsYXlvdXQ6IGAuZC50c2AgYmVzaWRlIHRoZSBKYXZhU2NyaXB0LCBwbHVzIGAuZC5jdHNgIGZvciBhbiBFU01cbi8vIHBhY2thZ2Ugb3IgYC5kLm10c2AgZm9yIGEgQ29tbW9uSlMgb25lLCBlYWNoIHdpdGggaXRzIG93biBjb3B5IG9mIHRoZSBjaHVua3MuXG5cbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZHRlbXBTeW5jLCByZWFkRmlsZVN5bmMsIHJtU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnO1xuaW1wb3J0IHsgaXNCdWlsdGluIH0gZnJvbSAnbm9kZTptb2R1bGUnO1xuaW1wb3J0IHsgdG1wZGlyIH0gZnJvbSAnbm9kZTpvcyc7XG5pbXBvcnQgeyBiYXNlbmFtZSwgZGlybmFtZSwgaXNBYnNvbHV0ZSwgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUgfSBmcm9tICdub2RlOnBhdGgnO1xuaW1wb3J0IHsgZmlsZVVSTFRvUGF0aCB9IGZyb20gJ25vZGU6dXJsJztcbmltcG9ydCB7IHJvbGx1cCB9IGZyb20gJ3JvbGx1cCc7XG5pbXBvcnQgZHRzIGZyb20gJ3JvbGx1cC1wbHVnaW4tZHRzJztcbmltcG9ydCB7IGRlY2xhcmF0aW9uQ29tcGlsZXJPcHRpb25zIH0gZnJvbSAnLi9kZWNsYXJhdGlvbi1vcHRpb25zLm1qcyc7XG5pbXBvcnQge1xuICBhYnNvbHV0ZVBhdGhzLFxuICBkZWNsYXJhdGlvbkNhbmRpZGF0ZXMsXG4gIGVtaXRPcHRpb25zLFxuICBwYWNrYWdlRG9jdW1lbnRhdGlvbk9mLFxuICBwYWNrYWdlTmFtZSxcbiAgcnVuVHlwZVNjcmlwdDcsXG59IGZyb20gJy4vbGliL2RlY2xhcmF0aW9uLWZpbGVzLm1qcyc7XG5cbi8qKiBUaGUgZGVjbGFyYXRpb24gZXh0ZW5zaW9ucyB0c3VwIHdyb3RlIGZvciB0aGlzIHBhY2thZ2UsIGAuZC50c2AgZmlyc3QuICovXG5leHBvcnQgZnVuY3Rpb24gZGVjbGFyYXRpb25FeHRlbnNpb25zKG1hbmlmZXN0KSB7XG4gIHJldHVybiBtYW5pZmVzdC50eXBlID09PSAnbW9kdWxlJyA/IFsnLmQudHMnLCAnLmQuY3RzJ10gOiBbJy5kLnRzJywgJy5kLm10cyddO1xufVxuXG4vKiogTm9ybWFsaXplIHRzdXAncyBgZW50cnlgIChhcnJheSBvciBvYmplY3QpIHRvIGB7IG5hbWU6IHNvdXJjZSB9YC4gKi9cbmV4cG9ydCB7IHBhY2thZ2VEb2N1bWVudGF0aW9uT2YgfTtcblxuZXhwb3J0IGZ1bmN0aW9uIGVudHJ5TWFwKGVudHJ5KSB7XG4gIGlmICghQXJyYXkuaXNBcnJheShlbnRyeSkpIHJldHVybiBlbnRyeTtcbiAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhcbiAgICBlbnRyeS5tYXAoKHNvdXJjZSkgPT4gW3NvdXJjZS5yZXBsYWNlKC9ec3JjXFwvLywgJycpLnJlcGxhY2UoL1xcLltjbV0/dHN4PyQvLCAnJyksIHNvdXJjZV0pXG4gICk7XG59XG5cbmNvbnN0IEpTT05fTU9EVUxFID0gJy5qc29uLmQudHMnO1xuY29uc3QgSURFTlRJRklFUiA9IC9eW0EtWmEtel8kXVtcXHckXSokLztcblxuLyoqXG4gKiBUaGUgdHlwZSBUeXBlU2NyaXB0IGdpdmVzIGEgSlNPTiBtb2R1bGU6IGxpdGVyYWxzIHdpZGVuIHRvIHRoZWlyIHByaW1pdGl2ZSwgYW5kIGFuIGFycmF5XG4gKiBpcyBhbiBhcnJheSBvZiBpdHMgZWxlbWVudCB1bmlvbi5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGpzb25UeXBlKHZhbHVlLCBpbmRlbnQgPSAnJywgc2libGluZ0tleXMgPSBbXSkge1xuICBpZiAodmFsdWUgPT09IG51bGwpIHJldHVybiAnbnVsbCc7XG4gIGlmIChBcnJheS5pc0FycmF5KHZhbHVlKSkge1xuICAgIC8vIExpa2UgYW4gYXJyYXkgbGl0ZXJhbDogb2JqZWN0IGVsZW1lbnRzIHdpdGggZGlmZmVyZW50IGtleXMgZWFjaCBnZXQgdGhlIGtleXMgdGhleVxuICAgIC8vIGxhY2sgYXMgb3B0aW9uYWwgYHVuZGVmaW5lZGAsIHNvIGEgcHJvcGVydHkgcmVhZCB3b3JrcyBvbiBldmVyeSBlbGVtZW50LlxuICAgIGNvbnN0IG9iamVjdHMgPSB2YWx1ZS5maWx0ZXIoXG4gICAgICAoaXRlbSkgPT4gaXRlbSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoaXRlbSlcbiAgICApO1xuICAgIGNvbnN0IGtleXMgPSBbLi4ubmV3IFNldChvYmplY3RzLmZsYXRNYXAoKGl0ZW0pID0+IE9iamVjdC5rZXlzKGl0ZW0pKSldO1xuICAgIGNvbnN0IGVsZW1lbnRzID0gW1xuICAgICAgLi4ubmV3IFNldChcbiAgICAgICAgdmFsdWUubWFwKChpdGVtKSA9PlxuICAgICAgICAgIG9iamVjdHMuaW5jbHVkZXMoaXRlbSkgPyBqc29uVHlwZShpdGVtLCBpbmRlbnQsIGtleXMpIDoganNvblR5cGUoaXRlbSwgaW5kZW50KVxuICAgICAgICApXG4gICAgICApLFxuICAgIF07XG4gICAgaWYgKGVsZW1lbnRzLmxlbmd0aCA9PT0gMCkgcmV0dXJuICduZXZlcltdJztcbiAgICByZXR1cm4gZWxlbWVudHMubGVuZ3RoID09PSAxID8gYCR7ZWxlbWVudHNbMF19W11gIDogYCgke2VsZW1lbnRzLmpvaW4oJyB8ICcpfSlbXWA7XG4gIH1cbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ29iamVjdCcpIHtcbiAgICBjb25zdCBpbm5lciA9IGAke2luZGVudH0gICAgYDtcbiAgICBjb25zdCBsYWJlbCA9IChrZXkpID0+IChJREVOVElGSUVSLnRlc3Qoa2V5KSA/IGtleSA6IEpTT04uc3RyaW5naWZ5KGtleSkpO1xuICAgIC8vIEluc2lkZSBhbiBhcnJheSwgZXZlcnkgZWxlbWVudCBsaXN0cyB0aGUga2V5cyBvZiBhbGwgZWxlbWVudHMgaW4gZmlyc3Qtc2VlbiBvcmRlci5cbiAgICBjb25zdCBrZXlzID0gc2libGluZ0tleXMubGVuZ3RoID4gMCA/IHNpYmxpbmdLZXlzIDogT2JqZWN0LmtleXModmFsdWUpO1xuICAgIGNvbnN0IG1lbWJlcnMgPSBrZXlzLm1hcCgoa2V5KSA9PlxuICAgICAgT2JqZWN0Lmhhc093bih2YWx1ZSwga2V5KVxuICAgICAgICA/IGAke2lubmVyfSR7bGFiZWwoa2V5KX06ICR7anNvblR5cGUodmFsdWVba2V5XSwgaW5uZXIpfTtgXG4gICAgICAgIDogYCR7aW5uZXJ9JHtsYWJlbChrZXkpfT86IHVuZGVmaW5lZDtgXG4gICAgKTtcbiAgICByZXR1cm4gbWVtYmVycy5sZW5ndGggPT09IDAgPyAne30nIDogYHtcXG4ke21lbWJlcnMuam9pbignXFxuJyl9XFxuJHtpbmRlbnR9fWA7XG4gIH1cbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZTtcbn1cblxuLyoqIFRoZSBmaXJzdCBgdHlwZXNgIGNvbmRpdGlvbiBpbiBhbiBleHBvcnQgdGFyZ2V0LCBhdCBhbnkgZGVwdGgsIGluIGNvbmRpdGlvbiBvcmRlci4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0eXBlc0NvbmRpdGlvbih0YXJnZXQpIHtcbiAgaWYgKHR5cGVvZiB0YXJnZXQgIT09ICdvYmplY3QnIHx8IHRhcmdldCA9PT0gbnVsbCkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgaWYgKHR5cGVvZiB0YXJnZXQudHlwZXMgPT09ICdzdHJpbmcnKSByZXR1cm4gdGFyZ2V0LnR5cGVzO1xuICBmb3IgKGNvbnN0IHZhbHVlIG9mIE9iamVjdC52YWx1ZXModGFyZ2V0KSkge1xuICAgIGNvbnN0IGZvdW5kID0gdHlwZXNDb25kaXRpb24odmFsdWUpO1xuICAgIGlmIChmb3VuZCkgcmV0dXJuIGZvdW5kO1xuICB9XG4gIHJldHVybiB1bmRlZmluZWQ7XG59XG5cbi8qKiBUaGUgZGlyZWN0b3J5IG9mIGFuIGluc3RhbGxlZCBwYWNrYWdlLCBmb3VuZCB0aGUgd2F5IE5vZGUgbG9va3M6IHVwIHRocm91Z2ggbm9kZV9tb2R1bGVzLiAqL1xuZnVuY3Rpb24gcGFja2FnZURpcmVjdG9yeShuYW1lLCBmcm9tRGlyKSB7XG4gIGZvciAobGV0IGRpciA9IHJlc29sdmUoZnJvbURpcik7IDsgZGlyID0gZGlybmFtZShkaXIpKSB7XG4gICAgY29uc3QgY2FuZGlkYXRlID0gam9pbihkaXIsICdub2RlX21vZHVsZXMnLCBuYW1lKTtcbiAgICBpZiAoZXhpc3RzU3luYyhqb2luKGNhbmRpZGF0ZSwgJ3BhY2thZ2UuanNvbicpKSkgcmV0dXJuIGNhbmRpZGF0ZTtcbiAgICBpZiAoZGlybmFtZShkaXIpID09PSBkaXIpIHRocm93IG5ldyBFcnJvcihgJHtuYW1lfSBpcyBub3QgaW5zdGFsbGVkLmApO1xuICB9XG59XG5cbi8qKlxuICogVGhlIGJ1aWx0IGRlY2xhcmF0aW9uIGZpbGUgYSBwYWNrYWdlIHB1Ymxpc2hlcyBmb3IgYHNwZWNpZmllcmA6IGl0cyBgdHlwZXNgIGV4cG9ydFxuICogY29uZGl0aW9uLCBvciBmb3IgdGhlIHJvb3QsIGl0cyBgdHlwZXNgIGZpZWxkLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcHVibGlzaGVkRGVjbGFyYXRpb24oc3BlY2lmaWVyLCBmcm9tRGlyKSB7XG4gIGNvbnN0IG5hbWUgPSBwYWNrYWdlTmFtZShzcGVjaWZpZXIpO1xuICBjb25zdCBkaXJlY3RvcnkgPSBwYWNrYWdlRGlyZWN0b3J5KG5hbWUsIGZyb21EaXIpO1xuICBjb25zdCBtYW5pZmVzdCA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCAncGFja2FnZS5qc29uJyksICd1dGY4JykpO1xuICBjb25zdCBzdWJwYXRoID0gc3BlY2lmaWVyID09PSBuYW1lID8gJy4nIDogYC4ke3NwZWNpZmllci5zbGljZShuYW1lLmxlbmd0aCl9YDtcbiAgLy8gYGV4cG9ydHNgIGlzIGVpdGhlciBhIG1hcCBvZiBzdWJwYXRocyBvciwgZm9yIHRoZSByb290IGFsb25lLCBhIG1hcCBvZiBjb25kaXRpb25zLlxuICBjb25zdCBtYXAgPSBtYW5pZmVzdC5leHBvcnRzICYmIHR5cGVvZiBtYW5pZmVzdC5leHBvcnRzID09PSAnb2JqZWN0JyA/IG1hbmlmZXN0LmV4cG9ydHMgOiB7fTtcbiAgY29uc3Qgc3VicGF0aHMgPSBPYmplY3Qua2V5cyhtYXApLnNvbWUoKGtleSkgPT4ga2V5LnN0YXJ0c1dpdGgoJy4nKSk7XG4gIGNvbnN0IHRhcmdldCA9IHN1YnBhdGhzID8gbWFwW3N1YnBhdGhdIDogc3VicGF0aCA9PT0gJy4nID8gbWFwIDogdW5kZWZpbmVkO1xuICBjb25zdCBkZWNsYXJlZCA9XG4gICAgdHlwZXNDb25kaXRpb24odGFyZ2V0KSA/PyAoc3VicGF0aCA9PT0gJy4nID8gKG1hbmlmZXN0LnR5cGVzID8/IG1hbmlmZXN0LnR5cGluZ3MpIDogdW5kZWZpbmVkKTtcbiAgaWYgKHR5cGVvZiBkZWNsYXJlZCAhPT0gJ3N0cmluZycpXG4gICAgdGhyb3cgbmV3IEVycm9yKGAke3NwZWNpZmllcn0gcHVibGlzaGVzIG5vIGRlY2xhcmF0aW9uIGZpbGUgdG8gaW5saW5lLmApO1xuICBjb25zdCBmaWxlID0gcmVzb2x2ZShkaXJlY3RvcnksIGRlY2xhcmVkKTtcbiAgaWYgKCFleGlzdHNTeW5jKGZpbGUpKVxuICAgIHRocm93IG5ldyBFcnJvcihgJHtzcGVjaWZpZXJ9IGRlY2xhcmVzICR7ZGVjbGFyZWR9LCB3aGljaCBpcyBub3QgYnVpbHQuIEJ1aWxkICR7bmFtZX0gZmlyc3QuYCk7XG4gIHJldHVybiBmaWxlO1xufVxuXG4vKipcbiAqIFJlc29sdmUgaW1wb3J0cyBpbnNpZGUgdGhlIGVtaXR0ZWQgZGVjbGFyYXRpb25zLiBSZWxhdGl2ZSBpbXBvcnRzIHN0aWxsIG5hbWUgYC50c2BcbiAqIHNvdXJjZXMsIHNvIHRoZXkgbWFwIHRvIHRoZSBlbWl0dGVkIGZpbGVzLCBhbmQgYSBKU09OIGltcG9ydCBiZWNvbWVzIGEgZGVjbGFyYXRpb24gb2ZcbiAqIGl0cyB0eXBlLiBBIGJhcmUgc3BlY2lmaWVyIHN0YXlzIGV4dGVybmFsIHdoZW4gaXQgaXMgYSBkZXBlbmRlbmN5IG9yIHBlZXIgZGVwZW5kZW5jeTtcbiAqIGFueSBvdGhlciBwYWNrYWdlJ3MgdHlwZXMgYXJlIGlubGluZWQgZnJvbSBpdHMgYnVpbHQgZGVjbGFyYXRpb25zLlxuICovXG5mdW5jdGlvbiBkZWNsYXJhdGlvblJlc29sdmVyKHBhY2thZ2VEaXIsIG91dERpciwgbWFuaWZlc3QsIHNlbGZJbXBvcnRzID0gW10pIHtcbiAgY29uc3QgZGVjbGFyZWQgPSBuZXcgU2V0KFtcbiAgICAuLi5PYmplY3Qua2V5cyhtYW5pZmVzdC5kZXBlbmRlbmNpZXMgPz8ge30pLFxuICAgIC4uLk9iamVjdC5rZXlzKG1hbmlmZXN0LnBlZXJEZXBlbmRlbmNpZXMgPz8ge30pLFxuICBdKTtcbiAgLy8gRW1pdHRlZCBmaWxlcyBzaXQgdW5kZXIgYG91dERpci9lbWl0YCwgbWlycm9yaW5nIHRoZSBwYWNrYWdlLCBzbyBhIEpTT04gaW1wb3J0XG4gIC8vIHJlc29sdmVzIGFnYWluc3QgdGhlIHNhbWUgcmVsYXRpdmUgcGF0aCBpbiB0aGUgcGFja2FnZSBpdHNlbGYuXG4gIGNvbnN0IGVtaXRSb290ID0gam9pbihvdXREaXIsICdlbWl0Jyk7XG4gIHJldHVybiB7XG4gICAgbmFtZTogJ3BhY2thZ2UtZGVjbGFyYXRpb24tcmVzb2x2ZXInLFxuICAgIHJlc29sdmVJZChzb3VyY2UsIGltcG9ydGVyKSB7XG4gICAgICBpZiAoc291cmNlLnN0YXJ0c1dpdGgoJy4nKSAmJiBzb3VyY2UuZW5kc1dpdGgoJy5qc29uJykgJiYgaW1wb3J0ZXIpIHtcbiAgICAgICAgLy8gT25seSB0aGlzIHBhY2thZ2UncyBvd24gZW1pdHRlZCBmaWxlcyBjYW4gaW1wb3J0IGl0cyBKU09OOyBhbiBpbmxpbmVkIHBhY2thZ2Unc1xuICAgICAgICAvLyBkZWNsYXJhdGlvbnMgY29tZSBmcm9tIGl0cyBidWlsZCwgd2hpY2ggYWxyZWFkeSByZXNvbHZlZCB0aGVtLlxuICAgICAgICBpZiAocmVsYXRpdmUoZW1pdFJvb3QsIGltcG9ydGVyKS5zdGFydHNXaXRoKCcuLicpKVxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgJHtpbXBvcnRlcn0gaW1wb3J0cyAke3NvdXJjZX0sIHdoaWNoIGNhbm5vdCBiZSBpbmxpbmVkLmApO1xuICAgICAgICBjb25zdCBqc29uID0gcmVzb2x2ZShwYWNrYWdlRGlyLCByZWxhdGl2ZShlbWl0Um9vdCwgZGlybmFtZShpbXBvcnRlcikpLCBzb3VyY2UpO1xuICAgICAgICBpZiAoIWV4aXN0c1N5bmMoanNvbikpIHRocm93IG5ldyBFcnJvcihgQ2Fubm90IHJlc29sdmUgJHtzb3VyY2V9IGZyb20gJHtpbXBvcnRlcn0uYCk7XG4gICAgICAgIHJldHVybiBgJHtqc29uLnNsaWNlKDAsIC0nLmpzb24nLmxlbmd0aCl9JHtKU09OX01PRFVMRX1gO1xuICAgICAgfVxuICAgICAgaWYgKHNvdXJjZS5zdGFydHNXaXRoKCcuJykgJiYgaW1wb3J0ZXIpIHtcbiAgICAgICAgY29uc3QgdGFyZ2V0ID0gcmVzb2x2ZShkaXJuYW1lKGltcG9ydGVyKSwgc291cmNlKTtcbiAgICAgICAgZm9yIChjb25zdCBjYW5kaWRhdGUgb2YgZGVjbGFyYXRpb25DYW5kaWRhdGVzKHRhcmdldCkpIHtcbiAgICAgICAgICBpZiAoZXhpc3RzU3luYyhjYW5kaWRhdGUpKSByZXR1cm4gY2FuZGlkYXRlO1xuICAgICAgICB9XG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgQ2Fubm90IHJlc29sdmUgJHtzb3VyY2V9IGZyb20gJHtyZWxhdGl2ZShvdXREaXIsIGltcG9ydGVyKX0uYCk7XG4gICAgICB9XG4gICAgICBpZiAoIWlzQWJzb2x1dGUoc291cmNlKSkge1xuICAgICAgICBjb25zdCBuYW1lID0gcGFja2FnZU5hbWUoc291cmNlKTtcbiAgICAgICAgaWYgKG5hbWUgPT09IG1hbmlmZXN0Lm5hbWUpIHtcbiAgICAgICAgICAvLyBBbiBlbnRyeSB0aGF0IGltcG9ydHMgYW5vdGhlciBlbnRyeSdzIHR5cGVzIGJ5IG5hbWUsIHNvIGJvdGggbmFtZSBvbmUgZGVjbGFyYXRpb24uXG4gICAgICAgICAgaWYgKHNlbGZJbXBvcnRzLmluY2x1ZGVzKHNvdXJjZSkpIHJldHVybiB7IGlkOiBzb3VyY2UsIGV4dGVybmFsOiB0cnVlIH07XG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBUaGUgZGVjbGFyYXRpb25zIGltcG9ydCB0aGVpciBvd24gcGFja2FnZSB0aHJvdWdoICR7c291cmNlfS5gKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoZGVjbGFyZWQuaGFzKG5hbWUpIHx8IGlzQnVpbHRpbihzb3VyY2UpKSByZXR1cm4geyBpZDogc291cmNlLCBleHRlcm5hbDogdHJ1ZSB9O1xuICAgICAgICAvLyBDb25zdW1lcnMgZG8gbm90IGluc3RhbGwgYW55dGhpbmcgZWxzZSwgc28gaXRzIHR5cGVzIGFyZSBpbmxpbmVkLCBhcyB0c3VwIGRpZC5cbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICByZXR1cm4gcHVibGlzaGVkRGVjbGFyYXRpb24oc291cmNlLCBwYWNrYWdlRGlyKTtcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgICAgICBgVGhlIGRlY2xhcmF0aW9ucyBvZiAke21hbmlmZXN0Lm5hbWV9IGltcG9ydCAke3NvdXJjZX0sIHdoaWNoIGlzIG5vdCBhIGRlcGVuZGVuY3kgYCArXG4gICAgICAgICAgICAgIGBvciBwZWVyIGRlcGVuZGVuY3ksIGFuZCBpdHMgdHlwZXMgY2Fubm90IGJlIGlubGluZWQ6ICR7ZXJyb3IubWVzc2FnZX0gYCArXG4gICAgICAgICAgICAgICdEZWNsYXJlIGl0IGFzIGEgZGVwZW5kZW5jeSBvciBwZWVyIGRlcGVuZGVuY3kuJ1xuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiBudWxsO1xuICAgIH0sXG4gICAgbG9hZChpZCkge1xuICAgICAgaWYgKCFpZC5lbmRzV2l0aChKU09OX01PRFVMRSkpIHJldHVybiBudWxsO1xuICAgICAgY29uc3QganNvbiA9IGAke2lkLnNsaWNlKDAsIC1KU09OX01PRFVMRS5sZW5ndGgpfS5qc29uYDtcbiAgICAgIGNvbnN0IHR5cGUgPSBqc29uVHlwZShKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqc29uLCAndXRmOCcpKSk7XG4gICAgICAvLyBCdW5kbGVkIGRlY2xhcmF0aW9ucyBrZWVwIHRoaXMgbmFtZSAoYGVuLmpzb25gIFx1MjE5MiBgZW5Kc29uYCwgYHB0LUJSLmpzb25gIFx1MjE5MiBgcHRCUkpzb25gKSxcbiAgICAgIC8vIHNvIHRoZSBBUEkgcmVwb3J0cyByZWFkIGB0eXBlb2YgZW5Kc29uYCwgYXMgdGhlIHNvdXJjZXMgZG8uXG4gICAgICBjb25zdCBuYW1lID0gYCR7YmFzZW5hbWUoanNvbiwgJy5qc29uJykucmVwbGFjZSgvW15BLVphLXowLTldKyguKT8vZywgKF8sIGMgPSAnJykgPT4gYy50b1VwcGVyQ2FzZSgpKX1Kc29uYDtcbiAgICAgIHJldHVybiBgZGVjbGFyZSBjb25zdCAke25hbWV9OiAke3R5cGV9O1xcbmV4cG9ydCBkZWZhdWx0ICR7bmFtZX07XFxuYDtcbiAgICB9LFxuICB9O1xufVxuXG4vKipcbiAqIEBwYXJhbSB7c3RyaW5nIHwgVVJMfSBjb25maWdVcmwgdGhlIGNhbGxpbmcgdHN1cCBjb25maWcncyBgaW1wb3J0Lm1ldGEudXJsYFxuICogQHBhcmFtIHt7XG4gKiAgIGVudHJ5OiBzdHJpbmdbXSB8IFJlY29yZDxzdHJpbmcsIHN0cmluZz4sXG4gKiAgIG91dERpcj86IHN0cmluZyxcbiAqICAgYmFubmVyPzogc3RyaW5nLFxuICogICBjb21waWxlck9wdGlvbnM/OiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcbiAqICAgYW1iaWVudD86IHN0cmluZ1tdLFxuICogICBzZWxmSW1wb3J0cz86IHN0cmluZ1tdLFxuICogfX0gb3B0aW9ucyBgYW1iaWVudGAgbGlzdHMgZGVjbGFyYXRpb24gZmlsZXMgbm8gaW1wb3J0IHJlYWNoZXMsIHN1Y2ggYXMgYVxuICogICBgZGVjbGFyZSBtb2R1bGVgIGZvciBhbiB1bnR5cGVkIGRlcGVuZGVuY3kuIGBzZWxmSW1wb3J0c2AgbGlzdHMgdGhlIHBhY2thZ2UncyBvd25cbiAqICAgc3BlY2lmaWVycyB0aGF0IHRoZSBkZWNsYXJhdGlvbnMgbWF5IGltcG9ydCBhbmQga2VlcCBleHRlcm5hbCwgc3VjaCBhcyBhIGhlbHBlciBlbnRyeVxuICogICB0aGF0IG5hbWVzIHRoZSByb290IGVudHJ5J3MgdHlwZXMuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBidWlsZERlY2xhcmF0aW9ucyhjb25maWdVcmwsIG9wdGlvbnMpIHtcbiAgY29uc3QgcGFja2FnZURpciA9IGRpcm5hbWUoZmlsZVVSTFRvUGF0aChjb25maWdVcmwpKTtcbiAgY29uc3QgbWFuaWZlc3QgPSBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqb2luKHBhY2thZ2VEaXIsICdwYWNrYWdlLmpzb24nKSwgJ3V0ZjgnKSk7XG4gIGNvbnN0IGVudHJpZXMgPSBlbnRyeU1hcChvcHRpb25zLmVudHJ5KTtcbiAgY29uc3QgZXh0ZW5zaW9ucyA9IGRlY2xhcmF0aW9uRXh0ZW5zaW9ucyhtYW5pZmVzdCk7XG4gIGNvbnN0IGRpc3QgPSByZXNvbHZlKHBhY2thZ2VEaXIsIG9wdGlvbnMub3V0RGlyID8/ICdkaXN0Jyk7XG4gIGNvbnN0IG91dERpciA9IG1rZHRlbXBTeW5jKGpvaW4odG1wZGlyKCksICdkb2N4LWRlY2xhcmF0aW9ucy0nKSk7XG4gIHRyeSB7XG4gICAgLy8gU2libGluZyBwYWNrYWdlcyByZXNvbHZlIHRvIHRoZWlyIGJ1aWx0IGRlY2xhcmF0aW9ucywgYXMgaW4gZXZlcnkgZGVjbGFyYXRpb24gYnVpbGQuXG4gICAgY29uc3QgeyBwYXRocywgcGF0aHNCYXNlLCAuLi5leHRyYSB9ID0gZGVjbGFyYXRpb25Db21waWxlck9wdGlvbnMoXG4gICAgICBjb25maWdVcmwsXG4gICAgICBvcHRpb25zLmNvbXBpbGVyT3B0aW9uc1xuICAgICk7XG4gICAgY29uc3QgdHNjb25maWcgPSBqb2luKG91dERpciwgJ3RzY29uZmlnLmpzb24nKTtcbiAgICB3cml0ZUZpbGVTeW5jKFxuICAgICAgdHNjb25maWcsXG4gICAgICBKU09OLnN0cmluZ2lmeSh7XG4gICAgICAgIGV4dGVuZHM6IGpvaW4ocGFja2FnZURpciwgJ3RzY29uZmlnLmpzb24nKSxcbiAgICAgICAgLy8gUm9vdGVkIGF0IHRoZSBlbnRyaWVzOiB0ZXN0cyBhbmQgc291cmNlcyBubyBlbnRyeSByZWFjaGVzIHN0YXkgb3V0LiBBbWJpZW50XG4gICAgICAgIC8vIGRlY2xhcmF0aW9ucyBhcmUgbm90IHJlYWNoZWQgYnkgYW55IGltcG9ydCwgc28gdGhlIGNvbmZpZyBuYW1lcyB0aGVtLlxuICAgICAgICBmaWxlczogWy4uLk9iamVjdC52YWx1ZXMoZW50cmllcyksIC4uLihvcHRpb25zLmFtYmllbnQgPz8gW10pXS5tYXAoKHNvdXJjZSkgPT5cbiAgICAgICAgICByZXNvbHZlKHBhY2thZ2VEaXIsIHNvdXJjZSlcbiAgICAgICAgKSxcbiAgICAgICAgaW5jbHVkZTogW10sXG4gICAgICAgIGNvbXBpbGVyT3B0aW9uczoge1xuICAgICAgICAgIC4uLmV4dHJhLFxuICAgICAgICAgIHBhdGhzOiBhYnNvbHV0ZVBhdGhzKHBhdGhzLCBwYXRoc0Jhc2UpLFxuICAgICAgICAgIC4uLmVtaXRPcHRpb25zKHBhY2thZ2VEaXIsIHBhY2thZ2VEaXIsIGpvaW4ob3V0RGlyLCAnZW1pdCcpKSxcbiAgICAgICAgfSxcbiAgICAgIH0pXG4gICAgKTtcbiAgICBhd2FpdCBydW5UeXBlU2NyaXB0NyhwYWNrYWdlRGlyLCB0c2NvbmZpZyk7XG5cbiAgICBjb25zdCBlbWl0dGVkID0gKHNvdXJjZSkgPT5cbiAgICAgIGpvaW4ob3V0RGlyLCAnZW1pdCcsIHJlbGF0aXZlKHBhY2thZ2VEaXIsIHJlc29sdmUocGFja2FnZURpciwgc291cmNlKSkpLnJlcGxhY2UoXG4gICAgICAgIC9cXC4oW2NtXT8pdHN4PyQvLFxuICAgICAgICAnLmQuJDF0cydcbiAgICAgICk7XG4gICAgY29uc3QgcGFja2FnZURvY3MgPSBuZXcgTWFwKFxuICAgICAgT2JqZWN0LmVudHJpZXMoZW50cmllcykubWFwKChbbmFtZSwgc291cmNlXSkgPT4gW1xuICAgICAgICBuYW1lLFxuICAgICAgICBwYWNrYWdlRG9jdW1lbnRhdGlvbk9mKHJlYWRGaWxlU3luYyhyZXNvbHZlKHBhY2thZ2VEaXIsIHNvdXJjZSksICd1dGY4JykpLFxuICAgICAgXSlcbiAgICApO1xuICAgIGNvbnN0IGJ1bmRsZSA9IGF3YWl0IHJvbGx1cCh7XG4gICAgICBpbnB1dDogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgICBPYmplY3QuZW50cmllcyhlbnRyaWVzKS5tYXAoKFtuYW1lLCBzb3VyY2VdKSA9PiBbbmFtZSwgZW1pdHRlZChzb3VyY2UpXSlcbiAgICAgICksXG4gICAgICBwbHVnaW5zOiBbZGVjbGFyYXRpb25SZXNvbHZlcihwYWNrYWdlRGlyLCBvdXREaXIsIG1hbmlmZXN0LCBvcHRpb25zLnNlbGZJbXBvcnRzKSwgZHRzKCldLFxuICAgIH0pO1xuICAgIHRyeSB7XG4gICAgICAvLyB0c3VwJ3MgYGNsZWFuYCAob3IgdGhlIHBhY2thZ2UgYnVpbGQgc2NyaXB0KSBhbHJlYWR5IGVtcHRpZWQgYGRpc3RgLlxuICAgICAgZm9yIChjb25zdCBleHRlbnNpb24gb2YgZXh0ZW5zaW9ucykge1xuICAgICAgICBhd2FpdCBidW5kbGUud3JpdGUoe1xuICAgICAgICAgIGRpcjogZGlzdCxcbiAgICAgICAgICBmb3JtYXQ6ICdlcycsXG4gICAgICAgICAgLy8gQVBJIEV4dHJhY3RvciByZWFkcyB0aGUgZmlyc3QgZG9jIGNvbW1lbnQgb2YgYW4gZW50cnkgYXMgdGhlIHBhY2thZ2UncyBvd24uXG4gICAgICAgICAgYmFubmVyOiAoY2h1bmspID0+XG4gICAgICAgICAgICBbb3B0aW9ucy5iYW5uZXIsIGNodW5rLmlzRW50cnkgPyBwYWNrYWdlRG9jcy5nZXQoY2h1bmsubmFtZSkgOiBudWxsXVxuICAgICAgICAgICAgICAuZmlsdGVyKEJvb2xlYW4pXG4gICAgICAgICAgICAgIC5qb2luKCdcXG4nKSxcbiAgICAgICAgICBlbnRyeUZpbGVOYW1lczogYFtuYW1lXSR7ZXh0ZW5zaW9ufWAsXG4gICAgICAgICAgLy8gQSBjaHVuayB0YWtlcyBpdHMgbmFtZSBmcm9tIGl0cyBmaXJzdCBtb2R1bGUsIGB0eXBlcy5kLnRzYCwgc28gZHJvcCB0aGUgYC5kYC5cbiAgICAgICAgICBjaHVua0ZpbGVOYW1lczogKGNodW5rKSA9PiBgJHtjaHVuay5uYW1lLnJlcGxhY2UoL1xcLmQkLywgJycpfS1baGFzaF0ke2V4dGVuc2lvbn1gLFxuICAgICAgICB9KTtcbiAgICAgIH1cbiAgICB9IGZpbmFsbHkge1xuICAgICAgYXdhaXQgYnVuZGxlLmNsb3NlKCk7XG4gICAgfVxuICAgIGNvbnN0IG1pc3NpbmcgPSBPYmplY3Qua2V5cyhlbnRyaWVzKS5maWx0ZXIoXG4gICAgICAobmFtZSkgPT4gIWV4dGVuc2lvbnMuZXZlcnkoKGV4dGVuc2lvbikgPT4gZXhpc3RzU3luYyhqb2luKGRpc3QsIGAke25hbWV9JHtleHRlbnNpb259YCkpKVxuICAgICk7XG4gICAgaWYgKG1pc3NpbmcubGVuZ3RoID4gMClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgTm8gZGVjbGFyYXRpb25zIHdyaXR0ZW4gZm9yICR7bWlzc2luZy5qb2luKCcsICcpfSBpbiAke21hbmlmZXN0Lm5hbWV9LmApO1xuICB9IGZpbmFsbHkge1xuICAgIHJtU3luYyhvdXREaXIsIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgfVxufVxuXG4vKipcbiAqIFdyYXAgYSB0c3VwIGNvbmZpZyAob3IgYXJyYXkgb2YgY29uZmlncykgc28gVHlwZVNjcmlwdCA3IGJ1aWxkcyBpdHMgZGVjbGFyYXRpb25zLiBFYWNoXG4gKiBjb25maWcgbWF5IGNhcnJ5IGBkZWNsYXJhdGlvbnM6IHsgYmFubmVyLCBjb21waWxlck9wdGlvbnMsIGFtYmllbnQsIHNlbGZJbXBvcnRzIH1gLiB0c3VwJ3MgYC0tbm8tZHRzYFxuICogc2tpcHMgdGhlbSwgYW5kIGAtLW91dC1kaXJgIG1vdmVzIHRoZW0gd2l0aCB0aGUgSmF2YVNjcmlwdC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHdpdGhEZWNsYXJhdGlvbnMoY29uZmlnVXJsLCBjb25maWcpIHtcbiAgcmV0dXJuIChjbGkgPSB7fSkgPT4ge1xuICAgIGNvbnN0IHdyYXAgPSAoeyBkZWNsYXJhdGlvbnMgPSB7fSwgLi4ub3B0aW9ucyB9KSA9PiB7XG4gICAgICBpZiAoY2xpLmR0cyA9PT0gZmFsc2UpIHJldHVybiB7IC4uLm9wdGlvbnMsIGR0czogZmFsc2UgfTtcbiAgICAgIGNvbnN0IG91dERpciA9IGNsaS5vdXREaXIgPyByZXNvbHZlKHByb2Nlc3MuY3dkKCksIGNsaS5vdXREaXIpIDogb3B0aW9ucy5vdXREaXI7XG4gICAgICBjb25zdCBwcmV2aW91cyA9IG9wdGlvbnMub25TdWNjZXNzO1xuICAgICAgaWYgKHR5cGVvZiBwcmV2aW91cyA9PT0gJ3N0cmluZycpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcignd2l0aERlY2xhcmF0aW9ucyBuZWVkcyBgb25TdWNjZXNzYCBhcyBhIGZ1bmN0aW9uLCBub3QgYSBjb21tYW5kLicpO1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgZHRzOiBmYWxzZSxcbiAgICAgICAgb25TdWNjZXNzOiBhc3luYyAoKSA9PiB7XG4gICAgICAgICAgYXdhaXQgcHJldmlvdXM/LigpO1xuICAgICAgICAgIC8vIEEgbGlzdCBidWlsZHMgb25lIGRlY2xhcmF0aW9uIHByb2dyYW0gcGVyIGl0ZW0sIGVhY2ggb3ZlciBpdHMgb3duIGVudHJpZXM6IG9uZVxuICAgICAgICAgIC8vIGJ1bmRsZSBjYW4gaG9sZCBlbnRyaWVzIHRoYXQgdHlwZS1jaGVjayB1bmRlciBkaWZmZXJlbnQgY29tcGlsZXIgb3B0aW9ucywgYXNcbiAgICAgICAgICAvLyBSZWFjdCBhbmQgVnVlIEpTWCBkby5cbiAgICAgICAgICBjb25zdCBwcm9ncmFtcyA9IEFycmF5LmlzQXJyYXkoZGVjbGFyYXRpb25zKVxuICAgICAgICAgICAgPyBkZWNsYXJhdGlvbnNcbiAgICAgICAgICAgIDogW3sgLi4uZGVjbGFyYXRpb25zLCBlbnRyeTogb3B0aW9ucy5lbnRyeSB9XTtcbiAgICAgICAgICBmb3IgKGNvbnN0IHByb2dyYW0gb2YgcHJvZ3JhbXMpIHtcbiAgICAgICAgICAgIGF3YWl0IGJ1aWxkRGVjbGFyYXRpb25zKGNvbmZpZ1VybCwgeyAuLi5wcm9ncmFtLCBvdXREaXIgfSk7XG4gICAgICAgICAgfVxuICAgICAgICB9LFxuICAgICAgfTtcbiAgICB9O1xuICAgIHJldHVybiBBcnJheS5pc0FycmF5KGNvbmZpZykgPyBjb25maWcubWFwKHdyYXApIDogd3JhcChjb25maWcpO1xuICB9O1xufVxuIiwgImNvbnN0IF9faW5qZWN0ZWRfZmlsZW5hbWVfXyA9IFwiL1VzZXJzL2plZHJ6ZWpibGFzenlrL3QzLXdvcmt0cmVlcy9kb2N4LWVkaXRvci90My1iZDJiNmIzOC03OWQwOTg3MzFlZWExNjM5L3NjcmlwdHMvZGVjbGFyYXRpb24tb3B0aW9ucy5tanNcIjtjb25zdCBfX2luamVjdGVkX2Rpcm5hbWVfXyA9IFwiL1VzZXJzL2plZHJ6ZWpibGFzenlrL3QzLXdvcmt0cmVlcy9kb2N4LWVkaXRvci90My1iZDJiNmIzOC03OWQwOTg3MzFlZWExNjM5L3NjcmlwdHNcIjtjb25zdCBfX2luamVjdGVkX2ltcG9ydF9tZXRhX3VybF9fID0gXCJmaWxlOi8vL1VzZXJzL2plZHJ6ZWpibGFzenlrL3QzLXdvcmt0cmVlcy9kb2N4LWVkaXRvci90My1iZDJiNmIzOC03OWQwOTg3MzFlZWExNjM5L3NjcmlwdHMvZGVjbGFyYXRpb24tb3B0aW9ucy5tanNcIjsvLyBDb21waWxlciBvcHRpb25zIGZvciB0aGUgcGFja2FnZSBkZWNsYXJhdGlvbiBidWlsZHMgKHNjcmlwdHMvYnVpbGQtZGVjbGFyYXRpb25zLm1qcykuXG4vL1xuLy8gRWFjaCBwYWNrYWdlJ3MgdHNjb25maWcgbWFwcyBpdHMgc2libGluZyBwYWNrYWdlcyAoYEBkb2N4LWVkaXRvci5kZXYvKmApIHRvIHRoZWlyXG4vLyBzb3VyY2VzLCBmb3IgYGJ1biBydW4gdHlwZWNoZWNrYC4gVGhlIGRlY2xhcmF0aW9uIGJ1aWxkcyBkcm9wIHRob3NlIG1hcHBpbmdzIGFuZCByZWFkXG4vLyB0aGUgc2libGluZ3MnIGJ1aWx0IGBkaXN0LyouZC50c2AgaW5zdGVhZCwgd2hpY2ggYGJ1aWxkOnBhY2thZ2VzYCBidWlsZHMgZmlyc3Q6IGNvbXBpbGluZ1xuLy8gdGhlIHNpYmxpbmcgc291cmNlcyBhZ2FpbiBtdWx0aXBsaWVkIHRoZSBtZW1vcnkgb2YgZXZlcnkgZGVjbGFyYXRpb24gYnVpbGQuXG4vL1xuLy8gVGhlIHNpYmxpbmdzIGFyZSBleGFjdGx5IHRoZSBvbmVzIHNjcmlwdHMvY2hlY2stYnVpbHQtc2libGluZ3MubWpzIGNoZWNrcyBmb3IgYSBjdXJyZW50XG4vLyBidWlsZC4gRXZlcnkgb3RoZXIgcGF0aCBzdGF5czogbG9jYWwgYWxpYXNlcyBzdWNoIGFzIHJlYWN0J3MgYEAvKmAsIHRoZSBwYWNrYWdlJ3Mgb3duXG4vLyBuYW1lLCBhbmQgcGFja2FnZXMgaXQgdXNlcyBvbmx5IGluIHRlc3RzLlxuXG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJztcbmltcG9ydCB7IGZpbGVVUkxUb1BhdGggfSBmcm9tICdub2RlOnVybCc7XG5pbXBvcnQgdHMgZnJvbSAndHlwZXNjcmlwdCc7XG5pbXBvcnQgeyBwYWNrYWdlTmFtZSB9IGZyb20gJy4vbGliL2RlY2xhcmF0aW9uLWZpbGVzLm1qcyc7XG5pbXBvcnQgeyBzaWJsaW5nc09mIH0gZnJvbSAnLi9jaGVjay1idWlsdC1zaWJsaW5ncy5tanMnO1xuXG4vKiogQHBhcmFtIHtzdHJpbmcgfCBVUkx9IGNvbmZpZ1VybCB0aGUgY2FsbGluZyB0c3VwIGNvbmZpZydzIGBpbXBvcnQubWV0YS51cmxgICovXG5leHBvcnQgZnVuY3Rpb24gZGVjbGFyYXRpb25Db21waWxlck9wdGlvbnMoY29uZmlnVXJsLCBleHRyYSA9IHt9KSB7XG4gIGNvbnN0IGZpbGUgPSBqb2luKGRpcm5hbWUoZmlsZVVSTFRvUGF0aChjb25maWdVcmwpKSwgJ3RzY29uZmlnLmpzb24nKTtcbiAgY29uc3QgeyBjb25maWcsIGVycm9yIH0gPSB0cy5yZWFkQ29uZmlnRmlsZShmaWxlLCB0cy5zeXMucmVhZEZpbGUpO1xuICBpZiAoZXJyb3IpIHRocm93IG5ldyBFcnJvcih0cy5mbGF0dGVuRGlhZ25vc3RpY01lc3NhZ2VUZXh0KGVycm9yLm1lc3NhZ2VUZXh0LCAnXFxuJykpO1xuICAvLyBUaGUgZWZmZWN0aXZlIHBhdGhzLCBpbmNsdWRpbmcgYW55IHRoYXQgYW4gYGV4dGVuZHNgIGJhc2UgZGVmaW5lcy5cbiAgY29uc3QgeyBvcHRpb25zIH0gPSB0cy5wYXJzZUpzb25Db25maWdGaWxlQ29udGVudChjb25maWcsIHRzLnN5cywgZGlybmFtZShmaWxlKSk7XG4gIGNvbnN0IHNpYmxpbmdzID0gc2libGluZ3NPZihkaXJuYW1lKGZpbGUpKTtcbiAgY29uc3QgcGF0aHMgPSBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgT2JqZWN0LmVudHJpZXMob3B0aW9ucy5wYXRocyA/PyB7fSkuZmlsdGVyKFxuICAgICAgKFtzcGVjaWZpZXJdKSA9PiAhc2libGluZ3MuaGFzKHBhY2thZ2VOYW1lKHNwZWNpZmllcikpXG4gICAgKVxuICApO1xuICAvLyBgcGF0aHNgIHRhcmdldHMgYXJlIHJlbGF0aXZlIHRvIHRoZSBjb25maWcgdGhhdCBkZWZpbmVzIHRoZW0sIHdoaWNoIGFuIGBleHRlbmRzYCBiYXNlXG4gIC8vIGNhbiBtb3ZlIGF3YXkgZnJvbSB0aGUgcGFja2FnZTogVHlwZVNjcmlwdCByZWNvcmRzIHRoYXQgZGlyZWN0b3J5IGFzIGBwYXRoc0Jhc2VQYXRoYC5cbiAgcmV0dXJuIHsgLi4uZXh0cmEsIHBhdGhzLCBwYXRoc0Jhc2U6IG9wdGlvbnMucGF0aHNCYXNlUGF0aCA/PyBkaXJuYW1lKGZpbGUpIH07XG59XG4iLCAiY29uc3QgX19pbmplY3RlZF9maWxlbmFtZV9fID0gXCIvVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2Mzkvc2NyaXB0cy9saWIvZGVjbGFyYXRpb24tZmlsZXMubWpzXCI7Y29uc3QgX19pbmplY3RlZF9kaXJuYW1lX18gPSBcIi9Vc2Vycy9qZWRyemVqYmxhc3p5ay90My13b3JrdHJlZXMvZG9jeC1lZGl0b3IvdDMtYmQyYjZiMzgtNzlkMDk4NzMxZWVhMTYzOS9zY3JpcHRzL2xpYlwiO2NvbnN0IF9faW5qZWN0ZWRfaW1wb3J0X21ldGFfdXJsX18gPSBcImZpbGU6Ly8vVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2Mzkvc2NyaXB0cy9saWIvZGVjbGFyYXRpb24tZmlsZXMubWpzXCI7Ly8gSGVscGVycyBzaGFyZWQgYnkgdGhlIGRlY2xhcmF0aW9uIGJ1aWxkczogc2NyaXB0cy9idWlsZC1jb3JlLWRlY2xhcmF0aW9ucy5tanMgZm9yIGNvcmUgYW5kXG4vLyBzY3JpcHRzL2J1aWxkLWRlY2xhcmF0aW9ucy5tanMgZm9yIGV2ZXJ5IHRzdXAgcGFja2FnZS5cblxuaW1wb3J0IHsgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnO1xuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnO1xuaW1wb3J0IHsgY3JlYXRlUmVxdWlyZSB9IGZyb20gJ25vZGU6bW9kdWxlJztcbmltcG9ydCB7IGRpcm5hbWUsIGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCByZXNvbHZlIH0gZnJvbSAnbm9kZTpwYXRoJztcblxuLyoqIGBAc2NvcGUvbmFtZS9zdWJgIFx1MjE5MiBgQHNjb3BlL25hbWVgLCBgbmFtZS9zdWJgIFx1MjE5MiBgbmFtZWAuICovXG5leHBvcnQgZnVuY3Rpb24gcGFja2FnZU5hbWUoc3BlY2lmaWVyKSB7XG4gIGNvbnN0IHBhcnRzID0gc3BlY2lmaWVyLnNwbGl0KCcvJyk7XG4gIHJldHVybiBzcGVjaWZpZXIuc3RhcnRzV2l0aCgnQCcpID8gcGFydHMuc2xpY2UoMCwgMikuam9pbignLycpIDogcGFydHNbMF07XG59XG5cbi8qKlxuICogVGhlIGVtaXR0ZWQgZGVjbGFyYXRpb24gZmlsZXMgYW4gaW1wb3J0IG9mIGB0YXJnZXRgIGNhbiBtZWFuLCBtb3N0IHNwZWNpZmljIGZpcnN0LiBBblxuICogZXh0ZW5zaW9uIGtlZXBzIGl0cyBtb2R1bGUga2luZDogYC5tdHNgIGFuZCBgLm1qc2AgbWFwIHRvIGAuZC5tdHNgLCBgLmN0c2AgYW5kIGAuY2pzYFxuICogdG8gYC5kLmN0c2AuIEEgcGF0aCB3aXRob3V0IG9uZSBjYW4gbmFtZSBhIGZpbGUgb3IgYSBkaXJlY3RvcnkgaW5kZXguXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBkZWNsYXJhdGlvbkNhbmRpZGF0ZXModGFyZ2V0KSB7XG4gIGNvbnN0IG1hdGNoID0gLyg/OlxcLmQpP1xcLihtfGMpPyg/OnRzfHRzeHxqc3xqc3gpJC8uZXhlYyh0YXJnZXQpO1xuICBpZiAoIW1hdGNoKSByZXR1cm4gW2Ake3RhcmdldH0uZC50c2AsIGpvaW4odGFyZ2V0LCAnaW5kZXguZC50cycpXTtcbiAgcmV0dXJuIFtgJHt0YXJnZXQuc2xpY2UoMCwgbWF0Y2guaW5kZXgpfS5kLiR7bWF0Y2hbMV0gPz8gJyd9dHNgXTtcbn1cblxuLyoqIGBwYXRoc2Agd2l0aCBldmVyeSB0YXJnZXQgbWFkZSBhYnNvbHV0ZSwgc28gYSB0c2NvbmZpZyBpbiBhbm90aGVyIGRpcmVjdG9yeSBjYW4gdXNlIHRoZW0uICovXG5leHBvcnQgZnVuY3Rpb24gYWJzb2x1dGVQYXRocyhwYXRocywgYmFzZSkge1xuICByZXR1cm4gT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgIE9iamVjdC5lbnRyaWVzKHBhdGhzKS5tYXAoKFtzcGVjaWZpZXIsIHRhcmdldHNdKSA9PiBbXG4gICAgICBzcGVjaWZpZXIsXG4gICAgICB0YXJnZXRzLm1hcCgodGFyZ2V0KSA9PiAoaXNBYnNvbHV0ZSh0YXJnZXQpID8gdGFyZ2V0IDogcmVzb2x2ZShiYXNlLCB0YXJnZXQpKSksXG4gICAgXSlcbiAgKTtcbn1cblxuLyoqXG4gKiBFdmVyeSBgbm9kZV9tb2R1bGVzL0B0eXBlc2AgZnJvbSBgZGlyYCB1cCB0byB0aGUgZmlsZXN5c3RlbSByb290OiBUeXBlU2NyaXB0J3MgZGVmYXVsdFxuICogYHR5cGVSb290c2AgZm9yIGEgdHNjb25maWcgaW4gYGRpcmAuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBkZWZhdWx0VHlwZVJvb3RzKGRpcikge1xuICBjb25zdCByb290cyA9IFtdO1xuICBmb3IgKGxldCBjdXJyZW50ID0gcmVzb2x2ZShkaXIpOyA7IGN1cnJlbnQgPSBkaXJuYW1lKGN1cnJlbnQpKSB7XG4gICAgY29uc3QgY2FuZGlkYXRlID0gam9pbihjdXJyZW50LCAnbm9kZV9tb2R1bGVzJywgJ0B0eXBlcycpO1xuICAgIGlmIChleGlzdHNTeW5jKGNhbmRpZGF0ZSkpIHJvb3RzLnB1c2goY2FuZGlkYXRlKTtcbiAgICBpZiAoZGlybmFtZShjdXJyZW50KSA9PT0gY3VycmVudCkgcmV0dXJuIHJvb3RzO1xuICB9XG59XG5cbi8qKlxuICogVGhlIGNvbXBpbGVyIG9wdGlvbnMgZXZlcnkgZGVjbGFyYXRpb24gZW1pdCBzaGFyZXMuIFR5cGVTY3JpcHQgNyBydW5zIHRoZW0gZnJvbSBhXG4gKiBnZW5lcmF0ZWQgdHNjb25maWcgaW4gYSB0ZW1wb3JhcnkgZGlyZWN0b3J5IHRoYXQgZXh0ZW5kcyB0aGUgcGFja2FnZSdzIG93biwgc28gdGhlIHR5cGVcbiAqIHJvb3RzIGFyZSBwaW5uZWQgdG8gdGhlIHBhY2thZ2U6IGZyb20gdGhlIHRlbXBvcmFyeSBkaXJlY3RvcnksIGBcInR5cGVzXCI6IFtcImJ1blwiXWAgd291bGRcbiAqIG5vdCByZXNvbHZlLlxuICovXG5leHBvcnQgZnVuY3Rpb24gZW1pdE9wdGlvbnMocGFja2FnZURpciwgcm9vdERpciwgb3V0RGlyKSB7XG4gIHJldHVybiB7XG4gICAgdHlwZVJvb3RzOiBkZWZhdWx0VHlwZVJvb3RzKHBhY2thZ2VEaXIpLFxuICAgIG5vRW1pdDogZmFsc2UsXG4gICAgZGVjbGFyYXRpb246IHRydWUsXG4gICAgZW1pdERlY2xhcmF0aW9uT25seTogdHJ1ZSxcbiAgICBkZWNsYXJhdGlvbk1hcDogZmFsc2UsXG4gICAgLy8gQSB0eXBlIGVycm9yIGFueXdoZXJlIGluIHRoZSBwcm9ncmFtIGZhaWxzIHRoZSBidWlsZCwgbm90IG9ubHkgYW4gZXJyb3IgdGhlXG4gICAgLy8gZGVjbGFyYXRpb24gZW1pdHRlciBpdHNlbGYgcmVwb3J0cy5cbiAgICBub0VtaXRPbkVycm9yOiB0cnVlLFxuICAgIHJvb3REaXIsXG4gICAgb3V0RGlyLFxuICAgIGluY3JlbWVudGFsOiBmYWxzZSxcbiAgICBjb21wb3NpdGU6IGZhbHNlLFxuICB9O1xufVxuXG4vKiogVGhlIFR5cGVTY3JpcHQgNyBjb21waWxlciBhIHBhY2thZ2UgaW5zdGFsbHMgYXMgYHR5cGVzY3JpcHQ3YC4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0eXBlc2NyaXB0N0NvbXBpbGVyKHBhY2thZ2VEaXIpIHtcbiAgY29uc3QgbWFuaWZlc3QgPSBjcmVhdGVSZXF1aXJlKGpvaW4ocGFja2FnZURpciwgJ3BhY2thZ2UuanNvbicpKS5yZXNvbHZlKFxuICAgICd0eXBlc2NyaXB0Ny9wYWNrYWdlLmpzb24nXG4gICk7XG4gIHJldHVybiBqb2luKGRpcm5hbWUobWFuaWZlc3QpLCAnYmluJywgJ3RzYycpO1xufVxuXG4vKipcbiAqIFJ1biBUeXBlU2NyaXB0IDcgb24gYSB0c2NvbmZpZywgYW5kIHJlamVjdCB3aXRoIGl0cyBkaWFnbm9zdGljcyB3aGVuIGl0IGZhaWxzLiBJdCBydW5zXG4gKiBhc3luY2hyb25vdXNseSwgc28gY29uY3VycmVudCB0c3VwIGNvbmZpZ3Mga2VlcCBidWlsZGluZyB3aGlsZSBvbmUgZW1pdHMsIGFuZCB0aGUgb3V0cHV0XG4gKiBpcyBjb2xsZWN0ZWQgd2l0aG91dCBhIHNpemUgbGltaXQsIHNvIGEgbG9uZyBkaWFnbm9zdGljIGxpc3QgaXMgbmV2ZXIgY3V0IG9mZi5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJ1blR5cGVTY3JpcHQ3KHBhY2thZ2VEaXIsIHRzY29uZmlnUGF0aCkge1xuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmVQcm9taXNlLCByZWplY3QpID0+IHtcbiAgICBjb25zdCBjaGlsZCA9IHNwYXduKFxuICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgIFt0eXBlc2NyaXB0N0NvbXBpbGVyKHBhY2thZ2VEaXIpLCAnLXAnLCB0c2NvbmZpZ1BhdGgsICctLXByZXR0eScsICdmYWxzZSddLFxuICAgICAgeyBjd2Q6IHBhY2thZ2VEaXIgfVxuICAgICk7XG4gICAgY29uc3Qgb3V0cHV0ID0gW107XG4gICAgY2hpbGQuc3Rkb3V0Lm9uKCdkYXRhJywgKGNodW5rKSA9PiBvdXRwdXQucHVzaChjaHVuaykpO1xuICAgIGNoaWxkLnN0ZGVyci5vbignZGF0YScsIChjaHVuaykgPT4gb3V0cHV0LnB1c2goY2h1bmspKTtcbiAgICBjaGlsZC5vbignZXJyb3InLCByZWplY3QpO1xuICAgIGNoaWxkLm9uKCdjbG9zZScsIChzdGF0dXMpID0+IHtcbiAgICAgIGlmIChzdGF0dXMgPT09IDApIHJldHVybiByZXNvbHZlUHJvbWlzZSgpO1xuICAgICAgcmVqZWN0KFxuICAgICAgICBuZXcgRXJyb3IoXG4gICAgICAgICAgYERlY2xhcmF0aW9uIGVtaXQgZmFpbGVkIGZvciAke3JlbGF0aXZlKHByb2Nlc3MuY3dkKCksIHBhY2thZ2VEaXIpIHx8ICcuJ306XFxuYCArXG4gICAgICAgICAgICBCdWZmZXIuY29uY2F0KG91dHB1dCkudG9TdHJpbmcoJ3V0ZjgnKVxuICAgICAgICApXG4gICAgICApO1xuICAgIH0pO1xuICB9KTtcbn1cblxuLyoqXG4gKiBUaGUgYEBwYWNrYWdlRG9jdW1lbnRhdGlvbmAgY29tbWVudCBvZiBhbiBlbnRyeSdzIHNvdXJjZSwgb3IgbnVsbC5cbiAqXG4gKiBUaGUgYnVuZGxlZCBkZWNsYXJhdGlvbnMgZHJvcCBhbiBlbnRyeSdzIGxlYWRpbmcgY29tbWVudHMsIHNvIEFQSSBFeHRyYWN0b3IgbmV2ZXIgc2F3IHRoZVxuICogcGFja2FnZSBkb2N1bWVudGF0aW9uIGV2ZXJ5IGVudHJ5IHdyaXRlcy4gRWFjaCBlbnRyeSBjaHVuayB0YWtlcyBpdCBiYWNrIGFzIGl0cyBiYW5uZXIuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwYWNrYWdlRG9jdW1lbnRhdGlvbk9mKHNvdXJjZSkge1xuICAvLyBBIHNjYW4sIG5vdCBhIHJlZ3VsYXIgZXhwcmVzc2lvbjogZWFjaCBjb21tZW50IGlzIHJlYWQgb25jZSwgd2hhdGV2ZXIgdGhlIHNvdXJjZSBob2xkcy5cbiAgZm9yIChsZXQgc3RhcnQgPSBzb3VyY2UuaW5kZXhPZignLyoqJyk7IHN0YXJ0ID49IDA7IHN0YXJ0ID0gc291cmNlLmluZGV4T2YoJy8qKicsIHN0YXJ0ICsgMykpIHtcbiAgICBjb25zdCBlbmQgPSBzb3VyY2UuaW5kZXhPZignKi8nLCBzdGFydCArIDMpO1xuICAgIGlmIChlbmQgPCAwKSByZXR1cm4gbnVsbDtcbiAgICBjb25zdCBjb21tZW50ID0gc291cmNlLnNsaWNlKHN0YXJ0LCBlbmQgKyAyKTtcbiAgICBpZiAoY29tbWVudC5pbmNsdWRlcygnQHBhY2thZ2VEb2N1bWVudGF0aW9uJykpIHJldHVybiBjb21tZW50O1xuICAgIHN0YXJ0ID0gZW5kIC0gMTtcbiAgfVxuICByZXR1cm4gbnVsbDtcbn1cbiIsICJjb25zdCBfX2luamVjdGVkX2ZpbGVuYW1lX18gPSBcIi9Vc2Vycy9qZWRyemVqYmxhc3p5ay90My13b3JrdHJlZXMvZG9jeC1lZGl0b3IvdDMtYmQyYjZiMzgtNzlkMDk4NzMxZWVhMTYzOS9zY3JpcHRzL2NoZWNrLWJ1aWx0LXNpYmxpbmdzLm1qc1wiO2NvbnN0IF9faW5qZWN0ZWRfZGlybmFtZV9fID0gXCIvVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2Mzkvc2NyaXB0c1wiO2NvbnN0IF9faW5qZWN0ZWRfaW1wb3J0X21ldGFfdXJsX18gPSBcImZpbGU6Ly8vVXNlcnMvamVkcnplamJsYXN6eWsvdDMtd29ya3RyZWVzL2RvY3gtZWRpdG9yL3QzLWJkMmI2YjM4LTc5ZDA5ODczMWVlYTE2Mzkvc2NyaXB0cy9jaGVjay1idWlsdC1zaWJsaW5ncy5tanNcIjsvLyBGYWlscyBhIHBhY2thZ2UgYnVpbGQgd2hlbiBhIHNpYmxpbmcgcGFja2FnZSBpdCB0eXBlcyBhZ2FpbnN0IGhhcyBubyBjdXJyZW50IGJ1aWxkLlxuLy9cbi8vIFBhY2thZ2UgZGVjbGFyYXRpb24gYnVpbGRzIHJlYWQgdGhlaXIgc2libGluZ3MnIGJ1aWx0IGBkaXN0LyouZC50c2AsIG5vdCB0aGVpciBzb3VyY2VzXG4vLyAoY29tcGlsaW5nIHRoZSBzb3VyY2VzIGFnYWluIHVzZWQgZm91ciB0aW1lcyB0aGUgbWVtb3J5KS4gYGJ1biBydW4gdHlwZWNoZWNrYCBzdGlsbCByZWFkc1xuLy8gc291cmNlcywgc28gYSBzdGFsZSBzaWJsaW5nIGJ1aWxkIHdvdWxkIHBhc3MgdHlwZWNoZWNrIGFuZCB0aGVuIHB1Ymxpc2ggb2xkIHR5cGVzIHdpdGhvdXRcbi8vIGEgd29yZC4gYGJ1aWxkOnBhY2thZ2VzYCBidWlsZHMgc2libGluZ3MgZmlyc3Q7IHRoaXMgbmFtZXMgdGhlIHNpYmxpbmcgdG8gYnVpbGQgd2hlbiBhXG4vLyBwYWNrYWdlIGlzIGJ1aWx0IGJ5IGl0c2VsZi5cbi8vXG4vLyBUaGUgc2libGluZ3MgYXJlIHRoZSBgQGRvY3gtZWRpdG9yLmRldi8qYCBgZGVwZW5kZW5jaWVzYCBhbmQgYHBlZXJEZXBlbmRlbmNpZXNgIG9mIHRoZVxuLy8gcGFja2FnZSBpbiB0aGUgY3VycmVudCBkaXJlY3RvcnksIGZvbGxvd2VkIHRyYW5zaXRpdmVseTogY29yZSdzIGRlY2xhcmF0aW9ucyBpbXBvcnRcbi8vIGkxOG4ncywgc28gZXZlcnkgcGFja2FnZSB0aGF0IHJlYWRzIGNvcmUgYWxzbyByZWFkcyBpMThuLlxuLy9cbi8vIFVzYWdlLCBmcm9tIGEgcGFja2FnZSBkaXJlY3Rvcnk6IG5vZGUgLi4vLi4vc2NyaXB0cy9jaGVjay1idWlsdC1zaWJsaW5ncy5tanNcblxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZGRpclN5bmMsIHJlYWRGaWxlU3luYywgcmVhbHBhdGhTeW5jLCBzdGF0U3luYyB9IGZyb20gJ25vZGU6ZnMnO1xuaW1wb3J0IHsgZGlybmFtZSwgam9pbiB9IGZyb20gJ25vZGU6cGF0aCc7XG5pbXBvcnQgeyBmaWxlVVJMVG9QYXRoLCBwYXRoVG9GaWxlVVJMIH0gZnJvbSAnbm9kZTp1cmwnO1xuXG5jb25zdCBwYWNrYWdlcyA9IGpvaW4oZGlybmFtZShmaWxlVVJMVG9QYXRoKGltcG9ydC5tZXRhLnVybCkpLCAnLi4nLCAncGFja2FnZXMnKTtcbmNvbnN0IG1hbmlmZXN0ID0gKGRpcikgPT4gSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihkaXIsICdwYWNrYWdlLmpzb24nKSwgJ3V0ZjgnKSk7XG5cbi8qKiBXb3Jrc3BhY2UgcGFja2FnZSBuYW1lIFx1MjE5MiBkaXJlY3RvcnkuICovXG5mdW5jdGlvbiB3b3Jrc3BhY2UoKSB7XG4gIGNvbnN0IGJ5TmFtZSA9IG5ldyBNYXAoKTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiByZWFkZGlyU3luYyhwYWNrYWdlcywgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pKSB7XG4gICAgY29uc3QgZGlyID0gam9pbihwYWNrYWdlcywgZW50cnkubmFtZSk7XG4gICAgaWYgKGVudHJ5LmlzRGlyZWN0b3J5KCkgJiYgZXhpc3RzU3luYyhqb2luKGRpciwgJ3BhY2thZ2UuanNvbicpKSlcbiAgICAgIGJ5TmFtZS5zZXQobWFuaWZlc3QoZGlyKS5uYW1lLCBkaXIpO1xuICB9XG4gIHJldHVybiBieU5hbWU7XG59XG5cbi8qKiBUaGUgd29ya3NwYWNlIHBhY2thZ2VzIGBkaXJgIGRlcGVuZHMgb24sIGRpcmVjdGx5IG9yIHRocm91Z2ggYW5vdGhlciBzaWJsaW5nLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNpYmxpbmdzT2YoZGlyLCBieU5hbWUgPSB3b3Jrc3BhY2UoKSkge1xuICBjb25zdCBmb3VuZCA9IG5ldyBNYXAoKTtcbiAgY29uc3QgdmlzaXQgPSAoY3VycmVudCkgPT4ge1xuICAgIGNvbnN0IHsgZGVwZW5kZW5jaWVzID0ge30sIHBlZXJEZXBlbmRlbmNpZXMgPSB7fSB9ID0gbWFuaWZlc3QoY3VycmVudCk7XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIE9iamVjdC5rZXlzKHsgLi4uZGVwZW5kZW5jaWVzLCAuLi5wZWVyRGVwZW5kZW5jaWVzIH0pKSB7XG4gICAgICBjb25zdCBzaWJsaW5nID0gYnlOYW1lLmdldChuYW1lKTtcbiAgICAgIGlmICghc2libGluZyB8fCBmb3VuZC5oYXMobmFtZSkpIGNvbnRpbnVlO1xuICAgICAgZm91bmQuc2V0KG5hbWUsIHNpYmxpbmcpO1xuICAgICAgdmlzaXQoc2libGluZyk7XG4gICAgfVxuICB9O1xuICB2aXNpdChkaXIpO1xuICByZXR1cm4gZm91bmQ7XG59XG5cbi8qKiBNb2RpZmljYXRpb24gdGltZXMgb2YgdGhlIGZpbGVzIHVuZGVyIGBkaXJgIHRoYXQgbWF0Y2ggYHRlc3RgLCBza2lwcGluZyB0ZXN0cy4gKi9cbmZ1bmN0aW9uIG10aW1lcyhkaXIsIHRlc3QpIHtcbiAgY29uc3QgdGltZXMgPSBbXTtcbiAgY29uc3Qgd2FsayA9IChjdXJyZW50KSA9PiB7XG4gICAgZm9yIChjb25zdCBlbnRyeSBvZiByZWFkZGlyU3luYyhjdXJyZW50LCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkpIHtcbiAgICAgIGlmIChlbnRyeS5uYW1lID09PSAnX190ZXN0c19fJyB8fCBlbnRyeS5uYW1lID09PSAnbm9kZV9tb2R1bGVzJykgY29udGludWU7XG4gICAgICBjb25zdCBwYXRoID0gam9pbihjdXJyZW50LCBlbnRyeS5uYW1lKTtcbiAgICAgIC8vIEEgZGlyZWN0b3J5J3Mgb3duIHRpbWUgbW92ZXMgd2hlbiBhIGZpbGUgaW4gaXQgaXMgZGVsZXRlZCBvciByZW5hbWVkLlxuICAgICAgaWYgKGVudHJ5LmlzRGlyZWN0b3J5KCkpIHtcbiAgICAgICAgdGltZXMucHVzaChzdGF0U3luYyhwYXRoKS5tdGltZU1zKTtcbiAgICAgICAgd2FsayhwYXRoKTtcbiAgICAgIH0gZWxzZSBpZiAodGVzdChlbnRyeS5uYW1lKSkgdGltZXMucHVzaChzdGF0U3luYyhwYXRoKS5tdGltZU1zKTtcbiAgICB9XG4gIH07XG4gIGlmIChleGlzdHNTeW5jKGRpcikpIHdhbGsoZGlyKTtcbiAgcmV0dXJuIHRpbWVzO1xufVxuXG4vKiogV2h5IGEgc2libGluZydzIGJ1aWxkIGNhbm5vdCBiZSByZWFkLCBvciBudWxsIHdoZW4gaXQgaXMgY3VycmVudC4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzdGFsZW5lc3MobmFtZSwgZGlyKSB7XG4gIGNvbnN0IGJ1aWx0ID0gbXRpbWVzKGpvaW4oZGlyLCAnZGlzdCcpLCAoZmlsZSkgPT4gZmlsZS5lbmRzV2l0aCgnLmQudHMnKSk7XG4gIGlmIChidWlsdC5sZW5ndGggPT09IDApIHJldHVybiBgJHtuYW1lfSBoYXMgbm8gYnVpbHQgZGVjbGFyYXRpb25zYDtcbiAgLy8gRXZlcnl0aGluZyB0aGF0IHNoYXBlcyB0aGUgZW1pdHRlZCBkZWNsYXJhdGlvbnM6IHNvdXJjZXMsIHBhY2thZ2UuanNvbiBleHBvcnRzLCB0aGVcbiAgLy8gdHNjb25maWcgZmlsZXMsIGFuZCBlbi5qc29uLCB0aGUgbG9jYWxlIGkxOG4ncyB0eXBlcyBjb21lIGZyb20uIFRoZSBvdGhlciBsb2NhbGUgZmlsZXNcbiAgLy8gZG8gbm90IGNoYW5nZSBhbnkgdHlwZS5cbiAgY29uc3QgaW5wdXRzID0gW1xuICAgIC4uLm10aW1lcyhcbiAgICAgIGpvaW4oZGlyLCAnc3JjJyksXG4gICAgICAoZmlsZSkgPT4gL1xcLih0c3g/fHZ1ZXxqc29uKSQvLnRlc3QoZmlsZSkgJiYgIS9cXC50ZXN0XFwuLy50ZXN0KGZpbGUpXG4gICAgKSxcbiAgICAuLi5yZWFkZGlyU3luYyhkaXIpXG4gICAgICAuZmlsdGVyKChmaWxlKSA9PiAvXihwYWNrYWdlfHRzY29uZmlnLip8ZW4pXFwuanNvbiQvLnRlc3QoZmlsZSkpXG4gICAgICAubWFwKChmaWxlKSA9PiBzdGF0U3luYyhqb2luKGRpciwgZmlsZSkpLm10aW1lTXMpLFxuICBdO1xuICBjb25zdCBvbGRlc3RCdWlsdCA9IGJ1aWx0LnJlZHVjZSgoYSwgYikgPT4gTWF0aC5taW4oYSwgYikpO1xuICBjb25zdCBuZXdlc3RJbnB1dCA9IGlucHV0cy5yZWR1Y2UoKGEsIGIpID0+IE1hdGgubWF4KGEsIGIpLCAwKTtcbiAgcmV0dXJuIG5ld2VzdElucHV0ID4gb2xkZXN0QnVpbHRcbiAgICA/IGAke25hbWV9J3MgYnVpbHQgZGVjbGFyYXRpb25zIGFyZSBvbGRlciB0aGFuIGl0cyBzb3VyY2VgXG4gICAgOiBudWxsO1xufVxuXG5pZiAocHJvY2Vzcy5hcmd2WzFdICYmIGltcG9ydC5tZXRhLnVybCA9PT0gcGF0aFRvRmlsZVVSTChyZWFscGF0aFN5bmMocHJvY2Vzcy5hcmd2WzFdKSkuaHJlZikge1xuICBjb25zdCBwcm9ibGVtcyA9IFsuLi5zaWJsaW5nc09mKHByb2Nlc3MuY3dkKCkpXVxuICAgIC5tYXAoKFtuYW1lLCBkaXJdKSA9PiBzdGFsZW5lc3MobmFtZSwgZGlyKSlcbiAgICAuZmlsdGVyKEJvb2xlYW4pO1xuICBpZiAocHJvYmxlbXMubGVuZ3RoID4gMCkge1xuICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICBgJHtwcm9ibGVtcy5qb2luKCc7ICcpfS4gVGhpcyBwYWNrYWdlJ3MgZGVjbGFyYXRpb25zIHJlYWQgdGhlbS4gYCArXG4gICAgICAgICdSdW4gYGJ1biBydW4gYnVpbGQ6cGFja2FnZXNgLCBvciBidWlsZCB0aG9zZSBwYWNrYWdlcyBmaXJzdC4nXG4gICAgKTtcbiAgICBwcm9jZXNzLmV4aXQoMSk7XG4gIH1cbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFBNFosU0FBUyxvQkFBb0I7OztBQ1l6YixTQUFTLGNBQUFBLGFBQVksYUFBYSxnQkFBQUMsZUFBYyxRQUFRLHFCQUFxQjtBQUM3RSxTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGNBQWM7QUFDdkIsU0FBUyxVQUFVLFdBQUFDLFVBQVMsY0FBQUMsYUFBWSxRQUFBQyxPQUFNLFlBQUFDLFdBQVUsV0FBQUMsZ0JBQWU7QUFDdkUsU0FBUyxpQkFBQUMsc0JBQXFCO0FBQzlCLFNBQVMsY0FBYztBQUN2QixPQUFPLFNBQVM7OztBQ1BoQixTQUFTLFdBQUFDLFVBQVMsUUFBQUMsYUFBWTtBQUM5QixTQUFTLGlCQUFBQyxzQkFBcUI7QUFDOUIsT0FBTyxRQUFROzs7QUNWZixTQUFTLGFBQWE7QUFDdEIsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxxQkFBcUI7QUFDOUIsU0FBUyxTQUFTLFlBQVksTUFBTSxVQUFVLGVBQWU7QUFHdEQsU0FBUyxZQUFZLFdBQVc7QUFDckMsUUFBTSxRQUFRLFVBQVUsTUFBTSxHQUFHO0FBQ2pDLFNBQU8sVUFBVSxXQUFXLEdBQUcsSUFBSSxNQUFNLE1BQU0sR0FBRyxDQUFDLEVBQUUsS0FBSyxHQUFHLElBQUksTUFBTSxDQUFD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LElBTVIsVUFBVTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUEsSUFLVixVQUFVLENBQUMsU0FBUyxXQUFXO0FBQUEsRUFDakMsQ0FBQztBQUNIOyIsCiAgIm5hbWVzIjogWyJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJkaXJuYW1lIiwgImlzQWJzb2x1dGUiLCAiam9pbiIsICJyZWxhdGl2ZSIsICJyZXNvbHZlIiwgImZpbGVVUkxUb1BhdGgiLCAiZGlybmFtZSIsICJqb2luIiwgImZpbGVVUkxUb1BhdGgiLCAibWFuaWZlc3QiLCAiZXhpc3RzU3luYyIsICJkaXJuYW1lIiwgImpvaW4iLCAiam9pbiIsICJkaXJuYW1lIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJkaXJuYW1lIiwgImZpbGVVUkxUb1BhdGgiLCAibWFuaWZlc3QiLCAicmVzb2x2ZSIsICJkaXJuYW1lIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJtYW5pZmVzdCIsICJyZWFkRmlsZVN5bmMiLCAicmVsYXRpdmUiLCAiaXNBYnNvbHV0ZSIsICJmaWxlVVJMVG9QYXRoIiwgIl9faW5qZWN0ZWRfaW1wb3J0X21ldGFfdXJsX18iXQp9Cg==
