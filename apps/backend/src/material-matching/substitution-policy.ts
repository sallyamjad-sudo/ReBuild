import { Logger } from '@nestjs/common';

type Rule = { companyId: string; requestedCode: string; alternativeCode: string; reference: string };

export function substitutionRules(raw = process.env.MATCHING_ADVISORY_SUBSTITUTIONS): Rule[] {
  if (!raw) return [];
  try {
    const rules: unknown = JSON.parse(raw);
    if (!Array.isArray(rules) || rules.length > 500) throw new Error('Invalid substitution policy');
    return rules.flatMap((entry: unknown) => {
      if (typeof entry !== 'object' || !entry) return [];
      const { companyId, requestedCode, alternativeCode, reference } = entry as Record<string, unknown>;
      if (typeof companyId !== 'string' || typeof requestedCode !== 'string' || !requestedCode ||
        typeof alternativeCode !== 'string' || !alternativeCode || requestedCode === alternativeCode ||
        typeof reference !== 'string' || !reference.trim() || reference.length > 250) return [];
      return [{ companyId, requestedCode, alternativeCode, reference }];
    });
  } catch {
    new Logger('MatchingSubstitutions').warn('Invalid advisory substitution policy. No substitution has a policy reference.');
    return [];
  }
}
