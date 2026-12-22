import { PredictiveAnalyticsModule } from './predictive-analytics/predictive-analytics.module.js';
import { ProjectAnalyticsModule } from './project-analytics/project-analytics.module.js';
import { SupplierIntelligenceModule } from './supplier-intelligence/supplier-intelligence.module.js';
import { ProjectFulfillmentModule } from './project-fulfillment/project-fulfillment.module.js';
import { WhatIfSimulationModule } from './what-if-simulation/what-if-simulation.module.js';
import { TransferPurchaseOptimizationModule } from './transfer-purchase-optimization/transfer-purchase-optimization.module.js';
import { SurplusShortageModule } from './surplus-shortage-demand/surplus-shortage.module.js';

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { SitesModule } from './sites/sites.module.js';
import { WarehousesModule } from './warehouses/warehouses.module.js';
import { InventoryLocationsModule } from './inventory-locations/inventory-locations.module.js';
import { MaterialsModule } from './materials/materials.module.js';
import { MaterialCategoriesModule } from './material-categories/material-categories.module.js';
import { MaterialBatchesModule } from './material-batches/material-batches.module.js';
import { InventoryStockModule } from './inventory-stock/inventory-stock.module.js';
import { StockMovementsModule } from './stock-movements/stock-movements.module.js';
import { ProjectAllocationsModule } from './project-allocations/project-allocations.module.js';
import { ReservationsModule } from './reservations/reservations.module.js';
import { MaterialRequestsModule } from './material-requests/material-requests.module.js';
import { MaterialMatchingModule } from './material-matching/material-matching.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { TransferLogisticsModule } from './transfer-logistics/transfer-logistics.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { DamageWasteModule } from './damage-waste/damage-waste.module.js';
import { TraceabilityModule } from './traceability/traceability.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    SurplusShortageModule,
    TransferPurchaseOptimizationModule,
    WhatIfSimulationModule,
    ProjectFulfillmentModule,
    SupplierIntelligenceModule,
    ProjectAnalyticsModule,
    PredictiveAnalyticsModule,
    PrismaModule,
    AuthModule,
    CompaniesModule,
    ProjectsModule,
    SitesModule,
    WarehousesModule,
    InventoryLocationsModule,
    MaterialsModule,
    MaterialCategoriesModule,
    MaterialBatchesModule,
    InventoryStockModule,
    StockMovementsModule,
    ProjectAllocationsModule,
    ReservationsModule,
    MaterialRequestsModule,
    MaterialMatchingModule,
    InventoryModule,
    ApprovalsModule,
    TransferLogisticsModule,
    NotificationsModule,
    DamageWasteModule,
    TraceabilityModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
