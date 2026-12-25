import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const entries = Object.keys(manifest.exports)
  .filter((name) => name !== './browser')
  .map((name) => `src/${name.slice(2)}.ts`);
const staging = await mkdtemp(join(root, '.score-build-'));

async function compile(output) {
  const settings = {
    absWorkingDir: root,
    bundle: true,
    format: 'esm',
    target: 'es2023',
  };
  await build({
    ...settings,
    entryPoints: entries,
    outdir: output,
    outExtension: { '.js': '.mjs' },
    platform: 'neutral',
    packages: 'external',
    splitting: true,
  });

  const browser = await build({
    ...settings,
    entryPoints: ['src/browser.ts'],
    outfile: join(output, 'browser.mjs'),
    platform: 'browser',
    minify: true,
    legalComments: 'external',
    banner: { js: `/* Generated from ${manifest.name}@${manifest.version}. See chorale-score-LICENSE.txt. */` },
    metafile: true,
    plugins: [{
      name: 'use-host-abcjs',
      setup(builder) {
        builder.onResolve({ filter: /^abcjs$/ }, () => ({ path: 'abcjs', namespace: 'host' }));
        builder.onLoad({ filter: /^abcjs$/, namespace: 'host' }, () => ({
          contents: 'export default globalThis.ABCJS;',
          loader: 'js',
        }));
      },
    }],
  });

  const packageRoots = new Set();
  for (const input of Object.keys(browser.metafile.inputs)) {
    const segments = resolve(root, input).split(sep);
    const index = segments.lastIndexOf('node_modules');
    if (index < 0) continue;
    const scope = segments[index + 1].startsWith('@');
    packageRoots.add(segments.slice(0, index + (scope ? 3 : 2)).join(sep));
  }
  const notices = [await readFile(join(root, 'LICENSE'), 'utf8')];
  for (const dependency of [...packageRoots].sort()) {
    const manifest = JSON.parse(await readFile(join(dependency, 'package.json'), 'utf8'));
    const licenseFiles = (await readdir(dependency)).filter((name) => /^(license|copying)(\.|$)/i.test(name));
    if (!licenseFiles.length) throw new Error(`Missing license text for ${relative(dirname(dependency), dependency)}`);
    const licenses = await Promise.all(licenseFiles.sort().map((name) => readFile(join(dependency, name), 'utf8')));
    notices.push(`${manifest.name}@${manifest.version}\n\n${licenses.join('\n')}`);
  }
  const linkedNotices = join(output, 'browser.mjs.LEGAL.txt');
  const sourceNotices = await readFile(linkedNotices, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  if (sourceNotices.trim()) notices.push(sourceNotices.trim().replace(/[ \t]+$/gm, ''));
  await writeFile(join(output, 'browser-LICENSE.txt'), notices.join('\n\n---\n\n') + '\n');
  await rm(linkedNotices, { force: true });

  const require = createRequire(import.meta.url);
  const compiler = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
  execFileSync(process.execPath, [compiler, '-p', 'tsconfig.json', '--outDir', join(output, 'types')], {
    cwd: root,
    stdio: 'inherit',
  });
  const declarations = ['editing/measures.d.mts', 'musicxml/decode.d.mts', 'structure/abc-source.d.mts', 'structure/score-timing.d.mts'];
  await Promise.all(declarations.map(async (file) => {
    const destination = join(output, 'types', file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(root, 'src', file), destination);
  }));
}

try {
  await compile(staging);
  const output = join(root, 'dist');
  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
