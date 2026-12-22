
import { freeBalance, planningBatch, activePlanningLocation } from '../inventory/inventory-quantities.js';
import { ConflictException, Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

import { calculateRemainingDemand } from './demand-calculator.js';
import { calculateSurplusShortage } from './surplus-shortage-calculator.js';

@Injectable()
export class SurplusShortageService {
  constructor(private readonly prisma: PrismaService) {}


async getProjectedDemand(
  companyId: string,
  materialId: string,
  projectId: string,
  planningHorizonDays?: number,
  assessmentDate: Date = new Date(),
  siteId?: string,
  db: Prisma.TransactionClient = this.prisma,
): Promise<Prisma.Decimal> {
  if (
    planningHorizonDays !== undefined &&
    (!Number.isInteger(planningHorizonDays) ||
      planningHorizonDays < 0)
  ) {
    throw new Error('Invalid planning horizon');
  }

  if (Number.isNaN(assessmentDate.getTime())) {
    throw new Error('Invalid assessment date');
  }

  const endDate = new Date(assessmentDate);

  if (planningHorizonDays !== undefined) {
    endDate.setUTCDate(
      endDate.getUTCDate() + planningHorizonDays,
    );
  }

  const demands = await db.materialDemand.findMany({
  where: {
    companyId,
    materialId,
    projectId,
    ...(siteId !== undefined ? { AND: [{ OR: [{ siteId }, { siteId: null }] }] } : {}),
    status: {
      in: ['OPEN', 'PARTIALLY_FULFILLED'],
    },
      ...(planningHorizonDays !== undefined
        ? {
            OR: [
              { requiredByDate: { lte: endDate } },
              { requiredByDate: null },
            ],
          }
        : {}),
    },
    select: {
      ...(siteId !== undefined ? { siteId: true } : {}),
      requiredQuantity: true,
      fulfilledQuantity: true,
      status: true,
    },
  });

  if (siteId && demands.some(row => row.siteId === null && calculateRemainingDemand(row).gt(0))) {
    throw new ConflictException('Assign outstanding project demand to a site before assessing this material');
  }
  return demands.reduce(
    (total, demand) =>
      total.plus(calculateRemainingDemand(demand)),
    new Prisma.Decimal(0),
  );
}


  calculateAssessment(
    availableQuantity: Prisma.Decimal,
    projectedDemand: Prisma.Decimal,
    safetyStock: Prisma.Decimal,
  ) {
    return calculateSurplusShortage({
      availableQuantity,
      projectedDemand,
      safetyStock,
    });
  }



async getAvailableQuantity(
  companyId: string,
  materialId: string,
  locationId: string,
  db: Prisma.TransactionClient = this.prisma,
): Promise<Prisma.Decimal> {
  const stocks = await db.inventoryStock.findMany({
    where: {
      locationId,
      location: {
        companyId,
        isActive: true,
      },
      batch: planningBatch(companyId, materialId),
    },
    select: {
      usableQuantity: true,
      projectAllocations: {
        select: {
          quantity: true,
        },
      },
      reservations: {
        where: {
          status: 'ACTIVE',
          projectAllocationId: null,
        },
        select: {
          quantity: true,
        },
      },
    },
  });

  const zero = new Prisma.Decimal(0);

  return stocks.reduce((total, stock) => {
    const allocated = stock.projectAllocations.reduce(
      (sum, allocation) => sum.plus(allocation.quantity),
      zero,
    );

    const unallocatedReserved = stock.reservations.reduce(
      (sum, reservation) => sum.plus(reservation.quantity),
      zero,
    );

    const available = Prisma.Decimal.max(
      zero,
      freeBalance(stock.usableQuantity, allocated, unallocatedReserved),
    );

    return total.plus(available);
  }, zero);
}




async resolveLocationScope(
  companyId: string,
  locationId: string,
  db: Prisma.TransactionClient = this.prisma,
): Promise<{ projectId: string; siteId?: string }> {
  const location = await db.inventoryLocation.findFirst({
    where: {
      id: locationId,
      AND:[activePlanningLocation(companyId)],
      companyId,
      isActive: true,
    },
    select: {
      siteId: true,
      site: {
        select: {
          projectId: true,
        },
      },
      warehouse: {
        select: {
          projectId: true,
          isActive: true,
        },
      },
    },
  });

  if (!location) {
    throw new ConflictException('Inventory location not found or inactive');
  }

  if (location.siteId && location.site) {
    return {
      projectId: location.site.projectId,
      siteId: location.siteId,
    };
  }

  if (location.warehouse) {
    if (!location.warehouse.isActive) {
      throw new Error('Warehouse is inactive');
    }

    if (!location.warehouse.projectId) {
      throw new ConflictException(
        'Central warehouse requires a separate demand policy',
      );
    }

    return {
      projectId: location.warehouse.projectId,
    };
  }

  throw new Error('Inventory location has no valid site or warehouse');
}



async createAssessment(input: {
  companyId: string;
  materialId: string;
  locationId: string;
  safetyStock: Prisma.Decimal;
  planningHorizonDays: number;
  assessmentDate: Date;
}) {
  const {
    companyId,
    materialId,
    locationId,
    safetyStock,
    planningHorizonDays,
    assessmentDate,
  } = input;

  if (
    !Number.isInteger(planningHorizonDays) ||
    planningHorizonDays < 0
  ) {
    throw new Error('Invalid planning horizon');
  }

  if (Number.isNaN(assessmentDate.getTime())) {
    throw new Error('Invalid assessment date');
  }

  if (safetyStock.lt(0)) {
    throw new Error('Safety stock cannot be negative');
  }

  return this.prisma.$transaction(async tx => {
  const scope = await this.resolveLocationScope(
    companyId,
    locationId, tx,
  );

  const projectedDemand = await this.getProjectedDemand(
    companyId,
    materialId,
    scope.projectId,
    planningHorizonDays,
    assessmentDate,
    scope.siteId, tx,
  );

  const availableQuantity = await this.getAvailableQuantity(
    companyId,
    materialId,
    locationId, tx,
  );

  const result = this.calculateAssessment(
    availableQuantity,
    projectedDemand,
    safetyStock,
  );

  return tx.surplusAssessment.create({
    data: {
      companyId,
      materialId,
      locationId,
      availableQuantity,
      projectedDemand,
      safetyStock,
      surplusQuantity: result.surplusQuantity,
      shortageQuantity: result.shortageQuantity,
      assessmentDate,
      planningHorizonDays,
    },
  });
  }, {isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead});
}


}
