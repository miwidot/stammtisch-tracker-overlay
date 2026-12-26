'use strict';

const { getNextTagVersion } = require('../src/lib/tag-version.ts');

process.stdout.write(`${getNextTagVersion()}\n`);
