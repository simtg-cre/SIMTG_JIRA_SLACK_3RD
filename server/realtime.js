// Shared Socket.IO handle + helpers used by REST routes to push live updates.
import { db, now } from './db.js';

let io = null;
export const online = new Map(); // userId -> number of open sockets

export function setIo(instance) { io = instance; }
export function getIo() { return io; }

export const toUser = (userId, event, data) => io?.to(`user:${userId}`).emit(event, data);
export const toChannel = (channelId, event, data) => io?.to(`channel:${channelId}`).emit(event, data);
export const toProject = (projectId, event, data) => io?.to(`project:${projectId}`).emit(event, data);
export const toAll = (event, data) => io?.emit(event, data);

// Make every live socket of a user join / leave a room (e.g. after joining a channel).
export async function joinRoom(userId, room) {
  if (!io) return;
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  sockets.forEach(s => s.join(room));
}
export async function leaveRoom(userId, room) {
  if (!io) return;
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  sockets.forEach(s => s.leave(room));
}
export async function disconnectUser(userId) {
  if (!io) return;
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  sockets.forEach(s => { s.emit('session:revoked'); s.disconnect(true); });
}

export function notify(userId, { actorId = null, type, title, body = '', link = '' }) {
  if (!userId || userId === actorId) return;
  const u = db.get('SELECT active FROM users WHERE id = ?', userId);
  if (!u || !u.active) return;
  const r = db.run('INSERT INTO notifications(user_id, actor_id, type, title, body, link, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)',
    userId, actorId, type, title, body.slice(0, 300), link, now());
  toUser(userId, 'notification', db.get('SELECT * FROM notifications WHERE id = ?', r.id));
}
