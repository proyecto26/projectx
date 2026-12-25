import "reflect-metadata";
import { PrismaService } from "@projectx/db";
import { Client, Connection } from "@temporalio/client";

import { ConfigurationError } from "./config";
import { repairSchedule, searchConfig } from "./worker";

/** Creates the schedule of the repair scan, once per environment */
async function main() {
  const { address, namespace, profileId } = searchConfig(process.env);
  const prisma = new PrismaService();
  try {
    await prisma.embeddingProfile.findUniqueOrThrow({
      where: { id: profileId },
      select: { id: true },
    });
  } finally {
    await prisma.$disconnect();
  }
  const connection = await Connection.connect({ address });
  try {
    await new Client({ connection, namespace }).schedule.create(
      repairSchedule(profileId),
    );
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    "Search schedule command failed",
    error instanceof ConfigurationError
      ? error.message
      : error instanceof Error
        ? error.name
        : "UnknownError",
  );
  process.exitCode = 1;
});
