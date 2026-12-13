
require("dotenv").config();
const { Client } = require("pg");

async function checkServer() {
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: "postgres",
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });

  try {
    await client.connect();

    const result = await client.query(`
      SELECT
        current_database(),
        inet_server_addr(),
        inet_server_port(),
        current_setting('data_directory') AS data_directory,
        (SELECT string_agg(datname, ', ') FROM pg_database) AS databases
    `);

    console.log("SERVER DETAILS:");
    console.log(result.rows[0]);
  } catch (error) {
    console.log("ERROR:", error.message);
  } finally {
    await client.end();
  }
}

checkServer();
