type FixtureRequest = {
  companyId: string;
  projectId: string;
  siteId: string;
  requestedById: string;
  status: string;
  notes: string | null;
  createdAt: Date;
  materialRequestItems: Array<{
    materialId: string;
    unit: string;
    requestedQuantity: { eq(value: string): boolean };
  }>;
};

export type FixtureRecoveryDecision = 'reuse' | 'recover' | 'conflict';

export function decideForecastFixtureRecovery(input: {
  row: FixtureRequest;
  marker: string;
  recoveryMarker: string;
  companyId: string;
  projectId: string;
  siteId: string;
  actorId: string;
  materialId: string;
  quantity: string;
  unit: string;
  expectedAt: Date;
  todayStart: Date;
}): FixtureRecoveryDecision {
  const { row } = input;
  if (
    (row.notes !== input.marker && row.notes !== input.recoveryMarker) ||
    row.companyId !== input.companyId ||
    row.projectId !== input.projectId ||
    row.siteId !== input.siteId ||
    row.requestedById !== input.actorId ||
    row.materialRequestItems.length !== 1
  ) return 'conflict';
  const [item] = row.materialRequestItems;
  if (
    !item || item.materialId !== input.materialId || item.unit !== input.unit ||
    !item.requestedQuantity.eq(input.quantity)
  ) return 'conflict';
  if (row.notes === input.marker && row.status === 'SUBMITTED' && row.createdAt.getTime() === input.expectedAt.getTime())
    return 'reuse';
  if (
    ['DRAFT', 'SUBMITTED'].includes(row.status) &&
    (row.notes === input.recoveryMarker || row.createdAt.getTime() >= input.todayStart.getTime())
  ) return 'recover';
  return 'conflict';
}
