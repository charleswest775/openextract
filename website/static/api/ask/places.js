'use strict';

// GET /api/ask/places: how many of the Ask edition's places are left. POST takes one. See _lib/ask-places.js.
module.exports = require('../_lib/ask-places').handler;
