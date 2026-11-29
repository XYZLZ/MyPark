import { codeParam } from './spaceParam';

test.each([
  ['n2', 'N2'],
  ['  e087 ', 'E087'],
  ['E087', 'E087'],
  ['ZONA-ABCD1', 'ZONA-ABCD1'],
])('codeParam(%j) is %j', (input, expected) => {
  expect(codeParam(input)).toBe(expected);
});

test.each([[undefined], [''], ['   '], [['N2', 'N3']], ['bad space!'], ['TOOLONGCODE1'], ['n 2']])('codeParam(%j) is undefined', (input) => {
  expect(codeParam(input as string | string[] | undefined)).toBeUndefined();
});
