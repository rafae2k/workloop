#!/usr/bin/env node
import { cli } from "../src/cli.ts";

// Output piped into `head` and similar closes early; that is not an error.
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw error;
});
process.exitCode = await cli(process.argv.slice(2));
