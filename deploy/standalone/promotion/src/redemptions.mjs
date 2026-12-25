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
    let closed = false, pending = false;
    async function refresh() {
        if (closed || pending) return;
        pending = true;
        try {
            const response = await request('https://happyspa.dev/api/reports/promotion-redemptions', {
                headers:{authorization:'Bearer '+key}, redirect:'error', signal:AbortSignal.timeout(10000)
            });
            if (!response.ok) throw Error('Failed redemption sync');
            const feed = await response.json();
            if (!closed) saveRedemptions(env.DB, feed, businessDay());
        } catch {
            console.warn('Promotion redemption refresh failed. Keeping the last valid snapshot.');
        } finally {
            pending = false;
        }
    }
    void refresh();
    const timer = setInterval(refresh, 30 * 60 * 1000);
    timer.unref();
    return () => { closed = true; clearInterval(timer); };
}
