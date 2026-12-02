/* Report data and totals shared by the application dashboard and workbook. */
(() => {
'use strict';
const hours = (start, end) => (Date.parse(end + 'Z') - Date.parse(start + 'Z')) / 3600000;
const clock = value => value.slice(11,16);
const label = (code, name) => [code,name].filter(Boolean).join(' · ');
const overlaps = (start, end, range) => start < range[1] && end > range[0];
const dimensions = ['employee','team','activity','client','project'];

function addRange(map, employee, start, end) {
  if (!map.has(employee)) map.set(employee, []);
  map.get(employee).push([start,end]);
}
function availableHours(start, end, ranges) {
  let cursor = start;
  let total = 0;
  for (const [a,b] of ranges.filter(range => overlaps(start,end,range)).sort((x,y) => x[0].localeCompare(y[0]))) {
    if (a > cursor) total += hours(cursor,a);
    if (b > cursor) cursor = b;
  }
  return total + (cursor < end ? hours(cursor,end) : 0);
}
function collect(data, from, to) {
  const people = new Map(data.profiles.map(row => [row.id,row]));
  const categories = new Map(data.categories.map(row => [row.id,row]));
  const activityByShift = new Map();
  const unavailable = new Map();
  const seenWork = new Map();
  for (const segment of data.segments) {
    const request = data.leavesById.get(segment.leave_id);
    if (request?.status === 'Approved' && Number(segment.approved_hours) > 0) {
      addRange(unavailable,segment.user_id,segment.starts_at,segment.ends_at);
    }
  }
  for (const act of data.activities) {
    if (!activityByShift.has(act.shift_entry_id)) activityByShift.set(act.shift_entry_id, []);
    activityByShift.get(act.shift_entry_id).push(act);
    if (!act.paid) addRange(unavailable,act.user_id,act.starts_at,act.ends_at);
  }
  const result = [];
  const personFields = id => {
    const employee = people.get(id);
    return {employeeId:id, employee:employee?.full_name || 'Former employee',
      employeeLabel:`${employee?.full_name || 'Former employee'} · ${employee?.email || id}`,
      category:categories.get(employee?.category_id)?.name || ''};
  };
  const entries = [...data.entries].sort((a,b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id));
  for (const entry of entries) {
    const acts = (activityByShift.get(entry.id) || []).sort((a,b) => a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id));
    for (const act of acts.length ? acts : [null]) {
      // Historic records can overlap approved leave, breaks, or another historic activity.
      const start = act && (act.starts_at > entry.starts_at ? act.starts_at : entry.starts_at);
      const end = act && (act.ends_at < entry.ends_at ? act.ends_at : entry.ends_at);
      const ranges = [...(unavailable.get(entry.user_id) || []), ...(seenWork.get(entry.user_id) || [])];
      const worked = act?.paid && end > start ? availableHours(start,end,ranges) : 0;
      if (act?.paid && end > start) addRange(seenWork,entry.user_id,start,end);
      if (entry.work_date < from || entry.work_date > to) continue;
      result.push({
        ...personFields(entry.user_id), date:entry.work_date, kind:'Work', teamId:entry.team_id || '',
        team:entry.team_name || 'Unassigned', client:act?.client_name || entry.client_name || '',
        project:label(act?.project_code || entry.project_code,act?.project_name || entry.project_name),
        projectCode:act?.project_code || entry.project_code || '', projectName:act?.project_name || entry.project_name || '',
        activity:act ? label(act.code,act.name) : '', activityCode:act?.code || '', activityName:act?.name || '',
        shiftId:entry.id, shift:entry.label, shiftStart:clock(entry.starts_at), shiftEnd:clock(entry.ends_at),
        activityStart:act ? clock(act.starts_at) : '', activityEnd:act ? clock(act.ends_at) : '',
        overnight:entry.ends_at.slice(0,10) !== entry.work_date,
        shiftHours:hours(entry.starts_at,entry.ends_at), activityHours:act ? hours(act.starts_at,act.ends_at) : 0,
        worked, leave:0, permission:0, notes:[entry.notes,act?.notes].filter(Boolean).join(' · '),
      });
    }
  }
  for (const segment of data.segments) {
    const request = data.leavesById.get(segment.leave_id);
    if (!request || segment.work_date < from || segment.work_date > to) continue;
    const approved = request.status === 'Approved' ? Number(segment.approved_hours) : 0;
    result.push({
      ...personFields(segment.user_id), date:segment.work_date, kind:request.kind,
      teamId:request.team_id || '', team:request.team_name || 'Unassigned', client:'', project:'', activity:'',
      type:request.type_name || 'Leave', status:request.status, reason:request.reason || '',
      notes:request.note || '', comment:request.admin_comment || '', workStart:clock(segment.starts_at),
      workEnd:approved ? clock(segment.ends_at) : request.status === 'Approved' ? '' :
        clock(new Date(Date.parse(segment.starts_at + 'Z') + Number(segment.requested_hours) * 3600000).toISOString()),
      requested:Number(segment.requested_hours), approved, worked:0, leave:request.kind === 'Leave' ? approved : 0,
      permission:request.kind === 'Permission' ? approved : 0,
    });
  }
  return result.sort((a,b) => a.date.localeCompare(b.date) || a.employee.localeCompare(b.employee));
}
const keyFor = (row, dimension) => dimension === 'employee' ? row.employeeId :
  dimension === 'team' ? row.teamId || '(unassigned)' : row[dimension];
function filter(rows, filters) {
  return rows.filter(row => dimensions.every(key => !filters[key] || keyFor(row,key) === filters[key]));
}
function choices(rows, dimension) {
  const values = new Map();
  for (const row of rows) {
    const key = keyFor(row,dimension);
    if (key) values.set(key, {id:key, name:dimension === 'employee' ? row.employeeLabel : row[dimension]});
  }
  return [...values.values()].sort((a,b) => a.name.localeCompare(b.name));
}
function summarize(rows, key, labelFor = key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, {
      id, label:labelFor(row), employee:row.employee, employeeId:row.employeeId, category:row.category,
      teams:new Set(), records:0, worked:0, activityHours:0, leave:0, permission:0,
    });
    const group = groups.get(id);
    group.teams.add(row.team);
    group.records++;
    for (const field of ['worked','activityHours','leave','permission']) group[field] += row[field] || 0;
  }
  return [...groups.values()].sort((a,b) => a.label.localeCompare(b.label));
}
function totals(rows) {
  const people = summarize(rows,row => row.employeeId,row => row.employee);
  const result = {worked:0,leave:0,permission:0,people:people.length,projects:new Set(rows.filter(row => row.project && row.worked > 0).map(row => row.project)).size};
  for (const group of people) {
    for (const field of ['worked','leave','permission']) result[field] += group[field];
  }
  result.average = people.length ? result.worked / people.length : 0;
  return result;
}
window.TimesheetReports = {collect,filter,choices,summarize,totals};
})();
