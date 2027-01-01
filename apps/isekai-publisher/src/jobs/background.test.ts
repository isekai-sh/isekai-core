import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const cron = vi.hoisted(() => ({ run: () => {}, stop: vi.fn() }));
vi.mock('node-cron', () => ({
  default: {
    schedule: (_pattern: string, run: () => void) => {
      cron.run = run;
      return { stop: cron.stop };
    },
  },
}));

let background: typeof import('./background.js');

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  background = await import('./background.js');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('skips a run while the last one still goes', async () => {
  let finish = () => {};
  const work = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  background.runOnCron('Test', '* * * * *', work);
  cron.run();
  cron.run();
  expect(work).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  cron.run();
  expect(work).toHaveBeenCalledTimes(2);
});

it('goes on after a run that failed', async () => {
  const work = vi.fn().mockRejectedValue(new Error('no'));
  background.runEvery('Test', 1_000, work);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(work).toHaveBeenCalledTimes(2);
  expect(console.error).toHaveBeenCalledTimes(2);
});

it('does not repeat an outage of PostgreSQL with every run', async () => {
  const work = vi.fn().mockRejectedValue(
    Object.assign(new Error("Can't reach database server at db:5432"), {
      name: 'PrismaClientKnownRequestError',
    })
  );
  background.runEvery('Test', 1_000, work);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(work).toHaveBeenCalledTimes(5);
  expect(console.error).toHaveBeenCalledTimes(1);
});

it('waits for the running work on a stop and starts nothing after it', async () => {
  let finish = () => {};
  const work = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const late = vi.fn(async () => {});
  background.runOnCron('Test', '* * * * *', work);
  background.runAfterStart('Late', 5_000, 'the first check', late);
  cron.run();

  const stopped = vi.fn();
  void background.stopBackgroundJobs().then(stopped);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(stopped).not.toHaveBeenCalled();
  expect(late).not.toHaveBeenCalled();

  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toHaveBeenCalled();
  cron.run();
  expect(work).toHaveBeenCalledTimes(1);
  expect(cron.stop).toHaveBeenCalled();
});
