import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { pool } from './pool.js';

export async function seedDatabase(): Promise<void> {
  // 1. Seed / sync admin user from environment variables
  const normalizedEmail = env.adminEmail.trim().toLowerCase();
  const existing = await pool.query(
    'SELECT id, role, name, password_hash FROM users WHERE email = $1',
    [normalizedEmail]
  );

  if (existing.rows.length === 0) {
    const hash = await bcrypt.hash(env.adminPassword, 10);
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [normalizedEmail, hash, env.adminName]
    );
  } else {
    const row = existing.rows[0];
    const passwordMatches = await bcrypt.compare(env.adminPassword, String(row.password_hash));
    if (row.role !== 'admin' || row.name !== env.adminName || !passwordMatches) {
      const nextHash = passwordMatches ? row.password_hash : await bcrypt.hash(env.adminPassword, 10);
      await pool.query(
        `UPDATE users SET role = 'admin', name = $1, password_hash = $2 WHERE id = $3`,
        [env.adminName, nextHash, row.id]
      );
    }
  }

  // 2. Seed always-live 50-over demo match
  await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, current_innings, current_cycle, overs_per_innings)
     VALUES ('demo', 'India XI', 'Australia XI', 'live', 1, 1, 50)
     ON CONFLICT (id) DO UPDATE SET overs_per_innings = 50`
  );

  // 3. Seed sample fans, initial leaderboard entries, and welcome chat if demo is fresh
  const sampleFans = [
    { email: 'aarav.fan@krikbuzz.live', name: 'Aarav Sharma', pts: 23, bucket: '6-10' },
    { email: 'priya.fan@krikbuzz.live', name: 'Priya Nair', pts: 13, bucket: '11+' },
    { email: 'rohan.fan@krikbuzz.live', name: 'Rohan Verma', pts: 10, bucket: '0-5' },
  ];

  const existingBoard = await pool.query(
    'SELECT COUNT(*)::INT AS c FROM predictions WHERE match_id = $1',
    ['demo']
  );

  if (Number(existingBoard.rows[0]?.c ?? 0) === 0) {
    const demoPassHash = await bcrypt.hash('FanPass123!', 10);
    for (let i = 0; i < sampleFans.length; i += 1) {
      const fan = sampleFans[i];
      const userRes = await pool.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, $2, $3, 'fan')
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [fan.email, demoPassHash, fan.name]
      );
      const userId = userRes.rows[0].id;
      // Cycle 0 placeholder scored predictions so leaderboard starts populated without colliding with active cycle
      await pool.query(
        `INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket, points, locked, scored)
         VALUES ($1, 'demo', 0, 1, $2, $3, $4, TRUE, TRUE)
         ON CONFLICT (user_id, match_id, cycle, innings, over_num) DO NOTHING`,
        [userId, i + 1, fan.bucket, fan.pts]
      );
    }
  }

  const existingChat = await pool.query(
    'SELECT COUNT(*)::INT AS c FROM chat_messages WHERE match_id = $1',
    ['demo']
  );
  if (Number(existingChat.rows[0]?.c ?? 0) === 0) {
    const adminRow = await pool.query('SELECT id, name FROM users WHERE email = $1', [normalizedEmail]);
    if (adminRow.rows.length > 0) {
      await pool.query(
        `INSERT INTO chat_messages (match_id, user_id, user_name, text)
         VALUES ('demo', $1, $2, 'Welcome to Krikbuzz Live! Predict the next over and ask the match anything.')`,
        [adminRow.rows[0].id, adminRow.rows[0].name]
      );
    }
  }
}
