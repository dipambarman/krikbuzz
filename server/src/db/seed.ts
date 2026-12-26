import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { pool } from './pool.js';

export async function seedDatabase(): Promise<void> {
  const normalizedEmail = env.adminEmail.trim().toLowerCase();
  const existing = await pool.query('SELECT id, role FROM users WHERE email = $1', [normalizedEmail]);

  if (existing.rows.length === 0) {
    const hash = await bcrypt.hash(env.adminPassword, 10);
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [normalizedEmail, hash, env.adminName]
    );
  } else if (existing.rows[0].role !== 'admin') {
    await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [existing.rows[0].id]);
  }

  await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, current_innings, current_cycle, overs_per_innings)
     VALUES ('demo', 'India XI', 'Australia XI', 'live', 1, 1, 50)
     ON CONFLICT (id) DO UPDATE SET overs_per_innings = 50`
  );
}
