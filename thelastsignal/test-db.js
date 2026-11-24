
const db = require("./database/db");

console.log("\nDATABASE TABLES:");

const tables = db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
    AND name NOT LIKE 'sqlite_%'
    ORDER BY name
`).all();

console.table(tables);

console.log(`\nTotal tables created: ${tables.length}`);

db.close();
