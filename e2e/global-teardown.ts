import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export default async function teardown() {
  const file = path.join(tmpdir(), 'etco-e2e.pid');
  try {
    process.kill(Number(readFileSync(file, 'utf8')), 'SIGTERM');
  } catch {
    /* already stopped */
  }
  rmSync(file, { force: true });
}
