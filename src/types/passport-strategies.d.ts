// Narrow declarations for the constructor surface used by our Nest adapters.
// These packages ship JavaScript without declarations.
declare module 'passport-google-oauth20' {
  interface Options {
    clientID: string;
    clientSecret: string;
    callbackURL: string;
    scope?: string[];
    store?: import('../auth/oauth-state.store').OAuthStateStore;
    passReqToCallback?: boolean;
  }
  export class Strategy {
    constructor(options: Options, verify: (...args: unknown[]) => void);
  }
}

declare module 'passport-github2' {
  interface Options {
    clientID: string;
    clientSecret: string;
    callbackURL: string;
    scope?: string[];
    store?: import('../auth/oauth-state.store').OAuthStateStore;
    passReqToCallback?: boolean;
  }
  export class Strategy {
    constructor(options: Options, verify: (...args: unknown[]) => void);
  }
}

declare module 'passport-ldapauth' {
  interface Options {
    server: {
      url: string;
      bindDN: string;
      bindCredentials: string;
      searchBase: string;
      searchFilter: string;
      tlsOptions?: { rejectUnauthorized: boolean };
    };
  }
  export default class Strategy {
    constructor(options: Options, verify?: (...args: unknown[]) => void);
  }
}
