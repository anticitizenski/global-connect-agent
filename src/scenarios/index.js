'use strict';
// Life events and rule traps for the synthetic personas. See README.md in this folder.
const { EVENTS, TRAPS } = require('./catalog');
const timeline = require('./timeline');
const { audit, summarize } = require('./audit');

module.exports = { EVENTS, TRAPS, ...timeline, audit, summarize };
