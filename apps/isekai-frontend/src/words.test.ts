/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Words of the code and of DeviantArt that nobody should have to learn. */
const FORBIDDEN =
  /deviation|draft|curat|dry[ -]run|sta\.sh|stash|workflow|queue|jitter|preset|template|\bFIFO\b|\bLIFO\b/gi;
/** A file of ComfyUI is called so there. */
const WORKFLOW_IS_FINE = 'pages/generate/';

/**
 * Old files that other packages of this release replace. Empty this list once they are merged.
 */
const NOT_REPLACED_YET = [
  'components/GenerationActiveRuns.tsx',
  'components/GenerationRecipeDialog.tsx',
  'components/GenerationRunLogDialog.tsx',
  'components/TemplateSelector.tsx',
  'components/login-form.tsx',
  'pages/generate/GeneratePage.tsx',
  'pages/sales/SavedPrices.tsx',
  'pages/settings/SavedPage.tsx',
  'pages/settings/ServerSettings.tsx',
];

const CLASS_HELPERS = ['cn', 'cva', 'clsx'];

/** What people can read in a file: text in JSX, and strings that are written like text. */
function textsOf(source: string, name = 'file.tsx'): { text: string; line: number }[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const texts: { text: string; line: number }[] = [];
  const add = (node: ts.Node, text: string) =>
    texts.push({ text, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 });

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxAttribute(node) && /class(Name|Names)?$/.test(node.name.getText())) return;
    if (ts.isCallExpression(node) && CLASS_HELPERS.includes(node.expression.getText())) return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isStringLiteralLike(node)) {
      // "draft" alone is a value of the code, "Draft" and "in draft" are text
      const isShown = ts.isJsxAttribute(node.parent) && node.parent.name.getText() === 'label';
      if (isShown || /^[A-Z]|\s/.test(node.text)) add(node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      const parts = [node.head, ...node.templateSpans.map(({ literal }) => literal)];
      const whole = parts.map(({ text }) => text).join('…');
      if (/^[A-Z]|\s/.test(whole)) add(node, whole);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return texts;
}

const wordsIn = (text: string, allowed = '') =>
  [...text.matchAll(FORBIDDEN)]
    .map(([word]) => word)
    .filter((word) => word.toLowerCase() !== allowed);

const sources = ['pages', 'components'].flatMap((folder) =>
  readdirSync(path.join(__dirname, folder), { recursive: true, encoding: 'utf-8' })
    .map((name) => path.posix.join(folder, name.replaceAll(path.sep, '/')))
    .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'))
);

describe('the words of the app', () => {
  it.each(sources.filter((name) => !NOT_REPLACED_YET.includes(name)))('%s', (name) => {
    const allowed = name.startsWith(WORKFLOW_IS_FINE) ? 'workflow' : '';
    const found = textsOf(readFileSync(path.join(__dirname, name), 'utf-8'), name)
      .filter(({ text }) => wordsIn(text, allowed).length > 0)
      .map(({ text, line }) => `${line}: ${text.trim()}`);
    expect(found).toEqual([]);
  });

  it.each([
    ['<p>Add a draft</p>', 1],
    ['<Button aria-label="Cancel the queue" />', 1],
    ['<Field label="queue" />', 1],
    ["notify('Deviation deleted')", 1],
    ['notify(`${count} drafts kept`)', 1],
    // The code may use them
    ["import { Queue } from './Draft queue';", 0],
    ["if (status === 'draft') refresh(['queue']);", 0],
    ['<p className="workflow Draft queue">Ready</p>', 0],
    ['<Link to={`/queue/${id}`}>{draft.title}</Link>', 0],
  ])('%s', (source, count) => {
    expect(textsOf(source).flatMap(({ text }) => wordsIn(text))).toHaveLength(count);
  });
});
