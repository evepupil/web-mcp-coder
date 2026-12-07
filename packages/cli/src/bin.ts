#!/usr/bin/env node
import { isWmcError } from '@wmc/shared';
import { createCliProgram } from './commands/index.js';

function wantsJsonError(argv: readonly string[]): boolean {
  return argv.includes('--json') && !argv.includes('mcp-local');
}

function reportCliError(error: unknown, argv: readonly string[]): void {
  const asJson = wantsJsonError(argv);

  if (isWmcError(error)) {
    if (asJson) {
      const payload =
        error.details !== undefined
          ? { error: error.code, message: error.message, details: error.details }
          : { error: error.code, message: error.message };
      process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stderr.write(`[${error.code}] ${error.message}\n`);
    }
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  if (asJson) {
    process.stderr.write(`${JSON.stringify({ error: 'INTERNAL_ERROR', message }, null, 2)}\n`);
  } else {
    process.stderr.write(`错误: ${message}\n`);
  }
}

async function main(): Promise<void> {
  const program = createCliProgram();
  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  reportCliError(error, process.argv);
  process.exitCode = 1;
});
