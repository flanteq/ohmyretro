import { Inject } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import type { LdapProfile } from '../identity.types';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import LdapAuthStrategy from 'passport-ldapauth';

@Injectable()
export class LdapStrategy extends PassportStrategy(LdapAuthStrategy, 'ldap') {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    const provider = config.auth.ldap;
    if (!provider.enabled) {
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
        url: provider.url!,
        bindDN: provider.bindDn!,
        bindCredentials: provider.bindPassword!,
        searchBase: provider.searchBase!,
        searchFilter: provider.searchFilter!,
        tlsOptions: {
          rejectUnauthorized: provider.tls.rejectUnauthorized,
          ...(provider.tls.ca ? { ca: [...provider.tls.ca] } : {}),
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
