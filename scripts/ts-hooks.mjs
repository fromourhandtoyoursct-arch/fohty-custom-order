// Loads the Worker's source in Node for the tests: `npm test` passes it with
// `node --import ./scripts/ts-hooks.mjs`, and a test that loads the source imports it
// first, so the file also runs alone with `node --test <file>`.
// The source imports its own files with no extension, as wrangler's bundler allows,
// and uses TypeScript that Node's type stripping refuses (parameter properties, .tsx):
// these hooks resolve the extensionless imports and compile .ts and .tsx with
// esbuild (installed with wrangler), with the JSX settings of tsconfig.json.
import { registerHooks } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL;
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && parent?.startsWith('file:')) {
      const base = fileURLToPath(new URL(specifier, parent));
      if (!isFile(base)) {
        for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
          if (isFile(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const loader = url.endsWith('.tsx') ? 'tsx' : url.endsWith('.ts') ? 'ts' : null;
    if (!loader || !url.startsWith('file:')) return nextLoad(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), {
      loader, format: 'esm', jsx: 'automatic', jsxImportSource: 'hono/jsx', sourcefile: path,
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
