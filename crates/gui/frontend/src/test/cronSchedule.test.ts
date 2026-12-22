import { describe, it, expect } from 'vitest';
import { translate } from '../I18nContext';
import {
  describeSchedule,
  parseCronToSchedule,
  scheduleToCron,
} from '../cronSchedule';

const zh = (key: string, params?: Record<string, string | number>) =>
  translate('zh', key, params);

describe('cronSchedule', () => {
  it('roundtrips interval, daily, weekdays, weekly, and monthly schedules', () => {
    const cases = [
      '*/10 * * * *',
      '* * * * *',
      '0 * * * *',
      '0 */2 * * *',
      '30 20 * * *',
      '0 9 * * 1-5',
      '15 18 * * 1,3,5',
      '0 8 15 * *',
    ];
    for (const cron of cases) {
      const parsed = parseCronToSchedule(cron);
      expect(parsed.kind).not.toBe('custom');
      expect(scheduleToCron(parsed)).toBe(cron);
    }
  });

  it('parses aliases and normalizes weekday 7 to 0', () => {
    expect(parseCronToSchedule('@hourly')).toMatchObject({
      kind: 'interval',
      intervalUnit: 'hour',
      intervalValue: 1,
    });
    expect(parseCronToSchedule('@daily')).toMatchObject({
      kind: 'daily',
      time: '00:00',
    });
    expect(parseCronToSchedule('@weekly')).toMatchObject({
      kind: 'weekly',
      weekdays: [0],
      time: '00:00',
    });
    expect(parseCronToSchedule('@monthly')).toMatchObject({
      kind: 'monthly',
      dayOfMonth: 1,
      time: '00:00',
    });
    expect(parseCronToSchedule('0 20 * * 7')).toMatchObject({
      kind: 'weekly',
      weekdays: [0],
      time: '20:00',
    });
  });

  it('falls back to custom for CRON_TZ, non-divisor intervals, and complex crons', () => {
    for (const raw of [
      'CRON_TZ=UTC 0 12 * * *',
      '*/7 * * * *',
      '0 */5 * * *',
      '15 9,18 */3 * *',
      '0 9 * 1 *',
    ]) {
      const parsed = parseCronToSchedule(raw);
      expect(parsed.kind).toBe('custom');
      expect(scheduleToCron(parsed)).toBe(raw);
    }
  });

  it('produces readable Chinese descriptions', () => {
    expect(describeSchedule('*/10 * * * *', zh)).toBe('每 10 分钟');
    expect(describeSchedule('0 */2 * * *', zh)).toBe('每 2 小时');
    expect(describeSchedule('0 20 * * *', zh)).toBe('每天 20:00');
    expect(describeSchedule('0 9 * * 1-5', zh)).toBe('工作日 09:00');
    expect(describeSchedule('0 20 * * 1,3,5', zh)).toBe('每周一、三、五 20:00');
    expect(describeSchedule('0 9 1 * *', zh)).toBe('每月 1 日 09:00');
    expect(describeSchedule('15 9,18 */3 * *', zh)).toBe('15 9,18 */3 * *');
  });
});
