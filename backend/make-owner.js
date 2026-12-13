require("dotenv").config();
const { Pool } = require("pg");

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: false })
  : new Pool({
      host: process.env.DB_HOST || process.env.PGHOST || "localhost",
      port: Number(process.env.DB_PORT || process.env.PGPORT || 5432),
      database: process.env.DB_NAME || process.env.PGDATABASE,
      user: process.env.DB_USER || process.env.PGUSER,
      password: process.env.DB_PASSWORD || process.env.PGPASSWORD
    });

pool
  .query("UPDATE nx_users SET role = 'owner' RETURNING id, email, role")
  .then(r => {
    console.table(r.rows);
    return pool.end();
  })
  .catch(e => {
    console.error(e.message);
    process.exit(1);
  });
