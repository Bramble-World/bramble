import { cp, mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

/**
 * Bundles everything in the image that is not the Next.js app.
 *
 * The worker, the sweeps and the migrator all run from the same container as
 * the web process — one image, three ways to start it — and that image has no dev
 * dependencies in it. Without a bundle each of those entrypoints would need
 * `tsx`, `typescript` and the whole dependency tree present at runtime, which is
 * a build toolchain shipped to production so that four files can be read.
 *
 * ESM output, because `import.meta.dirname` is how the migrator finds its SQL and
 * there is no honest equivalent in a CommonJS bundle. Node needs to be told, so a
 * `dist/package.json` declaring `type: module` goes out with it.
 */

const OUT = 'dist';

/** Entry → output. The output paths are the contract with porter.yaml. */
const ENTRIES = {
  'src/worker/main.ts': `${OUT}/worker/import-worker.js`,
  'src/sweeps/arc-sweep.ts': `${OUT}/sweeps/arc-sweep.js`,
  'src/sweeps/import-sweep.ts': `${OUT}/sweeps/import-sweep.js`,
  'src/sweeps/guest-sweep.ts': `${OUT}/sweeps/guest-sweep.js`,
  'src/sweeps/push-sweep.ts': `${OUT}/sweeps/push-sweep.js`,
  'src/sweeps/ending-sweep.ts': `${OUT}/sweeps/ending-sweep.js`,
  'src/sweeps/cast-sweep.ts': `${OUT}/sweeps/cast-sweep.js`,
  'src/sweeps/reply-sweep.ts': `${OUT}/sweeps/reply-sweep.js`,
  'src/sweeps/duet-premise-sweep.ts': `${OUT}/sweeps/duet-premise-sweep.js`,
  'src/db/migrate.ts': `${OUT}/db/migrate.js`,
  'src/scripts/delete-account.ts': `${OUT}/scripts/delete-account.js`,
  'src/scripts/send-test-push.ts': `${OUT}/scripts/send-test-push.js`,
  'src/scripts/review-reports.ts': `${OUT}/scripts/review-reports.js`,
  'src/scripts/show-life.ts': `${OUT}/scripts/show-life.js`,
  'src/scripts/reset-play.ts': `${OUT}/scripts/reset-play.js`,
  'src/scripts/judge-current-casts.ts': `${OUT}/scripts/judge-current-casts.js`,
  'src/scripts/judge-story-cards.ts': `${OUT}/scripts/judge-story-cards.js`,
  'src/scripts/judge-pool-audience.ts': `${OUT}/scripts/judge-pool-audience.js`,
  'src/scripts/backfill-standings.ts': `${OUT}/scripts/backfill-standings.js`,
  'src/scripts/backfill-life.ts': `${OUT}/scripts/backfill-life.js`,
  'src/scripts/backfill-texting-voices.ts': `${OUT}/scripts/backfill-texting-voices.js`,
  'src/scripts/backfill-player-canon.ts': `${OUT}/scripts/backfill-player-canon.js`,
  'src/scripts/merge-duplicate-people.ts': `${OUT}/scripts/merge-duplicate-people.js`,
  'src/scripts/play-through.ts': `${OUT}/scripts/play-through.js`,
};

await Promise.all(
  Object.entries(ENTRIES).map(([entry, outfile]) =>
    build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      // Matches .nvmrc and the image's base. Lower and esbuild downlevels syntax
      // Node already has; higher and it emits syntax Node does not.
      target: 'node22',
      format: 'esm',
      /**
       * Gives the bundle a working `require`.
       *
       * Half this dependency tree is still CommonJS, and esbuild's ESM output
       * replaces their `require()` calls with a shim that throws — so the bundle
       * builds cleanly and then dies on `Dynamic require of "fs"` the first time
       * dotenv loads. The shim checks for a real `require` before throwing, so
       * defining one from `import.meta.url` is all it needs.
       */
      banner: {
        js: [
          "import { createRequire as __createRequire } from 'node:module';",
          'const require = __createRequire(import.meta.url);',
        ].join('\n'),
      },
      sourcemap: true,
      // Bundled in, deliberately. Resolving `@/...` at runtime would need the
      // tsconfig and a loader hook in the image; esbuild reads `paths` from
      // tsconfig.json itself and the alias disappears into the output.
      tsconfig: 'tsconfig.json',
      // A bundle minified is a stack trace that names no function. These run
      // unattended, so legibility when one fails is worth more than the bytes.
      minify: false,
      logLevel: 'info',
    })
  )
);

// `type: module`, so Node reads the `.js` files above as ESM. The repo's own
// package.json deliberately does not say this — Next owns that decision for the
// app — so it is declared here, next to the output it describes.
await writeFile(`${OUT}/package.json`, `${JSON.stringify({ type: 'module' }, null, 2)}\n`);

// The migrator reads these at runtime, so they travel with it rather than being
// bundled. They are SQL files; there is nothing to compile.
await mkdir(`${OUT}/db`, { recursive: true });
await cp('src/db/drizzle', `${OUT}/db/drizzle`, { recursive: true });
