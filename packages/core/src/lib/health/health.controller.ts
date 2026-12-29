import { Controller, Get, HttpCode, HttpStatus, Inject } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
  HealthCheck,
  HealthCheckService,
  type HealthIndicatorFunction,
  MemoryHealthIndicator,
  PrismaHealthIndicator,
} from "@nestjs/terminus";
import { PrismaService } from "@projectx/db";

const MEMORY_HEAP_LIMIT = 512 * 1024 * 1024; // 512MB
const MEMORY_RSS_LIMIT = 512 * 1024 * 1024; // 512MB

@ApiTags("Health")
@Controller("health")
export class HealthController {
  private readonly workerChecks: HealthIndicatorFunction[] = [];

  constructor(
    @Inject(HealthCheckService) private readonly health: HealthCheckService,
    @Inject(MemoryHealthIndicator)
    private readonly memory: MemoryHealthIndicator,
    @Inject(PrismaHealthIndicator)
    private readonly prismaHealth: PrismaHealthIndicator,
    @Inject(PrismaService) private readonly prismaService: PrismaService,
  ) {}

  monitorWorker(worker: { getStatus(): string }) {
    this.workerChecks.push(() => {
      const state = worker.getStatus();
      return { worker: { status: state === "running" ? "up" : "down", state } };
    });
  }

  @Get()
  @HealthCheck()
  @ApiOperation({
    summary: "Check application health",
    description: "Checks the database, memory usage and any required worker.",
  })
  @ApiResponse({ status: 200, description: "Health check successful." })
  @ApiResponse({ status: 503, description: "Service Unavailable." })
  @HttpCode(HttpStatus.OK)
  check() {
    return this.health.check([
      ...this.workerChecks,
      async () => this.prismaHealth.pingCheck("db", this.prismaService),
      async () => this.memory.checkHeap("memory_heap", MEMORY_HEAP_LIMIT),
      async () => this.memory.checkRSS("memory_rss", MEMORY_RSS_LIMIT),
    ]);
  }
}
