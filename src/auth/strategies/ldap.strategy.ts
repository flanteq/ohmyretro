import type { LdapProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import LdapAuthStrategy from 'passport-ldapauth';

@Injectable()
export class LdapStrategy extends PassportStrategy(LdapAuthStrategy, 'ldap') {
  constructor() {
    if (process.env.LDAP_AUTH !== 'true') {
      super({
        server: {
          url: 'ldap://disabled',
          bindDN: 'disabled',
          bindCredentials: 'disabled',
          searchBase: 'disabled',
          searchFilter: '(uid=disabled)',
        },
      });
      return;
    }
    super({
      server: {
        url: process.env.LDAP_URL!,
        bindDN: process.env.LDAP_BIND_DN!,
        bindCredentials: process.env.LDAP_BIND_PASSWORD!,
        searchBase: process.env.LDAP_BASE_DN!,
        searchFilter: process.env.LDAP_USER_FILTER!,
        tlsOptions: {
          rejectUnauthorized:
            process.env.LDAP_TLS_REJECT_UNAUTHORIZED !== 'false',
        },
      },
    });
  }

  validate(ldapUser: LdapProfile) {
    return {
      provider: 'ldap',
      externalId: ldapUser.uid || ldapUser.cn,
      email: ldapUser.mail,
      name: ldapUser.cn,
      profile: ldapUser,
    };
  }
}
