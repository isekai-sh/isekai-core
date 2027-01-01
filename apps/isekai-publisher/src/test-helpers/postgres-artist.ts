/** Rows for tests on a real Postgres. */

export async function addArtist(prisma: any, id = 'artist', fields: object = {}) {
  return prisma.user.create({
    data: {
      id,
      deviantartId: id,
      username: id,
      accessToken: `token-${id}`,
      refreshToken: 'x',
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      refreshTokenExpiresAt: new Date(Date.now() + 90 * 86_400_000),
      ...fields,
    },
  });
}

const aFile = () => ({
  originalFilename: 'a.png',
  storageKey: 'a',
  storageUrl: 'a',
  mimeType: 'image/png',
  fileSize: 1,
});

/** A Ready image that somebody has looked at. */
export async function addImage(prisma: any, id: string, fields: object = {}) {
  return prisma.deviation.create({
    data: { id, userId: 'artist', title: id, files: { create: aFile() }, ...fields },
  });
}

export async function addAutomation(prisma: any, id: string, rules: object[], fields: object = {}) {
  return prisma.automation.create({
    data: {
      id,
      userId: 'artist',
      name: id,
      enabled: true,
      draftSelectionMethod: 'fifo',
      jitterMaxSeconds: 0,
      ...fields,
      scheduleRules: { create: rules.map((rule, priority) => ({ priority, ...rule })) },
    },
  });
}

/** Times of the day that take `posts` images each. */
export const at = (timeOfDay: string, posts = 1, daysOfWeek?: string[]) => ({
  type: 'fixed_time',
  timeOfDay,
  deviationsPerInterval: posts,
  ...(daysOfWeek ? { daysOfWeek } : {}),
});

export const every = (intervalMinutes: number, posts = 1) => ({
  type: 'fixed_interval',
  intervalMinutes,
  deviationsPerInterval: posts,
});

export const forSubscribers = (...tiers: string[]) => ({
  kind: 'subscription',
  subscriptionTierName: tiers[0],
  subscriptionTargetTierNames: [...tiers].sort(),
});

/** A job of the browser helper for an image. */
export async function addJob(prisma: any, postId: string, fields: object = {}) {
  return prisma.subscriptionQueue.create({
    data: {
      userId: 'artist',
      deviationId: postId,
      targetTierName: 'Tall',
      targetTierNames: ['Tall'],
      dryRun: true,
      idempotencyKey: `${postId} ${JSON.stringify(fields)}`,
      ...fields,
    },
  });
}

export const clearDatabase = (prisma: any) =>
  prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
