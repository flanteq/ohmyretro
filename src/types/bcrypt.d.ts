// Promise overloads used by the application (bcrypt ships no TypeScript types).
declare module 'bcrypt' {
  export function hash(
    data: string | Buffer,
    saltOrRounds: string | number,
  ): Promise<string>;
  export function compare(
    data: string | Buffer,
    encrypted: string,
  ): Promise<boolean>;
}
