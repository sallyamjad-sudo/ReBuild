import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { Prisma } from '../generated/prisma/client.js';
import { rankAndAllocate, scoreCandidate, type MatchingMode } from './matching-scoring.js';
import { cosine, SemanticMatchingProvider } from './semantic-matching.provider.js';
import { compileRequirements, semanticText, type MatchingMaterial } from './technical-requirements.js';

type MaterialRow = {
  id: string; category: string; unit: string; name: string; description: string; quantity: string;
  diameter?: number | null; grade?: string | null; width?: number; strength?: number;
};
type QueryRow = {
  id: string; requested: string; text: string; demand: string;
  relevant: string[]; technicallyEligible: string[]; permitted: string[];
};
const { materials, queries } = JSON.parse(await readFile('tools/matching-evaluation-data.json', 'utf8')) as {
  materials: MaterialRow[]; queries: QueryRow[];
};

const properties = {
  Steel: ['diameter', 'grade'], Concrete: ['strength'], Masonry: ['width'], Finishes: [],
} as const;
const units = { diameter: 'mm', grade: null, strength: 'MPa', width: 'mm' };
function catalog(row: MaterialRow): MatchingMaterial {
  const attributes = properties[row.category as keyof typeof properties];
  return {
    id: row.id, code: row.id, name: row.name, description: row.description, baseUnit: row.unit,
    categoryId: row.category, isActive: true,
    category: {
      id: row.category, code: row.category, name: row.category, isActive: true, description: null,
      categoryAttributes: attributes.map((key) => ({
        categoryId: row.category, attributeId: key, isRequired: true, isHardConstraint: true,
        attribute: { id: key, code: key, name: key, dataType: key === 'grade' ? 'ENUM' : 'NUMBER',
          unit: units[key], enumOptions: key === 'grade' ? ['B400', 'B500B'] : [] },
      })),
    },
    materialAttributeValues: attributes.flatMap((key) => row[key] == null ? [] :
      [{ materialId: row.id, attributeId: key, value: row[key] }]),
  };
}

const catalogMaterials = new Map(materials.map((row) => [row.id, catalog(row)]));
const texts = [...queries.map((query) => query.text), ...materials.map((row) => semanticText(catalogMaterials.get(row.id)!))];
const provider = new SemanticMatchingProvider();
const run = async (texts: string[]) => {
  const start = performance.now();
  const embeddings = await provider.embed(texts);
  return { ms: Math.round(performance.now() - start), embeddings };
};
const cold = await run(texts);
const warm = await run(texts.map((text) => text + '\nLocal warm inference.'));
const cached = await run(texts);

function evaluate(mode: MatchingMode) {
  const start = performance.now();
  const cases = queries.map((query, queryIndex) => {
    const compiled = compileRequirements(null, catalogMaterials.get(query.requested)!);
    const demand = new Prisma.Decimal(query.demand);
    const rows = materials.map((material, index) => {
      const verdict = compiled.evaluate(catalogMaterials.get(material.id)!);
      const relevant = query.relevant.includes(material.id);
      const allowed = verdict.compatible && (material.id === query.requested || query.permitted.includes(material.id));
      const exact = material.id === query.requested;
      const similarity = mode === 'AI_ASSISTED' ? cosine(cold.embeddings[queryIndex], cold.embeddings[queries.length + index]) : null;
      const eligibleQuantity = new Prisma.Decimal(material.quantity);
      return { id: material.id, exact, relevant, allowed, eligibleQuantity, similarity, compatible: verdict.compatible,
        expected: query.technicallyEligible.includes(material.id) };
    });
    // Retrieval relevance and technical eligibility answer separate questions. Both retrieval modes see the entire set.
    const retrieved = [...rows].sort((a, b) => (mode === 'AI_ASSISTED'
      ? (b.similarity ?? 0) - (a.similarity ?? 0) : Number(b.exact) - Number(a.exact)) || a.id.localeCompare(b.id));
    const top = retrieved.slice(0, 5);
    const firstRelevant = retrieved.findIndex((row) => row.relevant);
    const proposals = rankAndAllocate(rows.filter((row) => row.compatible && row.exact).map((row) => ({
      inventoryStockId: row.id, batchId: row.id, eligibleQuantity: row.eligibleQuantity, expiresAt: null,
      matchScore: new Prisma.Decimal(scoreCandidate({ mode, preference: 1, exact: true, eligible: row.eligibleQuantity,
        demand, location: 'SAME_SITE', distance: null, daysToExpiry: null, cosine: row.similarity }).score),
    })), demand, false);
    return {
      id: query.id, precisionAt5: top.filter((row) => row.relevant).length / 5,
      recallAt5: top.filter((row) => row.relevant).length / query.relevant.length,
      reciprocalRank: firstRelevant < 0 ? 0 : 1 / (firstRelevant + 1), top1: Number(top[0].relevant),
      hardViolations: proposals.candidates.filter((candidate) => !query.technicallyEligible.includes(candidate.inventoryStockId)).length,
      eligibilityDisagreements: rows.filter((row) => row.expected !== row.compatible).length,
      permittedAdvisories: rows.filter((row) => row.allowed && !row.exact).map((row) => row.id),
      coverage: demand.minus(proposals.remaining).div(demand).toNumber(),
      top5: top.map((row) => [row.id, row.similarity === null ? null : Number(row.similarity.toFixed(4))]),
    };
  });
  function average(metric: 'precisionAt5' | 'recallAt5' | 'reciprocalRank' | 'top1' | 'coverage') {
    return Number((cases.reduce((total, row) => total + row[metric], 0) / cases.length).toFixed(4));
  }
  return {
    scoringMs: Number((performance.now() - start).toFixed(2)), precisionAt5: average('precisionAt5'), recallAt5: average('recallAt5'),
    mrr: average('reciprocalRank'), top1: average('top1'), meanCoverage: average('coverage'),
    hardViolations: cases.reduce((sum, row) => sum + row.hardViolations, 0),
    eligibilityDisagreements: cases.reduce((sum, row) => sum + row.eligibilityDisagreements, 0),
    cases,
  };
}

const standard = evaluate('STANDARD');
const aiAssisted = evaluate('AI_ASSISTED');
console.log(JSON.stringify({
  methodology: {
    retrieval: 'Precision@5, recall@5, MRR and top-1 use all labeled materials. Standard ranks by exact ID then stable ID order. AI-Assisted ranks by cosine alone.',
    operational: 'Coverage and hard violations exercise production technical rules, scoring and exact-material allocation with synthetic quantities. Full live matching is outside this benchmark.',
    timing: 'Scoring time measures the in-memory evaluation and excludes embedding inference and database work.',
  },
  status: provider.status(), node: process.version, queries: queries.length, materials: materials.length,
  initializationAndColdInferenceMs: cold.ms, warmUncachedInferenceMs: warm.ms, cachedInferenceMs: cached.ms,
  cache: provider.cacheStats(), standard, aiAssisted }, null, 2));
if (aiAssisted.hardViolations || standard.hardViolations || aiAssisted.eligibilityDisagreements) process.exitCode = 1;
