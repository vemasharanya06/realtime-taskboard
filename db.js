const mysql = require('mysql2/promise');

module.exports = async function connect(database, tables) {
  const config = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  };
  const setup = await mysql.createConnection(config);
  await setup.query(`CREATE DATABASE IF NOT EXISTS ${database}`);
  await setup.end();
  const db = mysql.createPool({ ...config, database });
  for (const sql of tables) await db.query(sql);
  return db;
};
