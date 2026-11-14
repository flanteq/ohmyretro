import { Pool, PoolClient, PoolConfig } from 'pg';

type Release = (error?: Error | boolean) => void;
type Checkout = { force: () => void };
type ConnectCallback = (
  error: Error | undefined,
  client: PoolClient | undefined,
  done: Release,
) => void;

export class OwnedPool extends Pool {
  private readonly checkouts = new Set<Checkout>();
  private drainPromise?: Promise<void>;
  private forced = false;

  constructor(config: PoolConfig) {
    super(config);
  }

  private own(client: PoolClient, release: Release): Release {
    let released = false;
    let forced = false;
    const checkout: Checkout = {
      force: () => {
        if (released) return;
        forced = true;
        ownedRelease(new Error('DB_SHUTDOWN'));
      },
    };
    const ownedRelease: Release = (error) => {
      // A handler's finally may run after shutdown discarded its connection.
      // Preserve pg's normal double-release error for every other checkout.
      if (released && forced) return;
      if (!released) {
        released = true;
        this.checkouts.delete(checkout);
      }
      release(error);
    };
    client.release = ownedRelease;
    this.checkouts.add(checkout);
    if (this.forced) checkout.force();
    return ownedRelease;
  }

  connect(): Promise<PoolClient>;
  connect(callback: ConnectCallback): void;
  connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    if (callback) {
      return super.connect((error, client, done) => {
        if (error || !client) return callback(error, client, done);
        callback(error, client, this.own(client, done));
      });
    }
    return super.connect().then((client) => {
      this.own(client, client.release.bind(client) as Release);
      return client;
    });
  }

  drain(graceMillis = 7000): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    const end = super.end();
    const deadline = setTimeout(() => {
      this.forced = true;
      for (const checkout of [...this.checkouts]) checkout.force();
    }, graceMillis);
    this.drainPromise = end.finally(() => clearTimeout(deadline));
    return this.drainPromise;
  }
}
