import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "mcp/dist");
const stage = join(dist, "extension");
const output = join(dist, "circal.mcpb");
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const metadata = await readJson(join(root, "mcp/package.json"));
const manifest = await readJson(join(root, "mcp/extension/manifest.json"));

// The template omits release metadata so the npm package remains its one source.
Object.assign(manifest, {
  version: metadata.version,
  license: metadata.license,
  repository: {
    type: metadata.repository.type,
    url: metadata.repository.url.replace(/^git\+/, ""),
  },
  homepage: "https://circal.day",
  documentation: metadata.homepage,
  support: metadata.bugs,
});

await rm(stage, { recursive: true, force: true });
await rm(output, { force: true });
await mkdir(join(stage, "server"), { recursive: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: ["mcp/index.ts"],
  outfile: join(stage, "server/circal.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "@": join(root, "src") },
  metafile: true,
  legalComments: "linked",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});

const builtins = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));
for (const file of Object.values(result.metafile.outputs)) {
  for (const imported of file.imports) {
    if (imported.external && !builtins.has(imported.path.replace(/^node:/, ""))) {
      throw new Error(`The extension has an unbundled dependency: ${imported.path}`);
    }
  }
}

// Use the bundle's actual inputs, rather than copying the development dependency tree.
const packages = new Map();
const packageRoots = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.split(/[\\/]/).includes("node_modules")) continue;
  let directory = dirname(await realpath(resolve(root, input)));
  const visited = [];
  let found;
  while (!found) {
    if (packageRoots.has(directory)) {
      found = packageRoots.get(directory);
      break;
    }
    visited.push(directory);
    try {
      const info = await readJson(join(directory, "package.json"));
      if (info.name && info.version) found = { directory, info };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!found) {
      const parent = dirname(directory);
      if (parent === directory) throw new Error(`No package metadata for bundled input ${input}`);
      directory = parent;
    }
  }
  for (const visitedDirectory of visited) packageRoots.set(visitedDirectory, found);
  packages.set(`${found.info.name}@${found.info.version}`, found);
}

const notices = [];
for (const [id, { directory, info }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const destination = join(stage, "licenses", id.replaceAll("/", "__"));
  const entries = await readdir(directory, { withFileTypes: true });
  const legalFiles = entries.filter(
    (entry) => entry.isFile() && /^(licen[cs]e|copying|notice|authors)([._-]|$)/i.test(entry.name),
  );
  if (!legalFiles.some((entry) => /^(licen[cs]e|copying)/i.test(entry.name))) {
    throw new Error(`Bundled dependency ${id} has no license text in ${directory}`);
  }
  await mkdir(destination, { recursive: true });
  for (const entry of legalFiles) {
    await copyFile(join(directory, entry.name), join(destination, entry.name));
  }
  notices.push({
    name: info.name,
    version: info.version,
    license: info.license,
    repository: info.repository,
    notices: legalFiles.map((entry) =>
      relative(stage, join(destination, entry.name)).split(sep).join("/"),
    ),
  });
}

await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
await copyFile(join(root, "public/icon-512.png"), join(stage, "icon.png"));
await writeFile(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
await writeFile(join(stage, "THIRD_PARTY_NOTICES.json"), `${JSON.stringify(notices, null, 2)}\n`);

const cli = join(dirname(require.resolve("@anthropic-ai/mcpb")), "cli/cli.js");
for (const args of [
  ["validate", join(stage, "manifest.json")],
  ["pack", stage, output],
]) {
  const packed = spawnSync(process.execPath, [cli, ...args], { cwd: root, stdio: "inherit" });
  if (packed.error) throw packed.error;
  if (packed.status !== 0)
    throw new Error(`mcpb ${args[0]} failed with exit code ${packed.status}`);
}
console.log(`Extension: ${output}`);
