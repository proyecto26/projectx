import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../generated/prisma/client";

export function createDatabaseAdapter(connectionString: string | undefined) {
  return new PrismaPg({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 2_000,
  });
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor() {
    super({ adapter: createDatabaseAdapter(process.env.DATABASE_URL) });
  }
  async onModuleInit() {
    await this.$connect();
  }

  /** The last hook: HTTP requests and workers have drained by then */
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
