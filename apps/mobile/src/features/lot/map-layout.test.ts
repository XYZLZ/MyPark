import { layoutLevelsFixture, spacesFixture } from '@mypark/contracts/fixtures';
import { groupLayout } from '@mypark/contracts';

import { cellHeight, cellSize, MAP_COLUMNS, MAP_GAP, MAP_CARD_BORDER, MAP_CARD_PADDING, mapCardStyle, mapGridWidth, resolveLevel } from './map-layout';
import * as layout from './map-layout';

test('the map is 7 columns and no longer has a preview count', () => {
  expect(MAP_COLUMNS).toBe(7);
  expect('PREVIEW_COUNT' in layout).toBe(false);
});

test.each([
  [360, 38],
  [430, 48],
])('cellSize fits 7 columns inside the card at %i dp', (width, expected) => {
  const size = cellSize(width);
  expect(size).toBe(expected);
  // The card's real inner width: the window minus the gutters, the card padding and the card border on both sides.
  const inner = width - 2 * 16 - 2 * (mapCardStyle.padding + MAP_CARD_BORDER);
  expect(MAP_COLUMNS * size + (MAP_COLUMNS - 1) * MAP_GAP).toBeLessThanOrEqual(inner);
  expect(mapGridWidth(size)).toBe(MAP_COLUMNS * size + (MAP_COLUMNS - 1) * MAP_GAP);
});

test('cellSize never goes below 1 on a degenerate window', () => {
  expect(cellSize(0)).toBe(1);
});

test('the card padding plus its border is the 16 dp the formula assumes', () => {
  expect(mapCardStyle.padding + MAP_CARD_BORDER).toBe(MAP_CARD_PADDING);
});

test('a bay is 0.8 as tall as it is wide', () => {
  expect(cellHeight(38)).toBe(30);
  expect(cellHeight(48)).toBe(38);
});

test('resolveLevel picks the named level, else the first, else nothing', () => {
  const grouped = groupLayout(layoutLevelsFixture, spacesFixture.spaces);
  expect(resolveLevel(grouped, 'N3')?.name).toBe('Nivel 3');
  expect(resolveLevel(grouped, 'gone')?.code).toBe('N1');
  expect(resolveLevel(grouped, undefined)?.code).toBe('N1');
  expect(resolveLevel(null, 'N1')).toBeNull();
  expect(resolveLevel([], 'N1')).toBeNull();
});
