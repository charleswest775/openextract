'use strict';

// POST /api/ask/status: how many Ask questions this computer and its keys have left. See _lib/ask.js.
const { handler, status } = require('../_lib/ask');

module.exports = handler(status);
