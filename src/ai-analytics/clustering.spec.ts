import {
  analyticsMinimumSimilarity,
  clusterAnalyticsCards,
  type AnalyticsDistanceMatrix,
} from './clustering';

function matrix(
  cardIds: string[],
  uniqueDistances: number[],
): AnalyticsDistanceMatrix {
  const width = cardIds.length;
  const distances = new Float64Array(width * width);
  let pair = 0;
  for (let a = 0; a < width; a++) {
    for (let b = a + 1; b < width; b++) {
      distances[a * width + b] = uniqueDistances[pair];
      distances[b * width + a] = uniqueDistances[pair++];
    }
  }
  return { cardIds, distances };
}

function referenceCompleteLinkage(
  { cardIds, distances }: AnalyticsDistanceMatrix,
  minimumSimilarity: number,
) {
  const groups = cardIds.map((_, index) => [index]);
  for (;;) {
    let best = Infinity;
    let left = -1;
    let right = -1;
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const distance = Math.max(
          ...groups[a].flatMap((i) =>
            groups[b].map((j) => distances[i * cardIds.length + j]),
          ),
        );
        if (distance < best) {
          [best, left, right] = [distance, a, b];
        }
      }
    }
    if (best > 1 - minimumSimilarity) break;
    const [merged] = groups.splice(right, 1);
    groups[left].push(...merged);
  }
  return groups.map((group) =>
    group.sort((a, b) => a - b).map((id) => cardIds[id]),
  );
}

describe('analytics complete linkage', () => {
  it('lets a previously isolated observation become part of a topic', () => {
    expect(
      clusterAnalyticsCards(matrix(['old', 'unrelated'], [0.85]), 0.5),
    ).toEqual([['old'], ['unrelated']]);
    expect(
      clusterAnalyticsCards(
        matrix(['old', 'unrelated', 'new'], [0.85, 0.22, 0.9]),
        0.5,
      ),
    ).toEqual([['old', 'new'], ['unrelated']]);
  });

  it('rebuilds group membership and rejects a weak bridge', () => {
    expect(clusterAnalyticsCards(matrix(['a', 'b'], [0.35]), 0.5)).toEqual([
      ['a', 'b'],
    ]);
    expect(
      clusterAnalyticsCards(matrix(['a', 'b', 'c'], [0.35, 0.16, 0.78]), 0.5),
    ).toEqual([['a', 'c'], ['b']]);
  });

  it('includes equality at the threshold with stable tie handling', () => {
    const equal = () =>
      matrix(['a', 'b', 'c', 'd'], [0.5, 0.5, 0.8, 0.8, 0.8, 0.5]);
    expect(clusterAnalyticsCards(equal(), 0.5)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(clusterAnalyticsCards(equal(), 0.5)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('matches full agglomeration on distinct distances at several cutoffs', () => {
    let seed = 41;
    for (let width = 4; width <= 12; width++) {
      const ids = Array.from({ length: width }, (_, index) => String(index));
      const count = (width * (width - 1)) / 2;
      const pairs = Array.from(
        { length: count },
        (_, index) => (index + 1) / count,
      );
      for (let i = pairs.length - 1; i > 0; i--) {
        seed = (16807 * seed) % 2147483647;
        const j = seed % (i + 1);
        [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
      }
      for (const similarity of [0.35, 0.45, 0.7]) {
        const input = matrix(ids, pairs);
        const expected = referenceCompleteLinkage(input, similarity);
        expect(clusterAnalyticsCards(input, similarity)).toEqual(expected);
      }
    }
  });

  it('refuses incomplete or inconsistent distance input', () => {
    const invalid = matrix(['a', 'b'], [0.1]);
    invalid.distances[1] = 0.4;
    for (const damaged of [
      invalid,
      matrix(['a', 'b'], [NaN]),
      matrix(['a', 'b'], [2.01]),
      matrix(['a', 'a'], [0.1]),
      { cardIds: ['a', 'b'], distances: new Float64Array(2) },
    ])
      expect(() => clusterAnalyticsCards(damaged, 0.5)).toThrow(
        'ANALYTICS_CLUSTERING_INVALID',
      );
  });

  it('uses the calibrated model thresholds', () => {
    expect(analyticsMinimumSimilarity('text-embedding-3-small')).toBe(0.35);
    expect(analyticsMinimumSimilarity('text-embedding-3-large')).toBe(0.45);
  });
});
