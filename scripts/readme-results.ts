/** Writes the results block in README.md from published/live/. Run after pnpm publish:live. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readmeResults } from '../site/live.js';

const file = join(import.meta.dirname, '..', 'README.md');
const readme = readFileSync(file, 'utf8');
const [head, rest] = readme.split('<!-- results:begin -->\n');
const tail = rest.split('<!-- results:end -->')[1];
writeFileSync(file, `${head}<!-- results:begin -->\n${readmeResults()}\n<!-- results:end -->${tail}`);
console.log('README results block updated');
