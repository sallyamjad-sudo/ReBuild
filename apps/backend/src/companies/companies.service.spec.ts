import { AuthorizationService } from '../auth/authorization.service.js';

import { Test, TestingModule } from '@nestjs/testing';
import { CompaniesService } from './companies.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

describe('CompaniesService', () => {
  let service: CompaniesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompaniesService,
        { provide: AuthorizationService, useValue: {} },
        {
          provide: PrismaService,
          useValue: {},
        },
      ],
    }).compile();

    service = module.get<CompaniesService>(CompaniesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
