
import { Injectable } from '@nestjs/common';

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

  const demands = await this.prisma.materialDemand.findMany({
  where: {
    companyId,
    materialId,
    projectId,
    ...(siteId !== undefined ? { siteId } : {}),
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
      requiredQuantity: true,
      fulfilledQuantity: true,
      status: true,
    },
  });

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
): Promise<Prisma.Decimal> {
  const stocks = await this.prisma.inventoryStock.findMany({
    where: {
      locationId,
      location: {
        companyId,
        isActive: true,
      },
      batch: {
        materialId,
      },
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
      stock.usableQuantity
        .minus(allocated)
        .minus(unallocatedReserved),
    );

    return total.plus(available);
  }, zero);
}




async resolveLocationScope(
  companyId: string,
  locationId: string,
): Promise<{ projectId: string; siteId?: string }> {
  const location = await this.prisma.inventoryLocation.findFirst({
    where: {
      id: locationId,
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
    throw new Error('Inventory location not found or inactive');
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
      throw new Error(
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

  const scope = await this.resolveLocationScope(
    companyId,
    locationId,
  );

  const projectedDemand = await this.getProjectedDemand(
    companyId,
    materialId,
    scope.projectId,
    planningHorizonDays,
    assessmentDate,
    scope.siteId,
  );

  const availableQuantity = await this.getAvailableQuantity(
    companyId,
    materialId,
    locationId,
  );

  const result = this.calculateAssessment(
    availableQuantity,
    projectedDemand,
    safetyStock,
  );

  return this.prisma.surplusAssessment.create({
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
}


}
