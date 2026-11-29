import type { LevelRef, SpaceState } from '../m2/spaces';

export type BlockView = { code: string; name: string; first: string; last: string; spaces: SpaceState[] };
export type LevelView = {
  code: string;
  name: string;
  first: string;
  last: string;
  blocks: BlockView[];
  counts: { free: number; reserved: number; occupied: number; outOfService: number; total: number };
};

/**
 * Groups the snapshot in server order (levels, blocks and spaces keep the order they arrive in).
 * A level or block with no spaces is dropped; a space whose level or block is not in `levels` is dropped.
 */
export function groupLayout(levels: readonly LevelRef[], spaces: readonly SpaceState[]): LevelView[] {
  const byBlock = new Map<string, SpaceState[]>();
  for (const space of spaces) {
    const key = `${space.level}\u0000${space.block}`;
    const list = byBlock.get(key);
    if (list) list.push(space);
    else byBlock.set(key, [space]);
  }
  const result: LevelView[] = [];
  for (const level of levels) {
    const blocks: BlockView[] = [];
    const counts = { free: 0, reserved: 0, occupied: 0, outOfService: 0, total: 0 };
    for (const block of level.blocks) {
      const list = byBlock.get(`${level.code}\u0000${block.code}`);
      if (!list) continue;
      for (const { state, reserved } of list) {
        if (state === 'free') counts[reserved ? 'reserved' : 'free']++;
        else if (state === 'occupied') counts.occupied++;
        else counts.outOfService++;
      }
      counts.total += list.length;
      blocks.push({ code: block.code, name: block.name, first: list[0]!.code, last: list[list.length - 1]!.code, spaces: list });
    }
    if (blocks.length === 0) continue;
    result.push({
      code: level.code,
      name: level.name,
      first: blocks[0]!.first,
      last: blocks[blocks.length - 1]!.last,
      blocks,
      counts,
    });
  }
  return result;
}
