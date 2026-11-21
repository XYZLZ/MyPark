import { describe, expect, test } from 'vitest';

import en from './messages/en.json';
import es from './messages/es-DO.json';

describe('m3 shared copy', () => {
  test('m3 copy examples match design 10', () => {
    expect(es.pay.held).toBe('Espacio apartado · {time}');
    expect(es.qr.savedOffline).toBe('Sin conexión · QR guardado');
    expect(es.toast.windowOpen).toBe('Tu ventana está abierta. Muestra tu QR en la entrada.');
    expect(en.pay.notSubmitted).toBe('The payment was not processed. Please try again.');
  });

  test('availability.upcoming is one key with no plural forms', () => {
    expect(es.availability.upcoming).toBe('{count} reservas llegan en las próximas 2 h');
    expect(en.availability.upcoming).not.toMatch(/plural|one \{/);
  });

  test('reserve.activeLink labels the active-reservation notice link', () => {
    expect(es.reserve.activeLink).toBe('Ver mi reserva');
    expect(en.reserve.activeLink).toBe('View my reservation');
  });
});
