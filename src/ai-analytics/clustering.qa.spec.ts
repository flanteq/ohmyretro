import {
  analyticsMinimumSimilarity,
  clusterAnalyticsCards,
} from './clustering';

type Matrix = { cardIds: string[]; distances: Float64Array };

function matrix(cardIds: string[], rows: number[][]): Matrix {
  return { cardIds, distances: Float64Array.from(rows.flat()) };
}

function exhaustive(source: Matrix, similarity: number) {
  const { cardIds, distances } = source;
  const size = cardIds.length;
  const groups = cardIds.map((_, index) => [index]);
  // Independent reference: globally smallest complete-link distance each iteration.
  while (true) {
    let best = Infinity;
    let chosen: [number, number] | undefined;
    for (let left = 0; left < groups.length; left++) {
      for (let right = left + 1; right < groups.length; right++) {
        let distance = 0;
        for (const a of groups[left])
          for (const b of groups[right])
            distance = Math.max(distance, distances[a * size + b]);
        if (distance < best) {
          best = distance;
          chosen = [left, right];
        }
      }
    }
    if (!chosen || best > 1 - similarity) break;
    const [left, right] = chosen;
    groups[left].push(...groups[right]);
    groups[left].sort((a, b) => a - b);
    groups.splice(right, 1);
  }
  return groups.map((group) => group.map((index) => cardIds[index]));
}

function uniqueControl(size: number, seed: number) {
  const cardIds = Array.from({ length: size }, (_, index) => `card-${index}`);
  const distances = new Float64Array(size * size);
  const count = (size * (size - 1)) / 2;
  // A permutation of 1..count gives every off-diagonal pair a distinct distance.
  const weights = Array.from({ length: count }, (_, index) => index + 1);
  for (let index = count - 1; index > 0; index--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const swap = seed % (index + 1);
    [weights[index], weights[swap]] = [weights[swap], weights[index]];
  }
  let pair = 0;
  for (let left = 0; left < size; left++) {
    for (let right = left + 1; right < size; right++) {
      const distance = (weights[pair++] / (count + 1)) * 1.8;
      distances[left * size + right] = distance;
      distances[right * size + left] = distance;
    }
  }
  return { cardIds, distances };
}

describe('Independent analytics complete linkage', () => {
  it('can assemble a new theme from a prior singleton when a later meeting supplies evidence', () => {
    const earlier = matrix(
      ['old-idea', 'unrelated'],
      [
        [0, 0.75],
        [0.75, 0],
      ],
    );
    expect(clusterAnalyticsCards(earlier, 0.5)).toEqual([
      ['old-idea'],
      ['unrelated'],
    ]);
    const later = matrix(
      ['old-idea', 'unrelated', 'later-confirmation'],
      [
        [0, 0.75, 0.18],
        [0.75, 0, 0.81],
        [0.18, 0.81, 0],
      ],
    );
    expect(clusterAnalyticsCards(later, 0.5)).toEqual([
      ['old-idea', 'later-confirmation'],
      ['unrelated'],
    ]);
  });

  it('keeps a false bridge separate and includes a link exactly at the agreed threshold', () => {
    const bridge = matrix(
      ['supporting-note', 'bridge', 'unrelated-tail'],
      [
        [0, 0.17, 0.85],
        [0.17, 0, 0.24],
        [0.85, 0.24, 0],
      ],
    );
    expect(clusterAnalyticsCards(bridge, 0.5)).toEqual([
      ['supporting-note', 'bridge'],
      ['unrelated-tail'],
    ]);
    expect(
      clusterAnalyticsCards(
        matrix(
          ['A', 'B'],
          [
            [0, 0.5],
            [0.5, 0],
          ],
        ),
        0.5,
      ),
    ).toEqual([['A', 'B']]);
  });

  it('matches an exhaustive reference at several cuts, with snapshot order preserved', () => {
    for (const seed of [1, 21, 100, 203]) {
      for (const threshold of [0.15, 0.35, 0.45, 0.73]) {
        const source = uniqueControl(13, seed);
        const expected = exhaustive(source, threshold);
        expect(clusterAnalyticsCards(source, threshold)).toEqual(expected);
      }
    }
  });

  it('rejects invalid matrix shape, diagonal, symmetry, nonfinite data and thresholds', () => {
    for (const rows of [
      [[0], [0]],
      [
        [0.1, 0.3],
        [0.3, 0],
      ],
      [
        [0, 0.3],
        [0.5, 0],
      ],
      [
        [0, NaN],
        [NaN, 0],
      ],
      [
        [0, Infinity],
        [Infinity, 0],
      ],
      [
        [0, 2.1],
        [2.1, 0],
      ],
    ]) {
      expect(() =>
        clusterAnalyticsCards(matrix(['A', 'B'], rows), 0.5),
      ).toThrow();
    }
    for (const threshold of [NaN, Infinity, -1.01, 1.01])
      expect(() =>
        clusterAnalyticsCards(matrix(['A'], [[0]]), threshold),
      ).toThrow();
  });

  it('uses the experimentally configured model thresholds', () => {
    expect(analyticsMinimumSimilarity('text-embedding-3-small')).toBe(0.35);
    expect(analyticsMinimumSimilarity('text-embedding-3-large')).toBe(0.45);
  });
});
