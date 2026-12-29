#!/usr/bin/env node
import { main } from '../src/cli.js';

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`Fatal: ${error.message}`);
    process.exitCode = 1;
  });
