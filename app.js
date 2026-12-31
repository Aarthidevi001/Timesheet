(() => {
'use strict';

const config = window.APP_CONFIG || {};
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const selected = (a, b) => a === b ? ' selected' : '';
const checked = a => a ? ' checked' : '';
const byId = (rows, id) => rows.find(row => row.id === id);
const numeric = value => Number(value || 0);
const fmt = value => numeric(value).toLocaleString(undefined, {maximumFractionDigits: 2});
const pad = value => String(value).padStart(2, '0');
const dateKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const local = day => new Date(`${day}T12:00:00`);
const dateLabel = day => local(day).toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'});
const time = stamp => (stamp || '').slice(11, 16);
const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const hhmm = total => `${pad(Math.floor(total / 60) % 24)}:${pad(total % 60)}`;
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const asMinutes = hours => Math.round(Number(hours) * 60);
const inputHours = hours => Number(Number(hours).toFixed(4));

function dates(from, to, limit = Infinity) {
  const result = [];
  for (const day = local(from); day <= local(to) && result.length < limit; day.setDate(day.getDate() + 1)) result.push(dateKey(day));
  return result;
}
function week(offset = 0) {
  const day = new Date();
  day.setDate(day.getDate() - (day.getDay() + 6) % 7 + offset * 7);
  const first = dateKey(day);
  day.setDate(day.getDate() + 6);
  return dates(first, dateKey(day));
}
function month() {
  const now = new Date();
  return [dateKey(new Date(now.getFullYear(), now.getMonth(), 1)), dateKey(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
}
function options(rows, value, label = row => row.name, key = row => row.id) {
  return rows.map(row => `<option value="${esc(key(row))}"${selected(String(key(row)), String(value))}>${esc(label(row))}</option>`).join('');
}
function peopleOptions(rows, value) {
  return options(rows, value, row => row.full_name);
}
const withCurrent = (rows, id) => rows.filter(row => row.active || row.id === id);
const listLabel = row => [row.code, row.name].filter(Boolean).join(' · ');
const field = (label, html) => `<label class="field"><span>${esc(label)}</span>${html.replace(/^<(input|select)/, `<$1 aria-label="${esc(label)}"`)}</label>`;
function input(name, value = '', type = 'text', attrs = '') {
  return `<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}>`;
}
function select(name, content, attrs = '') {
  return `<select name="${name}" ${attrs}>${content}</select>`;
}
function statusTag(status) {
  return `<span class="status status-${esc(status.toLowerCase().split(' ')[0])}">${esc(status)}</span>`;
}
function table(headings, rows) {
  return `<div class="tw"><table><thead><tr>${headings.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}
function cleanMessage(error) { return error?.message || String(error); }
function isSessionMissing(error) { return error?.name === 'AuthSessionMissingError' || /auth session missing/i.test(error?.message || ''); }
function ok(result) { if (result.error) throw result.error; return result.data; }

if (!config.SUPABASE_URL || !config.SUPABASE_ANON_KEY || !window.supabase) {
  $('main').innerHTML = '<div class="card"><h2>Setup needed</h2><p>Check the Supabase settings in config.js and reload.</p></div>';
  return;
}
$('co').textContent = config.COMPANY_NAME || $('co').textContent;
$('tag').textContent = config.TAGLINE || '';
const authRedirect = new URLSearchParams(location.hash.slice(1));
const queryRedirect = new URLSearchParams(location.search);
const sb = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY);
const initialRange = month();
const state = {
  me: null, user: null, data: null, tab: 'shifts', setup: 'people', week: 0, day: null, shift: null,
  authMessage: authRedirect.has('error') || queryRedirect.has('error') ? 'This password link is invalid or expired. Ask your administrator for a new link.' : '',
  recovery: false, decision: null, notifications: false, auditCount: 50,
  leaveDraft: null, report: {from: initialRange[0], to: initialRange[1], employee: '', team: '', activity: '', client: '', project: ''},
};
const isAdmin = () => state.me?.role === 'admin';
const rpc = async (name, args = {}) => ok(await sb.rpc(name, args));
const person = id => byId(state.data.profiles, id);
const personName = id => person(id)?.full_name || 'Former employee';
const eligible = profile => profile.active && !profile.activation_required;
let loadVersion = 0;

async function rows(query, limit = Infinity) {
  const result = [];
  while (result.length < limit) {
    const start = result.length;
    const size = Math.min(500,limit-start);
    const page = ok(await query().range(start, start + size - 1));
    result.push(...page);
    if (page.length < size) break;
  }
  return result;
}
const list = (name, order = 'id') => rows(() => sb.from(name).select('*').order(order));
async function callAccount(body) {
  const response = await sb.functions.invoke('admin-users', {body});
  if (response.error) {
    const payload = await response.error.context?.json?.().catch(() => null);
    throw new Error(payload?.error || response.error.message);
  }
  return response.data;
}

async function load() {
  const version = ++loadVersion;
  const activeWeek = week(state.week);
  const {from, to} = state.report;
  const prev = local(from);
  prev.setDate(prev.getDate() - 1);
  const ranges = `and(work_date.gte.${dateKey(prev)},work_date.lte.${to}),and(work_date.gte.${activeWeek[0]},work_date.lte.${activeWeek[6]})`;
  const calendar = name => rows(() => sb.from(name).select('*').or(ranges).order('id'));
  const sources = {
    profiles: list('profiles'), teams: list('teams'), projects: list('projects'), categories: list('employee_categories'),
    codes: list('activity_codes'), templates: list('shifts'), templateActivities: list('shift_activities'),
    mappings: rows(() => sb.from('team_activity_codes').select('*').order('team_id').order('activity_code_id')),
    entries: calendar('shift_entries'), activities: calendar('work_activities'),
    daysOff: rows(() => sb.from('roster').select('user_id,work_date').eq('is_off', true).or(ranges).order('user_id').order('work_date')),
    leaveTypes: list('leave_types'), leaveYears: list('leave_years', 'year'), entitlements: list('leave_entitlements'),
    leaves: list('leaves'), segments: list('leave_segments'),
    notices: rows(() => sb.from('notifications').select('*').order('created_at', {ascending: false}).order('id')),
    policies: isAdmin() ? list('leave_policies') : [],
  };
  if (isAdmin() && state.tab === 'setup' && state.setup === 'audit') {
    sources.audit = rows(() => sb.from('audit_log').select('*').order('id', {ascending: false}),state.auditCount);
  }
  const entries = await Promise.all(Object.entries(sources).map(async ([key, promise]) => [key, await promise]));
  if (version !== loadVersion || !state.user) return false;
  const data = Object.fromEntries(entries);
  for (const name of ['teams','projects','categories','profiles','templates']) {
    data[name].sort((a, b) => (a.full_name || a.name).localeCompare(b.full_name || b.name));
  }
  data.codes.sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code));
  data.leaveTypes.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  data.leaves.sort((a, b) => b.created_at.localeCompare(a.created_at));
  data.segments.sort((a, b) => a.work_date.localeCompare(b.work_date));
  data.leavesById = new Map(data.leaves.map(r => [r.id, r]));
  data.activitiesByShift = groupBy(data.activities, row => row.shift_entry_id);
  data.segmentsByRequest = groupBy(data.segments, row => row.leave_id);
  data.segmentsByDay = groupBy(data.segments, row => `${row.user_id}|${row.work_date}`);
  data.shiftsByDay = groupBy(data.entries, row => `${row.user_id}|${row.work_date}`);
  state.data = data;
  state.me = person(state.user.id) || state.me;
  return true;
}
function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const name = key(row);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return groups;
}
async function refresh() {
  if (await load()) repaint();
}
function showMessage(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').className = message ? `feedback${error ? ' bad' : ''}` : 'feedback';
}

function authView() {
  const msg = `<p class="msg ${state.authMessage ? 'bad' : ''}" role="status">${esc(state.authMessage)}</p>`;
  if (state.me && !state.me.active) return '<div class="card auth"><h2>Account inactive</h2><p>Contact your administrator.</p></div>';
  if (state.user && (state.recovery || state.me?.activation_required)) {
    return `<form class="card auth" data-form="password"><h2>Set your password</h2>
      <p class="mut">Use at least 12 characters, including uppercase and lowercase letters, a number and a symbol.</p>
      ${field('New password', input('password', '', 'password', 'required autocomplete="new-password" minlength="12"'))}
      ${field('Confirm password', input('confirmation', '', 'password', 'required autocomplete="new-password"'))}
      <button class="btn">Save password</button>${msg}</form>`;
  }
  return `<form class="card auth" data-form="signin"><h2>Sign in</h2>
    ${field('Official email', input('email', '', 'email', 'required autocomplete="username"'))}
    ${field('Password', input('password', '', 'password', 'required autocomplete="current-password"'))}
    <div class="row"><button class="btn">Sign in</button>
    ${config.MICROSOFT_LOGIN ? '<button class="btn ghost" type="button" data-action="microsoft">Sign in with Microsoft</button>' : ''}</div>
    <p class="mut">Contact your administrator for an account or a new password link.</p>${msg}</form>`;
}
function render() {
  const who = $('who');
  who.innerHTML = state.user ? `${esc(state.me?.full_name || '')} <button class="btn ghost sm" data-action="signout">Sign out</button>` : '';
  $('nav').innerHTML = '';
  if (!state.user || state.recovery || state.me?.activation_required || (state.me && !state.me.active)) {
    $('main').innerHTML = authView();
    return;
  }
  if (!state.data || !state.me) { $('main').innerHTML = '<p class="empty">Loading your timesheet…</p>'; return; }
  const tabList = [['shifts','Shifts'],['leave','Leave'],['report','Timesheet Reports'],['dashboard','Dashboard']];
  if (isAdmin()) tabList.push(['setup','Team & setup']);
  if (!isAdmin() && state.tab === 'setup') state.tab = 'shifts';
  $('nav').innerHTML = tabList.map(([id, label]) => `<button data-tab="${id}"${state.tab === id ? ' aria-current="page"' : ''}>${label}</button>`).join('');
  const unread = state.data.notices.filter(row => !row.read_at).length;
  who.insertAdjacentHTML('afterbegin', `<button class="btn ghost sm" data-action="notifications" aria-expanded="${state.notifications}">Notifications${unread ? ` (${unread})` : ''}</button> `);
  $('main').innerHTML = (state.notifications ? notificationView() : '') +
    ({shifts: shiftsView, leave: leaveView, report: () => reportView(false), dashboard: () => reportView(true), setup: setupView})[state.tab]();
}

function notificationView() {
  const latest = state.data.notices.slice(0, 25);
  return `<section class="card"><div class="section-heading"><h2>Notifications</h2>
    ${latest.some(row => !row.read_at) ? '<button class="btn ghost sm" data-action="read-notices">Mark all read</button>' : ''}</div>
    ${latest.length ? `<ul class="notice-list">${latest.map(row => `<li><span>${row.read_at ? '' : '<strong>Unread</strong> · '}${esc(row.message)}</span><time>${esc(new Date(row.created_at).toLocaleString())}</time></li>`).join('')}</ul>` : '<p class="empty">No notifications yet.</p>'}</section>`;
}
function dayShifts(uid, day) {
  return [...(state.data.shiftsByDay.get(`${uid}|${day}`) || [])].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}
function timeOffOn(uid, day) {
  return (state.data.segmentsByDay.get(`${uid}|${day}`) || []).map(segment => ({segment, request: state.data.leavesById.get(segment.leave_id)}))
    .filter(({request}) => request);
}
function offOn(uid, day) {
  return state.data.daysOff.some(row => row.user_id === uid && row.work_date === day);
}
function templateFor(profile) {
  const template = byId(state.data.templates, profile.shift_id);
  return template?.start_time < template?.end_time ? template : null;
}
function standardTime(profile) {
  const template = templateFor(profile);
  return {start: (template?.start_time || profile.work_start).slice(0, 5), end: (template?.end_time || profile.work_end).slice(0, 5)};
}
function rangeLabel(start, end) {
  return `${time(start)}–${time(end)}${start.slice(0, 10) !== end.slice(0, 10) ? ' (+1 day)' : ''}`;
}
function leaveLabel(request) { return request.type_name || 'Leave'; }
function segmentHours(segment, request) {
  return request.status === 'Approved' ? segment.approved_hours : segment.requested_hours;
}
function timeOffRange(segment, request) {
  if (request.status === 'Approved' && !numeric(segment.approved_hours)) return 'No hours approved for this date';
  const end = request.status === 'Approved' ? segment.ends_at :
    new Date(Date.parse(segment.starts_at + 'Z') + numeric(segment.requested_hours) * 3600000).toISOString();
  return rangeLabel(segment.starts_at,end);
}
function cell(profile, day) {
  const shifts = dayShifts(profile.id, day);
  const off = offOn(profile.id, day);
  const template = templateFor(profile);
  const workingDay = profile.work_days.includes(local(day).getDay() || 7);
  const leaves = timeOffOn(profile.id, day);
  const planned = template && workingDay && !off && !leaves.some(({request}) => ['Pending','Approved'].includes(request.status));
  const info = [
    ...shifts.map(row => `<span class="shift-slot"><b>${esc(row.label)}</b> ${rangeLabel(row.starts_at,row.ends_at)}</span>`),
    ...leaves.map(({segment,request}) => `<span>${statusTag(request.status)} <small>${esc(leaveLabel(request))} · ${fmt(segmentHours(segment,request))}h</small></span>`),
  ].join('');
  const fallback = off ? 'Off' : planned ? `<span class="mut">Planned ${template.start_time.slice(0,5)}–${template.end_time.slice(0,5)}</span>` : '+ Add shift';
  return `<button class="day-cell${state.day?.uid === profile.id && state.day.day === day ? ' editing' : ''}" data-open-day="${profile.id}|${day}"
    aria-label="${esc(profile.full_name)} · ${dateLabel(day)}${shifts.length ? ` · ${shifts.length} shifts` : ''}">
    ${info || fallback}${shifts.length > 1 ? `<small>${shifts.length} shifts</small>` : ''}</button>`;
}
function shiftsView() {
  const days = week(state.week);
  const people = isAdmin() ? state.data.profiles.filter(profile => profile.active) : [state.me];
  const body = people.map(profile => `<tr><th scope="row">${esc(profile.full_name)}</th>${days.map(day => `<td>${cell(profile,day)}</td>`).join('')}</tr>`).join('');
  return `<div class="row week-nav"><button class="btn ghost sm" data-week="-1">Previous week</button><h1>${dateLabel(days[0])} – ${dateLabel(days[6])}</h1>
    <button class="btn ghost sm" data-week="1">Next week</button></div>
    <section class="card roster-table">${table(['Employee', ...days.map(dateLabel)], body)}</section>${dayView()}`;
}
function dayView() {
  if (!state.day) return '';
  const {uid, day} = state.day;
  const profile = person(uid);
  if (!profile) return '';
  const entries = dayShifts(uid, day);
  const off = offOn(uid,day);
  const locked = !eligible(profile);
  const timeOff = timeOffOn(uid, day).map(({segment,request}) => `<li>${statusTag(request.status)}
    <b>${esc(leaveLabel(request))}</b> · ${timeOffRange(segment,request)} · ${fmt(segmentHours(segment,request))}h
    <p>${esc(request.reason || '')}${request.note ? ` · ${esc(request.note)}` : ''}${request.admin_comment ? ` · ${esc(request.admin_comment)}` : ''}</p></li>`).join('');
  return `<section class="card" id="day-editor"><div class="section-heading"><h2>${esc(profile.full_name)} · ${dateLabel(day)}</h2>
    <button class="btn ghost sm" data-action="close-day">Close</button></div>
    ${timeOff ? `<ul class="notice-list">${timeOff}</ul>` : ''}
    ${entries.length ? `<div class="shift-list">${entries.map(entry => {
      const acts = [...(state.data.activitiesByShift.get(entry.id) || [])].sort((a,b) => a.starts_at.localeCompare(b.starts_at));
      const overnight = entry.ends_at.slice(0,10) !== entry.work_date;
      return `<article class="shift-summary"><div class="section-heading"><b>${esc(entry.label)} · ${rangeLabel(entry.starts_at,entry.ends_at)}</b>
        ${!locked ? `<div class="row">${overnight ? '' : `<button class="btn ghost sm" data-edit-shift="${entry.id}">Edit</button>`}
          <button class="btn ghost sm" data-delete-shift="${entry.id}">Remove</button></div>` : ''}</div>
        <div class="mut">${esc([entry.team_name, entry.notes].filter(Boolean).join(' · '))}</div>
        ${acts.length ? `<ul>${acts.map(act => `<li>${esc(listLabel(act))}${act.project_code ? ` · ${esc(act.project_code)}` : ''} · ${rangeLabel(act.starts_at,act.ends_at)} ${act.notes ? `· ${esc(act.notes)}` : ''}</li>`).join('')}</ul>` : '<p class="mut">No activity hours recorded.</p>'}
        </article>`;
    }).join('')}</div>` : `<p class="mut">${off ? 'This date is marked off.' : 'No recorded shifts for this date.'}</p>`}
    ${locked ? '<p class="mut">Account activation is pending.</p>' : `<div class="row"><button class="btn" data-action="new-shift">+ Add shift</button>
      ${entries.length ? '' : `<button class="btn ghost" data-action="toggle-off">${off ? 'Remove off day' : 'Mark off'}</button>`}</div>`}
    ${state.shift ? shiftForm() : ''}</section>`;
}
function activityOptions(teamId, historicalId) {
  const allowed = new Set(state.data.mappings.filter(row => row.team_id === teamId).map(row => row.activity_code_id));
  return state.data.codes.filter(code => (code.active && (code.common || allowed.has(code.id))) || code.id === historicalId);
}
function newShift(entry) {
  const profile = person(state.day.uid);
  const base = standardTime(profile);
  const template = templateFor(profile);
  state.shift = entry ? {
    id: entry.id, revision: entry.revision, start: time(entry.starts_at), end: time(entry.ends_at), template: entry.template_id || '',
    team: entry.team_id || '', notes: entry.notes,
    override: entry.overlap_reason || '', items: (state.data.activitiesByShift.get(entry.id) || []).map(row => ({
      id: row.id, code_id: row.activity_code_id || '', st: time(row.starts_at), en: time(row.ends_at),
      note: row.notes, project: row.project_id || '', historical: row.activity_code_id, label: listLabel(row),
    })),
  } : {id: null, revision: null, ...base, template: template?.id || '', team: profile.team_id || '', notes: '', override: '', items: []};
}
function shiftForm() {
  const draft = state.shift;
  const existing = byId(state.data.entries,draft.id);
  draft.items.sort((a,b) => minutes(a.st) - minutes(b.st));
  const detail = draft.items.map((item, index) => {
    const history = draft.team === existing?.team_id ? item.historical : null;
    const items = activityOptions(draft.team, history);
    const label = row => row.id === history && item.label ? item.label : listLabel(row);
    const legacy = !item.code_id && item.id && draft.team === existing?.team_id;
    return `<div class="activity-edit" data-activity-row="${index}">
      ${field('Activity code', select('code', `<option value="">${legacy ? esc(item.label) : 'Choose activity'}</option>${options(items,item.code_id,label)}`, legacy ? '' : 'required'))}
      ${field('Task Code', select('activity_project', `<option value="">Choose project</option>${options(withCurrent(state.data.projects,item.project),item.project,
        row => `${listLabel(row)} · ${row.client}`)}`))}
      ${field('Start', input('activity_start',item.st,'time','required data-activity-start'))}
      ${field('End', `<span class="time-wrap">${input('activity_end',item.en,'time','required data-time-end aria-label="End"')}<ul class="time-options" hidden></ul></span>`)}
      ${field('Notes',input('activity_note',item.note))}<button class="btn ghost sm" type="button" data-remove-activity="${index}">Remove</button></div>`;
  }).join('');
  return `<form class="editor" data-form="shift"><div class="section-heading"><h3>${draft.id ? 'Edit shift' : 'Add shift'}</h3><button class="btn ghost sm" type="button" data-action="close-shift">Cancel</button></div>
    <div class="form-grid">${field('Template', select('template', `<option value="">Custom</option>${options(state.data.templates.filter(row => row.start_time < row.end_time || row.id === existing?.template_id),draft.template)}`, 'data-shift-field'))}
    ${field('Start', input('start', draft.start,'time','required data-shift-field'))}
    ${field('End', input('end', draft.end,'time','required data-shift-field'))}
    ${field('Team / vertical', select('team', `<option value="">Choose team</option>${options(withCurrent(state.data.teams,existing?.team_id),draft.team,listLabel)}`, 'data-shift-field'))}
    ${field('Shift notes', input('notes',draft.notes))}
    ${isAdmin() ? field('Overlap override reason', input('override',draft.override)) : ''}</div>
    <div class="section-heading"><h3>Activities</h3><div class="row"><button class="btn ghost sm" type="button" data-action="new-activity">+ Add activity</button>
    ${draft.template ? '<button class="btn ghost sm" type="button" data-action="template-activities">Use template activities</button>' : ''}</div></div>
    ${detail || '<p class="mut">No activities added.</p>'}<p class="mut" id="shift-allocation"></p>
    <button class="btn">Save shift</button></form>`;
}
function readShift(form) {
  const values = new FormData(form);
  const draft = state.shift;
  for (const key of ['start','end','template','team','notes','override']) draft[key] = values.get(key) || '';
  draft.items = [...form.querySelectorAll('[data-activity-row]')].map((row, i) => ({
    ...draft.items[i], code_id: row.querySelector('[name="code"]').value,
    project: row.querySelector('[name="activity_project"]').value,
    st: row.querySelector('[name="activity_start"]').value, en: row.querySelector('[name="activity_end"]').value,
    note: row.querySelector('[name="activity_note"]').value,
  }));
}
function shiftAllocation() {
  const label = $('shift-allocation');
  if (!label) return;
  const draft = state.shift;
  const scheduled = (minutes(draft.end) - minutes(draft.start)) / 60;
  const allocated = draft.items.reduce((total, item) => total + Math.max(0,minutes(item.en) - minutes(item.st)) / 60,0);
  label.textContent = scheduled <= 0 ? 'End time must be later than start time.' :
    `${fmt(allocated)} of ${fmt(scheduled)} hours allocated${scheduled > allocated ? ` · ${fmt(scheduled - allocated)}h unallocated` : ''}.`;
}

function makeLeaveDraft() {
  const today = dateKey(new Date());
  return {kind: 'Leave', from: today, to: today, leave_type: '', reason: '', note: '', segments: {}};
}
function yearOn(day) {
  return state.data.leaveYears.find(row => row.starts_on <= day && day <= row.ends_on);
}
function balanceRows(uid, day) {
  const year = yearOn(day);
  if (!year) return [];
  const recent = new Map();
  state.data.entitlements.filter(row => row.user_id === uid && row.year === year.year && row.effective_on <= day)
    .sort((a,b) => a.effective_on.localeCompare(b.effective_on) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .forEach(row => recent.set(row.leave_type_id,row));
  const totals = new Map();
  state.data.segments.filter(row => row.user_id === uid && row.year === year.year).forEach(segment => {
    const request = state.data.leavesById.get(segment.leave_id);
    if (!request || !['Pending','Approved'].includes(request.status)) return;
    const total = totals.get(request.leave_type_id) || {used: 0, pending: 0};
    if (request.status === 'Approved') total.used += numeric(segment.approved_hours);
    else total.pending += numeric(segment.requested_hours);
    totals.set(request.leave_type_id,total);
  });
  return state.data.leaveTypes.filter(type => recent.has(type.id)).map(type => {
    const entitlement = recent.get(type.id);
    const {used,pending} = totals.get(type.id) || {used: 0,pending: 0};
    const remaining = entitlement.hours == null ? null : numeric(entitlement.hours) - used;
    return {...type, remaining, pending, used, year: year.year};
  });
}
function requestTotals(id) {
  return (state.data.segmentsByRequest.get(id) || []).reduce((sum, segment) => ({
    requested: sum.requested + numeric(segment.requested_hours), approved: sum.approved + numeric(segment.approved_hours),
  }), {requested: 0, approved: 0});
}
function requestDates(draft) {
  const days = dates(draft.from,draft.kind === 'Permission' ? draft.from : draft.to,367);
  if (!days.length || days.length > 366) return {days:[],invalid:true};
  const working = days.filter(day => state.me.work_days.includes(local(day).getDay() || 7) && !offOn(state.me.id,day));
  return {days:working,skipped:days.length-working.length};
}
function leaveView() {
  const draft = state.leaveDraft ||= makeLeaveDraft();
  const balance = balanceRows(state.me.id,draft.from);
  const types = balance.filter(row => row.active);
  const range = requestDates(draft);
  const hours = state.me.daily_hours;
  const working = standardTime(state.me);
  const segmentFields = range.days.length ? range.days.map(day => {
    const segment = draft.segments[day] || {st: working.start, hours: draft.kind === 'Permission' ? 1 : Math.min(hours,(minutes(working.end)-minutes(working.start))/60)};
    return `<div class="segment-edit" data-segment-day="${day}"><b>${dateLabel(day)} ${day.slice(0,4)}</b>
      ${field('Start',input('segment_start',segment.st,'time','required'))}
      ${field('Hours',input('segment_hours',segment.hours,'number',`required min="0.0166" max="${hours}" step="any"`))}</div>`;
  }).join('') : `<p class="bad">${range.invalid ? 'Choose a date range of up to 366 days.' : 'There are no working dates in this request.'}</p>`;
  const shownBalance = balance.map(row => `<li><b>${esc(row.name)}</b><span>${row.remaining == null ? 'Unlimited' : `${fmt(row.remaining)}h available`}
    ${row.pending ? ` · ${fmt(row.pending)}h on hold` : ''} · ${fmt(row.used)}h approved</span></li>`).join('');
  const requests = state.data.leaves.map(request => {
    const totals = requestTotals(request.id);
    const actionable = isAdmin() && request.status === 'Pending';
    const correctable = isAdmin() && request.status === 'Approved';
    const cancellable = (isAdmin() || request.user_id === state.me.id) && ['Pending','Correction requested'].includes(request.status);
    return `<tr><td>${esc(personName(request.user_id))}</td><td>${esc(request.from_date)}${request.from_date !== request.to_date ? ` – ${esc(request.to_date)}` : ''}</td>
      <td>${esc(leaveLabel(request))}</td><td>${fmt(totals.requested)}h</td><td>${fmt(request.status === 'Approved' ? totals.approved : 0)}h</td>
      <td>${esc(request.reason || '')}${request.note ? `<div class="mut">${esc(request.note)}</div>` : ''}</td>
      <td>${esc(new Date(request.created_at).toLocaleDateString())}</td>
      <td>${statusTag(request.status)}${request.admin_comment ? `<div class="mut">${esc(request.admin_comment)}</div>` : ''}</td>
      <td>${actionable || correctable ? `<button class="btn ghost sm" data-review="${request.id}">${correctable ? 'Adjust / cancel' : 'Review'}</button>` : ''}
      ${request.user_id === state.me.id && request.status === 'Correction requested' ? `<button class="btn ghost sm" data-revise="${request.id}">Revise</button>` : ''}
      ${cancellable ? `<button class="btn ghost sm" data-cancel-request="${request.id}">Cancel</button>` : ''}</td></tr>`;
  }).join('');
  return `<section class="card"><h2>Leave balances${yearOn(draft.from) ? ` · ${yearOn(draft.from).year}` : ''}</h2>
    ${shownBalance ? `<ul class="balance-list">${shownBalance}</ul>` : '<p class="mut">No entitlements are configured for your account on the selected date.</p>'}</section>
    <form class="card" data-form="leave"><h2>Request time off</h2><div class="form-grid">
      ${field('Request type', select('kind', options(['Leave','Permission'],draft.kind,
        row => row === 'Leave' ? 'Leave' : 'Hourly permission',row => row), 'data-leave-range'))}
      ${field(draft.kind === 'Permission' ? 'Date' : 'From',input('from',draft.from,'date','required data-leave-range'))}
      ${draft.kind === 'Leave' ? field('To',input('to',draft.to,'date',`required min="${esc(draft.from)}" data-leave-range`)) : ''}
      ${draft.kind === 'Leave' ? field('Leave type',select('leave_type',`<option value="">Choose type</option>${options(types,draft.leave_type,
        row => `${row.name} · ${row.remaining == null ? 'unlimited' : `${fmt(row.remaining)}h available`}${row.pending ? ` · ${fmt(row.pending)}h on hold` : ''}`)}`,'required')) : ''}
      ${field('Reason',input('reason',draft.reason,'text','required'))}${field('Optional note',input('note',draft.note))}</div>
      <div class="segment-list">${segmentFields}</div>${range.days.length && range.skipped ? `<p class="mut">${range.skipped} non-working date${range.skipped === 1 ? '' : 's'} skipped.</p>` : ''}
      <p class="mut" id="leave-total"></p><button class="btn"${range.days.length ? '' : ' disabled'}>Submit request</button></form>
    ${decisionView()}<section class="card"><h2>${isAdmin() ? 'All time-off requests' : 'My time-off requests'}</h2>
    ${requests ? table(['Employee','Dates','Type','Requested','Approved','Reason','Submitted','Status','Action'],requests) : '<p class="empty">No requests yet.</p>'}</section>`;
}
function readLeave(form) {
  const values = new FormData(form);
  const draft = state.leaveDraft;
  for (const key of ['kind','from','to','leave_type','reason','note']) {
    if (values.has(key)) draft[key] = values.get(key);
  }
  if (draft.to < draft.from) draft.to = draft.from;
  for (const row of form.querySelectorAll('[data-segment-day]')) draft.segments[row.dataset.segmentDay] = {
    st: row.querySelector('[name="segment_start"]').value,
    hours: row.querySelector('[name="segment_hours"]').value,
  };
}
function leaveTotal() {
  const label = $('leave-total');
  if (!label) return;
  const inputs = [...document.querySelectorAll('[data-form="leave"] [name="segment_hours"]')];
  label.textContent = `Total requested · ${fmt(inputs.reduce((sum, element) => sum + numeric(element.value),0))}h`;
}
function decisionView() {
  const request = state.data.leavesById.get(state.decision);
  if (!request) return '';
  const approved = request.status === 'Approved';
  const entries = state.data.segmentsByRequest.get(request.id) || [];
  return `<form class="card" data-form="decision" id="decision-editor">
    <div class="section-heading"><h2>${esc(personName(request.user_id))} · ${esc(leaveLabel(request))}</h2>
    <button type="button" class="btn ghost sm" data-action="close-decision">Close</button></div>
    <p>${esc(request.reason)} ${request.note ? `· ${esc(request.note)}` : ''}</p>
    <div class="segment-list">${entries.map(segment => {
      const available = approved ? segment.approved_hours : segment.requested_hours;
      return `<div class="segment-edit"><span>${segment.work_date} · starts ${time(segment.starts_at)} · ${fmt(available)}h ${approved ? 'approved' : 'requested'}</span>
        ${field('Hours to approve',input(segment.id,inputHours(available),'number','min="0" step="any"'))}</div>`;
    }).join('')}</div>
    ${field('Decision comment / reason',input('comment',''))}
    <div class="row"><button class="btn" name="decision" value="Approved">${approved ? 'Save adjusted hours' : 'Approve'}</button>
    ${approved ? '<button class="btn ghost" name="decision" value="Cancelled">Cancel approved request</button>' :
      '<button class="btn ghost" name="decision" value="Rejected">Reject</button><button class="btn ghost" name="decision" value="Correction requested">Request correction</button>'}</div></form>`;
}

const statusInput = value => select('active', options(['true','false'],String(value),row => row === 'true' ? 'Active' : 'Inactive',row => row));
function checkbox(name, value, caption) {
  return `<label class="check"><input type="checkbox" name="${name}"${checked(value)}>${caption}</label>`;
}
function setupView() {
  const sections = [['people','People'],['work','Teams, activities & projects'],['policy','Leave policy'],['templates','Shift templates'],['audit','Audit history']];
  return `<div class="row setup-nav">${sections.map(([id,label]) => `<button class="btn ${state.setup === id ? '' : 'ghost'} sm" data-setup="${id}">${label}</button>`).join('')}</div>
    ${({people:peopleSetup,work:workSetup,policy:policySetup,templates:templateSetup,audit:auditSetup})[state.setup]()}`;
}
function peopleSetup() {
  const data = state.data;
  const rows = data.profiles.map(profile => {
    const status = !profile.active ? 'Inactive' : profile.activation_required ? 'Awaiting activation' : 'Active';
    return `<details class="setup-item"><summary><b>${esc(profile.full_name)}</b><span>${esc(profile.email)} · ${esc(status)} · ${esc(byId(data.categories,profile.category_id)?.name)}</span></summary>
      <form data-form="person" data-id="${profile.id}"><div class="form-grid">
        ${field('Name', input('full_name',profile.full_name,'text','required'))}
        ${field('Role', select('role',options(['employee','admin'],profile.role,row => row === 'admin' ? 'Admin' : 'Employee',row => row)))}
        ${field('Category', select('category_id',options(withCurrent(data.categories,profile.category_id),profile.category_id),'required'))}
        ${field('Team', select('team_id',`<option value="">Unassigned</option>${options(withCurrent(data.teams,profile.team_id),profile.team_id,listLabel)}`))}
        ${field('Regular shift', select('shift_id',`<option value="">None</option>${options(data.templates,profile.shift_id)}`))}
        ${field('Account status',statusInput(profile.active))}
        ${field('Daily time-off limit (hours)', input('daily_hours',profile.daily_hours,'number','required min="0.0166" max="24" step="any"'))}
        ${field('Work starts', input('work_start',profile.work_start.slice(0,5),'time','required'))}
        ${field('Work ends', input('work_end',profile.work_end.slice(0,5),'time','required'))}
      </div><fieldset><legend>Working days</legend><div class="row">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((day,index) =>
        `<label class="check"><input type="checkbox" name="work_days" value="${index+1}"${checked(profile.work_days.includes(index+1))}>${day}</label>`).join('')}</div></fieldset>
      <p class="mut">An assigned same-day shift template supplies the regular working times.</p>
      <div class="row"><button class="btn sm">Save employee</button>
        ${profile.active ? `<button class="btn ghost sm" type="button" data-send-link="${profile.id}">${profile.activation_required ? 'Resend activation link' : 'Send password link'}</button>
        <button class="btn ghost sm" type="button" data-set-password="${profile.id}">Set temporary password</button>` : ''}
        ${profile.id === state.me.id ? '' : `<button class="btn ghost sm" type="button" data-delete-person="${profile.id}">Delete person</button>`}</div>
      <p class="${profile.activation_error ? 'bad' : 'mut'}">Email status · ${esc(profile.activation_delivery)}${profile.activation_error ? ` · ${esc(profile.activation_error)}` : ''}</p></form></details>`;
  }).join('');
  return `<form class="card" data-form="invite"><h2>Add person</h2><div class="form-grid">
    ${field('Full name',input('full_name','','text','required'))}
    ${field('Official email',input('email','','email','required'))}
    ${field('Role',select('role','<option value="employee">Employee</option><option value="admin">Admin</option>'))}
    ${field('Employee category',select('category_id',`<option value="">Choose category</option>${options(withCurrent(data.categories), '')}`,'required'))}
    ${field('Team',select('team_id',`<option value="">Unassigned</option>${options(withCurrent(data.teams),'',listLabel)}`))}
    ${field('Regular shift',select('shift_id',`<option value="">None</option>${options(data.templates.filter(row => row.start_time < row.end_time),'')}`))}
    </div><button class="btn">Create account and email link</button></form>
    <section class="card"><h2>Team members</h2>${rows || '<p class="empty">No people.</p>'}</section>`;
}
function configList(title, form, items, fields) {
  return `<section class="card"><h2>${title}</h2>
    <form class="setup-add" data-form="${form}"><div class="form-grid">${fields({active: true})}</div><button class="btn sm">Add</button></form>
    ${items.map(row => `<details class="setup-item"><summary><b>${esc(listLabel(row))}</b><span>${row.active ? 'Active' : 'Inactive'}</span></summary>
      <form data-form="${form}" data-id="${row.id}"><div class="form-grid">${fields(row)}</div><button class="btn sm">Save</button>
      <button class="btn ghost sm" type="button" data-delete-config="${form}|${row.id}">Delete</button></form></details>`).join('')}</section>`;
}
function workSetup() {
  const data = state.data;
  const name = row => field('Name',input('name',row.name,'text','required'));
  const code = (row, required = true) => field('Code',input('code',row.code,'text',required ? 'required' : ''));
  const status = row => row.id ? field('Status',statusInput(row.active)) : '';
  return configList('Teams / verticals','team',data.teams,row => name(row) + code(row,false) +
    field('Project selection',select('project_rule',options(['optional','required','hidden'],row.project_rule || 'optional',value => value,value => value))) + status(row)) +
    configList('Activity codes','code',data.codes,row => name(row) + code(row) +
      field('Color',input('color',/^#[0-9a-f]{6}$/i.test(row.color) ? row.color : '#2f6b3e','color')) +
      checkbox('paid',row.paid ?? true,'Counts as worked time') + checkbox('common',row.common ?? true,'Common to all teams') + status(row)) +
    configList('Task Codes','project',data.projects,row => name(row) + code(row) +
      field('Client name',input('client',row.client,'text','required')) + status(row)) +
    `<section class="card"><h2>Team activity mapping</h2>
      <form class="setup-add" data-form="mapping"><div class="form-grid">
        ${field('Team',select('team_id',options(withCurrent(data.teams),'',listLabel),'required'))}
        ${field('Activity code',select('activity_code_id',options(withCurrent(data.codes),'',listLabel),'required'))}
      </div><button class="btn sm">Add mapping</button></form>
      ${data.mappings.length ? table(['Team','Activity','Action'],data.mappings.map(row =>
        `<tr><td>${esc(byId(data.teams,row.team_id)?.name)}</td><td>${esc(listLabel(byId(data.codes,row.activity_code_id)))}</td>
          <td><button class="btn ghost sm" data-remove-mapping="${row.team_id}|${row.activity_code_id}">Remove</button></td></tr>`).join('')) :
        '<p class="mut">Only common codes are available until mappings are added.</p>'}</section>`;
}
// Today when it falls inside the leave year, otherwise the year's first day.
function effectiveDefault(year) {
  const today = dateKey(new Date());
  return !year || (year.starts_on <= today && today <= year.ends_on) ? today : year.starts_on;
}
function policySetup() {
  const data = state.data;
  const name = row => field('Name',input('name',row.name,'text','required'));
  const status = row => row.id ? field('Status',statusInput(row.active)) : '';
  const year = yearOn(dateKey(new Date())) || data.leaveYears[0];
  const yearOptions = options(data.leaveYears,year?.year,row => `${row.year} · ${row.starts_on} to ${row.ends_on}`,row => row.year);
  const types = options(withCurrent(data.leaveTypes),'');
  const dateFields = field('Leave year',select('year',yearOptions,'required data-effective-year')) +
    field('Effective date',input('effective',effectiveDefault(year),'date',
      `required${year ? ` min="${year.starts_on}" max="${year.ends_on}"` : ''}`));
  const hours = field('Annual hours',input('hours','','number','min="0" step="any"')) +
    checkbox('unlimited',false,'Unlimited leave');
  return configList('Employee categories','category',data.categories,row => name(row) + status(row)) +
    configList('Leave types','leave-type',data.leaveTypes,row => name(row) + checkbox('paid',row.paid ?? true,'Paid leave') + status(row)) +
    `<section class="card"><h2>Leave years</h2>
      <form class="setup-add" data-form="leave-year"><div class="form-grid">
      ${field('Year label',input('year','','number','required min="1900" max="9998"'))}
      ${field('Start date',input('starts_on','','date','required'))}${field('End date',input('ends_on','','date','required'))}
      </div><button class="btn sm">Add leave year</button></form>
      ${data.leaveYears.map(row => `<details class="setup-item"><summary><b>${row.year}</b><span>${row.starts_on} to ${row.ends_on}</span></summary>
        <form data-form="leave-year" data-id="${row.year}"><div class="form-grid">${field('Start date',input('starts_on',row.starts_on,'date','required'))}
        ${field('End date',input('ends_on',row.ends_on,'date','required'))}</div><button class="btn sm">Save dates</button>
        <button class="btn ghost sm" type="button" data-delete-config="leave-year|${row.year}">Delete</button></form></details>`).join('')}</section>
    <form class="card" data-form="policy"><h2>Category entitlement</h2><div class="form-grid">
      ${field('Employee category',select('category_id',options(withCurrent(data.categories),''),'required data-policy-category'))}
      ${field('Leave type',select('leave_type_id',types,'required'))}${dateFields}${hours}
      ${field('Applies to',select('scope','<option value="">Choose who this applies to</option><option value="new">New employees only</option><option value="all">New and current employees in this category</option><option value="selected">New and selected current employees</option>','required data-policy-scope'))}
      <div id="policy-people" hidden></div></div><p class="mut">Individual overrides are preserved when applying category policies.</p>
      <button class="btn">Save policy version</button></form>
    <form class="card" data-form="override"><h2>Employee entitlement override</h2><div class="form-grid">
      ${field('Employee',select('user_id',peopleOptions(withCurrent(data.profiles),''),'required'))}
      ${field('Leave type',select('leave_type_id',types,'required'))}${dateFields}${hours}</div>
      <button class="btn">Save override</button></form>
    <section class="card"><h2>Policy history</h2>${data.policies.length ? table(['Category','Leave type','Year','Effective','Hours','Scope','Changed by','Recorded'],
      [...data.policies].sort((a,b) => b.created_at.localeCompare(a.created_at)).map(row =>
        `<tr><td>${esc(byId(data.categories,row.category_id)?.name)}</td><td>${esc(byId(data.leaveTypes,row.leave_type_id)?.name)}</td>
        <td>${row.year}</td><td>${row.effective_on}</td><td>${row.hours == null ? 'Unlimited' : fmt(row.hours)}</td>
        <td>${esc(row.scope === 'new' ? 'New' : row.scope === 'all' ? 'New and current' : `New and ${row.selected_users.map(personName).join(', ')}`)}</td>
        <td>${esc(personName(row.created_by))}</td><td>${esc(new Date(row.created_at).toLocaleString())}</td></tr>`).join('')) : '<p class="empty">No policy versions yet.</p>'}</section>
    <section class="card"><h2>Current employee entitlement history</h2>${data.entitlements.length ? table(['Employee','Leave type','Year','Effective','Hours','Source'],
      [...data.entitlements].sort((a,b) => b.effective_on.localeCompare(a.effective_on)).map(row =>
        `<tr><td>${esc(personName(row.user_id))}</td><td>${esc(byId(data.leaveTypes,row.leave_type_id)?.name)}</td><td>${row.year}</td>
        <td>${row.effective_on}</td><td>${row.hours == null ? 'Unlimited' : fmt(row.hours)}</td><td>${esc(row.source)}</td></tr>`).join('')) : '<p class="empty">No entitlements yet.</p>'}</section>`;
}
function templateSetup() {
  const data = state.data;
  const fields = row => field('Name',input('name',row.name,'text','required')) +
    field('Start',input('start_time',row.start_time?.slice(0,5) || '09:00','time','required')) +
    field('End',input('end_time',row.end_time?.slice(0,5) || '17:00','time','required'));
  return `<section class="card"><h2>Shift templates</h2><form class="setup-add" data-form="template"><div class="form-grid">${fields({})}</div>
    <button class="btn sm">Add template</button></form>
    ${data.templates.map(row => `<details class="setup-item"><summary><b>${esc(row.name)}</b><span>${row.start_time.slice(0,5)}–${row.end_time.slice(0,5)}</span></summary>
      <form data-form="template" data-id="${row.id}"><div class="form-grid">${fields(row)}</div>
        <button class="btn sm">Save template</button> <button class="btn ghost sm" type="button" data-delete-template="${row.id}">Remove template</button></form>
      <ul>${data.templateActivities.filter(act => act.shift_id === row.id).map(act => `<li>${esc(listLabel(act))} · ${act.start_time.slice(0,5)}–${act.end_time.slice(0,5)}
        <button class="btn ghost sm" data-delete-template-activity="${act.id}">Remove</button></li>`).join('')}</ul>
      ${row.start_time < row.end_time ? `<form data-form="template-activity" data-id="${row.id}"><div class="form-grid">
        ${field('Activity code',select('activity_code_id',options(withCurrent(data.codes),'',listLabel),'required'))}
        ${field('Start',input('start_time',row.start_time.slice(0,5),'time','required'))}
        ${field('End',input('end_time',row.end_time.slice(0,5),'time','required'))}
      </div><button class="btn sm">Add template activity</button></form>` : ''}</details>`).join('')}</section>`;
}
function auditSetup() {
  const rows = state.data.audit || [];
  return `<section class="card"><h2>Audit history</h2>${rows.length ? table(['When','Changed by','Record','Action','Values'],
    rows.map(row => `<tr><td>${esc(new Date(row.created_at).toLocaleString())}</td><td>${esc(row.actor_id ? personName(row.actor_id) : 'System')}</td>
      <td>${esc(row.table_name.replaceAll('_',' '))}</td><td>${esc(row.action)}</td>
      <td><details><summary>View changes</summary><pre>${esc(JSON.stringify({before:row.before_value,after:row.after_value},null,2))}</pre></details></td></tr>`).join('')) :
    '<p class="empty">No changes recorded yet.</p>'}
    ${rows.length >= state.auditCount ? '<button class="btn ghost sm" data-action="more-audit">Show older changes</button>' : ''}</section>`;
}

const reports = window.TimesheetReports;
const reportLabels = {employee:'Employee',team:'Team / vertical',activity:'Activity code / name',client:'Client',project:'Project code / name'};
function reportView(dashboard) {
  const filters = state.report;
  const source = reports.collect(state.data, filters.from, filters.to);
  const rows = reports.filter(source, filters);
  const totals = reports.totals(rows);
  const worked = rows.filter(row => row.kind === 'Work'), away = rows.filter(row => row.kind !== 'Work');
  const summary = reports.summarize(rows,row => row.employeeId,row => row.employee);
  const controls = `<form class="card" data-form="report"><div class="section-heading"><h1>${dashboard ? 'Dashboard' : 'Timesheet reports'}</h1>
    <div class="row"><button type="button" class="btn ghost sm" data-period="week">This week</button>
    <button type="button" class="btn ghost sm" data-period="month">This month</button></div></div><div class="form-grid">
    ${field('From',input('from',filters.from,'date','required'))}${field('To',input('to',filters.to,'date','required'))}
    ${Object.entries(reportLabels).filter(([key]) => key !== 'employee' || isAdmin()).map(([key,label]) => {
      const list = reports.choices(source,key);
      if (filters[key] && !byId(list,filters[key])) list.push({id:filters[key],name:state.reportNames?.[key] || filters[key]});
      return field(label,select(key,`<option value="">All</option>${options(list,filters[key])}`));
    }).join('')}</div><div class="row"><button class="btn">Apply filters</button>
    <button class="btn ghost" type="button" data-action="xlsx">Download Excel</button>
    <button class="btn ghost" type="button" data-action="print">Print</button></div></form>`;
  const kpis = [['Worked hours',totals.worked],['Employees included',totals.people],['Average worked hours',totals.average],
    ['Approved leave hours',totals.leave],['Approved permission hours',totals.permission],['Projects worked on',totals.projects]];
  const cards = `<div class="metrics">${kpis.map(([title,value]) => `<div class="metric"><span>${title}</span><b>${fmt(value)}</b></div>`).join('')}</div>`;
  const overview = `<section class="card"><h2>Employee totals</h2>${summary.length ? table(['Employee','Team / vertical','Category','Worked h','Leave h','Permission h'],
    summary.map(row => `<tr><td>${esc(row.employee)}</td><td>${esc([...row.teams].join(', '))}</td><td>${esc(row.category)}</td>
    <td>${fmt(row.worked)}</td><td>${fmt(row.leave)}</td><td>${fmt(row.permission)}</td></tr>`).join('')) : '<p class="empty">No records found for the selected filters.</p>'}</section>`;
  const breakdowns = dashboard ? `<div class="two">${[
    ['Worked hours by employee',reports.summarize(worked,row => row.employeeId,row => row.employee),'worked'],
    ['Worked hours by team',reports.summarize(worked,row => row.team),'worked'],
    ['Hours by activity',reports.summarize(worked.filter(row => row.activity),row => row.activity),'activityHours'],
    ['Hours by Task Code',reports.summarize(worked.filter(row => row.project),row => row.project),'activityHours'],
    ['Daily worked hours',reports.summarize(worked,row => row.date),'worked'],
  ].map(([title,groups,metric]) => chart(title,groups,metric)).join('')}</div>` : `
  <section class="card"><h2>Shift activities</h2>${worked.length ? table(['Date','Employee','Shift','Team','Activity','Client','Project','Activity h','Worked h','Notes'],
    worked.map(row => `<tr><td>${row.date}</td><td>${esc(row.employee)}</td><td>${row.shiftStart}–${row.shiftEnd}${row.overnight ? ' (+1 day)' : ''}</td>
    <td>${esc(row.team)}</td><td>${esc(row.activity || 'Unallocated')}</td><td>${esc(row.client)}</td><td>${esc(row.project)}</td>
    <td>${fmt(row.activityHours)}</td><td>${fmt(row.worked)}</td><td>${esc(row.notes)}</td></tr>`).join('')) : '<p class="empty">No shift records match the filters.</p>'}</section>
  <section class="card"><h2>Leave and permission</h2>${away.length ? table(['Date','Employee','Type','Requested h','Approved h','Status','Reason'],
    away.map(row => `<tr><td>${row.date}</td><td>${esc(row.employee)}</td><td>${esc(row.type)}</td><td>${fmt(row.requested)}</td><td>${fmt(row.approved)}</td>
    <td>${statusTag(row.status)}</td><td>${esc(row.reason)}</td></tr>`).join('')) : '<p class="empty">No time-off records match the filters.</p>'}</section>`;
  return controls + cards + (dashboard ? breakdowns + overview : overview + breakdowns);
}
function chart(title, groups, metric) {
  const list = groups.filter(row => row[metric] > 0);
  const max = list.reduce((largest,row) => Math.max(largest,row[metric]),1);
  return `<section class="card"><h2>${title}</h2>${list.length ? `<ul class="chart-list">${list.map(row => `<li><span>${esc(row.label)}</span>
    <meter min="0" max="${max}" value="${row[metric]}" aria-label="${esc(row.label)}"></meter><b>${fmt(row[metric])}h</b></li>`).join('')}</ul>` : '<p class="empty">No hours match the filters.</p>'}</section>`;
}

function saveRow(tableName, payload, id, key = 'id') {
  return id ? sb.from(tableName).update(payload).eq(key,id).then(ok) : sb.from(tableName).insert(payload).then(ok);
}
function auditMessage(delivery) {
  return [delivery.delivery === 'Failed' ? `The email request failed. ${delivery.delivery_error}` :
    'Supabase accepted the email request.', delivery.status_error].filter(Boolean).join(' ');
}
function passwordProblem(password, confirmation) {
  if (password !== confirmation) return 'New passwords must match.';
  if (password.length < 12 || new TextEncoder().encode(password).length > 72 ||
      !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) {
    return 'Use 12 or more characters with uppercase and lowercase letters, a number and a symbol (maximum 72 bytes).';
  }
  return '';
}
function captureEditors() {
  const leave = document.querySelector('[data-form="leave"]');
  const shift = document.querySelector('[data-form="shift"]');
  if (leave) readLeave(leave);
  if (shift) readShift(shift);
}
function focusEditor(id) { $(id)?.scrollIntoView?.({block:'nearest'}); }
function repaint() { render(); shiftAllocation(); leaveTotal(); }

async function submitted(event) {
  const form = event.target;
  const action = form.dataset.form;
  if (!action) return;
  event.preventDefault();
  const values = new FormData(form);
  const val = name => (values.get(name) || '').trim();
  const rowId = form.dataset.id;
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  showMessage('');
  let message = '';
  try {
    switch (action) {
      case 'signin':
        ok(await sb.auth.signInWithPassword({email:val('email'),password:values.get('password')}));
        state.authMessage = '';
        return;
      case 'password': {
        const password = values.get('password'), confirmation = values.get('confirmation');
        const problem = passwordProblem(password,confirmation);
        if (problem) throw new Error(problem);
        if (state.me?.activation_required) await callAccount({action:'activate',password,confirmation});
        else ok(await sb.auth.updateUser({password}));
        state.authMessage = '';
        sessionStorage.removeItem('timesheet-recovery');
        state.recovery = false;
        const signedOut = await sb.auth.signOut({scope:'local'});
        if (signedOut.error && signedOut.error.status !== 403 && signedOut.error.status !== 401) throw signedOut.error;
        await handleSession(null);
        showMessage('Password saved. Sign in with your new password.');
        return;
      }
      case 'shift': {
        readShift(form);
        const draft = state.shift;
        if (draft.end <= draft.start) throw new Error('Shift end must be later than start.');
        const placed = [];
        for (const act of draft.items) {
          const slot = {start:act.st,end:act.en};
          if (slot.start < draft.start || slot.end > draft.end || slot.start >= slot.end) throw new Error('Each activity must fit inside the shift.');
          if (placed.some(other => overlaps(slot,other))) throw new Error('Activities in this shift overlap.');
          placed.push(slot);
        }
        const allocated = placed.reduce((total,item) => total + minutes(item.end) - minutes(item.start),0);
        const unallocated = minutes(draft.end) - minutes(draft.start) - allocated;
        if (unallocated && !window.confirm(`Save this shift with ${fmt(unallocated/60)} unallocated hours?`)) return;
        await rpc('save_shift',{p_user:state.day.uid,p_day:state.day.day,p_id:draft.id,p_revision:draft.revision,p_start:draft.start,p_end:draft.end,
          p_team:draft.team || null,p_template:draft.template || null,
          p_notes:draft.notes,p_override:draft.override,p_activities:draft.items.map(act => ({
            id:act.id || null,code_id:act.code_id || null,project_id:act.project || null,st:act.st,en:act.en,note:act.note,
          }))});
        state.shift = null;
        message = 'Shift saved.';
        break;
      }
      case 'leave': {
        readLeave(form);
        const draft = state.leaveDraft;
        const {days,invalid} = requestDates(draft);
        if (invalid || !days.length) throw new Error('Choose a working date or date range of up to 366 days.');
        await rpc('request_time_off',{p_kind:draft.kind,p_type:draft.kind === 'Leave' ? draft.leave_type : null,
          p_reason:draft.reason,p_note:draft.note,p_segments:days.map(day => ({
            day,st:draft.segments[day].st,minutes:asMinutes(draft.segments[day].hours),
          }))});
        state.leaveDraft = makeLeaveDraft();
        message = 'Time-off request submitted.';
        break;
      }
      case 'decision': {
        const status = submit.value;
        const accepted = status === 'Approved' ? Object.fromEntries((state.data.segmentsByRequest.get(state.decision) || [])
          .map(row => [row.id,asMinutes(val(row.id))])) : {};
        await rpc('decide_time_off',{p_id:state.decision,p_status:status,p_comment:val('comment'),p_minutes:accepted});
        state.decision = null;
        message = 'Request updated.';
        break;
      }
      case 'report':
        if (val('from') > val('to')) throw new Error('The report end date must be on or after its start date.');
        state.report = Object.fromEntries(Object.keys(state.report).map(key => [key,val(key)]));
        state.reportNames = Object.fromEntries(Object.keys(reportLabels).map(key => [key,form.elements[key]?.selectedOptions?.[0]?.textContent]));
        break;
      case 'invite': {
        const result = await callAccount({action:'create',full_name:val('full_name'),email:val('email'),role:val('role'),
          category_id:val('category_id'),team_id:val('team_id') || null,shift_id:val('shift_id') || null});
        message = `Account created. ${auditMessage(result)}`;
        break;
      }
      case 'person': {
        const workDays = values.getAll('work_days').map(Number);
        if (!workDays.length) throw new Error('Choose at least one working day.');
        if (val('work_start') >= val('work_end')) throw new Error('Working time must end after it starts.');
        if (rowId === state.me.id && (val('role') !== 'admin' || val('active') !== 'true') &&
          !window.confirm('Change your own account access?')) return;
        await saveRow('profiles',{full_name:val('full_name'),role:val('role'),active:val('active') === 'true',
          category_id:val('category_id'),team_id:val('team_id') || null,shift_id:val('shift_id') || null,
          daily_hours:Number(val('daily_hours')),work_days:workDays,work_start:val('work_start'),work_end:val('work_end')},rowId);
        break;
      }
      case 'team':
        await saveRow('teams',{name:val('name'),code:val('code').toUpperCase() || null,
          active:val('active') !== 'false',project_rule:val('project_rule')},rowId);
        break;
      case 'project':
        await saveRow('projects',{name:val('name'),code:val('code').toUpperCase(),client:val('client'),active:val('active') !== 'false'},rowId);
        break;
      case 'code':
        await saveRow('activity_codes',{name:val('name'),code:val('code').toUpperCase(),color:val('color'),
          paid:values.has('paid'),common:values.has('common'),active:val('active') !== 'false'},rowId);
        break;
      case 'category':
        await saveRow('employee_categories',{name:val('name'),active:val('active') !== 'false'},rowId);
        break;
      case 'leave-type':
        await saveRow('leave_types',{name:val('name'),paid:values.has('paid'),active:val('active') !== 'false'},rowId);
        break;
      case 'mapping':
        ok(await sb.from('team_activity_codes').upsert({team_id:val('team_id'),activity_code_id:val('activity_code_id')},
          {onConflict:'team_id,activity_code_id',ignoreDuplicates:true}));
        break;
      case 'leave-year':
        await saveRow('leave_years',{year:Number(rowId || val('year')),starts_on:val('starts_on'),ends_on:val('ends_on')},rowId,'year');
        break;
      case 'policy':
      case 'override': {
        if (!values.has('unlimited') && !val('hours')) throw new Error('Enter annual hours or choose unlimited leave.');
        const params = {p_type:val('leave_type_id'),p_year:Number(val('year')),p_effective:val('effective'),
          p_hours:values.has('unlimited') ? null : Number(val('hours'))};
        if (action === 'policy') {
          const scope = val('scope'), users = values.getAll('users');
          if (scope === 'selected' && !users.length) throw new Error('Select at least one current employee.');
          const affected = scope === 'new' ? 'new employees only' : scope === 'all' ? 'new and current employees in this category' : `new and ${users.length} selected current employees`;
          if (!window.confirm(`Save this policy effective ${params.p_effective} for ${affected}?`)) return;
          await rpc('save_leave_policy',{...params,p_category:val('category_id'),p_scope:scope,p_users:users});
        } else {
          if (!window.confirm(`Save an individual override for ${personName(val('user_id'))}, effective ${params.p_effective}?`)) return;
          await rpc('save_leave_override',{...params,p_user:val('user_id')});
        }
        break;
      }
      case 'template':
        if (val('start_time') >= val('end_time')) throw new Error('Template end must be later than start.');
        await saveRow('shifts',{name:val('name'),start_time:val('start_time'),end_time:val('end_time')},rowId);
        break;
      case 'template-activity': {
        const template = byId(state.data.templates,rowId);
        const code = byId(state.data.codes,val('activity_code_id'));
        const slot = {start:val('start_time'),end:val('end_time')};
        if (slot.start >= slot.end || slot.start < template.start_time.slice(0,5) || slot.end > template.end_time.slice(0,5)) {
          throw new Error('An activity must fit inside the shift template.');
        }
        const current = state.data.templateActivities.filter(row => row.shift_id === rowId);
        if (current.some(row => overlaps(slot,{start:row.start_time.slice(0,5),end:row.end_time.slice(0,5)}))) {
          throw new Error('Template activities overlap.');
        }
        ok(await sb.from('shift_activities').insert({shift_id:rowId,activity_code_id:code.id,name:code.name,code:code.code,
          color:code.color,paid:code.paid,start_time:slot.start,end_time:slot.end}));
        break;
      }
      default:
        return;
    }
    await load();
    repaint();
    if (message) showMessage(message);
  } catch (error) {
    if (isSessionMissing(error)) {
      await handleSession(null);
      showMessage('Your session has expired. Please sign in again.',true);
      return;
    }
    if (action === 'signin' || action === 'password') {
      const status = form.querySelector('.msg');
      status.textContent = cleanMessage(error);
      status.classList.add('bad');
    } else showMessage(cleanMessage(error),true);
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function clicked(event) {
  const button = event.target.closest('button');
  if (!button || button.type === 'submit' && button.form) return;
  const d = button.dataset;
  const action = d.action;
  button.disabled = true;
  showMessage('');
  try {
    if (action === 'signout') {
      sessionStorage.removeItem('timesheet-recovery');
      state.recovery = false;
      const signedOut = await sb.auth.signOut();
      if (signedOut.error && !isSessionMissing(signedOut.error)) throw signedOut.error;
      await handleSession(null);
      return;
    }
    if (action === 'microsoft') {
      ok(await sb.auth.signInWithOAuth({provider:'azure',options:{scopes:'email',redirectTo:location.origin + location.pathname}}));
      return;
    }
    if (!state.me?.active || state.me.activation_required || state.recovery || !state.data) return;
    captureEditors();
    if (d.tab) {
      state.tab = d.tab;
      state.shift = null;
      state.decision = null;
      return await refresh();
    }
    if (d.setup) { state.setup = d.setup; return d.setup === 'audit' ? await refresh() : repaint(); }
    if (d.week) {
      state.week += Number(d.week);
      state.day = state.shift = null;
      return await refresh();
    }
    if (d.openDay) {
      const [uid,day] = d.openDay.split('|');
      state.day = state.day?.uid === uid && state.day.day === day ? null : {uid,day};
      state.shift = null;
      repaint();
      return focusEditor('day-editor');
    }
    if (d.editShift) { newShift(byId(state.data.entries,d.editShift)); return repaint(); }
    if (d.removeActivity !== undefined) { state.shift.items.splice(Number(d.removeActivity),1); return repaint(); }
    if (d.review) { state.decision = d.review; repaint(); return focusEditor('decision-editor'); }
    if (d.revise) {
      const request = state.data.leavesById.get(d.revise);
      state.leaveDraft = {kind:request.kind,from:request.from_date,to:request.to_date,leave_type:request.leave_type_id || '',
        reason:request.reason,note:request.note,segments:Object.fromEntries((state.data.segmentsByRequest.get(request.id) || [])
          .map(segment => [segment.work_date,{st:time(segment.starts_at),hours:inputHours(segment.requested_hours)}]))};
      repaint();
      document.querySelector('[data-form="leave"]')?.scrollIntoView?.({block:'start'});
      return;
    }
    if (d.period) {
      const range = d.period === 'week' ? week() : month();
      [state.report.from,state.report.to] = [range[0],range.at(-1)];
      return await refresh();
    }
    if (action === 'print') return window.print();
    if (action === 'notifications') {
      state.notifications = !state.notifications;
      return state.notifications && !state.shift && !state.decision ? await refresh() : repaint();
    }
    if (action === 'close-day') { state.day = state.shift = null; return repaint(); }
    if (action === 'close-shift') { state.shift = null; return repaint(); }
    if (action === 'close-decision') { state.decision = null; return repaint(); }
    if (action === 'new-shift') { newShift(); return repaint(); }
    if (action === 'new-activity') {
      const draft = state.shift;
      const last = [...draft.items].sort((a,b) => minutes(a.st) - minutes(b.st)).at(-1);
      const st = last?.en || draft.start;
      const en = hhmm(Math.min(minutes(st) + 15, minutes(draft.end)));
      draft.items.push({code_id:'',project:'',st,en,note:''});
      return repaint();
    }
    if (action === 'template-activities') {
      const draft = state.shift;
      const allowed = new Set(activityOptions(draft.team).map(row => row.id));
      const items = state.data.templateActivities.filter(row => row.shift_id === draft.template && allowed.has(row.activity_code_id) &&
        row.start_time.slice(0,5) >= draft.start && row.end_time.slice(0,5) <= draft.end);
      if (!items.length) throw new Error('This template has no activities that fit the selected team and shift times.');
      if (draft.items.length && !window.confirm('Replace all activities in this shift with the template activities?')) return;
      draft.items = items.map(row => ({code_id:row.activity_code_id,project:'',st:row.start_time.slice(0,5),en:row.end_time.slice(0,5),note:''}));
      return repaint();
    }
    if (action === 'xlsx') {
      const source = reports.collect(state.data,state.report.from,state.report.to);
      const report = reports.filter(source,state.report);
      await window.TimesheetWorkbook.download(report,state.report,state.reportNames || {});
      return;
    }
    if (action === 'more-audit') { state.auditCount += 50; return await refresh(); }
    let message = '';
    if (action === 'read-notices') await rpc('read_notifications');
    else if (action === 'toggle-off') {
      const {uid,day} = state.day;
      await rpc('set_day_off',{p_user:uid,p_day:day,p_off:!offOn(uid,day)});
    } else if (d.deleteShift) {
      if (!window.confirm('Remove this shift and its activities?')) return;
      await rpc('delete_shift',{p_user:state.day.uid,p_id:d.deleteShift,p_revision:byId(state.data.entries,d.deleteShift).revision});
      if (state.shift?.id === d.deleteShift) state.shift = null;
      message = 'Shift removed.';
    } else if (d.cancelRequest) {
      if (!window.confirm('Cancel this request?')) return;
      await rpc('decide_time_off',{p_id:d.cancelRequest,p_status:'Cancelled',p_comment:''});
      message = 'Request cancelled.';
    } else if (d.sendLink) {
      const result = await callAccount({action:'send_link',user_id:d.sendLink});
      message = auditMessage(result);
    } else if (d.setPassword) {
      if (!window.confirm(`Set a new temporary password for ${personName(d.setPassword)}? They will need to set their own password at their next sign-in.`)) return;
      const result = await callAccount({action:'set_password',user_id:d.setPassword});
      message = `Temporary password: ${result.temporary_password} — share this with the employee securely. It will not be shown again.`;
    } else if (d.removeMapping) {
      const [team,code] = d.removeMapping.split('|');
      ok(await sb.from('team_activity_codes').delete().eq('team_id',team).eq('activity_code_id',code));
    } else if (d.deleteTemplate) {
      if (!window.confirm('Remove this reusable template and its template activities?')) return;
      ok(await sb.from('shifts').delete().eq('id',d.deleteTemplate));
    } else if (d.deleteTemplateActivity) {
      ok(await sb.from('shift_activities').delete().eq('id',d.deleteTemplateActivity));
    } else if (d.deleteConfig) {
      const [kind,id] = d.deleteConfig.split('|');
      const related = {code:' Its team mappings and shift template activities are removed too.',
        team:' Its activity mappings are removed too.',category:' Its leave policies are removed too.',
        'leave-type':' Its policies and employee entitlements are removed too.',
        'leave-year':' Its policies and employee entitlements are removed too.'}[kind] || '';
      if (!window.confirm(`Delete this entry?${related} This cannot be undone.`)) return;
      await rpc('delete_setup',{p_kind:kind,p_id:id});
      message = 'Entry deleted.';
    } else if (d.deletePerson) {
      const target = person(d.deletePerson);
      const expected = (target.email || target.full_name).trim();
      const typed = window.prompt(`Permanently delete ${target.full_name}? Their sign-in, shifts, activities, leave requests and entitlements are all erased and cannot be recovered. To keep the records, set the account to Inactive instead.\n\nType ${expected} to confirm.`);
      if (typed === null) return;
      if (typed.trim().toLowerCase() !== expected.toLowerCase()) throw new Error('The text did not match. Nothing was deleted.');
      await rpc('delete_person',{p_user:d.deletePerson});
      if (state.day?.uid === d.deletePerson) state.day = state.shift = null;
      if (state.report.employee === d.deletePerson) state.report.employee = '';
      message = `${target.full_name} was deleted.`;
    } else return;
    await refresh();
    if (message) showMessage(message);
  } catch (error) {
    if (isSessionMissing(error)) {
      await handleSession(null);
      showMessage('Your session has expired. Please sign in again.',true);
    } else showMessage(cleanMessage(error),true);
  } finally { button.disabled = false; }
}

function updatePolicyUsers(form) {
  const target = $('policy-people');
  const category = form.elements.category_id.value;
  const show = form.elements.scope.value === 'selected';
  target.hidden = !show;
  if (show) {
    const chosen = [...target.querySelectorAll('option:checked')].map(option => option.value);
    target.innerHTML = field('Current employees', select('users',state.data.profiles.filter(row => row.active && row.category_id === category)
      .map(row => `<option value="${row.id}"${chosen.includes(row.id) ? ' selected' : ''}>${esc(row.full_name)}</option>`).join(''),'multiple size="4" required'));
  } else target.innerHTML = '';
}
function timeOptions(startStr, limitStr) {
  const start = minutes(startStr), limit = minutes(limitStr);
  const result = [];
  for (let m = start + 15; m <= limit; m += 15) result.push({value: hhmm(m), inc: m - start});
  return result;
}
document.addEventListener('focusin', event => {
  const field = event.target.closest('[data-time-end]');
  if (!field) return;
  const row = field.closest('[data-activity-row]');
  const start = row?.querySelector('[data-activity-start]')?.value;
  const list = field.nextElementSibling;
  if (!start || !list) return;
  const opts = timeOptions(start, state.shift?.end || '23:59');
  list.innerHTML = opts.length ? opts.map(o => `<li data-value="${o.value}">${o.value}<span>+${o.inc}min</span></li>`).join('') :
    '<li class="mut">No further time available</li>';
  list.hidden = false;
});
document.addEventListener('click', event => {
  const li = event.target.closest('.time-options li[data-value]');
  if (li) {
    const list = li.closest('.time-options');
    const field = list.previousElementSibling;
    field.value = li.dataset.value;
    field.dispatchEvent(new Event('input', {bubbles: true}));
    list.hidden = true;
  } else if (!event.target.closest('.time-wrap')) {
    document.querySelectorAll('.time-options').forEach(ul => ul.hidden = true);
  }
});
document.addEventListener('submit', submitted);
document.addEventListener('click', clicked);
document.addEventListener('input', event => {
  const form = event.target.form;
  if (form?.dataset.form === 'shift') { readShift(form); shiftAllocation(); }
  if (event.target.name === 'segment_hours') leaveTotal();
});
document.addEventListener('change', event => {
  const field = event.target;
  const form = field.form;
  if (field.hasAttribute('data-leave-range')) {
    readLeave(form);
    repaint();
    document.querySelector(`[data-form="leave"] [name="${field.name}"]`)?.focus();
  }
  if (field.hasAttribute('data-shift-field')) {
    readShift(form);
    const draft = state.shift;
    if (field.name === 'template') {
      const template = byId(state.data.templates,draft.template);
      if (template?.start_time < template?.end_time) {
        draft.start = template.start_time.slice(0,5);
        draft.end = template.end_time.slice(0,5);
      }
    }
    if (field.name === 'team' || field.name === 'template') repaint();
  }
  if (field.hasAttribute('data-policy-scope') || field.hasAttribute('data-policy-category')) updatePolicyUsers(form);
  if (field.hasAttribute('data-effective-year')) {
    const year = state.data.leaveYears.find(row => String(row.year) === field.value);
    const effective = form.elements.effective;
    effective.min = year.starts_on;
    effective.max = year.ends_on;
    effective.value = effectiveDefault(year);
  }
});

let sessionVersion = 0;
let noticesChannel;
async function handleSession(session, event) {
  const user = session?.user || null;
  if (event === 'PASSWORD_RECOVERY' && user) sessionStorage.setItem('timesheet-recovery',user.id);
  const recovery = user && sessionStorage.getItem('timesheet-recovery') === user.id;
  if (user && state.user?.id === user.id && state.data && state.recovery === recovery && event !== 'USER_UPDATED') return;
  const version = ++sessionVersion;
  if (!user || state.user?.id !== user.id) {
    loadVersion++;
    state.data = state.me = state.day = state.shift = state.decision = state.leaveDraft = null;
    state.notifications = false;
    state.tab = 'shifts';
    state.setup = 'people';
    state.report = {from:initialRange[0],to:initialRange[1],employee:'',team:'',activity:'',client:'',project:''};
    state.reportNames = {};
    if (noticesChannel) {
      void sb.removeChannel(noticesChannel);
      noticesChannel = null;
    }
  }
  state.user = user;
  state.recovery = !!recovery;
  if (!user) return repaint();
  try {
    const profile = ok(await sb.from('profiles').select('*').eq('id',user.id).maybeSingle());
    if (version !== sessionVersion) return;
    if (!profile) {
      state.user = null;
      state.authMessage = 'This account has no timesheet profile. Contact your administrator.';
      return repaint();
    }
    state.me = profile;
    if (eligible(profile) && !state.recovery) {
      await load();
      if (version !== sessionVersion) return;
      if (!noticesChannel) {
        noticesChannel = sb.channel(`timesheet-notices-${user.id}`).on('postgres_changes',{
          event:'INSERT',schema:'public',table:'notifications',filter:`user_id=eq.${user.id}`,
        }, () => {
          if (!state.shift && !state.decision && !document.activeElement?.matches('input, textarea, select')) {
            captureEditors();
            refresh().catch(error => showMessage(cleanMessage(error),true));
          }
        }).subscribe();
      }
    }
    repaint();
  } catch (error) {
    if (version !== sessionVersion) return;
    $('main').innerHTML = `<div class="card"><p class="bad">Could not load the timesheet. ${esc(cleanMessage(error))}</p><p>Check that the database has been upgraded and try reloading.</p></div>`;
  }
}

sb.auth.onAuthStateChange((event,session) => setTimeout(() => void handleSession(session,event),0));
repaint();
})();
