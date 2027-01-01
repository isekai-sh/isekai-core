import cron, { type ScheduledTask } from 'node-cron';
import { logFailure } from '@isekai/shared/service';

/**
 * Runs the work that starts by the clock, so that all of it can be stopped in one place.
 *
 * Work with one label never overlaps: a run that is due while the last one still goes is
 * skipped. That also keeps runs from piling up while they wait for Redis.
 */

const tasks = new Set<ScheduledTask>();
const timers = new Set<NodeJS.Timeout>();
const running = new Map<string, Promise<void>>();
let isStopping = false;

type Work = () => Promise<unknown>;

function run(label: string, what: string, work: Work): Promise<void> {
  if (isStopping || running.has(label)) return Promise.resolve();
  const current = (async () => {
    try {
      await work();
    } catch (error) {
      logFailure(`[${label}] ${what} failed:`, error);
    } finally {
      running.delete(label);
    }
  })();
  running.set(label, current);
  return current;
}

export function runOnCron(label: string, pattern: string, work: Work): void {
  tasks.add(cron.schedule(pattern, () => run(label, 'Cron job', work)));
}

export function runEvery(label: string, intervalMs: number, work: Work): void {
  timers.add(setInterval(() => void run(label, 'Run', work), intervalMs));
}

/** Once after the start, to catch up after a restart. */
export function runAfterStart(label: string, delayMs: number, what: string, work: Work): void {
  timers.add(
    setTimeout(() => {
      console.log(`[${label}] Running ${what}...`);
      void run(label, what[0].toUpperCase() + what.slice(1), work);
    }, delayMs)
  );
}

/** Start nothing new and wait for what runs right now. */
export async function stopBackgroundJobs(): Promise<void> {
  isStopping = true;
  for (const task of tasks) void task.stop();
  for (const timer of timers) clearTimeout(timer);
  await Promise.all(running.values());
}
