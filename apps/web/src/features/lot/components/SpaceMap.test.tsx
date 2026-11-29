import { groupLayout } from '@mypark/contracts';
import { space, spacesFixture } from '@mypark/contracts/fixtures';
import { fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { mockViewport } from '@/testing/media';
import { renderWithProviders } from '@/testing/render';
import { FreeSpacesList } from './FreeSpacesList';
import { MapLegend } from './MapLegend';
import { resolveLevel, SpaceMap, ZOOM_LEVELS, type ZoomLevel } from './SpaceMap';
import { SpacesSummary } from './SpacesSummary';
import { ZoomControls } from './ZoomControls';

const layout = groupLayout(spacesFixture.levels, spacesFixture.spaces);
const level1 = layout[0]!;
type MapProps = Parameters<typeof SpaceMap>[0];
const renderMap = (props: { layout?: MapProps['layout']; ready?: boolean; zoom?: ZoomLevel; initialLevel?: string; highlight?: string; selected?: string; onSelect?: (code: string) => void } = {}) =>
  renderWithProviders(<SpaceMap {...({ layout, ready: true, zoom: 1, ...props } as MapProps)} />, { locale: 'es-DO' });
const cell = (container: HTMLElement, code: string) => container.querySelector<HTMLElement>(`[data-code="${code}"]`)!;
const tab = (n: number) => screen.getByRole('tab', { name: new RegExp(`^Nivel ${n}`) });

describe('SpaceMap', () => {
  test('the grid is hidden from assistive tech and the summary reads the counts', () => {
    const { container } = renderMap();
    expect(container.querySelector('[data-code="E001"]')!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-code]')).toHaveLength(70);
    expect(container.querySelectorAll('[data-code][tabindex], button [data-code]')).toHaveLength(0);

    renderWithProviders(<SpacesSummary level={level1} layout={layout} />, { locale: 'es-DO' });
    expect(screen.getByText('Sensores — libres: 4, ocupados: 66, fuera de servicio: 0.')).toBeInTheDocument();
    expect(screen.getByText('Nivel 1: 4 libres de 70')).toBeInTheDocument();
    expect(screen.getByText('En todo el parqueo: 211 libres de 280.')).toBeInTheDocument();
  });

  test('each state has its own shape, not only color', () => {
    const { container } = renderMap();
    expect(cell(container, 'E067').dataset.state).toBe('free');
    expect(cell(container, 'E067').querySelector('[data-shape]')).toBeNull();
    expect(cell(container, 'E001').dataset.state).toBe('occupied');
    expect(cell(container, 'E001').querySelector('[data-shape="car"]')).not.toBeNull();
    const oos = groupLayout(spacesFixture.levels, [space('E278', 'out_of_service')]);
    const second = renderMap({ layout: oos, initialLevel: 'N4' });
    expect(cell(second.container, 'E278').dataset.state).toBe('out_of_service');
    expect(cell(second.container, 'E278')).toHaveTextContent('×');
  });

  test('the legend repeats each shape with text, accessible included', () => {
    const { container } = renderWithProviders(<MapLegend />, { locale: 'es-DO' });
    for (const label of ['Disponible', 'Ocupado', 'Fuera de servicio', 'Accesible']) expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.querySelector('[data-shape="car"]')).not.toBeNull();
    expect(container.querySelector('[data-shape="access"]')).not.toBeNull();
    expect(container).toHaveTextContent('×');
  });

  test('the free list gives the codes of the selected level as text', () => {
    renderWithProviders(<FreeSpacesList level={level1} />, { locale: 'es-DO' });
    const summary = screen.getByText('Ver espacios libres');
    expect(summary.tagName).toBe('SUMMARY');
    const details = summary.closest('details')!;
    expect(details).toHaveTextContent('E067');
    expect(details).not.toHaveTextContent('E001');
    expect(details).not.toHaveTextContent('E100');
  });

  test('zoom buttons are labelled and stop at the bounds', () => {
    function Harness() {
      const [zoom, setZoom] = useState<ZoomLevel>(1);
      return <ZoomControls zoom={zoom} onZoom={setZoom} />;
    }
    renderWithProviders(<Harness />, { locale: 'es-DO' });
    const out = screen.getByRole('button', { name: 'Alejar mapa' });
    const zoomIn = screen.getByRole('button', { name: 'Acercar mapa' });
    expect(ZOOM_LEVELS).toEqual([1, 1.25, 1.5, 1.75, 2]);
    expect(out).toHaveAttribute('aria-disabled', 'true');
    expect(zoomIn).toHaveAttribute('aria-disabled', 'false');
    for (let i = 0; i < 4; i++) fireEvent.click(zoomIn);
    expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
    expect(out).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(zoomIn);
    expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
  });

  test('a bound keeps focus on its button: it is aria-disabled, never natively disabled', () => {
    function Harness() {
      const [zoom, setZoom] = useState<ZoomLevel>(1.75);
      return <ZoomControls zoom={zoom} onZoom={setZoom} />;
    }
    renderWithProviders(<Harness />, { locale: 'es-DO' });
    const zoomIn = screen.getByRole('button', { name: 'Acercar mapa' });
    zoomIn.focus();
    fireEvent.click(zoomIn);
    expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
    expect(zoomIn).not.toBeDisabled();
    expect(zoomIn).toHaveFocus();
  });

  test('zoom widens the map inside its own scroll frame', () => {
    renderMap({ zoom: 1.5 });
    const frame = screen.getByRole('region', { name: 'Mapa del parqueo, desplazable' });
    expect((frame.firstElementChild as HTMLElement).style.width).toBe('150%');
  });

  test('the scroll frame is a named, keyboard-reachable region; only the grid is hidden', () => {
    const { container } = renderMap();
    const frame = screen.getByRole('region', { name: 'Mapa del parqueo, desplazable' });
    expect(frame).toHaveAttribute('tabindex', '0');
    expect(frame).not.toHaveAttribute('aria-hidden');
    expect(frame.className).toContain('focus-visible:outline');
    expect(container.querySelector('[data-code="E001"]')!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  test('no layout yet shows 70 skeleton cells in 2 sections; not ready shows Actualizando el mapa… at 60 %', () => {
    const first = renderMap({ layout: null });
    expect(first.container.querySelectorAll('[data-code]')).toHaveLength(0);
    expect(first.container.querySelectorAll('[data-skeleton]')).toHaveLength(70);
    expect(first.container.querySelectorAll('.mb-3.last\\:mb-0')).toHaveLength(2);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText('Actualizando el mapa…')).toBeNull();
    first.unmount();

    const second = renderMap({ ready: false });
    expect(screen.getByText('Actualizando el mapa…')).toBeInTheDocument();
    expect(second.container.querySelector('.opacity-60')).not.toBeNull();
  });

  test('the note says the map shows sensor readings', () => {
    renderWithProviders(<SpacesSummary level={level1} layout={layout} />, { locale: 'es-DO' });
    expect(screen.getByText('El mapa muestra lo que leen los sensores.')).toBeInTheDocument();
  });

  test('the map shows level tabs with ranges and the first level selected', () => {
    renderMap();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((el) => el.textContent)).toEqual([
      'Nivel 1 · E001–E070',
      'Nivel 2 · E071–E140',
      'Nivel 3 · E141–E210',
      'Nivel 4 · E211–E280',
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tablist', { name: 'Niveles del parqueo' })).toBeInTheDocument();
    const panel = screen.getByRole('tabpanel', { name: 'Nivel 1 · E001–E070' });
    expect(tabs[0]).toHaveAttribute('aria-controls', panel.id);
  });

  test('every cell shows its code and every block section its heading and range', () => {
    const { container } = renderMap();
    const sections = container.querySelectorAll('section');
    expect(Array.from(sections, (section) => section.querySelector('h3')!.textContent)).toEqual([
      'Bloque A · E001–E035',
      'Bloque B · E036–E070',
    ]);
    expect(sections[0]!.querySelectorAll('[data-code]')).toHaveLength(35);
    for (const code of ['E001', 'E035', 'E036', 'E070']) {
      const el = cell(container, code);
      expect(el).toHaveTextContent(code);
      expect(within(el).getByTitle(code)).toBeInTheDocument();
    }
    expect(cell(container, 'E036').closest('section')).toHaveAttribute('data-block', 'B');
  });

  test('switching level shows that level’s blocks and codes', () => {
    const { container } = renderMap();
    expect(cell(container, 'E071')).toBeNull();
    fireEvent.click(tab(2));
    expect(cell(container, 'E071')).toHaveTextContent('E071');
    expect(cell(container, 'E001')).toBeNull();
    expect(screen.getByText('Bloque A · E071–E105')).toBeInTheDocument();
    expect(tab(2)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Nivel 2 · E071–E140' })).toBeInTheDocument();
  });

  test('arrow keys, Home and End move between level tabs and select', () => {
    renderMap();
    tab(1).focus();
    fireEvent.keyDown(tab(1), { key: 'ArrowRight' });
    expect(tab(2)).toHaveFocus();
    expect(tab(2)).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tab(2), { key: 'End' });
    expect(tab(4)).toHaveFocus();
    expect(tab(4)).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tab(4), { key: 'ArrowRight' });
    expect(tab(1)).toHaveFocus();
    fireEvent.keyDown(tab(1), { key: 'ArrowLeft' });
    expect(tab(4)).toHaveFocus();
    fireEvent.keyDown(tab(4), { key: 'Home' });
    expect(tab(1)).toHaveFocus();
    expect(tab(1)).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tab(1), { key: 'a' });
    expect(tab(1)).toHaveFocus();
  });

  test('an accessible space shows the access mark and a standard one does not', () => {
    const { container } = renderMap();
    expect(cell(container, 'E001').dataset.kind).toBe('accessible');
    expect(cell(container, 'E001').querySelector('[data-shape="access"]')).not.toBeNull();
    expect(cell(container, 'E002').querySelector('[data-shape="access"]')).toBeNull();
    expect(cell(container, 'E041').querySelector('[data-shape="access"]')).not.toBeNull();
    expect(cell(container, 'E041').dataset.state).toBe('occupied');
    // A free accessible space keeps the outline and adds the mark.
    const free = renderMap({ initialLevel: 'N2' });
    expect(cell(free.container, 'E081').dataset.state).toBe('free');
    expect(cell(free.container, 'E081').querySelector('[data-shape="access"]')).not.toBeNull();
  });

  test('a selected level that disappears falls back to the first', () => {
    const { rerender } = renderMap({ initialLevel: 'N3' });
    expect(tab(3)).toHaveAttribute('aria-selected', 'true');
    const without3 = groupLayout(
      spacesFixture.levels.filter((level) => level.code !== 'N3'),
      spacesFixture.spaces,
    );
    rerender(<SpaceMap layout={without3} ready zoom={1} initialLevel="N3" />);
    expect(tab(1)).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: /^Nivel 3/ })).toBeNull();
    expect(resolveLevel(without3, 'N3')!.code).toBe('N1');
    expect(resolveLevel([], 'N1')).toBeNull();
    expect(resolveLevel(null, undefined)).toBeNull();
  });

  test('a staff code S001 in block C renders under Nivel 1', () => {
    const levels = spacesFixture.levels.map((level) =>
      level.code === 'N1' ? { ...level, blocks: [...level.blocks, { code: 'C', name: 'Bloque C' }] } : level,
    );
    const withStaff = groupLayout(levels, [
      ...spacesFixture.spaces.filter((s) => s.level === 'N1'),
      space('S001', 'free', { level: 'N1', block: 'C' }),
    ]);
    const { container } = renderMap({ layout: withStaff });
    expect(screen.getByRole('tab', { name: 'Nivel 1 · E001–S001' })).toBeInTheDocument();
    const section = cell(container, 'S001').closest('section')!;
    expect(section.querySelector('h3')).toHaveTextContent('Bloque C · S001–S001');
    expect(cell(container, 'S001')).toHaveTextContent('S001');
  });

  test('a code of 10 characters stays fully visible: it wraps in its cell, never truncates', () => {
    const long = groupLayout(spacesFixture.levels, [space('ABCDEFGHIJ', 'free', { level: 'N1', block: 'A' })]);
    const { container } = renderMap({ layout: long });
    const span = within(cell(container, 'ABCDEFGHIJ')).getByTitle('ABCDEFGHIJ');
    expect(span.className).not.toContain('truncate');
    expect(span.className).toContain('break-all');
    expect(span.className).toContain('tabular-nums');
    expect(span).toHaveTextContent('ABCDEFGHIJ');
    expect(span.className).toContain('text-xs');
  });

  test('level tabs wrap at 360 px: asserts the wrapping classes, since jsdom does no layout (F21); the real check is the demo checklist', () => {
    mockViewport(360);
    const name = 'N'.repeat(40);
    const long = groupLayout(
      spacesFixture.levels.map((level) => ({ ...level, name })),
      spacesFixture.spaces,
    );
    const { container } = renderMap({ layout: long });
    const tablist = screen.getByRole('tablist');
    expect(tablist.className).toContain('flex-wrap');
    expect(tablist.className).not.toMatch(/overflow-x-/);
    for (const el of screen.getAllByRole('tab')) {
      expect(el.className).toContain('min-w-0');
      expect(el.className).toContain('max-w-full');
      expect(el.className).toContain('break-words');
    }
    // The grid scrolls inside its own labelled region, never the page: 7 columns below md.
    expect(screen.getByRole('region', { name: 'Mapa del parqueo, desplazable' }).className).toContain('overflow-auto');
    // Cells never shrink below 2.5 rem: the grid reflows and the region scrolls instead of squeezing the codes.
    const grid = container.querySelector('section > div')!.className;
    expect(grid).toContain('minmax(2.5rem,1fr)');
    expect(grid).not.toContain('grid-cols-7');
  });

  test('the free list groups by block for the selected level', () => {
    renderWithProviders(<FreeSpacesList level={layout[1]!} />, { locale: 'es-DO' });
    const terms = screen.getAllByRole('term');
    expect(terms.map((el) => el.textContent)).toEqual(['Bloque A · E071–E105', 'Bloque B · E106–E140']);
    const defs = screen.getAllByRole('definition');
    expect(defs[0]).toHaveTextContent('E071, E072');
    expect(defs[0]).not.toHaveTextContent('E106');
    expect(defs[1]).toHaveTextContent('E106');
  });

  test('the free list marks accessible spaces in text, since the grid is hidden from screen readers', () => {
    renderWithProviders(<FreeSpacesList level={layout[1]!} />, { locale: 'es-DO' });
    const first = screen.getAllByRole('definition')[0]!;
    expect(first).toHaveTextContent('E081 (accesible)');
    expect(first).toHaveTextContent('E082');
    expect(first).not.toHaveTextContent('E082 (accesible)');
  });

  test('a level with no live space has no tab (the server leaves retired spaces out)', () => {
    const live = groupLayout(
      spacesFixture.levels,
      spacesFixture.spaces.filter((s) => s.level !== 'N4'),
    );
    renderMap({ layout: live });
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  test('controlled selection: the parent owns the level, and an unknown one falls back to the first', () => {
    const picked: string[] = [];
    const { container } = renderMap({ selected: 'N2', onSelect: (code) => picked.push(code) });
    expect(cell(container, 'E071')).not.toBeNull();
    fireEvent.click(tab(4));
    expect(picked).toEqual(['N4']);
    expect(cell(container, 'E071')).not.toBeNull();
    const stale = renderMap({ selected: 'N9', onSelect: () => {} });
    expect(within(stale.container).getByRole('tab', { name: /^Nivel 1/ })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('reserved spaces and the driver own space', () => {
  const withReserved = groupLayout(spacesFixture.levels, [
    ...spacesFixture.spaces.filter((s) => s.level === 'N1').map((s) => (s.code === 'E067' || s.code === 'E001' ? { ...s, reserved: true } : s)),
  ]);

  test('a free reserved space draws the reserved bay with the bookmark glyph; an occupied reserved space draws a car', () => {
    const { container } = renderMap({ layout: withReserved });
    expect(cell(container, 'E067').dataset.state).toBe('reserved');
    expect(cell(container, 'E067').querySelector('[data-shape="reserved"]')).not.toBeNull();
    expect(cell(container, 'E001').dataset.state).toBe('occupied');
    expect(cell(container, 'E001').querySelector('[data-shape="car"]')).not.toBeNull();
    expect(cell(container, 'E001').querySelector('[data-shape="reserved"]')).toBeNull();
  });

  test('legend lists Reservado; Tu espacio only with showYours', () => {
    const first = renderWithProviders(<MapLegend />, { locale: 'es-DO' });
    expect(screen.getByText('Reservado')).toBeInTheDocument();
    expect(screen.queryByText('Tu espacio')).toBeNull();
    first.unmount();
    renderWithProviders(<MapLegend showYours />, { locale: 'es-DO' });
    expect(screen.getByText('Tu espacio')).toBeInTheDocument();
  });

  test('the highlighted space carries data-yours and a symbol', () => {
    const { container } = renderMap({ highlight: 'E067', layout: withReserved });
    expect(cell(container, 'E067').dataset.yours).toBeDefined();
    expect(cell(container, 'E067').querySelector('[data-shape="yours"]')).not.toBeNull();
    expect(cell(container, 'E068').dataset.yours).toBeUndefined();
  });

  test('summary counts reserved apart from free; FreeSpacesList omits reserved', () => {
    renderWithProviders(<SpacesSummary level={withReserved[0]!} layout={withReserved} highlight="E067" />, { locale: 'es-DO' });
    expect(screen.getByText('Nivel 1: 3 libres · 1 reservados de 70')).toBeInTheDocument();
    expect(screen.getByText('Sensores — libres: 3, reservados: 1, ocupados: 66, fuera de servicio: 0.')).toBeInTheDocument();
    expect(screen.getByText('Tu espacio: E067')).toBeInTheDocument();
    renderWithProviders(<FreeSpacesList level={withReserved[0]!} />, { locale: 'es-DO' });
    const details = screen.getByText('Ver espacios libres').closest('details')!;
    expect(details).not.toHaveTextContent('E067');
    expect(details).toHaveTextContent('E068');
  });

  test('the highlight line is absent when the space is on another level', () => {
    renderWithProviders(<SpacesSummary level={withReserved[0]!} layout={withReserved} highlight="E087" />, { locale: 'es-DO' });
    expect(screen.queryByText(/^Tu espacio:/)).toBeNull();
  });
});
