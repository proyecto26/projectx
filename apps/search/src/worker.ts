import {
  type PrismaService,
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { ApplicationFailure } from "@temporalio/activity";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { ActivitiesService } from "./app/activities/activities.service";
import { hostMatcher } from "./app/activities/download-origin";
import { createStageAndHash } from "./app/activities/stage-and-hash";
import { ConfigurationError, requireEnv } from "./config";

/** What indexing needs. Text search runs without it. */
export function searchConfig(env: NodeJS.ProcessEnv) {
  const required = (key: string) => requireEnv(env, key);
  required("DATABASE_URL");
  const id = required("SEARCH_PROFILE_ID");
  if (!/^[1-9][0-9]*$/.test(id) || Number(id) > 2147483647)
    throw new ConfigurationError("Invalid SEARCH_PROFILE_ID");
  if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY))
    throw new ConfigurationError("Incomplete S3 credentials");
  const originHosts = (env.SEARCH_ORIGIN_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  // Retrying never fixes a bad wildcard, so report it as configuration
  hostMatcher(originHosts);
  return {
    profileId: Number(id),
    address: required("TEMPORAL_HOST"),
    namespace: env.TEMPORAL_NAMESPACE || "default",
    originHosts,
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
