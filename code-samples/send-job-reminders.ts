// Supabase Edge Function: send-job-reminders
//
// Invoked every 5 minutes by pg_cron (see migration_push_notifications.sql).
// Finds jobs whose appointment falls ~1 hour from now, sends a Web Push
// notification to the job creator's subscribed devices, and records the send
// in job_reminders_sent so the next run (5 minutes later) doesn't repeat it.
//
// Required secrets (set via `supabase secrets set`, NOT committed here):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY  — generate once with, e.g.,
//     `npx web-push generate-vapid-keys`; the public key must also be set as
//     VITE_VAPID_PUBLIC_KEY in the frontend's env so it can subscribe.
//   VAPID_SUBJECT — a mailto: address or https: URL identifying the sender,
//     required by the Web Push protocol.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically by the
// Supabase platform — no need to set them manually.

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY')!;
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY')!;
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:support@example.com';

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

const REMINDER_TYPE = 'one_hour';
// ±5 minutes around the 1-hour mark matches the 5-minute cron cadence, so a
// job's reminder window is never skipped between two consecutive runs and
// never double-caught by both.
const WINDOW_START_MINUTES = 55;
const WINDOW_END_MINUTES = 65;

interface JobRow {
  id: string;
  job_date: string;
  appointment_time: string | null;
  created_by_user_id: string;
  customer_id: string;
}

interface CustomerRow {
  id: string;
  name: string;
  address: string;
}

interface SubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

Deno.serve(async req => {
  // This function is meant to be invoked only by the pg_cron job below (see
  // migration_push_notifications.sql), carrying the project's service-role
  // key as its bearer token. Nothing in this handler previously checked
  // that at all — the default platform JWT verification only confirms
  // "some validly-signed Supabase key was presented", which the publicly-
  // shipped anon key also satisfies. Since this function uses the
  // service-role client to bypass RLS and read/write every user's jobs,
  // customers and push subscriptions, it must reject any caller that isn't
  // presenting the real service-role secret.
  const authorization = req.headers.get('Authorization');
  if (authorization !== `Bearer ${SERVICE_ROLE_KEY}`) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  const now = new Date();
  const windowStart = new Date(now.getTime() + WINDOW_START_MINUTES * 60000);
  const windowEnd = new Date(now.getTime() + WINDOW_END_MINUTES * 60000);

  // Only planned jobs need a "starting soon" reminder — once work has
  // started there's nothing left to remind about.
  const { data: candidateJobs, error: jobsError } = await supabase
    .from('jobs')
    .select('id, job_date, appointment_time, created_by_user_id, customer_id')
    .eq('status', 'planned')
    .not('appointment_time', 'is', null)
    .gte('job_date', windowStart.toISOString().split('T')[0])
    .lte('job_date', windowEnd.toISOString().split('T')[0]);

  if (jobsError) {
    console.error('Failed to fetch candidate jobs:', jobsError);
    return new Response(JSON.stringify({ error: jobsError.message }), { status: 500 });
  }

  const dueJobs = (candidateJobs as JobRow[] ?? []).filter(job => {
    const scheduled = new Date(`${job.job_date}T${job.appointment_time}`);
    return scheduled >= windowStart && scheduled <= windowEnd;
  });

  let sentCount = 0;

  for (const job of dueJobs) {
    const scheduledFor = new Date(`${job.job_date}T${job.appointment_time}`).toISOString();

    // Skip if this exact (job, reminder type, scheduled time) already sent —
    // the UNIQUE constraint is the real guard; this SELECT just avoids
    // needless push attempts.
    const { data: existing } = await supabase
      .from('job_reminders_sent')
      .select('id')
      .eq('job_id', job.id)
      .eq('reminder_type', REMINDER_TYPE)
      .eq('scheduled_for', scheduledFor)
      .maybeSingle();
    if (existing) continue;

    const [{ data: customer }, { data: subscriptions }] = await Promise.all([
      supabase.from('customers').select('id, name, address').eq('id', job.customer_id).maybeSingle(),
      supabase.from('push_subscriptions').select('*').eq('user_id', job.created_by_user_id),
    ]);

    const typedCustomer = customer as CustomerRow | null;
    const payload = JSON.stringify({
      title: '🔧 עבודה בעוד שעה',
      body: `${typedCustomer?.name ?? 'לקוח'} · ${job.appointment_time} · ${typedCustomer?.address ?? ''}`,
      data: { jobId: job.id },
    });

    let deliveredToAny = false;
    for (const sub of (subscriptions as SubscriptionRow[] ?? [])) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload
        );
        deliveredToAny = true;
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode === 404 || statusCode === 410) {
          // Subscription is gone (uninstalled, permission revoked, etc.) — self-clean.
          await supabase.from('push_subscriptions').delete().eq('id', sub.id);
        } else {
          console.error(`Failed to send push to subscription ${sub.id}:`, err);
        }
      }
    }

    // Record the send even if there were zero subscriptions to deliver to —
    // otherwise a user with notifications off would get re-checked every 5
    // minutes for the same job for no reason. If they subscribe later
    // within the window, that's an acceptable edge case.
    await supabase.from('job_reminders_sent').insert({
      job_id: job.id,
      reminder_type: REMINDER_TYPE,
      scheduled_for: scheduledFor,
    });

    if (deliveredToAny) sentCount += 1;
  }

  return new Response(JSON.stringify({ checked: dueJobs.length, sent: sentCount }), {
    headers: { 'Content-Type': 'application/json' },
  });
});
