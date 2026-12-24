// Only used by the dedicated promotion file. Other myOS modules keep their existing adapter.
export function adapt(sqlite) {
    let busy=false
    const stats=sqlite.prepare('SELECT total_changes() AS total,changes() AS changed,last_insert_rowid() AS id')
    function prepare(sql,...args) {
        const statement=sqlite.prepare(sql)
        function run() {
            const before=stats.get().total, start=performance.now()
            const results=statement.all(...args).map(row=>({...row}))
            const after=stats.get()
            const changes=after.total===before ? 0 : after.changed
            return {results,success:true,meta:{changes,duration:performance.now()-start,
                rows_read:results.length,last_row_id:changes ? after.id : 0}}
        }
        return {sql,bind:(...values)=>prepare(sql,...values),all:run,run,
            first(column) {
                const row=statement.get(...args)
                if (!row) return null
                return column===undefined ? {...row} : row[column]??null
            }}
    }
    function batch(statements) {
        if (busy) throw Error('Concurrent batch() calls are not supported')
        busy=true
        try {
            sqlite.exec('BEGIN IMMEDIATE')
            try {
                const results=statements.map(s=>s.run())
                sqlite.exec('COMMIT')
                return results
            } catch(error) {
                sqlite.exec('ROLLBACK')
                throw error
            }
        } finally { busy=false }
    }
    return {prepare,batch}
}
