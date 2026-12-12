import { defineConfig } from 'drizzle-kit';

// Scratch output only: scripts/db-generate.ts copies the SQL into migrations/.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/server/db/schema.ts',
  out: './tmpdata/drizzle-out',
});
