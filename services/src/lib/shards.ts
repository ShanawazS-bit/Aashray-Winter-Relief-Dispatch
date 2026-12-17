/**
 * Bed slot sharding. A large shelter's free beds are split over N shard items so that many
 * concurrent holds do not all write one hot DynamoDB item. Holds still use conditional writes
 * only: a read of the shard counts is just a hint for planning, never the check.
 */

export const SHARD = 'SHARD#';
/** Shelters at or above this many beds are sharded. */
export const SHARD_FROM_BEDS = 30;
/** About this many beds per shard. */
export const BEDS_PER_SHARD = 10;

export const shardKey = (itemId: string, k: number) => `${SHARD}${itemId}#${k}`;

export function shardCountFor(beds: number): number {
  return beds >= SHARD_FROM_BEDS ? Math.ceil(beds / BEDS_PER_SHARD) : 0;
}

/** Split a total as evenly as possible: 23 over 3 is [8, 8, 7]. */
export function splitIntoShards(total: number, n: number): number[] {
  if (!Number.isInteger(n) || n < 1) throw new Error('shard count must be a positive integer');
  return Array.from({ length: n }, (_, k) => Math.floor(total / n) + (k < total % n ? 1 : 0));
}

export interface ShardTake {
  k: number;
  q: number;
}

/**
 * Greedy plan to take `quantity` from several shards, starting at `start` so concurrent
 * planners spread out. Undefined when the shards together do not have enough.
 */
export function planAcrossShards(available: number[], quantity: number, start = 0): ShardTake[] | undefined {
  const n = available.length;
  const takes: ShardTake[] = [];
  let left = quantity;
  for (let i = 0; i < n && left > 0; i++) {
    const k = (start + i) % n;
    const q = Math.min(left, Math.max(0, available[k] ?? 0));
    if (q > 0) {
      takes.push({ k, q });
      left -= q;
    }
  }
  return left === 0 ? takes : undefined;
}
