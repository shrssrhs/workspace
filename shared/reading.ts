// Both the worker and CLI construct exactly these files. No remote source code on the PC.
export const regression = `
test('ignores leading and trailing whitespace in the query', () => {
  assert.deepEqual(search(['Dune', 'Emma'], '  Dun  '), ['Dune']);
});
`;
export const fixedSearch = `export function search(books, query) {
  const needle = query.trim();
  return books.filter((book) => book.includes(needle));
}
`;
export const expressions = ['query.trim()', 'query.trimStart()', 'query.trimEnd()', 'query'];
