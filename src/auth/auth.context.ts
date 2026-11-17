export type AuthUserType = 'guest' | 'ldap' | 'local' | 'google' | 'github';

export interface AuthUser {
  sub: string;
  name: string;
  type: AuthUserType;
  avatarVersion?: string | null;
  session?: import('./session.service').SessionHandle;
}

export interface AuthUserExtended extends AuthUser {
  avatarUrl: string | null;
}

export interface AuthContext {
  user: AuthUserExtended | null;
  isAuthenticated: boolean;
  sessionId?: string | null;
}
