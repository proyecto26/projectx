import {
  continueAsNew,
  proxyActivities,
  workflowInfo,
} from "@temporalio/workflow";
import type { createEmbedTexts } from "../app/activities/embed-texts";

const { embedTexts } = proxyActivities<{
  embedTexts: ReturnType<typeof createEmbedTexts>;
}>({
  startToCloseTimeout: "10m",
  heartbeatTimeout: "30s",
  // The next tick goes on with what is left
  retry: { maximumAttempts: 3 },
});

/** Keeps the text vectors of the products current, for similar products */
export async function embedProductTexts(afterId = 0): Promise<void> {
  let next: number | null = afterId;
  for (let pages = 0; next !== null; pages++) {
    if (pages >= 100 || workflowInfo().continueAsNewSuggested)
      return continueAsNew<typeof embedProductTexts>(next);
    next = await embedTexts(next);
  }
}
