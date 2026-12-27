export function search(books, query) {
  return books.filter((book) => book.includes(query));
}
