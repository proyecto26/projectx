import {
  type PrismaService,
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { ApplicationFailure } from "@temporalio/activity";
import { ActivitiesService } from "./app/activities/activities.service";
import { hostMatcher } from "./app/activities/download-origin";
import { createStageAndHash } from "./app/activities/stage-and-hash";
import { createSweepPage } from "./app/activities/sweep-page";
import { ConfigurationError, requireEnv } from "./config";

/** What indexing needs. Text search runs without it. */
export function searchConfig(env: NodeJS.ProcessEnv) {
  const required = (key: string) => requireEnv(env, key);
  required("DATABASE_URL");
  // Optional: the id only exists once the embedding services registered it
  const id = env.SEARCH_PROFILE_ID?.trim();
  if (id && (!/^[1-9][0-9]*$/.test(id) || Number(id) > 2147483647))
    throw new ConfigurationError("Invalid SEARCH_PROFILE_ID");
  if (Boolean(env.S3_ACCESS_KEY_ID) !== Boolean(env.S3_SECRET_ACCESS_KEY))
    throw new ConfigurationError("Incomplete S3 credentials");
  const embedImageUrl = required("EMBED_IMAGE_URL");
  if (!URL.canParse(embedImageUrl))
    throw new ConfigurationError("Invalid EMBED_IMAGE_URL");
  // Required, because a denied origin is a terminal failure of the asset
  const originHosts = required("SEARCH_ORIGIN_HOSTS")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  if (!originHosts.length)
    throw new ConfigurationError("Missing SEARCH_ORIGIN_HOSTS");
  // Retrying never fixes a bad wildcard, so report it as configuration
  hostMatcher(originHosts);
  return {
    profileId: id ? Number(id) : undefined,
    embedImageUrl,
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
  /** Rejects while the embedding worker is away or runs another profile */
  checkWorker: () => Promise<void>,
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
    sweepPage: createSweepPage({ repository, store }),
    // Both scans dispatch work, so they ask the worker first
    openThumbnailWindow: async (full: boolean) => {
      await checkWorker();
      return service.openThumbnailWindow(full);
    },
    reconcileThumbnailPage: service.reconcileThumbnailPage.bind(service),
    beginEmbedding: service.beginEmbedding.bind(service),
    exhaustEmbedding: service.exhaustEmbedding.bind(service),
    embeddingOutcomes: service.embeddingOutcomes.bind(service),
    repairPage: async (id: number, cursor: number) => {
      checkProfile(id);
      await checkWorker();
      return service.repairPage(id, cursor);
    },
    beginRepair: (...args: Parameters<ActivitiesService["beginRepair"]>) => {
      checkProfile(args[2]);
      return service.beginRepair(...args);
    },
  };
}
