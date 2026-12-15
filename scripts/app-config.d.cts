import type {
  AiAnalyticsConfig,
  AiProxy,
  AiSummaryConfig,
} from './ai-summary-config.cjs';
export type TlsConfig = Readonly<{
  rejectUnauthorized: boolean;
  caFile?: string;
  ca?: readonly string[];
}>;
export type DatabaseConfig = Readonly<{
  host: string;
  port: number;
  name: string;
  user: string;
  password: string;
  ssl: TlsConfig & Readonly<{ enabled: boolean }>;
}>;
export type OAuthConfig = Readonly<{
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
  callbackUrl?: string;
}>;
export type AppConfig = Readonly<{
  version: 1;
  app: Readonly<{
    publicOrigins: readonly string[];
    basePath: string;
    trustedProxyCidrs: readonly string[];
    allowInsecureLocalhost: boolean;
    displayTimeZone: string;
  }>;
  database: DatabaseConfig;
  auth: Readonly<{
    jwtSecret: string;
    google: OAuthConfig;
    github: OAuthConfig;
    ldap: Readonly<{
      enabled: boolean;
      url?: string;
      bindDn?: string;
      bindPassword?: string;
      searchBase?: string;
      searchFilter?: string;
      tls: TlsConfig;
    }>;
  }>;
  boards: Readonly<{
    maxConcurrent: number;
    maxConnectionsPerBoard: number;
    trashRetentionDays: number;
  }>;
  ai?: Readonly<{ summary: AiSummaryConfig; analytics?: AiAnalyticsConfig }>;
  integrations?: Readonly<{ proxy: AiProxy | null }>;
}>;
export const DEFAULT_CONFIG_PATH: string;
export function loadConfig(path?: string): AppConfig;
export function validateConfig(
  input: unknown,
  configDirectory?: string,
): AppConfig;
export function parseConfigArgs(
  values: string[],
  allowOther?: boolean,
): { configPath: string; rest: string[] };
export function safeConfigError(error: unknown): string | null;
