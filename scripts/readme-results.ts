/**
 * Writes the results block in README.md and the grid pictures it shows, assets/results-light.svg and
 * assets/results-dark.svg, from published/live/. Run after pnpm publish:live.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readmeGrid, readmeResults } from '../site/live.js';

const repo = join(import.meta.dirname, '..');
const file = join(repo, 'README.md');
const readme = readFileSync(file, 'utf8');
const [head, rest] = readme.split('<!-- results:begin -->\n');
const tail = rest.split('<!-- results:end -->')[1];
writeFileSync(file, `${head}<!-- results:begin -->\n${readmeResults()}\n<!-- results:end -->${tail}`);
for (const theme of ['light', 'dark'] as const) {
  writeFileSync(join(repo, 'assets', `results-${theme}.svg`), readmeGrid(theme));
}
console.log('README results block and assets/results-{light,dark}.svg updated');
