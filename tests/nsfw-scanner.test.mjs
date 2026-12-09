import test from 'node:test';
import assert from 'node:assert/strict';
import { scanNsfwParagraphs, scoreParagraph } from '../nsfw-scanner.mjs';

test('ordinary romance does not trigger the scanner', () => {
  assert.equal(scoreParagraph('They held hands and shared a gentle kiss beneath the moon.').risk, false);
});

test('clear English sexual content is flagged', () => {
  assert.equal(scoreParagraph('The paragraph describes explicit sexual intercourse and orgasm.').risk, true);
});

test('clear Chinese sexual content is flagged', () => {
  assert.equal(scoreParagraph('这段描写了性交和高潮。').risk, true);
});

test('paragraph IDs and separators preserve the exact source layout', () => {
  const source = 'First safe paragraph.\n\nA nude scene is described with erotic details.\n\nLast safe paragraph.';
  const scan = scanNsfwParagraphs(source);
  assert.deepEqual(scan.paragraphs.map(p => p.id), [1, 2, 3]);
  assert.equal(scan.paragraphs[1].risk, true);
  assert.equal(scan.parts.map(p => p.text).join(''), source);
});
