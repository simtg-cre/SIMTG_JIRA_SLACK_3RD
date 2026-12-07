import { Router } from 'express';
import { h, fail, requirePerm, audit } from '../auth.js';
import { listSlackChannels, setSlackImport, setSlackScope, setPollMinutes, syncAll, lastRunAt, pollMinutes } from '../slack.js';
import { searchJiraProjects, setJiraProject } from '../jira.js';

// Settings > Slack 채널 / Jira 프로젝트: which outside channels and projects are brought in.
const r = Router();

// ---------------------------------------------------------------- Jira projects (Settings > Jira 프로젝트)
r.get('/jira/projects', requirePerm('settings.manage'), h(async (req, res) => {
  res.json(await searchJiraProjects(String(req.query.q || '')));
}));

r.put('/jira/projects/:jid', requirePerm('settings.manage'), h(async (req, res) => {
  const jid = String(req.params.jid);
  if (!/^\d+$/.test(jid)) fail(400, '잘못된 Jira 프로젝트입니다.');
  const enabled = !!req.body?.enabled;
  const out = await setJiraProject(jid, enabled, req.user.id);
  audit(req, enabled ? 'jira.project_on' : 'jira.project_off', jid, out);
  res.json(out);
}));

// ---------------------------------------------------------------- Slack channel import (Settings > Slack 채널)
r.get('/slack/channels', requirePerm('settings.manage'), h(async (req, res) => {
  res.json(await listSlackChannels());
}));

r.put('/slack/channels/:sid', requirePerm('settings.manage'), h(async (req, res) => {
  const sid = String(req.params.sid);
  if (!/^[CG][A-Z0-9]+$/.test(sid)) fail(400, '잘못된 Slack 채널입니다.');
  if (req.body?.scope !== undefined) {
    const out = setSlackScope(sid, String(req.body.scope));
    audit(req, 'slack.scope', sid, out);
    return res.json(out);
  }
  const enabled = !!req.body?.enabled;
  const out = await setSlackImport(sid, enabled, req.user.id);
  audit(req, enabled ? 'slack.import_on' : 'slack.import_off', sid, out);
  res.json(out);
}));

r.put('/slack/settings', requirePerm('settings.manage'), h((req, res) => {
  setPollMinutes(Number(req.body?.poll_minutes));
  audit(req, 'slack.poll', '', { poll_minutes: pollMinutes() });
  res.json({ poll_minutes: pollMinutes() });
}));

r.post('/slack/sync', requirePerm('settings.manage'), h(async (req, res) => {
  const added = await syncAll();
  res.json({ added, last_run_at: lastRunAt() });
}));

export default r;
