// `supabase start` with only the services the app uses (see lib.mjs).
import { SUPABASE_EXCLUDE, run } from "./lib.mjs";

run("pnpm", ["exec", "supabase", "start", "-x", SUPABASE_EXCLUDE.join(",")]);
