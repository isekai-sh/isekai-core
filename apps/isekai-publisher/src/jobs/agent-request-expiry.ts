import { prisma } from '../db/index.js';
import { runOnCron } from './background.js';

/** Requests of agents that nobody answered in time. The API refuses them from that moment on. */
export async function expireAgentRequests(now = new Date()): Promise<number> {
  const { count } = await prisma.agentRequest.updateMany({
    where: { state: 'waiting', expiresAt: { lte: now } },
    data: { state: 'expired' },
  });
  return count;
}

export function startAgentRequestExpiry(): void {
  runOnCron('Agent Requests', '*/5 * * * *', () => expireAgentRequests());
}
