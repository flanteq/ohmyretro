import type { AppConfig } from './app-config.cjs';

export function acquireRuntimeLease(
  config: AppConfig,
): Promise<() => Promise<void>>;
