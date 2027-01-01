import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ updateMany: vi.fn(), runOnCron: vi.fn() }));
vi.mock('../db/index.js', () => ({ prisma: { agentRequest: { updateMany: mocks.updateMany } } }));
vi.mock('./background.js', () => ({ runOnCron: mocks.runOnCron }));

import { startAgentRequestExpiry } from './agent-request-expiry.js';

it('ends the requests of agents that nobody answered', async () => {
  vi.useFakeTimers({ now: new Date('2027-04-01T00:00:00Z') });
  mocks.updateMany.mockResolvedValue({ count: 2 });
  startAgentRequestExpiry();
  const [, pattern, work] = mocks.runOnCron.mock.calls[0];
  expect(pattern).toBe('*/5 * * * *');
  expect(await work()).toBe(2);
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: { state: 'waiting', expiresAt: { lte: new Date('2027-04-01T00:00:00Z') } },
    data: { state: 'expired' },
  });
  vi.useRealTimers();
});
