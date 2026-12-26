// `npm run check:migrations` (issue #16): exits non-zero while the live D1 has
// migrations to apply, so a go-live never promotes a version over a database that
// lacks its tables. Runs `wrangler d1 migrations list fothy --remote` and reads its
// output: exit 0 when it says "No migrations to apply!", 1 when it lists
// "Migrations to be applied:", 2 for a failed run or any other output.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Migrations that cannot be re-run (SQLite has no ADD COLUMN IF NOT EXISTS): apply
// them only through wrangler's migration tool (`npm run migrate:remote`, which runs
// `npm run db:migrate`), which records them in d1_migrations.
export const ONE_SHOT = ['0003_gift_delivery.sql', '0007_gift_reminders.sql', '0009_gift_delivered_note.sql', '0011_custom_order_confirm.sql', '0013_nail_sizes.sql', '0014_tax_state.sql'];

const NONE = 'No migrations to apply!';
const PENDING = 'Migrations to be applied:';

export function migrationVerdict(output, status) {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  if (status !== 0) {
    return { code: 2, pending: [], message: `wrangler exited ${status}: ${lines.at(-1) ?? '(no output)'}` };
  }
  const at = lines.findIndex((l) => l === PENDING);
  if (at >= 0) {
    const pending = lines.slice(at + 1).flatMap((l) => l.match(/\b\d{4}_[\w.-]+\.sql\b/g) ?? []);
    if (pending.length === 0) {
      return { code: 2, pending, message: `"${PENDING}" with no migration names after it` };
    }
    const named = pending.map((n) => (ONE_SHOT.includes(n) ? `${n} (one-shot ALTER TABLE)` : n));
    return { code: 1, pending, message: `Pending D1 migrations: ${named.join(', ')}. Run npm run migrate:remote before wrangler versions deploy.` };
  }
  if (lines.some((l) => l.endsWith(NONE))) {
    return { code: 0, pending: [], message: 'No pending D1 migrations.' };
  }
  return { code: 2, pending: [], message: `Unrecognised wrangler output: ${lines.at(-1) ?? '(no output)'}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'list', 'fothy', '--remote'], { encoding: 'utf8' });
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const v = migrationVerdict(output, run.error ? 1 : run.status ?? 1);
  (v.code === 0 ? console.log : console.error)(v.message);
  process.exit(v.code);
}
