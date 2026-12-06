import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  Prisma,
  type DamageAssessmentCondition,
} from '../generated/prisma/client.js';
import {
  isExpired,
  quantity,
  sum,
  zero,
} from '../inventory/inventory-quantities.js';
import { choice, fields } from '../projects/project-input.js';

export const damagePermissions = {
  read: 'damage.read',
  report: 'damage.report',
  assess: 'damage.assess',
  evidence: 'damage.evidence',
  propose: 'damage.propose',
  approveRecovery: 'damage.recovery.approve',
  verifyRecovery: 'damage.recovery.verify',
  completeRecovery: 'damage.recovery.complete',
  completeWaste: 'damage.waste.complete',
  settings: 'damage.alerts.manage',
} as const;

export const recoveryTypes = [
  'RETURN_TO_STOCK',
  'ALTERNATIVE_USE',
  'REPAIR',
  'REPROCESS',
] as const;
export const wasteTypes = ['RECYCLING', 'DISPOSAL'] as const;
export const options = [...recoveryTypes, ...wasteTypes] as const;
export type Outcome = (typeof options)[number];
export const reasons = [
  'TRANSPORT_DAMAGE',
  'STORAGE_DAMAGE',
  'EXPIRED',
  'DEFECTIVE',
  'ACCIDENT',
  'OTHER',
] as const;
export const reportStatuses = [
  'REPORTED',
  'UNDER_INSPECTION',
  'ASSESSED',
  'RESOLVED',
  'CANCELLED',
] as const;
export const assessmentConditions = [
  'USABLE',
  'RECOVERABLE',
  'RECYCLABLE',
  'UNUSABLE',
] as const;
const permittedByCondition: Record<
  DamageAssessmentCondition,
  readonly Outcome[]
> = {
  USABLE: ['RETURN_TO_STOCK', 'ALTERNATIVE_USE'],
  RECOVERABLE: [
    'ALTERNATIVE_USE',
    'REPAIR',
    'REPROCESS',
    'RECYCLING',
    'DISPOSAL',
  ],
  RECYCLABLE: ['RECYCLING', 'DISPOSAL'],
  UNUSABLE: ['DISPOSAL'],
};
export const actorName = { firstName: true, lastName: true } as const;
export const defaults = { windowDays: 30, repeatCount: 3, assessmentHours: 48 };

// Match a complete verification instruction so appended application limits still block unrestricted reuse.
const verificationOnly =
  /^(?:final )?(?:authorized )?technical verification (?:is )?required before return(?:ing)? to (?:usable )?stock\.?$/i;

export function technicalExclusion(
  option: Outcome,
  assessment: {
    condition: DamageAssessmentCondition;
    permittedOperations: string[];
    reuseCleared: boolean;
    alternativeApplication: string | null;
    restrictions?: string | null;
  },
  batch: {
    isActive: boolean;
    expiresAt: Date | null;
    material: { isActive: boolean; category: { isActive: boolean } };
  },
) {
  if (!permittedByCondition[assessment.condition].includes(option))
    return 'Incompatible with the assessed condition';
  if (!assessment.permittedOperations.includes(option))
    return 'Technical assessor did not authorize this outcome';
  if (option === 'RECYCLING' || option === 'DISPOSAL') return null;
  if (!assessment.reuseCleared)
    return 'Documented technical reuse clearance is required';
  const restriction = assessment.restrictions?.trim().replace(/\s+/g, ' ');
  if (
    option !== 'ALTERNATIVE_USE' &&
    (assessment.alternativeApplication?.trim() ||
      (restriction && !verificationOnly.test(restriction)))
  )
    return 'Restricted material requires the approved alternative application';
  if (
    !batch.isActive ||
    !batch.material.isActive ||
    !batch.material.category.isActive ||
    isExpired(batch.expiresAt)
  )
    return 'Batch or catalog entry is inactive or expired';
  if (
    option === 'ALTERNATIVE_USE' &&
    !assessment.alternativeApplication?.trim()
  )
    return 'A compatible application must be specified by the assessor';
  return null;
}

export function comparisonEligibilityIsCurrent(
  result: Prisma.JsonValue,
  exclusionFor: (option: Outcome) => string | null,
) {
  if (!result || typeof result !== 'object' || Array.isArray(result))
    return false;
  const rows = result.options;
  return (
    Array.isArray(rows) &&
    options.every((option) =>
      rows.some(
        (row) =>
          row &&
          typeof row === 'object' &&
          !Array.isArray(row) &&
          row.option === option &&
          row.excluded === exclusionFor(option),
      ),
    )
  );
}

export function allowedOperations(
  condition: DamageAssessmentCondition,
  raw: unknown,
) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > options.length)
    throw new BadRequestException('Select at least one permitted operation');
  const selected = Array.from(
    new Set(raw.map((value) => choice(value, 'operation', options))),
  );
  if (
    selected.some((option) => !permittedByCondition[condition].includes(option))
  )
    throw new BadRequestException(
      'Selected operation is incompatible with the assessed condition',
    );
  return selected;
}

export function requireCapacity(
  requested: Prisma.Decimal,
  available: Prisma.Decimal,
) {
  if (requested.gt(available))
    throw new ConflictException(
      `Only ${Prisma.Decimal.max(available, zero).toString()} remains available`,
    );
}

export function assessmentCapacity(assessment: {
  assessedQuantity: Prisma.Decimal;
  materialRecoverys: {
    status: string;
    quantity: Prisma.Decimal;
    verifiedQuantity: Prisma.Decimal | null;
  }[];
  wasteRecords: { status: string; quantity: Prisma.Decimal }[];
}) {
  const recovered = assessment.materialRecoverys.flatMap((row) => {
    if (row.status === 'CANCELLED' || row.status === 'REJECTED') return [];
    return [
      row.status === 'COMPLETED'
        ? (row.verifiedQuantity ?? row.quantity)
        : row.quantity,
    ];
  });
  const waste = assessment.wasteRecords
    .filter((row) => row.status !== 'CANCELLED')
    .map((row) => row.quantity);
  return assessment.assessedQuantity.minus(sum([...recovered, ...waste]));
}

export function money(value: unknown, name: string) {
  if (value === undefined || value === null || value === '') return null;
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d{1,16}(\.\d{1,2})?$/.test(String(value))
  )
    throw new BadRequestException(
      `${name} requires up to 16 integer and 2 fractional digits`,
    );
  return new Prisma.Decimal(String(value));
}

export function currency(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value))
    throw new BadRequestException('Enter a three-letter currency code');
  return value;
}

export function evaluateOptions(
  amount: Prisma.Decimal,
  estimates: unknown,
  exclusion: (option: Outcome) => string | null,
) {
  const inputs = fields(estimates, options);
  const rows = options.map((option) => {
    const quote = fields(inputs[option] ?? {}, ['cost', 'value', 'quantity']);
    const isDisposal = option === 'DISPOSAL';
    const cost = money(quote.cost, 'Incremental cost');
    const value = isDisposal ? zero : money(quote.value, 'Estimated benefit');
    const processed =
      quote.quantity === undefined ||
      quote.quantity === null ||
      quote.quantity === ''
        ? isDisposal
          ? amount
          : null
        : quantity(quote.quantity, 'Expected quantity', true);
    if (processed) requireCapacity(processed, amount);
    const excluded = exclusion(option);
    const missing = [
      !cost && 'incremental cost',
      !value && 'estimated benefit',
      !processed && 'expected quantity',
    ].filter(Boolean);
    return {
      option,
      excluded,
      cost: cost?.toFixed(2) ?? null,
      value: value?.toFixed(2) ?? null,
      net:
        !excluded && cost && value && processed
          ? value.minus(cost).toFixed(2)
          : null,
      quantity: processed?.toString() ?? null,
      missing,
      explanation:
        excluded ??
        (isDisposal
          ? 'Zero benefit minus handling cost'
          : option === 'RECYCLING'
            ? 'Expected proceeds minus handling cost'
            : 'Estimated replacement or reuse value minus processing cost'),
    };
  });
  const ranked = [
    ...new Set(rows.flatMap((row) => (row.net === null ? [] : [row.net]))),
  ].sort((a, b) => new Prisma.Decimal(b).cmp(a));
  const complete = rows.every((row) => row.excluded || row.net !== null);
  return {
    source: 'User-entered estimates',
    comparisonComplete: complete,
    options: rows.map((row) => ({
      ...row,
      rank: row.net === null || !complete ? null : ranked.indexOf(row.net) + 1,
    })),
    recommended: complete
      ? rows
          .filter((row) => row.net !== null && row.net === ranked[0])
          .map((row) => row.option)
      : [],
  };
}
