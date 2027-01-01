export type Row = Record<string, any>;

export interface MemoryWorld {
  posts: Row[];
  users: Record<string, Row>;
}

/** The part of Prisma's filter language the publishing code uses. */
function matches(world: MemoryWorld, row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return condition.some((option: Row) => matches(world, row, option));
    if (key === 'AND') return condition.every((option: Row) => matches(world, row, option));
    if (key === 'user') return matches(world, world.users[row.userId], condition);
    const value = row[key] ?? null;
    if (condition === null || typeof condition !== 'object') return value === condition;
    if ('in' in condition) return condition.in.includes(value);
    if ('not' in condition) return value !== condition.not;
    if ('lt' in condition) return value !== null && value < condition.lt;
    if ('some' in condition) {
      return (value ?? []).some((item: Row) => matches(world, item, condition.some));
    }
    if ('none' in condition) {
      return !(value ?? []).some((item: Row) => matches(world, item, condition.none));
    }
    throw new Error(`Unsupported filter on ${key}`);
  });
}

function assign(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value?.increment) row[key] += value.increment;
    else if (value?.decrement) row[key] -= value.decrement;
    else row[key] = value;
  }
}

/** `prisma.deviation` on the posts of an in-memory world. */
export function memoryDeviations(world: MemoryWorld) {
  return {
    findMany: async ({ where, take, orderBy }: Row) => {
      const [field] = Object.keys(orderBy ?? { id: 'asc' });
      return world.posts
        .filter((post) => matches(world, post, where))
        .sort((a, b) => (a[field] > b[field] ? 1 : -1))
        .slice(0, take)
        .map((post) => ({ ...post }));
    },
    findFirst: async ({ where }: Row) => {
      const post = world.posts.find((row) => matches(world, row, where));
      return post ? { ...post, user: world.users[post.userId] } : null;
    },
    updateMany: async ({ where, data }: Row) => {
      const found = world.posts.filter((post) => matches(world, post, where));
      found.forEach((post) => assign(post, data));
      return { count: found.length };
    },
    update: async ({ where, data }: Row) => {
      const post = world.posts.find((row) => matches(world, row, where))!;
      assign(post, data);
      return { ...post };
    },
  };
}
