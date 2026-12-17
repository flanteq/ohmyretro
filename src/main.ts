import {
  loadConfig,
  parseConfigArgs,
  safeConfigError,
} from '../scripts/app-config.cjs';
import { acquireRuntimeLease } from '../scripts/backup-runtime.cjs';

export async function main(argv = process.argv.slice(2)) {
  const { configPath } = parseConfigArgs(argv);
  const config = loadConfig(configPath);
  const release = await acquireRuntimeLease(config);
  try {
    const { runMigrations } = await import('../scripts/migrate.cjs');
    await runMigrations({ config, log: console.log });
    const { bootstrap } = await import('./bootstrap.js');
    await bootstrap(config);
  } catch (error) {
    await release();
    throw error;
  }
}
if (require.main === module)
  void main().catch((error: unknown) => {
    const failure = error as { message?: string; code?: string };
    const safe =
      safeConfigError(error) ||
      (/^(?:(?:MIGRATION|BASELINE)_[A-Z_]+|RUNTIME_RESTORE_IN_PROGRESS)$/.test(
        failure.message || '',
      )
        ? failure.message
        : 'STARTUP_FAILED');
    console.error(safe);
    process.exitCode = 1;
  });
