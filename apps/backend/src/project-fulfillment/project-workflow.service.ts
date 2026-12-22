import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { databaseCode } from '../projects/project-policy.js';

export type ProjectScope = { companyId: string; projectId: string };

@Injectable()
export class ProjectWorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
  ) {}

  async scope(
    projectId: string,
    userId: string,
    permission: string,
  ): Promise<ProjectScope> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { companyId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    const scope = { companyId: project.companyId, projectId };
    await this.authorization.assertPermission(userId, permission, scope);
    return scope;
  }

  async transaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (databaseCode(error, 'P2002') || databaseCode(error, 'P2034'))
        throw new ConflictException(
          'Concurrent or duplicate workflow change. Reload before retrying.',
        );
      throw error;
    }
  }

  async audit(
    tx: Prisma.TransactionClient,
    scope: ProjectScope,
    actorUserId: string,
    action: string,
    entityType: string,
    entityId: string,
    status?: string,
  ) {
    await tx.auditLog.create({
      data: {
        companyId: scope.companyId,
        actorUserId,
        action,
        entityType,
        entityId,
        newValues: status ? { status } : undefined,
        occurredAt: new Date(),
      },
    });
  }
}
