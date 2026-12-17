import { ConflictException, CreateScheduleCommand, DeleteScheduleCommand, ResourceNotFoundException, SchedulerClient } from '@aws-sdk/client-scheduler';
import type { TimerPayload, Timers } from '../../core/ports.js';

/** `at(yyyy-mm-ddThh:mm:ss)` in UTC. Scheduler works to the second; a timer is never early. */
export function atExpression(ms: number): string {
  return `at(${new Date(Math.ceil(ms / 1000) * 1000).toISOString().slice(0, 19)})`;
}

/** Schedule names: 1-64 of [0-9a-zA-Z-_.]. */
export function scheduleName(name: string): string {
  const n = name.replace(/[^0-9a-zA-Z_.-]/g, '-');
  if (n.length < 1 || n.length > 64) throw new Error('bad timer name');
  return n;
}

/**
 * EventBridge Scheduler one-time schedules that invoke the timer Lambda and then delete
 * themselves. The payload holds only a ticket id and a number: no location, token or person.
 */
export class SchedulerTimers implements Timers {
  constructor(
    private group: string,
    private targetArn: string,
    private roleArn: string,
    private client = new SchedulerClient({}),
  ) {}

  async set(name: string, atMs: number, payload: TimerPayload) {
    try {
      await this.client.send(
        new CreateScheduleCommand({
          Name: scheduleName(name),
          GroupName: this.group,
          ScheduleExpression: atExpression(atMs),
          ScheduleExpressionTimezone: 'UTC',
          FlexibleTimeWindow: { Mode: 'OFF' },
          ActionAfterCompletion: 'DELETE',
          Target: { Arn: this.targetArn, RoleArn: this.roleArn, Input: JSON.stringify(payload), RetryPolicy: { MaximumRetryAttempts: 3 } },
        }),
      );
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e; // already set: fine, set is idempotent
    }
  }

  async clear(name: string) {
    try {
      await this.client.send(new DeleteScheduleCommand({ Name: scheduleName(name), GroupName: this.group }));
    } catch (e) {
      if (!(e instanceof ResourceNotFoundException)) throw e;
    }
  }
}
