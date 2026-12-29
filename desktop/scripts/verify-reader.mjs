import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Check the staged runtime, even on build hosts with a system JDK.
export function verifyReader(root) {
  const lib = join(root, 'lib');
  const java = join(root, 'runtime', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!readFileSync(join(lib, 'World.class')).includes('JJ_REPLAY_ACCOUNT')) {
    throw new Error('O leitor não tem suporte à identificação Steam.');
  }
  const dir = mkdtempSync(join(tmpdir(), 'jj-reader-'));
  try {
    const demo = join(dir, 'invalid.dem');
    writeFileSync(demo, 'invalid');
    const result = spawnSync(java, ['-cp', [lib, join(lib, '*')].join(delimiter), 'Replay'], {
      timeout: 30000,
      env: { ...process.env, JJ_REPLAY_DEM: demo, JJ_REPLAY_OUT: dir },
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    // Failure.DAMAGED means the JVM launched and the reader inspected the file.
    if (result.status !== 10) throw new Error(`Leitor inválido (${result.status}): ${result.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
