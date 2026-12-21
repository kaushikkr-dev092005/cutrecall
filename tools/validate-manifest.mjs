// Offline manifest check against the JSON schema shipped with @forge/manifest.
// Does not replace `forge lint` (which needs a login and also checks code), but catches field errors early.
// Paths come from this file's location, so the script works from any working directory.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(resolve(root, 'package.json'));

function fail(message) {
  console.error(`validate-manifest: ${message}`);
  process.exit(1);
}

// ajv and yaml are not direct dependencies: they arrive through @forge/cli. Say so if that stops being true.
function load(id) {
  try {
    return require(id);
  } catch (error) {
    fail(`cannot resolve "${id}" from ${root} (${error.code ?? error.message}). Run "npm ci" in the repository root. If it still fails, "${id}" is no longer installed transitively and must become a devDependency.`);
  }
}

const Ajv = load('ajv');
const YAML = load('yaml');
// @forge/manifest restricts its "exports", so find its package directory from the main entry (<pkg>/out/index.js).
const forgeManifestDir = (() => {
  try {
    return resolve(dirname(require.resolve('@forge/manifest')), '..');
  } catch (error) {
    return fail(`cannot resolve "@forge/manifest" from ${root} (${error.code ?? error.message}). Run "npm ci" in the repository root.`);
  }
})();
const schemaPath = resolve(forgeManifestDir, 'out', 'schema', 'manifest-schema.json');
const manifestPath = resolve(root, 'manifest.yml');
const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    return fail(`cannot read ${path}: ${error.message}`);
  }
};

const schema = JSON.parse(read(schemaPath));
let manifest;
try {
  manifest = YAML.parse(read(manifestPath));
} catch (error) {
  fail(`${manifestPath} is not valid YAML: ${error.message}`);
}
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const ok = ajv.validate(schema, manifest);
const version = JSON.parse(read(resolve(forgeManifestDir, 'package.json'))).version;
if (!ok) {
  console.error(`manifest.yml FAILS @forge/manifest ${version} schema:`);
  for (const e of ajv.errors.slice(0, 30)) console.error(` ${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`);
  process.exit(1);
}
const modules = Object.entries(manifest.modules).map(([k, v]) => `${k} x${v.length}`).join(', ');
console.log(`manifest.yml passes @forge/manifest ${version} schema: ${modules}; scopes ${manifest.permissions.scopes.join(', ')}`);
