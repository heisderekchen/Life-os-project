import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';

// The systemd deployment only transfers verified code. Keep the machine
// credential in the private persistent directory, outside the release tree.
export function redemptionIdentity(file, settings) {
    if (settings.PROMOTION_REDEMPTIONS_TOKEN) return {key:settings.PROMOTION_REDEMPTIONS_TOKEN};
    if (file === ':memory:' || !['https://happyspa.studio', 'https://heisderek.com'].includes(settings.LIFEOS_PUBLIC_ORIGIN)) return {};
    const path = file + '.redemptions-key';
    try {
        try {
            writeFileSync(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        }
        const fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const stat = fstatSync(fd);
            if (!stat.isFile() || stat.size !== 64 || (stat.mode & 0o077)) throw Error('Invalid key file');
            const key = readFileSync(fd,'ascii');
            if (!/^[0-9a-f]{64}$/.test(key)) throw Error('Invalid credential');
            return {key,fingerprint:createHash('sha256').update(key).digest('hex')};
        } finally { closeSync(fd); }
    } catch {
        console.warn('Promotion redemption credential unavailable. Check the private data directory.');
        return {};
    }
}

// Never accept an endpoint, credential or redemption counts from the browser
// or the advertising collector. Only copy validated, anonymous aggregates.
export function saveRedemptions(db, feed, today) {
    const {asOf, redemptions} = feed ?? {};
    if (asOf !== today || !Array.isArray(redemptions) || !redemptions.length || redemptions.length > 90)
        throw Error('Invalid redemption snapshot');
    const seen = new Set();
    const rows = redemptions.map(({day, redeem}) => {
        const age = (Date.parse(today) - Date.parse(day)) / 86400000;
        if (!Number.isInteger(age) || age < 1 || age > 90 || new Date(day).toISOString().slice(0,10) !== day
            || seen.has(day) || !Array.isArray(redeem) || redeem.length !== 24
            || !redeem.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid redemption day');
        seen.add(day);
        return {day, redeem};
    });
    db.prepare(`INSERT INTO promotion_redemptions (id, as_of, payload) VALUES (1,?,?)
        ON CONFLICT(id) DO UPDATE SET as_of=excluded.as_of,payload=excluded.payload
        WHERE excluded.as_of>=promotion_redemptions.as_of AND (excluded.as_of<>promotion_redemptions.as_of OR excluded.payload<>promotion_redemptions.payload)`)
        .bind(asOf, JSON.stringify(rows)).run();
}

export function startRedemptions(env, key, businessDay, request=fetch) {
    if (!key || key.length < 32 || env.reservedKeys.includes(key)) return () => {};
    let closed = false, timer;
    async function refresh() {
        if (closed) return;
        let delay = 60000;
        try {
            const response = await request('https://happyspa.dev/api/reports/promotion-redemptions', {
                headers:{authorization:'Bearer '+key}, redirect:'error', signal:AbortSignal.timeout(10000)
            });
            if (!response.ok) throw Error('Failed redemption sync');
            const feed = await response.json();
            if (!closed) {
                saveRedemptions(env.DB, feed, businessDay());
                delay = 30 * 60000;
            }
        } catch {
            console.warn('Promotion redemption refresh failed. Keeping the last valid snapshot.');
        } finally {
            if (!closed) timer = setTimeout(refresh,delay).unref();
        }
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
}
