import {channels} from './campaigns.mjs';
// Series are projected and validated by traffic() before reaching this module.
export function archiveEntries(hourly) {
    const entries = [];
    for (const row of [...(hourly.ads || []), ...(hourly.partialAds || [])]) {
        for (const channel of channels) {
            if (row[channel]) entries.push([row.day, channel, JSON.stringify(row[channel])]);
        }
    }
    return entries;
}

// On the live path this statement must immediately follow the guarded source
// upsert in the same transaction. Rejected or stale snapshots cannot add history.
export function archiveInsert(db, entries, afterUpsert) {
    return db.prepare(`INSERT INTO promotion_ad_history(business_date,channel,series)
        SELECT column1,column2,column3 FROM (VALUES ${entries.map(() => '(?,?,?)').join(',')})
        WHERE ${afterUpsert ? 'changes()=1' : '1'}
        ON CONFLICT(business_date,channel) DO UPDATE SET series=excluded.series
        WHERE json_type(promotion_ad_history.series,'$.dealOrders') IS NULL
          AND json_type(excluded.series,'$.dealOrders')='array'
          AND json_remove(excluded.series,'$.dealOrders')=promotion_ad_history.series`).bind(...entries.flat());
}

export function readArchive(db, from, until) {
    return db.prepare(`SELECT business_date AS day,channel,series FROM promotion_ad_history
        WHERE business_date>=? AND business_date<? ORDER BY business_date,channel`).bind(from,until);
}

export function withArchive(hourly, records) {
    if (!records.length) return hourly;
    const byDay = new Map();
    for (const {day,channel,series} of records) {
        if (!byDay.has(day)) byDay.set(day, {day,fast:null,standard:null});
        byDay.get(day)[channel] = JSON.parse(series);
    }
    // A previous release may have saved a snapshot before the archive existed.
    for (const row of [...(hourly.ads || []), ...(hourly.partialAds || [])]) {
        if (!byDay.has(row.day)) byDay.set(row.day, row);
        else for (const key of channels) if(row[key])byDay.get(row.day)[key] ??= row[key];
    }
    const result = {...hourly};
    delete result.ads;
    delete result.partialAds;
    for (const day of [...byDay.keys()].sort()) {
        const row = byDay.get(day);
        const key = row.fast && row.standard ? 'ads' : 'partialAds';
        (result[key] ??= []).push(row);
    }
    return result;
}

export async function backfill(db, entries) {
    const dates = entries.map(([day]) => day).sort();
    const [write, read] = await db.batch([
        archiveInsert(db, entries, false),
        db.prepare(`SELECT business_date AS day,channel,series FROM promotion_ad_history
            WHERE business_date BETWEEN ? AND ?`).bind(dates[0],dates.at(-1))
    ]);
    const saved = new Map(read.results.map(r => [r.day + r.channel, r.series]));
    // Older collectors omit orders. Their replay still matches an enriched row.
    const conflicts = entries.filter(([day,k,value]) => {
        const current=saved.get(day+k);
        if (current===value) return false;
        if (!current) return true;
        const {dealOrders,...base}=JSON.parse(current);
        return JSON.stringify(base)!==value;
    })
        .map(([day,channel]) => ({day,channel}));
    return {added:write.meta.changes, matched:entries.length-write.meta.changes-conflicts.length, conflicts};
}
