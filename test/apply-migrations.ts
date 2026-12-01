import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Gives every test file a fresh database with the real tables and default settings.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
