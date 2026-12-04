'use strict';

// Same rule as the coach-store and db-migrate pools.
// DATABASE_SSL=0 is local and CI Postgres (no TLS). Production leaves it unset.
function pgSsl() {
  return process.env.DATABASE_SSL === '0' ? false : { rejectUnauthorized: false };
}

module.exports = pgSsl;
module.exports.pgSsl = pgSsl;
