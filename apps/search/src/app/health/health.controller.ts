import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PrismaService } from "@projectx/db";

import { IndexingWorkerService } from "../indexing/indexing-worker.service";

/** Text search only needs the database, so indexing never fails the check */
@Controller("health")
export class HealthController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(IndexingWorkerService)
    private readonly worker: IndexingWorkerService,
  ) {}

  @Get()
  async check() {
    const indexing = this.worker.status;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: "down",
        database: "down",
        indexing,
      });
    }
    return { status: "up", database: "up", indexing };
  }
}
