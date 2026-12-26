import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import ts from 'typescript';

test('Public and admin Next links opt out of speculative requests or supply a reviewed prefetch value', () => {
  const implicit: string[] = [];
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' });
  for (const file of files) {
    if (!file.endsWith('.tsx') || /\.test\./i.test(file)) continue;
    const source = readFileSync(join('src', file), 'utf8');
    if (!source.includes('next/link')) continue;
    const doc = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const names = new Set(doc.statements.filter(ts.isImportDeclaration)
      .filter(s => ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'next/link')
      .map(s => s.importClause?.name?.text));
    function inspect(n: ts.Node) {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && names.has(n.tagName.getText())) {
        const attr = n.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText() === 'prefetch');
        if (!attr || !ts.isJsxAttribute(attr) || !['{false}', '{prefetch}'].includes(attr.initializer?.getText() ?? '')) {
          implicit.push(file + ':' + (doc.getLineAndCharacterOfPosition(n.getStart()).line + 1));
        }
      }
      ts.forEachChild(n, inspect);
    }
    inspect(doc);
  }
  expect(implicit).toEqual([]);
});
