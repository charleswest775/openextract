'use strict';

// POST /api/ask/question: starts an Ask question, if one may be asked. See _lib/ask.js.
const { handler, startQuestion } = require('../_lib/ask');

module.exports = handler(startQuestion);
