import { TAB_ORDER } from './tabs';

test('tabs are Inicio, Mis reservas, Vehículos, Perfil in that order', () => {
  expect(TAB_ORDER).toEqual(['home', 'reservations', 'vehicles', 'profile']);
});
