export type ShellVariant = 'guest' | 'driver' | 'admin';
export type NavKey =
  | 'home'
  | 'reservations'
  | 'vehicle'
  | 'receipts'
  | 'profile'
  | 'simulator'
  | 'adminHome'
  | 'adminReservations'
  | 'monitoring'
  | 'alerts'
  | 'arrivalExceptions'
  | 'desk'
  | 'stays'
  | 'users'
  | 'drivers'
  | 'admins'
  | 'cards'
  | 'reports'
  | 'settings'
  | 'settingsLot'
  | 'settingsLevels'
  | 'settingsSpaces'
  | 'settingsPlaces'
  | 'settingsTariffs'
  | 'settingsPolicies'
  | 'settingsDevices'
  | 'settingsAudit';
export type NavHref =
  | '/'
  | '/reservations'
  | '/vehicles'
  | '/receipts'
  | '/profile'
  | '/admin'
  | '/admin/reservations'
  | '/admin/alerts'
  | '/admin/arrival-exceptions'
  | '/admin/desk'
  | '/admin/stays'
  | '/admin/simulator'
  | '/admin/users'
  | '/admin/admins'
  | '/admin/cards'
  | '/admin/reports'
  | '/admin/settings/lot'
  | '/admin/settings/levels'
  | '/admin/settings/spaces'
  | '/admin/settings/places'
  | '/admin/settings/tariffs'
  | '/admin/settings/policies'
  | '/admin/settings/devices'
  | '/admin/settings/audit';
/** A group (`children`, no `href`) is a heading over its links; a leaf is a link. */
export type NavItem = { key: NavKey; href?: NavHref; children?: readonly NavItem[] };

const HOME = { key: 'home', href: '/' } as const;
const RESERVATIONS = { key: 'reservations', href: '/reservations' } as const;
const VEHICLE = { key: 'vehicle', href: '/vehicles' } as const;
const RECEIPTS = { key: 'receipts', href: '/receipts' } as const;
const PROFILE = { key: 'profile', href: '/profile' } as const;

// An admin has no Vehicle or Profile items: `requireDriver` sends admins to /admin (PF7).
// Only finished sections are listed (U6). Reportes lands with its page (A23).
const ADMIN_ITEMS: readonly NavItem[] = [
  { key: 'adminHome', href: '/admin' },
  { key: 'adminReservations', href: '/admin/reservations' },
  {
    key: 'monitoring',
    children: [
      { key: 'alerts', href: '/admin/alerts' },
      { key: 'arrivalExceptions', href: '/admin/arrival-exceptions' },
      { key: 'desk', href: '/admin/desk' },
      { key: 'stays', href: '/admin/stays' },
      { key: 'simulator', href: '/admin/simulator' },
    ],
  },
  {
    key: 'users',
    children: [
      { key: 'drivers', href: '/admin/users' },
      { key: 'admins', href: '/admin/admins' },
      { key: 'cards', href: '/admin/cards' },
    ],
  },
  { key: 'reports', href: '/admin/reports' },
  {
    key: 'settings',
    children: [
      { key: 'settingsLot', href: '/admin/settings/lot' },
      { key: 'settingsLevels', href: '/admin/settings/levels' },
      { key: 'settingsSpaces', href: '/admin/settings/spaces' },
      { key: 'settingsPlaces', href: '/admin/settings/places' },
      { key: 'settingsTariffs', href: '/admin/settings/tariffs' },
      { key: 'settingsPolicies', href: '/admin/settings/policies' },
      { key: 'settingsDevices', href: '/admin/settings/devices' },
      { key: 'settingsAudit', href: '/admin/settings/audit' },
    ],
  },
];

const ITEMS: Record<ShellVariant, readonly NavItem[]> = {
  guest: [HOME],
  driver: [HOME, RESERVATIONS, VEHICLE, RECEIPTS, PROFILE],
  admin: ADMIN_ITEMS,
};

export function navItems(variant: ShellVariant): readonly NavItem[] {
  return ITEMS[variant];
}

function matches(pathname: string, href: NavHref): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

type Entry = { leaf: NavItem; top: NavItem };

function best(pathname: string, items: readonly NavItem[]): Entry | null {
  let found: Entry | null = null;
  for (const top of items) {
    for (const leaf of top.children ?? [top]) {
      const href = leaf.href;
      if (href && matches(pathname, href) && (found === null || href.length > (found.leaf.href?.length ?? 0))) found = { leaf, top };
    }
  }
  return found;
}

/** The link whose section contains `pathname`, children included: the longest prefix wins, and `/` matches only itself. */
export function currentHref(pathname: string, items: readonly NavItem[]): NavHref | null {
  return best(pathname, items)?.leaf.href ?? null;
}

/** The top-level item that contains `pathname`: a group when the active link is one of its children. */
export function currentKey(pathname: string, items: readonly NavItem[]): NavKey | null {
  return best(pathname, items)?.top.key ?? null;
}
