import express from 'express';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { Server } from 'socket.io';
import { config } from './config.js';
import { db, now, seed } from './db.js';
import { DEFAULT_ROLE_PERMISSIONS, projectAccess, channelAccess } from './permissions.js';
import { requireAuth, userFromToken, HttpError } from './auth.js';
import { setIo, online, toAll } from './realtime.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import projectRoutes from './routes/projects.js';
import issueRoutes from './routes/issues.js';
import channelRoutes from './routes/channels.js';
import miscRoutes from './routes/misc.js';
import slackRoutes from './routes/slack.js';
import { startSlackSync } from './slack.js';

const seeded = seed(DEFAULT_ROLE_PERMISSIONS);

const app = express();
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, time: now() }));
app.use('/api/auth', authRoutes);
app.use('/api/admin', requireAuth, adminRoutes);
app.use('/api/projects', requireAuth, projectRoutes);
app.use('/api/issues', requireAuth, issueRoutes);
app.use('/api/channels', requireAuth, channelRoutes);
app.use('/api/slack', requireAuth, slackRoutes);
app.use('/api', requireAuth, miscRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use(express.static(path.join(config.root, 'public'), { index: 'index.html', maxAge: 0 }));
app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(config.root, 'public', 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `파일은 최대 ${config.maxUploadMb}MB까지 업로드할 수 있습니다.` });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: '잘못된 요청 형식입니다.' });
  console.error(err);
  res.status(500).json({ error: '서버 오류가 발생했습니다.' });
});

// ---------------------------------------------------------------- realtime
const server = http.createServer(app);
const io = new Server(server, { cors: config.corsOrigin ? { origin: config.corsOrigin.split(',') } : undefined });
setIo(io);

io.use((socket, next) => {
  const user = userFromToken(socket.handshake.auth?.token);
  if (!user) return next(new Error('unauthorized'));
  socket.data.userId = user.id;
  next();
});

const typingThrottle = new Map();

io.on('connection', (socket) => {
  const uid = socket.data.userId;
  socket.join(`user:${uid}`);
  for (const m of db.all('SELECT channel_id FROM channel_members WHERE user_id = ?', uid)) socket.join(`channel:${m.channel_id}`);
  const count = (online.get(uid) || 0) + 1;
  online.set(uid, count);
  if (count === 1) toAll('presence', { user_id: uid, online: true });
  db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), uid);

  const currentUser = () => {
    const u = db.get('SELECT * FROM users WHERE id = ?', uid);
    if (!u || !u.active) { socket.disconnect(true); return null; }
    return u;
  };

  // Clients subscribe to project rooms while viewing a board / issue.
  socket.on('project:subscribe', (projectId) => {
    const u = currentUser(); if (!u) return;
    const p = db.get('SELECT * FROM projects WHERE id = ?', Number(projectId));
    if (p && projectAccess(u, p).read) socket.join(`project:${p.id}`);
  });
  socket.on('project:unsubscribe', (projectId) => socket.leave(`project:${Number(projectId)}`));

  // Viewing a public channel you are not a member of (preview).
  socket.on('channel:watch', (channelId) => {
    const u = currentUser(); if (!u) return;
    const ch = db.get('SELECT * FROM channels WHERE id = ?', Number(channelId));
    if (ch && channelAccess(u, ch).read) socket.join(`channel:${ch.id}`);
  });

  socket.on('typing', ({ channel_id, parent_id } = {}) => {
    const key = `${uid}:${channel_id}`;
    const t = Date.now();
    if (t - (typingThrottle.get(key) || 0) < 1500) return;
    typingThrottle.set(key, t);
    if (!socket.rooms.has(`channel:${Number(channel_id)}`)) return;
    socket.to(`channel:${Number(channel_id)}`).emit('typing', { channel_id: Number(channel_id), parent_id: parent_id || null, user_id: uid });
  });

  socket.on('disconnect', () => {
    const c = (online.get(uid) || 1) - 1;
    if (c <= 0) { online.delete(uid); toAll('presence', { user_id: uid, online: false }); db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), uid); }
    else online.set(uid, c);
  });
});

startSlackSync();
server.listen(config.port, config.host, () => {
  const addrs = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
  console.log(`\n  TeamHub 서버 실행 중`);
  console.log(`  ▸ 로컬:      http://localhost:${config.port}`);
  for (const a of addrs) console.log(`  ▸ 네트워크:  http://${a}:${config.port}`);
  if (seeded) {
    console.log(`\n  최초 관리자 계정이 생성되었습니다. 아이디: ${seeded.username}`);
    if (seeded.generated) console.log(`  초기 비밀번호는 다음 파일에 있습니다: ${seeded.file}`);
  }
  console.log('');
});
