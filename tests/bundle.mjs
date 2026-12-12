import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const wxtRequire = createRequire(require.resolve('wxt'));
const { build } = wxtRequire('esbuild');
const temporaryDirectories = new Set();
process.once('exit', () => {
  for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
});
export async function loadModules(root, entries) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'clipper-batch1-test-'));
  temporaryDirectories.add(tmp);
  const outfile = path.join(tmp, 'modules.cjs');
  await build({ stdin: { contents: entries.map(e => `export * from '${e}';`).join('\n'), resolveDir: root, loader:'ts' },
    bundle:true, platform:'node', format:'cjs', alias:{'@':root}, outfile,logLevel:'silent' });
  return require(outfile);
}
