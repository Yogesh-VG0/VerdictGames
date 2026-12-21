import { describe, expect, it, vi } from "vitest";
import {
  acquireLock,
  checkMinInterval,
  isInfrastructureDbError,
  isResourcePressureDbError,
  retryInfrastructureDbOperation,
  finishRun,
  startRun,
} from "../../scripts/lib/scheduler-logger.mjs";

describe("isInfrastructureDbError", () => {
  it.each([
    "Failed to connect to database: {:error, :timeout}",
    "connect timeout",
    "connection refused",
    "MaxClientsInSessionMode",
    "(EAUTHQUERY) auth_query secret check timed out",
  ])("recognizes database availability failures: %s", (message) => {
    expect(isInfrastructureDbError(new Error(message))).toBe(true);
  });

  it.each(["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN"])(
    "recognizes infrastructure error code %s",
    (code) => {
      expect(isInfrastructureDbError({ code, message: "request failed" })).toBe(true);
    },
  );

  it("does not classify SQL errors as infrastructure failures", () => {
    expect(isInfrastructureDbError({ code: "42P01", message: "relation does not exist" })).toBe(false);
  });
});

describe('maintenance outcome logging', () => {
  it('records deferral separately from successful maintenance', async () => {
    const sql = vi.fn().mockResolvedValue({ count: 1 });
    await finishRun(sql, 'local-run', { outcome: 'deferred', error_message: 'Provider down', strict: true });
    expect(sql.mock.calls[0][1]).toBe('deferred');
  });
  it('requires an open receipt and never replaces a terminal outcome after an ambiguous response', async () => {
    const sql = vi.fn().mockResolvedValue({ count: 0 });
    await expect(finishRun(sql, null, { strict: true })).rejects.toThrow('ID is missing');
    expect(sql).not.toHaveBeenCalled();
    await expect(finishRun(sql, 'run', { strict: true })).rejects.toThrow('No open scheduler receipt');
    expect(sql.mock.calls[0][0].join('?')).toContain("AND status = 'running' AND finished_at IS NULL");
  });
  it('does not silently pass when required deferral logging fails', async () => {
    const failure = Object.assign(new Error('permission denied'), { code: '42501' });
    await expect(startRun(vi.fn().mockRejectedValue(failure), 'job', {}, { strict: true })).rejects.toBe(failure);
    await expect(finishRun(vi.fn().mockRejectedValue(failure), 'id', { outcome: 'deferred', strict: true })).rejects.toBe(failure);
  });
});

describe("retryInfrastructureDbOperation", () => {
  it.each(['ECHECKOUTTIMEOUT', '53300', '53200', '53100', '57014'])('does not retry database pressure %s', async code => {
    const error = Object.assign(new Error('Controlled database pressure'), { code });
    const operation = vi.fn().mockRejectedValue(error);
    expect(isResourcePressureDbError(error)).toBe(true);
    expect(isInfrastructureDbError(error)).toBe(true);
    await expect(retryInfrastructureDbOperation('bounded pressure check', operation, { attempts: 3, initialDelayMs: 0 })).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
  });
  it('recognizes the actual pooler message even when a SQLSTATE is absent', () => {
    expect(isResourcePressureDbError(new Error('(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms in Session mode'))).toBe(true);
  });
  it("retries infrastructure failures until the operation succeeds", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const operation = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }))
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValue("ok");

    await expect(retryInfrastructureDbOperation("test query", operation, {
      attempts: 3,
      initialDelayMs: 0,
    })).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(3);
    expect(warning).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it("throws after infrastructure retries are exhausted", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = Object.assign(new Error("database connection refused"), { code: "ECONNREFUSED" });
    const operation = vi.fn().mockRejectedValue(error);

    await expect(retryInfrastructureDbOperation("test query", operation, {
      attempts: 3,
      initialDelayMs: 0,
    })).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(3);
    warning.mockRestore();
  });

  it("does not retry non-infrastructure failures", async () => {
    const error = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const operation = vi.fn().mockRejectedValue(error);

    await expect(retryInfrastructureDbOperation("test query", operation, {
      attempts: 3,
      initialDelayMs: 0,
    })).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});

describe("scheduler skip guards", () => {
  it.each(['ECHECKOUTTIMEOUT', '57014'])('fails closed at startup and outcome logging after %s', async code => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new Error('Controlled capacity failure'), { code });
    try {
      const interval = vi.fn().mockRejectedValue(error);
      await expect(checkMinInterval(interval, 'test-job', 5)).rejects.toBe(error);
      expect(interval).toHaveBeenCalledTimes(1);
      const reserve = vi.fn().mockRejectedValue(error);
      await expect(acquireLock({ reserve }, 'test-job')).rejects.toBe(error);
      expect(reserve).toHaveBeenCalledTimes(1);
      const start = vi.fn().mockRejectedValue(error);
      await expect(startRun(start, 'test-job')).rejects.toBe(error);
      expect(start).toHaveBeenCalledTimes(1);
      const finish = vi.fn().mockRejectedValue(error);
      await expect(finishRun(finish, 'local-run')).rejects.toBe(error);
      expect(finish).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
  it("aborts unexpected lock errors without running unlocked", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = Object.assign(new Error("permission denied for advisory lock"), { code: "42501" });
    const sql = { reserve: vi.fn().mockRejectedValue(failure) };
    await expect(acquireLock(sql, "test-job")).rejects.toBe(failure);
    expect(sql.reserve).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
  it("returns false for genuine advisory-lock contention", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const reserved = vi.fn().mockResolvedValue([{ acquired: false }]) as ReturnType<typeof vi.fn> & { release: ReturnType<typeof vi.fn> };
    reserved.release = vi.fn();
    const sql = { reserve: vi.fn().mockResolvedValue(reserved) };

    await expect(acquireLock(sql, "test-job")).resolves.toBe(false);
    expect(sql.reserve).toHaveBeenCalledTimes(1);
    expect(reserved.release).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("returns false when the last successful run is too recent", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const sql = vi.fn().mockResolvedValue([{ completed_at: new Date().toISOString() }]);

    await expect(checkMinInterval(sql, "test-job", 5)).resolves.toBe(false);
    expect(sql).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
