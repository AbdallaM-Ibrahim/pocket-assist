import { generateVAPIDKeys } from "web-push";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getVapidConfig } from "./notifications";
import {
  runNotificationSchedulerTick,
  type SchedulerPoolLike,
} from "./notifications-scheduler";

describe("notification scheduler resilience (C1) and VAPID validation (C8)", () => {
  const originalEnv = {
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: process.env.VAPID_SUBJECT,
  };

  afterEach(() => {
    if (originalEnv.VAPID_PUBLIC_KEY === undefined) {
      delete process.env.VAPID_PUBLIC_KEY;
    } else {
      process.env.VAPID_PUBLIC_KEY = originalEnv.VAPID_PUBLIC_KEY;
    }
    if (originalEnv.VAPID_PRIVATE_KEY === undefined) {
      delete process.env.VAPID_PRIVATE_KEY;
    } else {
      process.env.VAPID_PRIVATE_KEY = originalEnv.VAPID_PRIVATE_KEY;
    }
    if (originalEnv.VAPID_SUBJECT === undefined) {
      delete process.env.VAPID_SUBJECT;
    } else {
      process.env.VAPID_SUBJECT = originalEnv.VAPID_SUBJECT;
    }
    vi.restoreAllMocks();
  });

  it("clears the running flag when pool.connect() rejects so the next tick runs", async () => {
    const keys = generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:test@example.com";

    let connectCalls = 0;
    const releaseSpy = vi.fn();

    const poolStub: SchedulerPoolLike = {
      async connect() {
        connectCalls += 1;
        if (connectCalls === 1) {
          throw new Error("simulated connection failure");
        }
        return {
          query: (async () => ({ rows: [{ locked: false }] })) as never,
          release: releaseSpy,
        };
      },
    };

    await expect(
      runNotificationSchedulerTick({ pool: poolStub }),
    ).rejects.toThrow("simulated connection failure");

    // Next tick must NOT return skipped: "already_running" — it must connect and run.
    const second = await runNotificationSchedulerTick({ pool: poolStub });
    expect(connectCalls).toBe(2);
    expect(second.skipped).toBe("locked");
    expect(releaseSpy).toHaveBeenCalledWith(undefined);
  });

  it("releases the client with the unlock error so the pool destroys the connection", async () => {
    const keys = generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = keys.publicKey;
    process.env.VAPID_PRIVATE_KEY = keys.privateKey;
    process.env.VAPID_SUBJECT = "mailto:test@example.com";

    const unlockError = new Error("connection lost during unlock");
    const releaseSpy = vi.fn();
    let queryCount = 0;

    const poolStub: SchedulerPoolLike = {
      async connect() {
        return {
          query: (async (sqlText: string) => {
            queryCount += 1;
            if (sqlText.includes("pg_try_advisory_lock")) {
              return { rows: [{ locked: true }] };
            }
            if (sqlText.includes("pg_advisory_unlock")) {
              throw unlockError;
            }
            return { rows: [] };
          }) as never,
          release: releaseSpy,
        };
      },
    };

    // Trigger lock acquisition and unlock; if DB isn't reachable inside tick, unlock still runs in finally.
    await runNotificationSchedulerTick({ pool: poolStub }).catch(() => {});

    expect(queryCount).toBeGreaterThanOrEqual(2);
    expect(releaseSpy).toHaveBeenCalledWith(unlockError);
  });

  it("rejects malformed or mismatched VAPID keys without logging the key", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pairA = generateVAPIDKeys();
    const pairB = generateVAPIDKeys();

    // Malformed private key
    process.env.VAPID_PUBLIC_KEY = pairA.publicKey;
    process.env.VAPID_PRIVATE_KEY = "abc";
    process.env.VAPID_SUBJECT = "mailto:test@example.com";
    expect(getVapidConfig()).toBeNull();

    // Mismatched public/private key pair
    process.env.VAPID_PUBLIC_KEY = pairA.publicKey;
    process.env.VAPID_PRIVATE_KEY = pairB.privateKey;
    process.env.VAPID_SUBJECT = "https://pocket.example.com";
    expect(getVapidConfig()).toBeNull();

    for (const call of warnSpy.mock.calls) {
      const msg = call.join(" ");
      expect(msg).not.toContain(pairA.publicKey);
      expect(msg).not.toContain(pairB.privateKey);
      expect(msg).not.toContain("abc");
    }

    // Valid matching pair
    process.env.VAPID_PUBLIC_KEY = pairA.publicKey;
    process.env.VAPID_PRIVATE_KEY = pairA.privateKey;
    process.env.VAPID_SUBJECT = "mailto:test@example.com";
    expect(getVapidConfig()).toEqual({
      publicKey: pairA.publicKey,
      privateKey: pairA.privateKey,
      subject: "mailto:test@example.com",
    });
  });
});
