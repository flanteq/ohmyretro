export interface LdapProfile {
  sAMAccountName?: string;
  uid?: string;
  cn: string;
  mail?: string;
  displayName: string;
}

export interface LdapIdentity {
  profile: LdapProfile;
}

export interface OAuthProfile {
  id: string;
  provider: 'google' | 'github';
  displayName?: string;
  username?: string;
}

export interface OAuthIdentity {
  profile: OAuthProfile;
}
