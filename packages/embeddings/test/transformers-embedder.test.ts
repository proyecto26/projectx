import { env, LogLevel } from "@huggingface/transformers";
import { expect, it } from "vitest";

import { MODEL_LOCK, TransformersEmbedder } from "../src";

it("keeps the library from logging what it embeds", () => {
  env.logLevel = LogLevel.WARNING;
  new TransformersEmbedder({
    mode: "full",
    cacheDir: "",
    lock: MODEL_LOCK,
    threads: 1,
  });
  // Even ERROR prints the inputs of a failed inference
  expect(env.logLevel).toBe(LogLevel.NONE);
});
