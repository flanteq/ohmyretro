import { ANALYTICS_SOURCE_LIMITS } from './source';
import { setImmediate as yieldToWorker } from 'node:timers/promises';

export type AnalyticsDistanceMatrix = Readonly<{
  cardIds: readonly string[];
  distances: Float64Array;
}>;

export type AnalyticsTopicScope = Readonly<{
  topicId: string;
  anchors: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
}>;

export class AnalyticsClusteringError extends Error {
  constructor() {
    super('ANALYTICS_CLUSTERING_INVALID');
  }
}

// Based on the separate calibrations of the two models used in the PoC.
export function analyticsMinimumSimilarity(embeddingModel: string): number {
  return embeddingModel === 'text-embedding-3-small' ? 0.35 : 0.45;
}

function validateMatrix(
  { cardIds, distances }: AnalyticsDistanceMatrix,
  minimumSimilarity: number,
) {
  const width = cardIds.length;
  if (
    width > ANALYTICS_SOURCE_LIMITS.cards ||
    new Set(cardIds).size !== width ||
    distances.length !== width * width ||
    !Number.isFinite(minimumSimilarity) ||
    minimumSimilarity < 0 ||
    minimumSimilarity > 1
  )
    throw new AnalyticsClusteringError();
  for (let row = 0; row < width; row++) {
    if (distances[row * width + row] !== 0)
      throw new AnalyticsClusteringError();
    for (let column = 0; column < row; column++) {
      const distance = distances[row * width + column];
      if (
        !Number.isFinite(distance) ||
        distance < 0 ||
        distance > 2 ||
        distance !== distances[column * width + row]
      )
        throw new AnalyticsClusteringError();
    }
  }
}

/**
 * Complete linkage with a nearest-neighbor chain. Every proposed merge uses
 * the greatest distance between any two members across the two groups.
 * The worker hands over the transient matrix, which becomes the workspace
 * for distances between groups. Neither groups nor distances persist here.
 */
export function clusterAnalyticsCards(
  matrix: AnalyticsDistanceMatrix,
  minimumSimilarity: number,
): string[][] {
  validateMatrix(matrix, minimumSimilarity);
  const { cardIds, distances } = matrix;
  const width = cardIds.length;
  const maximumDistance = 1 - minimumSimilarity;
  const clusters = cardIds.map((_, index) => [index]);
  const active = new Set(cardIds.keys());
  const chain: number[] = [];
  const finished: number[][] = [];

  while (active.size) {
    if (!chain.length) {
      const first = active.values().next();
      if (first.done) break;
      chain.push(first.value);
    }
    const tail = chain[chain.length - 1];
    const predecessor = chain[chain.length - 2];
    let nearest: number | undefined;
    let nearestDistance = maximumDistance;

    for (const candidate of active) {
      if (candidate === tail) continue;
      const distance = distances[tail * width + candidate];
      if (
        distance < nearestDistance ||
        (distance === nearestDistance &&
          (nearest === undefined || candidate === predecessor))
      ) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }

    if (nearest === undefined) {
      // Complete-link distances can only grow after other groups merge.
      finished.push(clusters[tail]);
      active.delete(tail);
      chain.pop();
      continue;
    }
    if (nearest !== predecessor) {
      chain.push(nearest);
      continue;
    }

    const retained = Math.min(tail, nearest);
    const removed = Math.max(tail, nearest);
    active.delete(removed);
    clusters[retained].push(...clusters[removed]);
    for (const other of active) {
      if (other === retained) continue;
      const distance = Math.max(
        distances[retained * width + other],
        distances[removed * width + other],
      );
      distances[retained * width + other] = distance;
      distances[other * width + retained] = distance;
    }
    chain.length -= 2;
  }

  for (const cluster of finished) cluster.sort((a, b) => a - b);
  finished.sort((a, b) => a[0] - b[0]);
  return finished.map((cluster) => cluster.map((index) => cardIds[index]));
}

/** Complete-link groups cannot cross a component of the threshold graph. */
function thresholdComponents(
  { cardIds, distances }: AnalyticsDistanceMatrix,
  maximumDistance: number,
) {
  const width = cardIds.length;
  const seen = new Uint8Array(width);
  const components: number[][] = [];
  for (let first = 0; first < width; first++) {
    if (seen[first]) continue;
    const component = [first];
    seen[first] = 1;
    for (const row of component) {
      for (let other = 0; other < width; other++) {
        if (seen[other] || distances[row * width + other] > maximumDistance)
          continue;
        seen[other] = 1;
        component.push(other);
      }
    }
    components.push(component.sort((a, b) => a - b));
  }
  return components;
}

export async function clusterAnalyticsTopicScopes(
  matrix: AnalyticsDistanceMatrix,
  minimumSimilarity: number,
  scopes: readonly AnalyticsTopicScope[],
  signal?: AbortSignal,
) {
  const byTopic = new Map<string, string[][]>();
  const byAnchor = new Map<string, AnalyticsTopicScope[]>();
  for (const scope of scopes) {
    for (const id of scope.anchors) {
      const entries = byAnchor.get(id) ?? [];
      entries.push(scope);
      byAnchor.set(id, entries);
    }
  }
  function collect(
    groups: string[][],
    targets: Map<string, AnalyticsTopicScope>,
  ) {
    for (const group of groups) {
      const matched = new Set<string>();
      for (const id of group) {
        for (const scope of byAnchor.get(id) ?? []) {
          if (targets.has(scope.topicId)) matched.add(scope.topicId);
        }
      }
      for (const topicId of matched) {
        const entries = byTopic.get(topicId) ?? [];
        entries.push(group);
        byTopic.set(topicId, entries);
      }
    }
  }

  signal?.throwIfAborted();
  if (!scopes.some(({ excluded }) => excluded.size)) {
    const groups = clusterAnalyticsCards(matrix, minimumSimilarity);
    collect(groups, new Map(scopes.map((scope) => [scope.topicId, scope])));
    return { groups, byTopic };
  }

  validateMatrix(matrix, minimumSimilarity);
  const components = thresholdComponents(matrix, 1 - minimumSimilarity);
  const positions = new Map(matrix.cardIds.map((id, index) => [id, index]));
  const width = matrix.cardIds.length;
  const scratch = new Float64Array(
    Math.max(0, ...components.map((c) => c.length)) ** 2,
  );
  function calculate(indices: number[]) {
    const size = indices.length;
    const distances = scratch.subarray(0, size * size);
    for (let row = 0; row < size; row++) {
      distances[row * size + row] = 0;
      for (let col = 0; col < row; col++) {
        const distance = matrix.distances[indices[row] * width + indices[col]];
        distances[row * size + col] = distances[col * size + row] = distance;
      }
    }
    return clusterAnalyticsCards(
      { cardIds: indices.map((index) => matrix.cardIds[index]), distances },
      minimumSimilarity,
    );
  }

  const groups: string[][] = [];
  for (const component of components) {
    const affected = new Map<string, AnalyticsTopicScope>();
    for (const index of component) {
      for (const scope of byAnchor.get(matrix.cardIds[index]) ?? [])
        affected.set(scope.topicId, scope);
    }
    const unmasked = new Map<string, AnalyticsTopicScope>();
    const masked = new Map<
      string,
      { indices: number[]; targets: Map<string, AnalyticsTopicScope> }
    >();
    for (const scope of affected.values()) {
      const indices = component.filter(
        (index) => !scope.excluded.has(matrix.cardIds[index]),
      );
      if (indices.length === component.length) {
        unmasked.set(scope.topicId, scope);
        continue;
      }
      const key = indices.join(',');
      const variant = masked.get(key) ?? { indices, targets: new Map() };
      variant.targets.set(scope.topicId, scope);
      masked.set(key, variant);
    }
    const ordinary = calculate(component);
    groups.push(...ordinary);
    collect(ordinary, unmasked);
    for (const { indices, targets } of masked.values()) {
      await yieldToWorker(undefined, { signal });
      collect(calculate(indices), targets);
    }
    if (!masked.size && component.length > 128)
      await yieldToWorker(undefined, { signal });
  }
  groups.sort((a, b) => positions.get(a[0])! - positions.get(b[0])!);
  return { groups, byTopic };
}
