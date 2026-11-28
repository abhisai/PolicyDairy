import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { sendNotification, setVapidDetails } from "web-push";

function isAuthorized(request) {
  const expected = process.env.CRON_SECRET;
  const authorization = request.headers.authorization || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!expected) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  if (suppliedBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(suppliedBytes, expectedBytes);
}

function dateInTimeZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addOneDay(date) {
  const nextDay = new Date(`${date}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return nextDay.toISOString().slice(0, 10);
}

function incrementReminder(counts, workspaceId, date, today, tomorrow, kind) {
  if (date !== today && date !== tomorrow) return;
  const workspaceCounts = counts.get(workspaceId) || {
    today: { leads: 0, renewals: 0 },
    tomorrow: { leads: 0, renewals: 0 },
  };
  workspaceCounts[date === today ? "today" : "tomorrow"][kind] += 1;
  counts.set(workspaceId, workspaceCounts);
}

function formatCount(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function notificationBody(counts) {
  const todayCount = counts.today.leads + counts.today.renewals;
  const tomorrowCount = counts.tomorrow.leads + counts.tomorrow.renewals;
  const parts = [];
  if (todayCount) {
    const details = [];
    if (counts.today.leads) details.push(formatCount(counts.today.leads, "follow-up"));
    if (counts.today.renewals) details.push(formatCount(counts.today.renewals, "renewal"));
    parts.push(`${details.join(" and ")} due today`);
  }
  if (tomorrowCount) {
    const details = [];
    if (counts.tomorrow.leads) details.push(formatCount(counts.tomorrow.leads, "follow-up"));
    if (counts.tomorrow.renewals) details.push(formatCount(counts.tomorrow.renewals, "renewal"));
    parts.push(`${details.join(" and ")} due tomorrow`);
  }
  return `${parts.join(". ")}. Open PolicyDairy to review.`;
}

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed" });
  }
  if (!isAuthorized(request)) {
    return response.status(401).json({ error: "Unauthorized" });
  }

  const requiredEnvironment = [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "VAPID_PUBLIC_KEY",
    "VAPID_PRIVATE_KEY",
    "VAPID_SUBJECT",
  ];
  const missingEnvironment = requiredEnvironment.filter((name) => !process.env[name]);
  if (missingEnvironment.length) {
    console.error("Reminder job is missing required environment configuration.", missingEnvironment);
    return response.status(500).json({ error: "Reminder delivery is not configured" });
  }

  try {
    const timeZone = process.env.REMINDER_TIME_ZONE || "Asia/Kolkata";
    const today = dateInTimeZone(new Date(), timeZone);
    const tomorrow = addOneDay(today);
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const [leadResult, policyResult, subscriptionResult] = await Promise.all([
      supabase.from("leads")
        .select("workspace_id, follow_up_date")
        .eq("follow_up_completed", false)
        .gte("follow_up_date", today)
        .lte("follow_up_date", tomorrow),
      supabase.from("policies")
        .select("workspace_id, renewal_date")
        .eq("status", "active")
        .gte("renewal_date", today)
        .lte("renewal_date", tomorrow),
      supabase.from("push_subscriptions").select("endpoint, workspace_id, subscription"),
    ]);
    if (leadResult.error) throw new Error(`Could not load due lead reminders: ${leadResult.error.message}`);
    if (policyResult.error) throw new Error(`Could not load due policy reminders: ${policyResult.error.message}`);
    if (subscriptionResult.error) throw new Error(`Could not load push subscriptions: ${subscriptionResult.error.message}`);

    const counts = new Map();
    for (const lead of leadResult.data) {
      incrementReminder(counts, lead.workspace_id, lead.follow_up_date, today, tomorrow, "leads");
    }
    for (const policy of policyResult.data) {
      incrementReminder(counts, policy.workspace_id, policy.renewal_date, today, tomorrow, "renewals");
    }

    setVapidDetails(
      process.env.VAPID_SUBJECT,
      process.env.VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY,
    );
    const payloadByWorkspace = new Map();
    const deliveries = await Promise.all(subscriptionResult.data.map(async (entry) => {
      const workspaceCounts = counts.get(entry.workspace_id);
      if (!workspaceCounts) return "skipped";

      const payload = payloadByWorkspace.get(entry.workspace_id) || {
        title: "PolicyDairy reminders",
        body: notificationBody(workspaceCounts),
        url: "/",
        tag: `policydairy-reminders-${today}`,
      };
      payloadByWorkspace.set(entry.workspace_id, payload);

      try {
        await sendNotification(entry.subscription, JSON.stringify(payload));
        return "delivered";
      } catch (error) {
        const statusCode = Number(error?.statusCode);
        if (statusCode === 404 || statusCode === 410) {
          const { error: deleteError } = await supabase
            .from("push_subscriptions")
            .delete()
            .eq("endpoint", entry.endpoint);
          if (deleteError) throw new Error(`Could not remove expired push subscription: ${deleteError.message}`);
          return "expired";
        }
        console.error("Push reminder delivery failed.", { statusCode: statusCode || "unknown" });
        return "failed";
      }
    }));

    const result = {
      date: today,
      delivered: deliveries.filter((delivery) => delivery === "delivered").length,
      failed: deliveries.filter((delivery) => delivery === "failed").length,
      expired: deliveries.filter((delivery) => delivery === "expired").length,
    };
    return response.status(result.failed ? 502 : 200).json(result);
  } catch (error) {
    console.error("Reminder job failed.", error instanceof Error ? error.message : "Unknown error");
    return response.status(500).json({ error: "Reminder job failed" });
  }
}
