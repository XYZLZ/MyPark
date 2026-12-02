// Prints, as JSON, the style the given utility classes resolve to on native.
//
// Jest never runs Uniwind's Metro transform, so className strings are not resolved in tests. This builds the
// real src/global.css with Tailwind and applies Uniwind's rule (store.ts resolveStyles + cascade.ts): for each
// property the declaration that comes last in the generated CSS wins, whatever the order inside className.
// Only plain, unprefixed utilities (one layer, one specificity) are supported. Theme variables are inlined.
//
// Usage: node src/testing/tailwind-cascade.mjs text-ink text-brand-primary-contrast
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compile } from '@tailwindcss/node';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const classes = process.argv.slice(2);
const compiler = await compile(await readFile(path.join(srcDir, 'global.css'), 'utf8'), {
  base: srcDir,
  onDependency() {},
});
const css = compiler.build(classes);

const vars = Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const resolve = (value) => value.replace(/var\((--[\w-]+)\)/g, (_, name) => resolve(vars[name] ?? `var(${name})`));

const wanted = new Set(classes);
const style = {};
for (const rule of css.matchAll(/\.((?:\\.|[^\s{,\\])+)\s*\{([^{}]*)\}/g)) {
  if (!wanted.has(rule[1].replace(/\\(.)/g, '$1'))) continue;
  for (const decl of rule[2].matchAll(/([\w-]+):\s*([^;]+);/g)) {
    if (!decl[1].startsWith('--')) style[decl[1]] = resolve(decl[2].trim());
  }
}
process.stdout.write(JSON.stringify(style));
