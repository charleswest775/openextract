'use strict';

// POST /api/ask/v1/messages: the Claude Messages API, for one Ask question's turns. See _lib/ask.js.
module.exports = require('../../_lib/ask').messagesHandler;
