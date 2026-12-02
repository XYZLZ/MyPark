/** The one source of "now" for the saved QR store and its writer; tests replace it with `jest.spyOn(clock, 'now')`. */
export const clock: { now(): number } = {
  now: () => Date.now(),
};
