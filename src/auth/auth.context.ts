export type AuthUserType = 'guest' | 'ldap' | 'local' | 'google' | 'github';

export interface AuthUser {
  sub: string;
  name: string;
  type: AuthUserType;
}

export interface AuthUserExtended extends AuthUser {
  avatarUrl: string | null;
}

export interface AuthContext {
  user: AuthUserExtended | null;
  isAuthenticated: boolean;
}
