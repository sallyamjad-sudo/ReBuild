import { AuthorizationService } from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { Test, TestingModule } from '@nestjs/testing';
import { MaterialBatchesService } from './material-batches.service.js';

describe('MaterialBatchesService', () => {
  let service: MaterialBatchesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MaterialBatchesService,
        { provide: AuthorizationService, useValue: {} },
        { provide: PrismaService, useValue: {} },
      ],
    }).compile();

    service = module.get<MaterialBatchesService>(MaterialBatchesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
