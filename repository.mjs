import { initial } from './shop.mjs';
/** @param {import('./types.js').Database} db */
export function repository(db) {
  /** @type {(sql: string, ...params: unknown[]) => import('./types.js').BoundStatement} */
  const stmt = (sql, ...params) => db.prepare(sql).bind(...params);
  return {
    /** @param {string} slug */
    shopExists: (slug) => stmt('SELECT 1 FROM shops WHERE slug=?', slug).first(),
    /**
     * @param {string} email
     * @returns {Promise<{ slug: string, password_hash: string } | null>}
     */
    account: async (email) =>
      stmt('SELECT slug, password_hash FROM shops WHERE email=?', email).first(),
    /**
     * @param {{ slug: string, email: string, hash: string }} account
     * @param {import('./types.js').Shop} shop
     */
    async createAccount(account, shop) {
      const result = await stmt(
        'INSERT OR IGNORE INTO shops(slug,email,password_hash,data,revision) VALUES(?,?,?,?,0)',
        account.slug,
        account.email,
        account.hash,
        JSON.stringify(shop),
      ).run();
      return result.meta.changes === 1;
    },
    /**
     * @param {string} hash
     * @param {string} slug
     * @param {number} expires
     * @param {string} passwordHash
     */
    async createSession(hash, slug, expires, passwordHash) {
      const result = await stmt(
        'INSERT INTO sessions(hash,slug,expires) SELECT ?,slug,? FROM shops WHERE slug=? AND password_hash=?',
        hash,
        expires,
        slug,
        passwordHash,
      ).run();
      return result.meta.changes === 1;
    },
    /**
     * @param {string} hash
     * @param {string} slug
     * @param {number} expires
     */
    createReset: (hash, slug, expires) =>
      stmt(
        'INSERT INTO password_resets(hash,slug,expires) VALUES(?,?,?)',
        hash,
        slug,
        expires,
      ).run(),
    /**
     * @param {string} hash
     * @param {number} now
     */
    resetActive: (hash, now) =>
      stmt('SELECT 1 FROM password_resets WHERE hash=? AND expires>?', hash, now).first(),
    /**
     * @param {string} hash
     * @param {string} passwordHash
     * @param {number} now
     */
    async consumeReset(hash, passwordHash, now) {
      const valid = '(SELECT slug FROM password_resets WHERE hash=? AND expires>?)';
      const [update] = await db.batch([
        stmt('UPDATE shops SET password_hash=? WHERE slug=' + valid, passwordHash, hash, now),
        stmt('DELETE FROM sessions WHERE slug=' + valid, hash, now),
        stmt('DELETE FROM password_resets WHERE slug=' + valid, hash, now),
      ]);
      return update.meta.changes === 1;
    },
    /**
     * @param {string} hash
     * @param {number} now
     * @returns {Promise<{ slug: string } | null>}
     */
    session: async (hash, now) =>
      stmt('SELECT slug FROM sessions WHERE hash=? AND expires>?', hash, now).first(),
    /** @param {string} hash */
    deleteSession: (hash) => stmt('DELETE FROM sessions WHERE hash=?', hash).run(),
    /**
     * @param {string} bucket
     * @param {number} expires
     * @returns {Promise<number>}
     */
    async rate(bucket, expires) {
      return (
        await stmt(
          'INSERT INTO rate_limits(bucket,hits,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits',
          bucket,
          expires,
        ).first()
      ).hits;
    },
    async sweep(now = Date.now()) {
      await stmt('DELETE FROM rate_limits WHERE expires<=?', now).run();
      await stmt('DELETE FROM sessions WHERE expires<=?', now).run();
      await stmt('DELETE FROM password_resets WHERE expires<=?', now).run();
    },
    /** @returns {Promise<string[]>} */
    async shops() {
      return (await db.prepare('SELECT slug FROM shops ORDER BY slug').bind().all()).results.map(
        (row) => row.slug,
      );
    },
    /**
     * @param {string} slug
     * @returns {import('./types.js').ShopStore}
     */
    shop(slug) {
      return {
        async read() {
          const row = await stmt('SELECT data,revision FROM shops WHERE slug=?', slug).first();
          return row
            ? { ...structuredClone(initial), ...JSON.parse(row.data), slug, revision: row.revision }
            : null;
        },
        async write(next, revision) {
          const result = await stmt(
            'UPDATE shops SET data=?,revision=? WHERE slug=? AND revision=?',
            JSON.stringify(next),
            next.revision,
            slug,
            revision,
          ).run();
          return result.meta.changes === 1;
        },
      };
    },
  };
}
