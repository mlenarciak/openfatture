import { z } from 'zod';
import { kvFromEnv } from '../repo/index.js';
import { alertRunner } from '../repo/webhook-alerts.js';
import { alertMail } from '../webhooks/alert-mail.js';

const tick = z.strictObject({ scheduled: z.iso.datetime() });

export async function handler(event: unknown, context: { getRemainingTimeInMillis(): number }) {
  if (process.env.WEBHOOK_ALERTS_ENABLED !== 'true' || !process.env.TABLE_NAME || !tick.safeParse(event).success) {
    throw new Error('Webhook alerts are disabled or missing a scheduled tick');
  }
  const runner = alertRunner({ kv: kvFromEnv(), ...alertMail(process.env) });
  const report = await runner.sweep(() => context.getRemainingTimeInMillis() < 15_000);
  console.info(JSON.stringify({ msg: 'webhook_alerts.tick', ...report }));
  if (report.failed) throw new Error('Webhook notification check failed');
  return report;
}
