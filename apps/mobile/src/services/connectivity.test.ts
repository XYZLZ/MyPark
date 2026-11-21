import { createConnectivityStore } from './connectivity';

test('goes offline on a failure and online on the next success', () => {
  const store = createConnectivityStore();
  const seen: string[] = [];
  const unsubscribe = store.subscribe(() => seen.push(store.get()));
  expect(store.get()).toBe('online');
  store.reportFailure();
  expect(store.get()).toBe('offline');
  store.reportFailure();
  store.reportSuccess();
  expect(store.get()).toBe('online');
  // Listeners fire on change only.
  expect(seen).toEqual(['offline', 'online']);
  unsubscribe();
  store.reportFailure();
  expect(seen).toHaveLength(2);
});
