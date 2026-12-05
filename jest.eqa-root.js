'use strict';
// EQA locks under eqa/ read the repo root from EQA_REPO. Jest --runInBand
// keeps the CLI flag in process.argv[2], which those locks would treat as a path.
const path = require('path');
if (!process.env.EQA_REPO) process.env.EQA_REPO = path.resolve(__dirname);
