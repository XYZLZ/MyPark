export const reservationKeys = {
  all: ['reservations'] as const,
  active: ['reservations', 'active'] as const,
  past: ['reservations', 'past'] as const,
  one: (id: string) => ['reservation', id] as const,
  qr: (id: string) => ['reservation', id, 'qr'] as const,
  quote: (lotId: string, arrivalIso: string, vehicleId: string) => ['quote', lotId, arrivalIso, vehicleId] as const,
};

export const paymentKeys = { all: ['payments'] as const };
