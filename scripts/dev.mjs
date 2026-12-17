// Starts the local in-memory API (port 8787) and the PWA (port 5173) together.
import { spawn } from 'node:child_process';

const procs = [
  ['api', 'npm', ['run', 'dev', '-w', '@wrd/services']],
  ['web', 'npm', ['run', 'dev', '-w', '@wrd/web']],
].map(([name, cmd, args]) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const out = (d) => process.stdout.write(d.toString().replace(/^(?=.)/gm, `[${name}] `));
  p.stdout.on('data', out);
  p.stderr.on('data', out);
  p.on('exit', (code) => {
    console.warn(`[${name}] exited ${code}`);
    procs.forEach((q) => q.kill());
    process.exit(code ?? 0);
  });
  return p;
});
process.on('SIGINT', () => procs.forEach((p) => p.kill()));
process.on('SIGTERM', () => procs.forEach((p) => p.kill()));
