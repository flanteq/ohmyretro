import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { DayBounds } from './types';
const boundaries = new Map<string, Readonly<DayBounds>>();

@Injectable()
export class SqlClock {
  async now(db: PoolClient): Promise<string> {
    return (
      await db.query<{ now: string }>(
        `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`,
      )
    ).rows[0].now;
  }
}

// Locate actual UTC transitions, including repeated/skipped local midnight.
// A minute grid brackets a transition; binary refinement retains PG microseconds.
export async function localDay(
  db: PoolClient,
  instant: string,
  zone: string,
): Promise<DayBounds> {
  const date = (
    await db.query<{ day: string }>(
      `SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS day`,
      [instant, zone],
    )
  ).rows[0].day;
  const key = `${zone}:${date}`,
    cached = boundaries.get(key);
  if (cached) {
    boundaries.delete(key);
    boundaries.set(key, cached);
    return { ...cached };
  }
  const points = (
    await db.query<{ us: string; day: string }>(
      `WITH origin AS (SELECT ($1::date::timestamp AT TIME ZONE $2) AS t)
     SELECT (extract(epoch FROM x)*1000000)::bigint::text AS us,(x AT TIME ZONE $2)::date::text AS day
     FROM origin, LATERAL generate_series(t-interval '36 hours',t+interval '60 hours',interval '1 minute') x ORDER BY x`,
      [date, zone],
    )
  ).rows;
  const first = points.findIndex((p) => p.day === date);
  let last = points.length - 1;
  while (last >= 0 && points[last].day !== date) last--;
  if (first <= 0 || last < first || last + 1 >= points.length)
    throw new Error('AI_UNAVAILABLE');
  async function boundary(a: bigint, b: bigint, entering: boolean) {
    while (b - a > 1n) {
      const mid = (a + b) / 2n;
      const found = (
        await db.query<{ same: boolean }>(
          `SELECT ((timestamptz 'epoch'+($1::bigint/1000000)*interval '1 second'+($1::bigint%1000000)*interval '1 microsecond') AT TIME ZONE $2)::date=$3::date AS same`,
          [mid.toString(), zone, date],
        )
      ).rows[0].same;
      if (found === entering) b = mid;
      else a = mid;
    }
    return (
      await db.query<{ value: string }>(
        `SELECT to_char((timestamptz 'epoch'+($1::bigint/1000000)*interval '1 second'+($1::bigint%1000000)*interval '1 microsecond') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS value`,
        [b.toString()],
      )
    ).rows[0].value;
  }
  const result = {
    localDate: date,
    timeZone: zone,
    start: await boundary(
      BigInt(points[first - 1].us),
      BigInt(points[first].us),
      true,
    ),
    end: await boundary(
      BigInt(points[last].us),
      BigInt(points[last + 1].us),
      false,
    ),
  };
  boundaries.set(key, Object.freeze(result));
  if (boundaries.size > 256) {
    const oldest = boundaries.keys().next();
    if (!oldest.done) boundaries.delete(oldest.value);
  }
  return result;
}
