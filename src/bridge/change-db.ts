import { type Dialect, changeDbTo, dialects } from "./changer";

const rawArg = Bun.argv[2];

if (dialects.includes(rawArg as Dialect) === false) {
  console.error(`Unknown args ${rawArg}`);
  console.error("Usage: bun run change.ts <sqlite|pg>");
  process.exit(1);
}

changeDbTo(rawArg as Dialect);
