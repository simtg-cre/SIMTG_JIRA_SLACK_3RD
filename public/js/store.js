// Global client state + tiny event bus.
const listeners = new Map();

export const store = {
  me: null,
  site: { site_name: 'TeamHub', auto_login: false },
  users: new Map(),
  channels: new Map(),   // my channels (incl. DMs)
  projects: new Map(),
  meta: { STATUSES: [], STATUS_LABEL: {}, TYPES: [], TYPE_LABEL: {}, PRIORITIES: [], PRIORITY_LABEL: {} },
  notifications: [],
  unreadNotifications: 0,
  currentChannelId: null,
  socket: null,

  can(perm) { return !!this.me && (this.me.role === 'admin' || this.me.permissions.includes(perm)); },
  isAdmin() { return this.me?.role === 'admin'; },
  projectKeys() { return [...this.projects.values()].map(p => p.key); },

  dmName(ch) {
    const others = ch.members.filter(id => id !== this.me.id);
    if (!others.length) return `${this.me.display_name} (나)`;
    return others.map(id => this.users.get(id)?.display_name || '?').join(', ');
  },
  channelLabel(ch) { return ch.type === 'dm' ? this.dmName(ch) : ch.name; },

  on(evt, fn) { (listeners.get(evt) || listeners.set(evt, new Set()).get(evt)).add(fn); return () => listeners.get(evt).delete(fn); },
  emit(evt, data) { listeners.get(evt)?.forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); },
};
