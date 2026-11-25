// DESIGN: v2-test-design.md#deepseek-calendar
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as calc from '../src/calc';
import { HistoryService } from '../src/services/historyService';
import { DashboardPanel } from '../src/presenters/dashboard';
import { Scheduler } from '../src/services/scheduler';
import { LocalUsageService } from '../src/services/localUsageService';
import { DeepseekPricingProvider } from '../src/providers/deepseek/pricing';
import { Script } from 'vm';
import { defaultState } from '../src/store';

const now = Date.parse('2026-11-25T15:30:00+08:00');
const day = Date.parse('2026-11-25T00:00:00+08:00');
const week = Date.parse('2026-11-19T00:00:00+08:00');
const entry = (timestamp: number) => ({timestamp, inputOther: 1, output: 2, inputCacheRead: 3, inputCacheCreation: 0, cost: 1, model: 'deepseek-flash'});
describe('DeepSeek calendar windows', () => {
 afterEach(() => sinon.restore());
 it('labels only the daily curve ending midnight as 24:00:00', () => {
  const format = calc.formatDeepseekCurveTime as any;
  const end = day + 86400000;
  expect(format(day,false,end)).to.equal('00:00:00');
  expect(format(end-1000,false,end)).to.equal('23:59:59');
  expect(format(end,false,end)).to.equal('24:00:00');
  expect(format(end,false)).to.equal('00:00:00');
  expect(format(end,true,end)).to.equal('11.26-00:00');
  expect(format(now,false,now)).to.equal('15:30:00');
 });
 it('shows daily and seven-day costs together with compact numeric icons', () => {
  for (const lang of ['en','zh-CN']) {
   const html = (DashboardPanel.prototype as any).getHtml.call({store:{getState:()=>({...defaultState(),activeProvider:'deepseek'})}},'nonce',lang);
   const row = html.match(/<div id="deepseek-calendar-totals"[\s\S]*?<\/div>/)![0];
   expect(row).to.include('1️⃣');expect(row).to.include('7️⃣');
   expect(row).to.include('id="deepseek-cost-day"');expect(row).to.include('id="deepseek-cost-week"');
   expect(row).not.to.include('class="progress-labels"');
  }
 });
 it('uses Beijing midnight across UTC dates, month and year boundaries', () => {
  const windows = (calc as any).deepseekCalendarWindows;
  expect(windows(now)).to.deep.equal({dayStart: day, dayEnd: day + 86400000, weekStart: week, weekEnd: day + 86400000});
  expect(windows(Date.parse('2026-12-31T16:00:00Z')).dayStart).to.equal(Date.parse('2027-01-01T00:00:00+08:00'));
  expect(windows(day - 1).dayStart).to.equal(day - 86400000);
  expect(calc.formatDeepseekDay(day)).to.equal('2026-11-25');
  expect((calc as any).formatDeepseekCurveTime(day, false)).to.equal('00:00:00');
  expect((calc as any).formatDeepseekCurveTime(day, true)).to.equal('11.25-00:00');
 });
 it('ignores rolling and stale cached anchors in dashboard and scheduler', () => {
  const state = {...defaultState(), activeProvider: 'deepseek', windowAnchors: {providerId:'deepseek',window5hStartMs:0,window7dStartMs:0}};
  const starts = (DashboardPanel.prototype as any).resolveDashboardWindowStarts.call({},state,now);
  expect(starts).to.deep.equal({window5hStart:day,window7dStart:week});
  const anchors = (Scheduler.prototype as any).stateWindowAnchors.call({store:{getState:()=>state},currentProviderId:()=> 'deepseek'},now);
  expect(anchors.window5hStartMs).to.equal(day);expect(anchors.window5hResetAtMs).to.equal(day+86400000);
  expect(anchors.window7dStartMs).to.equal(week);expect(anchors.window7dResetAtMs).to.equal(day+86400000);
 });
 it('aggregates local day and seven dates with exact boundaries, excluding future records', async () => {
  sinon.useFakeTimers(now);
  const service = new LocalUsageService([]);
  service.setProvider({id:'deepseek',localUsage:{scanSessions:async()=>[entry(week-1),entry(week),entry(day-1),entry(day),entry(now+1)]},pricing:{getPricing:()=>({}),calculateCost:()=>1}} as any);
  const result = await (service as any).aggregateFromProvider({windowResetAtMs:now,weeklyResetAtMs:now});
  expect(result.requests5h).to.equal(1);expect(result.requestsToday).to.equal(1);
  expect(result.requests7d).to.equal(3);expect(result.cost7d).to.equal(3);
 });
 it('builds full midnight-to-midnight day curves and daily history for DeepSeek only', () => {
  sinon.useFakeTimers(now);
  const h = new HistoryService();
  const options = h.buildCostCurveOptions([], {window5hStartMs:day,window7dStartMs:week,calendarDays:true} as any);
  expect(options.options5h[0]).to.include({startMs:day,endMs:day+86400000});
  expect(options.options5h[1].startMs).to.equal(day-86400000);
  const heat = h.buildHeatmapData([entry(day)], {window5hStartMs:day,window7dStartMs:week,calendarDays:true} as any);
  expect(heat.cycles5hByModel.slice(-1)[0].tokensTotal).to.equal(6);
  expect(heat.cycles5hByModel.slice(-1)[0].date).to.equal('2026-11-25');
  const points = h.buildCostCurve([entry(day-1),entry(day),entry(day+1),entry(now+1),entry(day+86400000)], '5h',day,day+86400000);
  expect(points[0]).to.include({tMs:day,cumulativeRmb:0});
  expect(points.filter(p=>p.sample).map(p=>p.cumulativeRmb)).to.deep.equal([1,2]);
  expect(points[points.length-1]).to.include({tMs:day+86400000,cumulativeRmb:null});
  expect(h.buildCostCurveOptions([]).options5h[0].endMs-h.buildCostCurveOptions([]).options5h[0].startMs).to.equal(5*3600000);
 });
 it('keeps daily heatmaps in UTC+8 even when the host timezone is UTC', () => {
  const previous = process.env.TZ;
  const previousZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
   process.env.TZ = 'UTC'; sinon.useFakeTimers(day + 3600000);
   const heat = new HistoryService().buildHeatmapData([entry(day),entry(day-1)], {calendarDays:true} as any);
   expect(heat.daily.slice(-1)[0].sessionCount).to.equal(1);
   expect(heat.daily.slice(-1)[0].date).to.equal('2026-11-25');
   expect(heat.dailyByModel.slice(-1)[0].tokensTotal).to.equal(6);
  } finally { process.env.TZ = previous ?? previousZone; if (previous === undefined) delete process.env.TZ; }
 });
 it('renders dedicated bilingual 1D controls with calendar scope in tooltips', () => {
  for (const lang of ['en','zh-CN']) {
   const html=(DashboardPanel.prototype as any).getHtml.call({store:{getState:()=>({...defaultState(),activeProvider:'deepseek'})}},'nonce',lang);
   expect(html).to.include('1D');expect(html).not.to.include('>5h window<');
   expect(html).to.include('UTC+8');
   const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
   for (const script of scripts) new Script(script[1]);
  }
 });
 it('keeps detailed hours, month boundaries and drill-downs in UTC+8 on a UTC host', () => {
  const previous = process.env.TZ;
  const previousZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
   process.env.TZ = 'UTC'; sinon.useFakeTimers(day + 3600000);
   const parts = (calc as any).deepseekCalendarDate(day);
   const monthStart = Date.parse('2026-11-01T00:00:00+08:00');
   expect(parts).to.deep.equal({dayKey:'2026-11-25',monthKey:'2026-11-01',hourKey:'00:00',monthStartMs:monthStart});
   const entries = [entry(monthStart-1),entry(monthStart),entry(day-1),entry(day)];
   const h = new HistoryService();
   const data = h.buildDashboardAggregates(entries, {todayStartMs:day,window5hStartMs:day,
    window7dStartMs:week,window30dStartMs:monthStart,monthStartMs:monthStart,calendarDays:true} as any);
   expect(data.hourlyForToday.map(r=>r.hour)).to.deep.equal(['00:00']);
   expect(data.dailyForThisMonth.map(r=>r.date)).to.deep.equal(['2026-11-01','2026-11-24','2026-11-25']);
   expect(data.monthlyForAllTime.map(r=>r.date)).to.deep.equal(['2026-10-01','2026-11-01']);
   expect(h.aggregateHourlyForDate(entries,'2026-11-25',true).map(r=>r.hour)).to.deep.equal(['00:00']);
   expect(h.aggregateDailyForMonth(entries,'2026-11-01',true).map(r=>r.date)).to.deep.equal(['2026-11-01','2026-11-24','2026-11-25']);
   const state = {...defaultState(),activeProvider:'deepseek',usageEntries:entries};
   const panel = {historyService:h,resolveDashboardWindowStarts:(DashboardPanel.prototype as any).resolveDashboardWindowStarts,
    buildKimiUsageData:(DashboardPanel.prototype as any).buildKimiUsageData};
   const message = (DashboardPanel.prototype as any).buildDashboardMessage.call(panel,state);
   expect(message.dashboard.thisMonth.messageCount).to.equal(3);
   expect(message.dashboard.hourlyForToday.map((r:any)=>r.hour)).to.deep.equal(['00:00']);
   process.env.TZ = 'America/Los_Angeles';
   const html = (DashboardPanel.prototype as any).getHtml.call({store:{getState:()=>state}},'nonce','en');
   const shortDate = html.match(/function fmtDateShort\(iso\) \{[^\n]+\}/)![0];
   expect(new Script(shortDate + '\nfmtDateShort("2026-11-25")').runInNewContext()).to.equal('11.25');
  } finally { process.env.TZ = previous ?? previousZone; if (previous === undefined) delete process.env.TZ; }
 });
 it('matches the controlled official export at peak rates without counting repeated message records twice', async () => {
  sinon.useFakeTimers(Date.parse('2026-11-25T16:50:00+08:00'));
  const first = {...entry(Date.parse('2026-11-25T16:42:14+08:00')),inputOther:231,inputCacheRead:23680,output:52,messageId:'first'};
  const second = {...entry(Date.parse('2026-11-25T16:42:44+08:00')),inputOther:164,inputCacheRead:23808,output:722,messageId:'second'};
  const service = new LocalUsageService([]);
  service.setProvider({id:'deepseek',localUsage:{scanSessions:async()=>[first,{...first},second,{...second}]},pricing:new DeepseekPricingProvider()} as any);
  const result = await service.getLocalUsage();
  expect(result.requests5h).to.equal(2);
  expect(result.tokensIn5h).to.equal(395);
  expect(result.tokensCacheRead5h).to.equal(47488);
  expect(result.tokensOut5h).to.equal(774);
  expect(result.cost5h).to.be.closeTo(0.00888152,1e-12);
 });
});
