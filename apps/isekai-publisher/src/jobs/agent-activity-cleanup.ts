import { prisma } from '../db/index.js';
import { runOnCron } from './background.js';

const KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Forget what agents did more than 90 days ago. */
export async function deleteOldAgentActivity(now = new Date()): Promise<number> {
  const { count } = await prisma.agentActivity.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * DAY_MS) } },
  });
  if (count > 0) console.log(`[Agent Activity] Deleted ${count} old entries`);
  return count;
}

export function startAgentActivityCleanup(): void {
  runOnCron('Agent Activity', '41 3 * * *', () => deleteOldAgentActivity());
}
