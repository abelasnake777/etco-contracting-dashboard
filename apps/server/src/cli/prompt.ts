import readline from 'node:readline';

/**
 * Minimal line prompter for CLI scripts. Works interactively (hidden input for
 * secrets) and with piped stdin (used by tests).
 */
export function createPrompter() {
  const lines: string[] = [];
  let waiting: ((l: string) => void) | null = null;
  let muted = false;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });
  rl.on('line', (l) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(l);
    } else lines.push(l);
  });
  const r = rl as unknown as { _writeToOutput?: (s: string) => void };
  const orig = r._writeToOutput?.bind(rl);
  r._writeToOutput = (s: string) => {
    if (!muted) orig?.(s);
    else if (s.includes('\n')) orig?.('\n');
  };

  function ask(question: string, hidden = false): Promise<string> {
    process.stdout.write(question);
    muted = hidden && Boolean(process.stdin.isTTY);
    return new Promise((resolve) => {
      const done = (l: string) => {
        muted = false;
        if (!process.stdin.isTTY) process.stdout.write('\n');
        resolve(l.trim());
      };
      const next = lines.shift();
      if (next !== undefined) done(next);
      else waiting = done;
    });
  }
  return { ask, close: () => rl.close() };
}
