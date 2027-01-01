/**
 * Reads and writes every table with a generated Prisma client, as the version it belongs to does.
 * It takes everything back, so the database stays as it was.
 *   DATABASE_URL=... node use-every-table.mjs <folder of the client>
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(join(process.argv[2], 'index.js'));
const { PrismaClient, Prisma } = require(process.argv[2]);
const { PrismaPg } = require('@prisma/adapter-pg');

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});
const takenBack = new Error('taken back');
const done = {};

for (const model of Prisma.dmmf.datamodel.models) {
  const name = model.name[0].toLowerCase() + model.name.slice(1);
  const columns = model.fields.filter((field) => field.kind !== 'object');
  const indexes = await prisma.$queryRaw`
    SELECT array_agg(a.attname::text) AS columns
    FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = ${model.dbName}::regclass AND i.indisunique
    GROUP BY i.indexrelid`;
  const keys = await prisma.$queryRaw`
    SELECT a.attname::text AS column
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = ${model.dbName}::regclass AND c.contype = 'f'`;
  const isForeignKey = (field) => keys.some((key) => key.column === (field.dbName ?? field.name));
  const isUnique = (field) =>
    indexes.some((index) => index.columns.includes(field.dbName ?? field.name));
  const isUniqueAlone = (field) =>
    indexes.some((index) => index.columns.join() === (field.dbName ?? field.name));

  const rows = await prisma[name].findMany({ take: 500 });
  if (rows.length === 0) throw new Error(`${model.name}: no row to try`);
  const data = Object.fromEntries(
    columns
      .filter((field) => rows[0][field.name] !== null)
      .map((field) => [field.name, rows[0][field.name]])
  );
  const where = { id: data.id };

  await prisma
    .$transaction(async (tx) => {
      await tx[name].update({ where, data });
      const copy = { ...data };
      let replaces = false;
      for (const field of columns.filter(isUnique)) {
        if (!(field.name in copy)) continue;
        if (isForeignKey(field)) replaces ||= isUniqueAlone(field);
        else if (field.type === 'String') copy[field.name] = randomUUID();
        else if (field.type === 'DateTime') copy[field.name] = new Date();
      }
      if (replaces) await tx[name].delete({ where });
      const created = await tx[name].create({ data: copy });
      await tx[name].delete({ where: { id: created.id } });
      throw takenBack;
    })
    .catch((error) => {
      if (error !== takenBack) throw new Error(`${model.name}: ${error.message}`);
    });
  done[model.name] = rows.length;
}
await prisma.$disconnect();
console.log(JSON.stringify(done));
