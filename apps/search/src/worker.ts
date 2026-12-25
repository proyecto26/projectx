import "reflect-metadata";
import {
  PrismaService,
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { ApplicationFailure } from "@temporalio/activity";
import { Client, Connection, ScheduleOverlapPolicy } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { ActivitiesService } from "./app/activities/activities.service";
import { createStageAndHash } from "./app/activities/stage-and-hash";

class ConfigurationError extends Error {}

export function searchConfig(env: NodeJS.ProcessEnv) {
  function required(key: string) {
    const value = env[key]?.trim();
    if (!value) throw new ConfigurationError(`Missing ${key}`);
    return value;
  }
  required("DATABASE_URL");
  const id = required("SEARCH_PROFILE_ID");
  if (!/^[1-9][0-9]*$/.test(id) || Number(id) > 2147483647)
    throw new ConfigurationError("Invalid SEARCH_PROFILE_ID");
  if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY))
    throw new ConfigurationError("Incomplete S3 credentials");
  return {
    profileId: Number(id),
    address: required("TEMPORAL_HOST"),
    namespace: env.TEMPORAL_NAMESPACE || "default",
    originHosts: (env.SEARCH_ORIGIN_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    storage: {
      region: required("S3_REGION"),
      bucket: required("S3_BUCKET"),
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
      accessKeyId: env.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
    },
  };
}

export function searchActivities(
  prisma: PrismaService,
  store: S3StagingStore,
  profileId: number,
  originHosts: string[],
) {
  const repository = new SearchRepositoryService(prisma);
  const service = new ActivitiesService(
    new ThumbnailReconciliationService(prisma),
    repository,
  );
  function checkProfile(id: number) {
    if (id !== profileId)
      throw ApplicationFailure.nonRetryable(
        "Unexpected repair profile",
        "ProfileMismatch",
      );
  }
  return {
    stageAndHash: createStageAndHash({
      repository,
      store,
      profileId,
      originHosts,
    }),
    tombstoneAsset: service.tombstoneAsset.bind(service),
    openThumbnailWindow: service.openThumbnailWindow.bind(service),
    reconcileThumbnailPage: service.reconcileThumbnailPage.bind(service),
    beginEmbedding: service.beginEmbedding.bind(service),
    exhaustEmbedding: service.exhaustEmbedding.bind(service),
    embeddingOutcomes: service.embeddingOutcomes.bind(service),
    repairPage: (id: number, cursor: number) => {
      checkProfile(id);
      return service.repairPage(id, cursor);
    },
    beginRepair: (...args: Parameters<ActivitiesService["beginRepair"]>) => {
      checkProfile(args[2]);
      return service.beginRepair(...args);
    },
  };
}

export function repairSchedule(profileId: number) {
  return {
    scheduleId: "search-repair-assets",
    spec: { intervals: [{ every: 300000 }] },
    action: {
      type: "startWorkflow" as const,
      workflowType: "repairAssets",
      taskQueue: "search",
      args: [{ profileId }],
    },
    policies: { overlap: ScheduleOverlapPolicy.SKIP },
  };
}

async function main() {
  const config = searchConfig(process.env);
  const { address, namespace, profileId } = config;
  const prisma = new PrismaService();
  try {
    await prisma.embeddingProfile.findUniqueOrThrow({
      where: { id: profileId },
      select: { id: true },
    });
    if (process.argv[2] === "schedule-repair") {
      const connection = await Connection.connect({ address });
      try {
        await new Client({ connection, namespace }).schedule.create(
          repairSchedule(profileId),
        );
      } finally {
        await connection.close();
      }
      return;
    }
    const connection = await NativeConnection.connect({ address });
    try {
      const worker = await Worker.create({
        connection,
        namespace,
        taskQueue: "search",
        workflowsPath: require.resolve("./workflows"),
        activities: searchActivities(
          prisma,
          new S3StagingStore(config.storage),
          profileId,
          config.originHosts,
        ),
        maxConcurrentActivityTaskExecutions: 10,
        shutdownGraceTime: "30s",
      });
      await worker.run();
    } finally {
      await connection.close();
    }
  } finally {
    await prisma.$disconnect();
  }
}
if (require.main === module)
  main().catch((error: unknown) => {
    console.error(
      "Search worker command failed",
      error instanceof ConfigurationError
        ? error.message
        : error instanceof Error
          ? error.name
          : "UnknownError",
    );
    process.exitCode = 1;
  });
