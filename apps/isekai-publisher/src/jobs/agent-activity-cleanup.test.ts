import { expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deleteMany: vi.fn(), runOnCron: vi.fn() }));
vi.mock('../db/index.js', () => ({ prisma: { agentActivity: { deleteMany: mocks.deleteMany } } }));
vi.mock('./background.js', () => ({ runOnCron: mocks.runOnCron }));

import { startAgentActivityCleanup } from './agent-activity-cleanup.js';

it('forgets agent activity after 90 days, once a day', async () => {
  vi.useFakeTimers({ now: new Date('2027-04-01T00:00:00Z') });
  mocks.deleteMany.mockResolvedValue({ count: 2 });
  startAgentActivityCleanup();
  const [, pattern, work] = mocks.runOnCron.mock.calls[0];
  expect(pattern).toBe('41 3 * * *');
  expect(await work()).toBe(2);
  expect(mocks.deleteMany).toHaveBeenCalledWith({
    where: { createdAt: { lt: new Date('2027-01-01T00:00:00Z') } },
  });
  vi.useRealTimers();
});
