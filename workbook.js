/* Excel dashboard with native charts, cell validation, formulas and cached results. */
(() => {
'use strict';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const graphics = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const detailName = 'Detailed Timesheet';
const helperName = 'Dashboard Data';
const dayMs = 86400000;
const excelDate = day => Date.parse(day + 'T00:00:00Z') / dayMs + 25569;
const excelTime = time => time ? (Number(time.slice(0,2)) * 60 + Number(time.slice(3,5))) / 1440 : null;
const styles = {heading:1,title:2,date:3,time:4,hours:5,label:6,kpi:7,filter:8,dateFilter:9,muted:10,kpiHours:11};
const number = (value,style) => value == null ? null : {value,style};
const named = (value,style) => ({value,style});
const formula = (f,value,style) => ({f,value,style});

// Excel preserves leading equals signs here as text, including user-provided notes.
function xml(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'')
    .replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
}
function column(index) {
  let result = '';
  for (let n = index + 1; n; n = Math.floor((n-1)/26)) result = String.fromCharCode(65 + (n-1)%26) + result;
  return result;
}
function cell(address, item) {
  if (item == null) return '';
  const {value,style,f} = typeof item === 'object' ? item : {value:item};
  const styleId = style ? ` s="${style}"` : '';
  if (f) {
    const type = typeof value === 'number' ? '' : ' t="str"';
    return `<c r="${address}"${styleId}${type}><f>${xml(f)}</f><v>${xml(value)}</v></c>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${address}"${styleId}><v>${value}</v></c>`;
  if (typeof value !== 'string' || !value.length) return style ? `<c r="${address}"${styleId}/>` : '';
  return `<c r="${address}"${styleId} t="inlineStr"><is><t xml:space="preserve">${xml(value.slice(0,32767))}</t></is></c>`;
}
function sheet(rows, {widths = [], filter = false, dashboard = false, validations = [], merges = [], selected = false} = {}) {
  const cols = widths.map((width,index) => `<col min="${index+1}" max="${index+1}" width="${width}" customWidth="1"/>`).join('');
  const written = rows.map((row,index) => {
    const content = row.map((item,col) => cell(`${column(col)}${index+1}`,item)).join('');
    if (!content) return '';
    const height = dashboard && index === 0 ? ' ht="34" customHeight="1"' : dashboard && index === 10 ? ' ht="31" customHeight="1"' : '';
    return `<row r="${index+1}"${height}>${content}</row>`;
  }).join('');
  const last = column(rows.reduce((max,row) => Math.max(max,row.length-1),0));
  const pane = filter ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : '';
  return `${declaration}<worksheet xmlns="${spreadsheet}" xmlns:r="${office}">
    <dimension ref="A1:${last}${Math.max(1,rows.length)}"/>
    <sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1" showGridLines="0"' : ''}>${pane}</sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="18"/>${cols ? `<cols>${cols}</cols>` : ''}
    <sheetData>${written}</sheetData>${filter ? `<autoFilter ref="A1:${last}${Math.max(1,rows.length)}"/>` : ''}
    ${merges.length ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : ''}
    ${validations.length ? `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>` : ''}
    ${dashboard ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
}
function baseTable(headers, data) {
  return [headers.map(label => named(label,styles.heading)), ...(data.length ? data : [['No records found']])];
}
function relationships(entries) {
  return `${declaration}<Relationships xmlns="${pkg}">${entries.map(([type,target],index) =>
    `<Relationship Id="rId${index+1}" Type="${office}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
}
const stylesXml = `${declaration}<styleSheet xmlns="${spreadsheet}">
  <numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="hh:mm"/><numFmt numFmtId="166" formatCode="0.00"/></numFmts>
  <fonts count="6"><font><sz val="11"/><color rgb="FF203226"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><b/><sz val="23"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><color rgb="FF15452B"/><name val="Calibri"/></font>
  <font><b/><sz val="21"/><color rgb="FF15452B"/><name val="Calibri"/></font>
  <font><sz val="11"/><color rgb="FF52665A"/><name val="Calibri"/></font></fonts>
  <fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FF12452B"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFE8F2EB"/><bgColor indexed="64"/></patternFill></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFFFF1C1"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="12">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="4" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="166" fontId="4" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1" applyNumberFormat="1"><alignment vertical="center"/></xf>
  </cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function detailRows(rows) {
  return baseTable(['Date','Employee','Employee ID','Employee filter label','Category','Team / vertical','Record type','Shift',
    'Shift start','Shift end','Ends next day','Activity code','Activity name','Activity filter label','Client','Project code',
    'Project name','Project filter label','Activity start','Activity end','Activity hours','Worked hours','Leave hours','Permission hours',
    'Time-off type','Time-off start','Time-off end','Requested hours','Approved hours','Status','Reason','Notes','Decision comment',
    'Shift ID','Shift duration (hours)'],rows.map(row => [
    number(excelDate(row.date),styles.date),row.employee,row.employeeId,row.employeeLabel,row.category,row.team,row.kind,row.shift,
    number(excelTime(row.shiftStart),styles.time),number(excelTime(row.shiftEnd),styles.time),row.overnight ? 'Yes' : '',
    row.activityCode,row.activityName,row.activity,row.client,row.projectCode,row.projectName,row.project,
    number(excelTime(row.activityStart),styles.time),number(excelTime(row.activityEnd),styles.time),
    number(row.activityHours,styles.hours),number(row.worked,styles.hours),number(row.leave,styles.hours),number(row.permission,styles.hours),
    row.type,number(excelTime(row.workStart),styles.time),number(excelTime(row.workEnd),styles.time),
    number(row.requested,styles.hours),number(row.approved,styles.hours),row.status,row.reason,row.notes,row.comment,row.shiftId,
    number(row.shiftHours,styles.hours),
  ]));
}
function reportTables(rows) {
  const time = value => number(value,styles.hours);
  const {summarize} = window.TimesheetReports;
  const activities = rows.filter(row => row.activity);
  const projects = rows.filter(row => row.project && row.activityHours > 0);
  const overall = summarize(rows,row => row.employeeId,row => row.employee).map(group => [
    group.employee,group.employeeId,[...group.teams].sort().join(', '),group.category,time(group.worked),time(group.leave),time(group.permission),
  ]);
  const employee = summarize(activities,row => JSON.stringify([row.employeeId,row.activity]),row => row.employee + ' ' + row.activity)
    .map(group => [group.employee,group.employeeId,JSON.parse(group.id)[1],time(group.activityHours),time(group.worked)]);
  const activity = summarize(activities,row => JSON.stringify([row.activityCode,row.activityName]),row => row.activity)
    .map(group => [...JSON.parse(group.id),time(group.activityHours),time(group.worked)]);
  const project = summarize(projects,row => JSON.stringify([row.client,row.projectCode,row.projectName]),row => row.client + ' ' + row.project)
    .map(group => [...JSON.parse(group.id),time(group.activityHours),time(group.worked)]);
  return [
    ['Overall Summary',baseTable(['Employee','Employee ID','Teams / verticals','Category','Worked hours','Leave hours','Permission hours'],overall),[25,38,28,23,17,17,17]],
    ['Employee Summary',baseTable(['Employee','Employee ID','Activity code / name','Activity hours','Worked hours'],employee),[25,38,35,17,17]],
    ['Activity Summary',baseTable(['Activity code','Activity name','Activity hours','Worked hours'],activity),[18,34,17,17]],
    ['Project Summary',baseTable(['Client','Project code','Project name','Activity hours','Worked hours'],project),[25,18,31,17,17]],
    [detailName,detailRows(rows),[14,25,38,44,24,24,17,22,14,14,16,17,26,36,22,16,26,37,15,15,16,16,16,18,24,15,15,17,17,22,40,45,40,38,18]],
  ];
}

const filters = [
  {key:'employee',heading:'Employee',data:'B',control:'F6',list:'AF'},
  {key:'team',heading:'Team / vertical',data:'C',control:'I6',list:'AG'},
  {key:'activity',heading:'Activity code / name',data:'D',control:'L6',list:'AH'},
  {key:'client',heading:'Client',data:'E',control:'B7',list:'AI'},
  {key:'project',heading:'Project code / name',data:'F',control:'F7',list:'AJ'},
];
const rowLabel = (row,key) => key === 'employee' ? row.employeeLabel : row[key];
const quoted = text => '"' + text.replace(/"/g,'""') + '"';
const unique = values => [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b));
const excelRange = (col,last) => `$${col}$2:$${col}$${last}`;
const helperRange = (col,last) => `'${helperName}'!${excelRange(col,last)}`;
function trendLabel(date, weekly) {
  if (!weekly) return date;
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay()+6)%7);
  return day.toISOString().slice(0,10);
}
function dashboardData(data, period, filterNames) {
  const sourceEnd = Math.max(2,data.length + 1);
  const weekly = excelDate(period.to) - excelDate(period.from) > 61;
  const helperHeaders = ['Date','Employee key','Team','Activity','Client','Project','Worked hours','Leave hours',
    'Permission hours','Activity hours','Included','Trend label'];
  const lookup = ['A','D','F','N','O','R','V','W','X','U'];
  const listValues = filters.map(filter => unique(data.map(row => rowLabel(row,filter.key))));
  let all = 'All exported records';
  while (listValues.some(list => list.includes(all))) all += ' ';
  const initial = Object.fromEntries(filters.map((filter,index) => [filter.key,period[filter.key] && listValues[index].includes(filterNames[filter.key]) ? filterNames[filter.key] : all]));
  const includes = row => filters.every(filter => initial[filter.key] === all || rowLabel(row,filter.key) === initial[filter.key]);
  const visible = data.filter(includes);
  const last = col => excelRange(col,sourceEnd);
  const helper = [helperHeaders];
  const put = (r,c,value) => { (helper[r] ||= [])[c] = value; };
  const values = row => [excelDate(row.date),row.employeeLabel,row.team,row.activity || '',row.client || '',row.project || '',
    row.worked,row.leave,row.permission,row.activityHours || 0];
  (data.length ? data : [null]).forEach((row,index) => {
    const r = index + 2;
    const cached = row ? values(row) : lookup.map(() => '');
    const details = col => `'${detailName}'!${col}${r}`;
    const metrics = lookup.map((col,i) => formula(`IF(ISNUMBER(${details('A')}),${i > 5 ? details(col) : `IF(${details(col)}="","",${details(col)})`},"")`,cached[i]));
    const conditions = filters.map(filter => {
      const control = `Dashboard!$${filter.control[0]}$${filter.control[1]}`;
      return `OR(EXACT(${control},${quoted(all)}),EXACT(${filter.data}${r},${control}))`;
    });
    helper.push([...metrics,formula(`--AND(ISNUMBER(A${r}),A${r}>=Dashboard!$B$6,A${r}<=Dashboard!$D$6,${conditions.join(',')})`,row && includes(row) ? 1 : 0),
      formula(`IF(ISNUMBER(A${r}),TEXT(A${r}${weekly ? `-WEEKDAY(A${r},2)+1` : ''},"yyyy-mm-dd"),"")`,row ? trendLabel(row.date,weekly) : '')]);
  });
  const indexFor = letters => [...letters].reduce((n,c) => n * 26 + c.charCodeAt(0) - 64,0) - 1;
  const names = [];
  const validations = [
    ...['B6','D6'].map(sqref => `<dataValidation type="date" operator="between" showErrorMessage="1" sqref="${sqref}"><formula1>${excelDate(period.from)}</formula1><formula2>${excelDate(period.to)}</formula2></dataValidation>`),
  ];
  filters.forEach((filter,index) => {
    const list = [all,...listValues[index]];
    const name = 'Filter' + filter.key;
    list.forEach((value,i) => put(i,indexFor(filter.list),value));
    names.push([name,`'${helperName}'!$${filter.list}$1:$${filter.list}$${list.length}`]);
    validations.push(`<dataValidation type="list" allowBlank="0" showErrorMessage="1" sqref="${filter.control}"><formula1>${name}</formula1></dataValidation>`);
  });
  const people = unique(data.map(row => row.employeeLabel));
  const projectNames = unique(data.filter(row => row.activityHours > 0).map(row => row.project));
  const workedProjects = unique(data.filter(row => row.worked > 0).map(row => row.project));
  const peopleCount = new Map(), projectCount = new Map();
  for (const row of visible) {
    peopleCount.set(row.employeeLabel,(peopleCount.get(row.employeeLabel) || 0) + 1);
    if (row.project && row.worked > 0) projectCount.set(row.project,(projectCount.get(row.project) || 0) + 1);
  }
  people.forEach((label,index) => {
    const r = index + 2;
    put(index+1,13,label);
    put(index+1,14,formula(`SUMPRODUCT(--EXACT(${last('B')},N${r}),${last('K')})`,peopleCount.get(label) || 0));
  });
  workedProjects.forEach((label,index) => {
    const r = index + 2;
    put(index+1,15,label);
    put(index+1,16,formula(`SUMPRODUCT(--EXACT(${last('F')},P${r}),--(${last('G')}>0),${last('K')})`,projectCount.get(label) || 0));
  });
  const groups = [
    {title:'Worked hours by employee',source:'B',amount:'G',labels:people,key:row => row.employeeLabel,metric:'worked'},
    {title:'Worked hours by team',source:'C',amount:'G',labels:unique(data.map(row => row.team)),key:row => row.team,metric:'worked'},
    {title:'Hours by activity',source:'D',amount:'J',labels:unique(data.map(row => row.activity)),key:row => row.activity,metric:'activityHours'},
    {title:'Hours by Task Code',source:'F',amount:'J',labels:projectNames,key:row => row.project,metric:'activityHours'},
    {title:weekly ? 'Weekly worked hours' : 'Daily worked hours',source:'L',amount:'G',labels:unique(data.map(row => trendLabel(row.date,weekly))),
      key:row => trendLabel(row.date,weekly),metric:'worked',line:true},
  ];
  const chartSources = groups.map((group,index) => {
    const labelColumn = 17 + index * 2;
    const valueColumn = labelColumn + 1;
    const labels = group.labels.length ? group.labels : ['No records'];
    const amounts = new Map();
    for (const row of visible) {
      const label = group.key(row);
      amounts.set(label,(amounts.get(label) || 0) + (row[group.metric] || 0));
    }
    const cached = labels.map(label => amounts.get(label) || 0);
    labels.forEach((label,i) => {
      put(i+1,labelColumn,label);
      put(i+1,valueColumn,formula(`SUMPRODUCT(--EXACT(${last(group.source)},${column(labelColumn)}${i+2}),${last('K')},${last(group.amount)})`,cached[i]));
    });
    return {...group,labels,cached,labelRef:helperRange(column(labelColumn),labels.length+1),valueRef:helperRange(column(valueColumn),labels.length+1)};
  });
  const summary = window.TimesheetReports.totals(visible);
  const total = col => `SUMPRODUCT(${helperRange(col,sourceEnd)},${helperRange('K',sourceEnd)})`;
  const count = (col, length) => `COUNTIF(${helperRange(col,Math.max(2,length+1))},">0")`;
  const kpi = [
    ['Worked hours',formula(total('G'),summary.worked,styles.kpiHours)],
    ['Employees included',formula(count('O',people.length),summary.people,styles.kpi)],
    ['Avg. worked hours',formula('IFERROR(A11/C11,0)',summary.average,styles.kpiHours)],
    ['Approved leave hours',formula(total('H'),summary.leave,styles.kpiHours)],
    ['Approved permission hours',formula(total('I'),summary.permission,styles.kpiHours)],
    ['Projects worked on',formula(count('Q',workedProjects.length),summary.projects,styles.kpi)],
  ];
  const selections = filters.filter(filter => period[filter.key]).map(filter => `${filter.heading} ${filterNames[filter.key] || period[filter.key]}`);
  const dash = [
    [named('ARSÈNE Timesheet Dashboard',styles.title)],
    [named(`Generated ${new Date().toISOString().replace('T',' ').slice(0,16)} UTC · Export period ${period.from} to ${period.to}`,styles.muted)],
    [named(selections.length ? 'Export filters · ' + selections.join(' | ') : 'Export filters · All',styles.muted)],
    [named('Edit the shaded cells to filter the records included in this export.',styles.muted)],
    [null,null,null,null,null,null,null,null,'Team / vertical',null,null,'Activity code / name'],
    ['From',number(excelDate(period.from),styles.dateFilter),'To',number(excelDate(period.to),styles.dateFilter),'Employee',
      named(initial.employee,styles.filter),null,null,named(initial.team,styles.filter),null,null,named(initial.activity,styles.filter)],
    ['Client',named(initial.client,styles.filter),null,null,'Project',named(initial.project,styles.filter)],
    [formula(`IF(SUM(${helperRange('K',sourceEnd)})=0,"No records found for the selected filters","")`,
      visible.length ? '' : 'No records found for the selected filters',styles.muted)],
    [],
    kpi.flatMap(([label]) => [named(label,styles.label),named('',styles.label)]),
    kpi.flatMap(([,value]) => [value,named('',styles.kpi)]),
  ];
  const merges = ['A1:N1','A2:N2','A3:N3','A4:N4','F6:G6','I6:J6','L6:N6',
    'B7:D7','F7:J7','A8:N8','A10:B10','C10:D10','E10:F10','G10:H10','I10:J10','K10:L10',
    'A11:B11','C11:D11','E11:F11','G11:H11','I11:J11','K11:L11'];
  return {dash,helper,chartSources,validations,names,merges};
}

function chartXml(group) {
  const categoryCache = group.labels.map((label,i) => `<c:pt idx="${i}"><c:v>${xml(label)}</c:v></c:pt>`).join('');
  const valueCache = group.cached.map((value,i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('');
  const axis = '<c:axId val="111"/><c:axId val="112"/>';
  const series = `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>Hours</c:v></c:tx>
    <c:spPr>${group.line ? '<a:ln w="28575"><a:solidFill><a:srgbClr val="1E6B42"/></a:solidFill></a:ln>' :
      '<a:solidFill><a:srgbClr val="267349"/></a:solidFill>'}</c:spPr>
    ${group.line ? '<c:marker><c:symbol val="none"/></c:marker>' : ''}
    <c:cat><c:strRef><c:f>${xml(group.labelRef)}</c:f><c:strCache><c:ptCount val="${group.labels.length}"/>${categoryCache}</c:strCache></c:strRef></c:cat>
    <c:val><c:numRef><c:f>${xml(group.valueRef)}</c:f><c:numCache><c:formatCode>0.00</c:formatCode><c:ptCount val="${group.cached.length}"/>${valueCache}</c:numCache></c:numRef></c:val></c:ser>`;
  const plot = group.line ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="0"/>${axis}</c:lineChart>` :
    `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="65"/>${axis}</c:barChart>`;
  return `${declaration}<c:chartSpace xmlns:c="${chartNs}" xmlns:a="${graphics}"><c:lang val="en-US"/><c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1250"/><a:t>${xml(group.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
    <c:plotArea><c:layout/>${plot}
      <c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/>
        <c:tickLblPos val="low"/><c:crossAx val="112"/><c:crosses val="autoZero"/><c:auto val="1"/>
        <c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:tickLblSkip val="${Math.max(1,Math.ceil(group.labels.length/8))}"/></c:catAx>
      <c:valAx><c:axId val="112"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling>
        <c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="0.0" sourceLinked="0"/><c:tickLblPos val="nextTo"/>
        <c:crossAx val="111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx></c:plotArea>
    <c:plotVisOnly val="0"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}
function drawingXml(groups) {
  function point(kind,col,row) {
    return `<xdr:${kind}><xdr:col>${col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${kind}>`;
  }
  return `${declaration}<xdr:wsDr xmlns:xdr="${drawing}" xmlns:a="${graphics}" xmlns:r="${office}" xmlns:c="${chartNs}">
    ${groups.map((group,index) => {
      const col = index % 2 ? 8 : 0;
      const row = 12 + Math.floor(index / 2) * 15;
      return `<xdr:twoCellAnchor>${point('from',col,row)}${point('to',index === 4 ? 15 : col + 7,row + 14)}
        <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${index+2}" name="${xml(group.title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
        <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${chartNs}">
          <c:chart r:id="rId${index+1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
    }).join('')}</xdr:wsDr>`;
}
async function build(rows, period, filterNames = {}, outputType = 'blob') {
  if (!window.JSZip) throw new Error('The Excel export library is unavailable. Reload the page and try again.');
  const zip = new window.JSZip();
  const dash = dashboardData(rows,period,filterNames);
  const tables = reportTables(rows);
  const names = ['Dashboard',...tables.map(([name]) => name),helperName];
  const sheets = names.map((_,n) => `worksheets/sheet${n+1}.xml`);
  const charts = dash.chartSources.map((_,n) => `charts/chart${n+1}.xml`);
  const contentTypes = [
    ['xl/workbook.xml','spreadsheetml.sheet.main'],['xl/styles.xml','spreadsheetml.styles'],
    ...sheets.map(path => ['xl/' + path,'spreadsheetml.worksheet']),
    ['xl/drawings/drawing1.xml','drawing'],
    ...charts.map(path => ['xl/' + path,'drawingml.chart']),
  ];
  zip.file('[Content_Types].xml',`${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    ${contentTypes.map(([path,type]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels',relationships([['officeDocument','xl/workbook.xml']]));
  zip.file('xl/workbook.xml',`${declaration}<workbook xmlns="${spreadsheet}" xmlns:r="${office}">
    <bookViews><workbookView activeTab="0" firstSheet="0"/></bookViews>
    <sheets>${names.map((name,i) => `<sheet name="${xml(name)}" sheetId="${i+1}" r:id="rId${i+1}"${name === helperName ? ' state="hidden"' : ''}/>`).join('')}</sheets>
    <definedNames>${dash.names.map(([name,ref]) => `<definedName name="${name}">${xml(ref)}</definedName>`).join('')}</definedNames>
    <calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1"/></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels',relationships([...sheets.map(path => ['worksheet',path]),['styles','styles.xml']]));
  zip.file('xl/styles.xml',stylesXml);
  zip.file('xl/' + sheets[0],sheet(dash.dash,{dashboard:true,selected:true,validations:dash.validations,merges:dash.merges,widths:[15,14,14,14,16,17,12,16,15,15,17,16,13,13,10]}));
  tables.forEach(([,table,widths],i) => zip.file('xl/' + sheets[i+1],sheet(table,{widths,filter:true})));
  zip.file('xl/' + sheets.at(-1),sheet(Array.from(dash.helper,row => row || [])));
  zip.file('xl/worksheets/_rels/sheet1.xml.rels',relationships([['drawing','../drawings/drawing1.xml']]));
  zip.file('xl/drawings/drawing1.xml',drawingXml(dash.chartSources));
  zip.file('xl/drawings/_rels/drawing1.xml.rels',relationships(charts.map(path => ['chart','../' + path])));
  dash.chartSources.forEach((group,i) => zip.file('xl/' + charts[i],chartXml(group)));
  return zip.generateAsync({type:outputType,compression:'DEFLATE',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
async function download(rows, period, names) {
  const blob = await build(rows,period,names);
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = `timesheet-${period.from}_to_${period.to}.xlsx`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}
window.TimesheetWorkbook = {build,download};
})();
