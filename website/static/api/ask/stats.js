'use strict';

// GET /api/ask/stats: Ask's totals, for Charles's private dashboard only. See _lib/ask-stats.js.
const { handler } = require('../_lib/ask');
const { stats } = require('../_lib/ask-stats');

module.exports = handler(stats);
