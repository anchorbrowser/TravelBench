/**
 * Writes what the README shows of the published results: the results block and the grid pictures under it,
 * assets/results-light.svg and assets/results-dark.svg, from published/live/, and the model board from
 * published/models/. Run it after `pnpm publish:live` and after a new board is published.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readmeGrid, readmeModelBoard, readmeResults } from '../site/live.js';

const repo = join(import.meta.dirname, '..');
const file = join(repo, 'README.md');

/** Puts the text between the two marks of a block. The README has to carry both marks. */
function fill(readme: string, block: string, text: string): string {
  const begin = `<!-- ${block}:begin -->\n`;
  const end = `<!-- ${block}:end -->`;
  const [head, rest] = readme.split(begin);
  if (rest === undefined || !rest.includes(end)) {
    throw new Error(`README.md needs the marks ${block}:begin and ${block}:end`);
  }
  return `${head}${begin}${text ? `${text}\n` : ''}${end}${rest.slice(rest.indexOf(end) + end.length)}`;
}

const readme = fill(fill(readFileSync(file, 'utf8'), 'results', readmeResults()), 'models', readmeModelBoard());
writeFileSync(file, readme);
for (const theme of ['light', 'dark'] as const) {
  writeFileSync(join(repo, 'assets', `results-${theme}.svg`), readmeGrid(theme));
}
console.log('README results block, model board and assets/results-{light,dark}.svg updated');
