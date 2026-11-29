import { describe, expect, test } from 'vitest';
import { layoutLevelsFixture, space, spacesFixture } from '../fixtures';
import { groupLayout } from './layout';

describe('groupLayout', () => {
  test('groups U-14 into 4 levels of 2 blocks with ranges', () => {
    const levels = groupLayout(layoutLevelsFixture, spacesFixture.spaces);
    expect(levels.map((l) => l.code)).toEqual(['N1', 'N2', 'N3', 'N4']);
    expect(levels.every((l) => l.blocks.length === 2)).toBe(true);
    const n2 = levels[1]!;
    expect([n2.first, n2.last]).toEqual(['E071', 'E140']);
    expect(n2.blocks.map((b) => [b.code, b.first, b.last, b.spaces.length])).toEqual([
      ['A', 'E071', 'E105', 35],
      ['B', 'E106', 'E140', 35],
    ]);
    expect(n2.name).toBe('Nivel 2');
    expect(n2.blocks[0]!.name).toBe('Bloque A');
  });

  test('counts per level and drops unknown level or block', () => {
    const spaces = [
      space('E001', 'free'),
      space('E002', 'occupied'),
      space('E003', 'out_of_service'),
      space('E004', 'free', { level: 'N9' }),
      space('E005', 'free', { block: 'Z' }),
    ];
    const levels = groupLayout(layoutLevelsFixture, spaces);
    expect(levels).toHaveLength(1);
    expect(levels[0]!.counts).toEqual({ free: 1, reserved: 0, occupied: 1, outOfService: 1, total: 3 });
    expect(levels[0]!.blocks).toHaveLength(1);
  });

  test('counts a free reserved space as reserved, not free; an occupied reserved space as occupied', () => {
    const spaces = [
      space('E001', 'free'),
      space('E002', 'free', { reserved: true }),
      space('E003', 'occupied', { reserved: true }),
      space('E004', 'out_of_service', { reserved: true }),
    ];
    const [n1] = groupLayout(layoutLevelsFixture, spaces);
    expect(n1!.counts).toEqual({ free: 1, reserved: 1, occupied: 1, outOfService: 1, total: 4 });
  });

  test('keeps server order for staff-typed codes', () => {
    const levels = [{ code: 'N1', name: 'Nivel 1', blocks: [{ code: 'A', name: 'Bloque A' }, { code: 'B', name: 'Bloque B' }, { code: 'C', name: 'Bloque C' }] }];
    const spaces = [space('E001', 'free'), space('E036', 'free'), space('S001', 'free', { block: 'C' })];
    const [n1] = groupLayout(levels, spaces);
    expect(n1!.blocks.map((b) => b.code)).toEqual(['A', 'B', 'C']);
    expect(n1!.blocks[2]!.spaces.map((s) => s.code)).toEqual(['S001']);
    expect([n1!.first, n1!.last]).toEqual(['E001', 'S001']);
  });

  test('drops empty levels and blocks and handles no input', () => {
    expect(groupLayout([], spacesFixture.spaces)).toEqual([]);
    expect(groupLayout(layoutLevelsFixture, [])).toEqual([]);
  });
});

describe('layout fixtures', () => {
  test('the admin fixtures satisfy their schemas', async () => {
    const { adminBlockSchema, adminLevelSchema, overflowPlaceSchema } = await import('./admin');
    const { adminLevelsFixture, overflowPlacesFixture, adminSpacesFixture } = await import('../fixtures');
    const { adminSpaceSchema } = await import('../m4/admin');
    expect(adminLevelsFixture.map((l) => adminLevelSchema.parse(l).code)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5']);
    expect(adminLevelsFixture[1]!.blocks[0]).toMatchObject({ first_code: 'E071', last_code: 'E105' });
    expect(adminBlockSchema.safeParse(adminLevelsFixture[0]!.blocks[0]).success).toBe(true);
    expect(overflowPlacesFixture.map((p) => overflowPlaceSchema.parse(p).retired_at === null)).toEqual([true, true, false]);
    expect(adminSpacesFixture.every((s) => adminSpaceSchema.safeParse(s).success)).toBe(true);
    expect(adminSpacesFixture[70]).toMatchObject({ code: 'E071', level: { code: 'N2' }, block: { code: 'A' } });
  });
});
