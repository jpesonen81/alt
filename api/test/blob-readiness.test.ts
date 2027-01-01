import { beforeEach, describe, expect, it, vi } from "vitest";
import { BlobError } from "@upstash/blob";
import { logApi } from "../src/lib/log";

const list = vi.fn();

vi.mock("@upstash/blob", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@upstash/blob")>();
  return {
    ...actual,
    Bucket: vi.fn(function MockBucket() {
      return { list };
    }),
  };
});

vi.mock("../src/lib/trace", () => ({
  traceDependency: (_name: string, _op: string, operation: () => Promise<unknown>) => operation(),
}));

vi.mock("../src/lib/log", () => ({
  logApi: vi.fn(),
}));

import { checkBlobConnection } from "../src/lib/blob";

const ENV = {
  APP_ENV: "development",
  ALLOWED_ORIGINS: "http://localhost:5173",
  UPSTASH_BLOB_TOKEN: "blob_dummy_token",
};

describe("blob readiness", () => {
  beforeEach(() => {
    list.mockReset();
    vi.mocked(logApi).mockReset();
  });

  it("skips the network probe in test", async () => {
    await expect(
      checkBlobConnection({ ...ENV, APP_ENV: "test" }, "req_ready"),
    ).resolves.toBe(true);
    expect(list).not.toHaveBeenCalled();
  });

  it("treats a rejected bucket token as not ready without capturing an exception", async () => {
    list.mockRejectedValueOnce(new BlobError("unauthorized", { message: "the bucket token was rejected" }));

    await expect(checkBlobConnection(ENV, "req_ready")).resolves.toBe(false);
    expect(logApi).toHaveBeenCalledWith(
      "warn",
      "blob_readiness_failed",
      expect.objectContaining({
        requestId: "req_ready",
        errorName: "BlobError",
        errorCode: "unauthorized",
      }),
    );
    expect(JSON.stringify(vi.mocked(logApi).mock.calls)).not.toContain("blob_dummy_token");
  });
});
