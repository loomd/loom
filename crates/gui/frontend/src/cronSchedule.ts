export type ScheduleKind =
  | 'interval'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'monthly'
  | 'custom';

export type IntervalUnit = 'minute' | 'hour';

export interface ScheduleState {
  kind: ScheduleKind;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  time: string;
  weekdays: number[];
  dayOfMonth: number;
  customCron: string;
}

export const INTERVAL_MINUTE_OPTIONS = [1, 2, 5, 10, 15, 20, 30] as const;
export const INTERVAL_HOUR_OPTIONS = [1, 2, 3, 4, 6, 8, 12] as const;
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

type Translator = (key: string, params?: Record<string, string | number>) => string;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIntStrict(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const val = Number(raw);
  return val >= min && val <= max ? val : null;
}

function parseTime(time: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return { hour: 20, minute: 0 };
  const hour = Math.max(0, Math.min(23, Number(match[1])));
  const minute = Math.max(0, Math.min(59, Number(match[2])));
  return { hour, minute };
}

function normalizeWeekdays(rawList: number[]): number[] {
  const set = new Set<number>();
  for (const d of rawList) {
    if (d === 7) set.add(0);
    else if (d >= 0 && d <= 6) set.add(d);
  }
  if (set.size === 0) return [1];
  return WEEKDAY_ORDER.filter((d) => set.has(d));
}

function parseDowList(expr: string): number[] | null {
  const parts = expr.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const result = new Set<number>();
  for (const part of parts) {
    if (part.includes('-')) {
      const [aStr, bStr] = part.split('-');
      const a = parseIntStrict(aStr, 0, 7);
      const b = parseIntStrict(bStr, 0, 7);
      if (a === null || b === null || a > b) return null;
      for (let d = a; d <= b; d += 1) {
        result.add(d === 7 ? 0 : d);
      }
    } else {
      const d = parseIntStrict(part, 0, 7);
      if (d === null) return null;
      result.add(d === 7 ? 0 : d);
    }
  }
  return WEEKDAY_ORDER.filter((d) => result.has(d));
}

export function defaultScheduleState(): ScheduleState {
  return {
    kind: 'daily',
    intervalValue: 10,
    intervalUnit: 'minute',
    time: '20:00',
    weekdays: [1],
    dayOfMonth: 1,
    customCron: '0 20 * * *',
  };
}

export function parseCronToSchedule(rawCron: string): ScheduleState {
  const cron = rawCron.trim();
  const base = defaultScheduleState();
  base.customCron = cron || base.customCron;

  // Preserve embedded CRON_TZ= prefix verbatim in custom mode.
  if (!cron || cron.startsWith('CRON_TZ=')) {
    return { ...base, kind: 'custom' };
  }

  const lower = cron.toLowerCase();
  if (lower === '@hourly') {
    return { ...base, kind: 'interval', intervalValue: 1, intervalUnit: 'hour' };
  }
  if (lower === '@daily' || lower === '@midnight') {
    return { ...base, kind: 'daily', time: '00:00' };
  }
  if (lower === '@weekly') {
    return { ...base, kind: 'weekly', weekdays: [0], time: '00:00' };
  }
  if (lower === '@monthly') {
    return { ...base, kind: 'monthly', dayOfMonth: 1, time: '00:00' };
  }

  const parts = cron.split(/\s+/);
  if (parts.length !== 5) {
    return { ...base, kind: 'custom' };
  }

  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = parts;
  if (monthExpr !== '*') {
    return { ...base, kind: 'custom' };
  }

  // Every N minutes (only exact divisors of 60).
  const minStepMatch = /^\*\/(\d+)$/.exec(minExpr);
  if (minStepMatch && hourExpr === '*' && domExpr === '*' && dowExpr === '*') {
    const step = Number(minStepMatch[1]);
    if ((INTERVAL_MINUTE_OPTIONS as readonly number[]).includes(step)) {
      return { ...base, kind: 'interval', intervalValue: step, intervalUnit: 'minute' };
    }
    return { ...base, kind: 'custom' };
  }

  // Every minute: * * * * *
  if (minExpr === '*' && hourExpr === '*' && domExpr === '*' && dowExpr === '*') {
    return { ...base, kind: 'interval', intervalValue: 1, intervalUnit: 'minute' };
  }

  const minute = parseIntStrict(minExpr, 0, 59);
  if (minute === null) {
    return { ...base, kind: 'custom' };
  }

  // Every N hours on the hour: 0 */N * * * or 0 * * * *
  if (minute === 0 && domExpr === '*' && dowExpr === '*') {
    if (hourExpr === '*') {
      return { ...base, kind: 'interval', intervalValue: 1, intervalUnit: 'hour' };
    }
    const hourStepMatch = /^\*\/(\d+)$/.exec(hourExpr);
    if (hourStepMatch) {
      const step = Number(hourStepMatch[1]);
      if ((INTERVAL_HOUR_OPTIONS as readonly number[]).includes(step)) {
        return { ...base, kind: 'interval', intervalValue: step, intervalUnit: 'hour' };
      }
      return { ...base, kind: 'custom' };
    }
  }

  const hour = parseIntStrict(hourExpr, 0, 23);
  if (hour === null) {
    return { ...base, kind: 'custom' };
  }
  const time = `${pad2(hour)}:${pad2(minute)}`;

  if (domExpr === '*' && dowExpr === '*') {
    return { ...base, kind: 'daily', time };
  }

  if (domExpr === '*' && dowExpr === '1-5') {
    return { ...base, kind: 'weekdays', time };
  }

  if (domExpr === '*' && dowExpr !== '*') {
    const dows = parseDowList(dowExpr);
    if (dows && dows.length > 0) {
      if (dows.length === 5 && [1, 2, 3, 4, 5].every((d) => dows.includes(d))) {
        return { ...base, kind: 'weekdays', time };
      }
      return { ...base, kind: 'weekly', weekdays: dows, time };
    }
    return { ...base, kind: 'custom' };
  }

  if (dowExpr === '*') {
    const dom = parseIntStrict(domExpr, 1, 31);
    if (dom !== null) {
      return { ...base, kind: 'monthly', dayOfMonth: dom, time };
    }
  }

  return { ...base, kind: 'custom' };
}

export function scheduleToCron(state: ScheduleState): string {
  switch (state.kind) {
    case 'interval': {
      if (state.intervalUnit === 'minute') {
        const step = Math.max(1, Math.min(30, Math.round(state.intervalValue)));
        return step === 1 ? '* * * * *' : `*/${step} * * * *`;
      }
      const step = Math.max(1, Math.min(12, Math.round(state.intervalValue)));
      return step === 1 ? '0 * * * *' : `0 */${step} * * *`;
    }
    case 'daily': {
      const { hour, minute } = parseTime(state.time);
      return `${minute} ${hour} * * *`;
    }
    case 'weekdays': {
      const { hour, minute } = parseTime(state.time);
      return `${minute} ${hour} * * 1-5`;
    }
    case 'weekly': {
      const { hour, minute } = parseTime(state.time);
      const days = normalizeWeekdays(state.weekdays);
      return `${minute} ${hour} * * ${days.join(',')}`;
    }
    case 'monthly': {
      const { hour, minute } = parseTime(state.time);
      const day = Math.max(1, Math.min(31, Math.round(state.dayOfMonth)));
      return `${minute} ${hour} ${day} * *`;
    }
    case 'custom':
    default:
      return state.customCron.trim();
  }
}

export function describeSchedule(cron: string, t: Translator): string {
  const parsed = parseCronToSchedule(cron);
  switch (parsed.kind) {
    case 'interval':
      return parsed.intervalUnit === 'minute'
        ? t('auto.schedule.descEveryMinutes', { n: parsed.intervalValue })
        : t('auto.schedule.descEveryHours', { n: parsed.intervalValue });
    case 'daily':
      return t('auto.schedule.descDaily', { time: parsed.time });
    case 'weekdays':
      return t('auto.schedule.descWeekdays', { time: parsed.time });
    case 'weekly': {
      const sep = t('auto.schedule.daySep');
      const labels = parsed.weekdays.map((d) => t(`auto.schedule.dow.${d}`)).join(sep);
      return t('auto.schedule.descWeekly', { days: labels, time: parsed.time });
    }
    case 'monthly':
      return t('auto.schedule.descMonthly', { day: parsed.dayOfMonth, time: parsed.time });
    case 'custom':
    default:
      return cron;
  }
}
