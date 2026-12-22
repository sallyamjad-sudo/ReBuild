import { Injectable } from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { choice, fields, requiredText } from '../projects/project-input.js';
import { serializable } from '../projects/project-policy.js';

const readPermission = 'companies.read';
const updatePermission = 'companies.update';
const statusPermission = 'companies.status.manage';

@Injectable()
export class CompaniesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthorizationService,
  ) {}

  findAll(actor: string) {
    return serializable(this.prisma, async (tx) => {
      const grants = await this.auth.grants(actor, [readPermission], tx);
      const ids = [
        ...new Set(
          grants
            .filter((grant) => !grant.projectId)
            .map((grant) => grant.companyId),
        ),
      ];
      if (!ids.length) return [];
      return tx.company.findMany({
        where: { id: { in: ids } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
    });
  }

  findOne(actor: string, companyId: string) {
    return serializable(this.prisma, async (tx) => {
      await this.auth.assertPermission(
        actor,
        readPermission,
        { companyId },
        tx,
      );
      return tx.company.findUniqueOrThrow({ where: { id: companyId } });
    });
  }

  update(actor: string, companyId: string, input: unknown) {
    const body = fields(input, ['name', 'status'], true);
    const name =
      body.name === undefined
        ? undefined
        : requiredText(body.name, 'name', 200);
    const status =
      body.status === undefined
        ? undefined
        : choice(body.status, 'status', ['ACTIVE', 'SUSPENDED']);
    return serializable(this.prisma, async (tx) => {
      await this.auth.assertPermissions(
        actor,
        [updatePermission, ...(status ? [statusPermission] : [])],
        { companyId },
        tx,
      );
      return tx.company.update({
        where: { id: companyId },
        data: { name, status },
      });
    });
  }
}
