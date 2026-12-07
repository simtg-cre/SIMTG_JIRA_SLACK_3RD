import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (KEY=VALUE lines) so no extra dependency is needed.
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

// JWT secret: env var, or a random one persisted in the data dir so tokens survive restarts.
let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  const f = path.join(dataDir, '.jwt-secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'));
  jwtSecret = fs.readFileSync(f, 'utf8').trim();
}

export const config = {
  root,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  uploadDir: path.join(dataDir, 'uploads'),
  jwtSecret,
  tokenTtl: process.env.TOKEN_TTL || '7d',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 20),
  corsOrigin: process.env.CORS_ORIGIN || '',
};
