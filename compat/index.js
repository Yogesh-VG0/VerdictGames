// domutils 4 moved the node predicates to domhandler. Cheerio's selector
// adapter still reads them from domutils. Keep all traversal in upstream v4.
export * from 'domutils-current';
export { isTag, hasChildren, isCDATA, isComment, isDocument, isText } from 'domhandler';
