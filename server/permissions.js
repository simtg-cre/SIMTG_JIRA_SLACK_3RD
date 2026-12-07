import { db } from './db.js';

// Every global permission in the system. Admins always hold all of them.
export const PERMISSIONS = {
  'issue.create':       { group: '이슈',   label: '이슈 생성', desc: '프로젝트에 새 이슈를 만듭니다. 채널의 /issue 명령과 메시지로 이슈 만들기도 포함됩니다.' },
  'issue.edit':         { group: '이슈',   label: '이슈 수정 / 상태 변경', desc: '이슈의 제목·설명·담당자·상태를 바꾸고 보드에서 카드를 옮깁니다.' },
  'issue.delete':       { group: '이슈',   label: '이슈 삭제', desc: '이슈를 영구 삭제합니다.' },
  'comment.create':     { group: '이슈',   label: '이슈 댓글 작성', desc: '이슈에 댓글을 남깁니다.' },
  'project.create':     { group: '프로젝트', label: '프로젝트 생성', desc: '새 프로젝트를 만들고 그 프로젝트의 리드가 됩니다.' },
  'project.manage_all': { group: '프로젝트', label: '모든 프로젝트 관리 (멤버/설정/비공개 열람)', desc: '리드가 아니어도 모든 프로젝트의 멤버와 설정을 바꾸고, 비공개 프로젝트도 봅니다.' },
  'message.post':       { group: '메신저', label: '메시지 작성', desc: '참여한 채널과 DM에 메시지를 보냅니다.' },
  'message.delete_any': { group: '메신저', label: '다른 사람 메시지 삭제 / 고정', desc: '다른 사람이 쓴 메시지를 삭제하거나 채널에 고정합니다.' },
  'channel.create':     { group: '메신저', label: '채널 생성', desc: '공개 또는 비공개 채널을 새로 만듭니다.' },
  'channel.manage_all': { group: '메신저', label: '모든 채널 관리 (보관/멤버)', desc: '소유자가 아니어도 모든 채널을 보관하고 멤버를 관리합니다.' },
  'dm.start':           { group: '메신저', label: '다이렉트 메시지 시작', desc: '다른 멤버와 1:1 또는 그룹 DM을 시작합니다.' },
  'file.upload':        { group: '기타',   label: '파일 업로드', desc: '메시지와 이슈에 파일을 첨부합니다.' },
  'user.view_directory':{ group: '기타',   label: '사용자 목록 보기', desc: '멤버 목록과 각 멤버의 이메일, 최근 접속 시간을 봅니다.' },
  'user.manage':        { group: '관리',   label: '사용자 관리 (생성/비활성/비밀번호 초기화)', desc: '사용자를 만들고, 비활성화하고, 비밀번호를 초기화합니다.' },
  'role.manage':        { group: '관리',   label: '역할/권한 부여', desc: '사용자의 역할과 개별 권한을 바꿉니다.' },
  'settings.manage':    { group: '관리',   label: '시스템 설정 변경', desc: '워크스페이스 이름 같은 시스템 설정을 바꿉니다.' },
  'audit.view':         { group: '관리',   label: '감사 로그 조회', desc: '로그인, 권한 변경 같은 감사 로그를 봅니다.' },
};

export const ROLES = {
  admin:  { label: '관리자',   description: '모든 권한을 가집니다 (변경 불가).' },
  member: { label: '일반 사용자', description: '기본 협업 권한.' },
  guest:  { label: '게스트',   description: '읽기 위주, 제한된 권한.' },
};

export const DEFAULT_ROLE_PERMISSIONS = {
  member: ['issue.create', 'issue.edit', 'comment.create', 'project.create', 'message.post',
           'channel.create', 'dm.start', 'file.upload', 'user.view_directory'],
  guest:  ['comment.create', 'message.post', 'dm.start', 'user.view_directory'],
};

export function effectivePermissions(user) {
  if (!user) return new Set();
  if (user.role === 'admin') return new Set(Object.keys(PERMISSIONS));
  const set = new Set(db.all('SELECT permission FROM role_permissions WHERE role = ?', user.role).map(r => r.permission));
  for (const o of db.all('SELECT permission, granted FROM user_permissions WHERE user_id = ?', user.id)) {
    if (o.granted) set.add(o.permission); else set.delete(o.permission);
  }
  for (const p of set) if (!PERMISSIONS[p]) set.delete(p);
  return set;
}

export function can(user, perm) {
  return effectivePermissions(user).has(perm);
}

// ---- project-level access
export function projectRole(user, projectId) {
  const r = db.get('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?', projectId, user.id);
  return r ? r.role : null;
}

export function projectAccess(user, project) {
  if (!project) return { read: false, write: false, manage: false };
  const perms = effectivePermissions(user);
  const role = projectRole(user, project.id);
  const manageAll = perms.has('project.manage_all');
  const read = manageAll || project.visibility === 'public' || !!role;
  const manage = manageAll || role === 'lead' || project.lead_id === user.id;
  // Non-members may contribute to public projects; viewers may not.
  const write = read && role !== 'viewer' && (manage || role === 'member' || project.visibility === 'public');
  return { read, write, manage, role };
}

// ---- channel-level access
export function channelAccess(user, channel) {
  if (!channel) return { read: false, write: false, manage: false, member: false };
  const m = db.get('SELECT role FROM channel_members WHERE channel_id = ? AND user_id = ?', channel.id, user.id);
  const perms = effectivePermissions(user);
  const manageAll = perms.has('channel.manage_all');
  const read = !!m || channel.type === 'public' || (manageAll && channel.type !== 'dm');
  const write = read && !channel.archived && perms.has('message.post') && (!!m || channel.type === 'public');
  const manage = channel.type !== 'dm' && (manageAll || m?.role === 'owner');
  return { read, write, manage, member: !!m };
}
