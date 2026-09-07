import { build } from 'esbuild';
import { mkdir, copyFile, readdir } from 'node:fs/promises';

if (process.argv[2] === 'test') {
  const tests = (await readdir('test')).filter(file => file.endsWith('.test.ts'));
  await build({ entryPoints: tests.map(file => `test/${file}`), bundle: true,
    platform: 'node', format: 'cjs', outdir: '.test', outExtension: { '.js': '.cjs' } });
} else {
  const outdir = 'dist/learning-path';
  await mkdir(outdir, { recursive: true });
  await build({ entryPoints: ['src/main.ts'], outfile: `${outdir}/main.js`, bundle: true,
    external: ['obsidian'], format: 'cjs', platform: 'browser', target: 'es2022', minify: true });
  for (const file of ['manifest.json', 'styles.css']) await copyFile(file, `${outdir}/${file}`);
}
