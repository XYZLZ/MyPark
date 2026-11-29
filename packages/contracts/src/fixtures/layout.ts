import type { components } from '../openapi';
import type { LevelRef, SpaceState, SpaceStatus } from '../m2/spaces';
import { lotSpacesSchema } from '../m2/spaces';

type Schemas = components['schemas'];

/** The U-14 layout: 4 levels of 70 spaces, each split in blocks A and B of 35. E001..E280 follow it. */

const LOT_LEVELS = 4;
const SPACES_PER_LEVEL = 70;
const SPACES_PER_BLOCK = 35;

export const layoutLevelsFixture: LevelRef[] = Array.from({ length: LOT_LEVELS }, (_, i) => ({
  code: `N${i + 1}`,
  name: `Nivel ${i + 1}`,
  blocks: [
    { code: 'A', name: 'Bloque A' },
    { code: 'B', name: 'Bloque B' },
  ],
}));

/** A space with the U-14 placement of `E{n}`. Any other code lands in N1/A unless `over` says otherwise. Every n % 40 === 1 space is accessible. */
export function space(code: string, state: SpaceStatus, over: Partial<SpaceState> = {}): SpaceState {
  const match = /^E(\d{3})$/.exec(code);
  const n = match ? Number(match[1]) : 0;
  const index = Math.max(n - 1, 0);
  return {
    code,
    state,
    kind: n % 40 === 1 ? 'accessible' : 'standard',
    level: `N${Math.floor(index / SPACES_PER_LEVEL) + 1}`,
    block: index % SPACES_PER_LEVEL < SPACES_PER_BLOCK ? 'A' : 'B',
    reserved: false,
    ...over,
  };
}

function spaceStatus(n: number): SpaceStatus {
  if (n <= 66) return 'occupied';
  if (n >= 278) return 'out_of_service';
  return 'free';
}

/** 280 spaces `E001`..`E280` in the U-14 layout: 1..66 occupied, 278..280 out of service. */
export const spacesFixture = lotSpacesSchema.parse({
  levels: layoutLevelsFixture,
  spaces: Array.from({ length: 280 }, (_, i) => space(`E${String(i + 1).padStart(3, '0')}`, spaceStatus(i + 1))),
});

const adminRef = (code: string, name: string, id: string) => ({ id, code, name }) satisfies Schemas['AdminLayoutRef'];

const levelId = (n: number) => `0191a2b3-1e7e-7000-8000-00000000000${n}`;
const blockId = (n: number, b: 'A' | 'B') => `0191a2b3-b10c-7000-8000-0000000000${n}${b === 'A' ? '1' : '2'}`;

/** The admin levels tree for U-14: live levels N1..N4 and a retired, empty level N5. */
export const adminLevelsFixture: Schemas['AdminLevel'][] = [
  ...layoutLevelsFixture.map((level, i): Schemas['AdminLevel'] => ({
    id: levelId(i + 1),
    code: level.code,
    name: level.name,
    sort: i + 1,
    retired_at: null,
    live_spaces: SPACES_PER_LEVEL,
    blocks: (['A', 'B'] as const).map((b, j): Schemas['AdminBlock'] => ({
      id: blockId(i + 1, b),
      code: b,
      name: `Bloque ${b}`,
      sort: j + 1,
      retired_at: null,
      live_spaces: SPACES_PER_BLOCK,
      first_code: `E${String(i * SPACES_PER_LEVEL + j * SPACES_PER_BLOCK + 1).padStart(3, '0')}`,
      last_code: `E${String(i * SPACES_PER_LEVEL + (j + 1) * SPACES_PER_BLOCK).padStart(3, '0')}`,
    })),
  })),
  {
    id: levelId(5),
    code: 'N5',
    name: 'Nivel 5',
    sort: 5,
    retired_at: '2026-11-20T12:00:00Z',
    live_spaces: 0,
    blocks: [],
  },
];

/** The admin layout ref of an `E{n}` space, for the admin spaces fixture. */
export function adminLayoutOf(code: string): { level: Schemas['AdminLayoutRef']; block: Schemas['AdminLayoutRef'] } {
  const { level, block } = space(code, 'free');
  const n = Number(level.slice(1));
  return {
    level: adminRef(level, `Nivel ${n}`, levelId(n)),
    block: adminRef(block, `Bloque ${block}`, blockId(n, block === 'A' ? 'A' : 'B')),
  };
}

/** Two live overflow places (one without a link or coordinates) and one retired. */
export const overflowPlacesFixture: Schemas['OverflowPlace'][] = [
  {
    id: '0191a2b3-0f10-7000-8000-000000000001',
    name: 'Parqueo Plaza Colonial',
    address: 'Calle Hostos 120, Zona Colonial, Santo Domingo',
    maps_url: 'https://maps.app.goo.gl/abc123',
    latitude: 18.4745,
    longitude: -69.8832,
    map_url: 'https://maps.app.goo.gl/abc123',
    capacity: 60,
    active: true,
    created_at: '2026-11-20T12:00:00Z',
    updated_at: '2026-11-20T12:00:00Z',
    retired_at: null,
    inside: 0,
    issued_today: 0,
  },
  {
    id: '0191a2b3-0f10-7000-8000-000000000002',
    name: 'Lote Calle El Conde',
    address: 'Calle El Conde 55, Zona Colonial, Santo Domingo',
    maps_url: null,
    latitude: null,
    longitude: null,
    map_url: 'https://www.google.com/maps/search/?api=1&query=Calle%20El%20Conde%2055%2C%20Zona%20Colonial%2C%20Santo%20Domingo',
    capacity: 25,
    active: false,
    created_at: '2026-11-21T12:00:00Z',
    updated_at: '2026-11-22T12:00:00Z',
    retired_at: null,
    inside: 0,
    issued_today: 0,
  },
  {
    id: '0191a2b3-0f10-7000-8000-000000000003',
    name: 'Estacionamiento Atarazana',
    address: 'Calle Atarazana 9, Zona Colonial, Santo Domingo',
    maps_url: null,
    latitude: 18.4731,
    longitude: -69.8826,
    map_url: 'https://www.google.com/maps/search/?api=1&query=18.4731,-69.8826',
    capacity: 40,
    active: false,
    created_at: '2026-11-10T12:00:00Z',
    updated_at: '2026-11-25T12:00:00Z',
    retired_at: '2026-11-25T12:00:00Z',
    inside: 0,
    issued_today: 0,
  },
];
