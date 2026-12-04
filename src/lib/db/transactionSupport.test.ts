import { beforeEach, describe, expect, it, vi } from "vitest";

const { commandMock, getMongoClientMock } = vi.hoisted(() => ({
  commandMock: vi.fn(),
  getMongoClientMock: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({
  getMongoClient: getMongoClientMock,
}));

describe("assertTransactionSupportAtBoot", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    commandMock.mockResolvedValue({});
    getMongoClientMock.mockResolvedValue({
      db: vi.fn(() => ({ command: commandMock })),
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("probes the deployment once and caches the result", async () => {
    const { assertTransactionSupportAtBoot } = await import("./transactionSupport");

    const results = await Promise.all([
      assertTransactionSupportAtBoot(),
      assertTransactionSupportAtBoot(),
    ]);

    expect(results).toEqual([false, false]);
    expect(getMongoClientMock).toHaveBeenCalledTimes(1);
    expect(commandMock).toHaveBeenCalledTimes(1);
  });

  it("retries after a rejected probe instead of caching the failure", async () => {
    getMongoClientMock.mockRejectedValueOnce(new Error("connection refused"));
    const { assertTransactionSupportAtBoot } = await import("./transactionSupport");

    await expect(assertTransactionSupportAtBoot()).rejects.toThrow("connection refused");

    getMongoClientMock.mockResolvedValue({
      db: vi.fn(() => ({ command: commandMock })),
    });
    await expect(assertTransactionSupportAtBoot()).resolves.toBe(false);
    expect(getMongoClientMock).toHaveBeenCalledTimes(2);
  });
});

it("probes and caches support for each supplied Mongo client", async () => {
  const { transactionSupportForClient } = await import("./transactionSupport");
  const replica = vi.fn().mockResolvedValue({ setName: "rs" });
  const standalone = vi.fn().mockResolvedValue({});
  const client = (command: typeof replica) =>
    ({ db: () => ({ command }) }) as unknown as import("mongodb").MongoClient;
  const a = client(replica),
    b = client(standalone);
  expect(await transactionSupportForClient(a)).toBe(true);
  expect(await transactionSupportForClient(a)).toBe(true);
  expect(await transactionSupportForClient(b)).toBe(false);
  expect(replica).toHaveBeenCalledTimes(1);
  expect(standalone).toHaveBeenCalledTimes(1);
});
