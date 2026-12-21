import { randomUUID } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { BlobReadError, S3BlobReader } from "./blob-reader";
import { inspectStagedImage } from "./staged-image";

function checkStagingKey(key: string) {
  if (!/^staging\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key))
    throw new Error("Invalid staging key");
}

/** Keep the inspected version and copy operation together inside the activity. */
export class S3StagingStore extends S3BlobReader {
  async stage(bytes: Uint8Array, signal?: AbortSignal) {
    if (bytes.byteLength > this.maxBytes)
      throw new BlobReadError("too_large", "Download exceeds staging limit");
    const key = `staging/${randomUUID()}`;
    await this.write(
      (abortSignal) =>
        this.client.send(
          new PutObjectCommand({
            Bucket: this.options.bucket,
            Key: key,
            Body: bytes,
            IfNoneMatch: "*",
          }),
          { abortSignal },
        ),
      signal,
    );
    return key;
  }

  async inspect(key: string, signal?: AbortSignal) {
    checkStagingKey(key);
    const { bytes, etag } = await this.readObject(key, signal);
    if (!etag)
      throw new BlobReadError("storage_unavailable", "Missing staging ETag");
    const object = await inspectStagedImage(bytes);
    return {
      object,
      copyTo: async (destination: string, signal?: AbortSignal) => {
        if (
          !/^assets\/[1-9]\d*-[1-9]\d*-[a-f0-9]{64}\.[a-z0-9]+$/.test(
            destination,
          ) ||
          !destination.endsWith(`-${object.sha256}.${object.ext}`)
        )
          throw new Error("Invalid publication key");
        await this.write(
          (abortSignal) =>
            this.client.send(
              new CopyObjectCommand({
                Bucket: this.options.bucket,
                Key: destination,
                CopySource: `${this.options.bucket}/${key}`,
                CopySourceIfMatch: etag,
                MetadataDirective: "REPLACE",
                ContentType: object.contentType,
              }),
              { abortSignal },
            ),
          signal,
        );
      },
    };
  }

  async discard(key: string, signal?: AbortSignal) {
    checkStagingKey(key);
    await this.write(
      (abortSignal) =>
        this.client.send(
          new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }),
          { abortSignal },
        ),
      signal,
    );
  }

  private async write(
    send: (abortSignal: AbortSignal) => Promise<unknown>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      await send(abortSignal);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new BlobReadError(
        timeout.aborted ? "fetch_timeout" : "storage_unavailable",
        "Staging operation failed",
        { cause: error },
      );
    }
  }
}
