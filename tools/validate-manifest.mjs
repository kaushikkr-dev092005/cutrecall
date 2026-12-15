// Offline manifest check against the JSON schema shipped with @forge/manifest.
// Does not replace `forge lint` (which needs a login and also checks code), but catches field errors early.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Ajv = require('ajv');
const YAML = require('yaml');
const schema = JSON.parse(readFileSync('node_modules/@forge/manifest/out/schema/manifest-schema.json', 'utf8'));
const manifest = YAML.parse(readFileSync('manifest.yml', 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const ok = ajv.validate(schema, manifest);
const version = JSON.parse(readFileSync('node_modules/@forge/manifest/package.json', 'utf8')).version;
if (!ok) {
  console.error(`manifest.yml FAILS @forge/manifest ${version} schema:`);
  for (const e of ajv.errors.slice(0, 30)) console.error(` ${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`);
  process.exit(1);
}
const modules = Object.entries(manifest.modules).map(([k, v]) => `${k}????????????${v.length}`).join(', ');
console.log(`manifest.yml passes @forge/manifest ${version} schema: ${modules}; scopes ${manifest.permissions.scopes.join(', ')}`);
