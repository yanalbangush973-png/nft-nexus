
const pool = require("./db");

async function testDatabase() {
  try {
    const result = await pool.query("SELECT NOW()");

    console.log("SUCCESS: NFT Nexus database connected!");
    console.log("Database time:", result.rows[0].now);

  } catch (error) {
    console.error("Database connection failed:", error.message);

  } finally {
    await pool.end();
  }
}

testDatabase();
