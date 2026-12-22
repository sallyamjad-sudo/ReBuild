import { performance } from 'node:perf_hooks';
import { cosine, SemanticMatchingProvider } from './semantic-matching.provider.js';

const provider = new SemanticMatchingProvider();
const start = performance.now();
const [english, arabic, unrelated] = await provider.embed([
  'Ribbed steel reinforcement bars, 16 mm nominal diameter, for reinforced concrete',
  'حديد تسليح مضلع بقطر اسمي ١٦ مم للخرسانة المسلحة',
  'White interior latex wall paint with a matte finish',
]);
console.log(JSON.stringify({
  ...provider.status(), node: process.version, cacheDir: provider.cacheDir,
  elapsedMs: Math.round(performance.now() - start), dimensions: english.length,
  arabicEnglishCosine: cosine(english, arabic), unrelatedCosine: cosine(english, unrelated),
}, null, 2));
