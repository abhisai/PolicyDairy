import { supabase, supabaseConfigReady } from "./supabase.js";

const clients = [];
const leads = [];
const payouts = [];
const palette = ["lavender", "mint", "peach", "blue", "rose"];
const policyTypes = [
  "Life insurance",
  "Health insurance",
  "Auto insurance",
  "Critical",
  "ULIP",
  "Other",
];
const leadStages = [
  ["new", "New"],
  ["contacted", "Contacted"],
  ["qualified", "Qualified"],
  ["quote_sent", "Quote sent"],
  ["application", "Application"],
  ["documents_pending", "Documents pending"],
  ["won", "Won"],
  ["lost", "Lost"],
];
const panels = {
  dashboard: document.querySelector("#dashboard-view"),
  clients: document.querySelector("#clients-view"),
  payouts: document.querySelector("#payouts-view"),
  analytics: document.querySelector("#analytics-view"),
  leads: document.querySelector("#leads-view"),
  renewals: document.querySelector("#renewals-view"),
};
const authScreen = document.querySelector("#auth-screen");
const appShell = document.querySelector("#app-shell");
const authMessage = document.querySelector("#auth-message");
const modal = document.querySelector("#client-modal");
const payoutModal = document.querySelector("#payout-modal");
const leadModal = document.querySelector("#lead-modal");
const toast = document.querySelector("#toast");
let currentUser = null;
let workspaceId = null;
let workspaceRole = null;
let clientModalOpener = null;
let payoutModalOpener = null;
let leadModalOpener = null;
let payoutYearFilterInitialized = false;
let toastTimer;
let installPrompt = null;
let pushEndpointForCurrentUser = null;
let serviceWorkerRegistrationPromise = null;
const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim() || "";

function dateValue(value) {
  if (!value) return null;
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function localDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function ageFromDateOfBirth(value) {
  const birthDate = dateValue(value);
  if (!birthDate) return "";
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  if (today.getMonth() < birthDate.getMonth()
    || (today.getMonth() === birthDate.getMonth() && today.getDate() < birthDate.getDate())) {
    age -= 1;
  }
  return age >= 0 ? age : "";
}

function formatDate(value, options = { month: "short", day: "numeric", year: "numeric" }) {
  const date = dateValue(value);
  return date ? new Intl.DateTimeFormat(undefined, options).format(date) : "Not set";
}

function daysUntil(value) {
  const date = dateValue(value);
  if (!date) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.ceil((date.getTime() - now.getTime()) / 86400000);
}

function safeText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function initialsFor(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function getPolicies(client) {
  return Array.isArray(client.policies) ? client.policies : [];
}

function primaryPolicy(client) {
  return getPolicies(client)[0] ?? null;
}

function allRenewals(includeOverdue = false) {
  return clients.flatMap((client) => getPolicies(client)
    .filter((policy) => {
      const days = daysUntil(policy.renewal_date);
      return days !== null
        && policy.status !== "cancelled"
        && (includeOverdue || days >= 0);
    })
    .map((policy) => ({ ...client, policy })))
    .sort((a, b) => a.policy.renewal_date.localeCompare(b.policy.renewal_date)
      || a.full_name.localeCompare(b.full_name));
}

function daysSince(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  date.setHours(0, 0, 0, 0);
  return Math.floor((today.getTime() - date.getTime()) / 86400000);
}

function isStaleLead(lead) {
  return !["won", "lost"].includes(lead.stage)
    && (daysSince(lead.last_contacted_at || lead.created_at) ?? -1) >= 14;
}

function leadPriority(lead) {
  const days = lead.follow_up_completed ? null : daysUntil(lead.follow_up_date);
  if (days !== null && days < 0) return 0;
  if (days === 0) return 1;
  if (days !== null && days <= 7) return 2;
  if (isStaleLead(lead)) return 3;
  if (days !== null) return 4;
  return 5;
}

function announce(message, isError = false) {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("toast-error", isError);
  toast.classList.add("visible");
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 4500);
}

function showAuthMessage(message, isError = true) {
  authMessage.textContent = message;
  authMessage.classList.toggle("error", isError);
  authMessage.hidden = false;
}

function clearAuthMessage() {
  authMessage.textContent = "";
  authMessage.hidden = true;
  authMessage.classList.remove("error");
}

function displaySignIn(message = "") {
  currentUser = null;
  workspaceId = null;
  workspaceRole = null;
  clients.splice(0, clients.length);
  leads.splice(0, leads.length);
  payouts.splice(0, payouts.length);
  appShell.hidden = true;
  authScreen.hidden = false;
  document.querySelector("#login-form").hidden = false;
  document.querySelector("#reset-form").hidden = true;
  document.querySelector("#password-update-form").hidden = true;
  document.querySelector("#forgot-password").hidden = false;
  pushEndpointForCurrentUser = null;
  clearAuthMessage();
  if (message) showAuthMessage(message);
}

function reportError(context, error) {
  console.error(context, error);
  const message = error?.message || "An unexpected error occurred. Please try again.";
  if (authScreen.hidden) announce(`${context}: ${message}`, true);
  else showAuthMessage(`${context}: ${message}`);
}

function updateUserDisplay(user) {
  const email = user.email || "Signed-in user";
  const name = user.user_metadata?.full_name || email.split("@")[0];
  const initials = initialsFor(name) || "U";
  document.querySelector("#user-avatar").textContent = initials;
  document.querySelector("#user-avatar").setAttribute("aria-label", email);
  document.querySelector(".profile-copy strong").textContent = name;
  document.querySelector(".profile-copy span").textContent = email;
  document.querySelector("#page-title").innerHTML = `Good to see you, ${safeText(name)} <span class="wave" aria-hidden="true">✦</span>`;
}

async function loadWorkspace(user) {
  const { data, error } = await supabase
    .from("workspace_members")
    .select("workspace_id, role")
    .eq("user_id", user.id)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Your account is not a member of this agency workspace. Ask the workspace owner to add you.");
  workspaceId = data.workspace_id;
  workspaceRole = data.role;
}

async function loadClients() {
  const { data, error } = await supabase
    .from("clients")
    .select("id, full_name, email, phone, source, notes, created_at, updated_at, policies(id, policy_type, insurer, policy_name, application_type, applied_date, inception_date, policy_reference, status, annual_premium, sum_insured, renewal_date)")
    .order("full_name", { ascending: true });
  if (error) throw error;
  clients.splice(0, clients.length, ...(data || []));
  render();
}

async function loadPayouts() {
  const { data, error } = await supabase
    .from("client_payouts")
    .select("id, client_id, policy_id, payout_year, amount, paid_on, notes")
    .order("payout_year", { ascending: false })
    .order("paid_on", { ascending: false });
  if (error) throw error;
  payouts.splice(0, payouts.length, ...(data || []));
  render();
}

async function loadLeads() {
  const { data, error } = await supabase
    .from("leads")
    .select("id, full_name, email, phone, source, date_of_birth, insurer, insurance_type, application_type, policy_name, notes, follow_up_date, follow_up_completed, stage, last_contacted_at, converted_client_id, created_at, updated_at")
    .order("follow_up_date", { ascending: true, nullsFirst: false })
    .order("full_name", { ascending: true });
  if (error) throw error;
  leads.splice(0, leads.length, ...(data || []));
}

async function showWorkspace(user) {
  currentUser = user;
  try {
    await loadWorkspace(user);
    await loadClients();
    await loadPayouts();
    await loadLeads();
    render();
    authScreen.hidden = true;
    appShell.hidden = false;
    updateUserDisplay(user);
    await refreshPushNotificationSettings();
  } catch (error) {
    console.error("Could not load the agency workspace.", error);
    await supabase.auth.signOut();
    displaySignIn(error.message);
  }
}

function renderClientIdentity(client) {
  const initials = safeText(initialsFor(client.full_name));
  const color = palette[Math.abs(client.full_name.length) % palette.length];
  return `<span class="client-person"><span class="client-avatar ${color}">${initials}</span><span><span class="client-name">${safeText(client.full_name)}</span><span class="client-sub">${safeText(client.email || "No email provided")}</span></span></span>`;
}

function policyMarkup(client) {
  const policies = getPolicies(client);
  if (!policies.length) return '<span class="policy-name">No policy details</span>';
  return policies.map((policy) =>
    `<span class="policy-name">${safeText(policy.policy_name)} · ${safeText(policy.insurer)}</span><span class="policy-ref">${safeText(policy.application_type)} · ${safeText(policy.policy_type)} · ${safeText(policy.policy_reference || "No reference")}</span><span class="policy-ref">Applied ${formatDate(policy.applied_date)} · Inception ${formatDate(policy.inception_date)}</span>${payoutMarkup(policy)}`,
  ).join("");
}

function payoutMarkup(policy) {
  const policyPayouts = payouts.filter((payout) => payout.policy_id === policy.id)
    .sort((a, b) => b.payout_year - a.payout_year);
  if (!policyPayouts.length) return '<span class="policy-ref payout-status-pending">Payout not recorded</span>';
  return policyPayouts.map((payout) =>
    `<span class="policy-ref payout-status-complete">Payout completed · ${payout.payout_year} · ${formatPayoutAmount(payout.amount)} · ${formatDate(payout.paid_on)}</span>`,
  ).join("");
}

function statusMarkup(client) {
  const policies = getPolicies(client);
  const status = policies.some((policy) => policy.status === "active") ? "Active"
    : policies.some((policy) => policy.status === "pending") ? "Pending"
      : policies.length ? "Inactive" : "No policy";
  const className = status === "Active" ? "" : " status-other";
  return `<span class="status-badge${className}"><span class="status-dot"></span>${status}</span>`;
}

function rowActions(client) {
  const emailButton = client.email
    ? `<button class="row-action" type="button" data-email="${safeText(client.id)}"><span class="row-action-icon" aria-hidden="true">✉</span> Email draft</button>`
    : "";
  const whatsappButton = client.phone
    ? `<button class="row-action" type="button" data-whatsapp-client="${safeText(client.id)}">WhatsApp</button>`
    : "";
  const policy = primaryPolicy(client);
  const calendarButton = policy?.renewal_date
    ? `<button class="row-action" type="button" data-calendar="${safeText(client.id)}"><span class="row-action-icon" aria-hidden="true">＋</span> Calendar</button>`
    : "";
  const editButton = `<button class="row-action" type="button" data-edit="${safeText(client.id)}"><span class="row-action-icon" aria-hidden="true">✎</span> Edit</button>`;
  const payoutButton = `<button class="row-action" type="button" data-add-payout="${safeText(client.id)}"><span class="row-action-icon" aria-hidden="true">₹</span> Payout</button>`;
  const deleteButton = workspaceRole === "owner"
    ? `<button class="row-action delete-action" type="button" data-delete="${safeText(client.id)}">Delete</button>`
    : "";
  return `<span class="row-actions">${editButton}${payoutButton}${whatsappButton}${emailButton}${calendarButton}${deleteButton}</span>`;
}

function renderClientRows(target, items, includeContact = false) {
  target.innerHTML = items.map((client) => {
    const policy = primaryPolicy(client);
    const nextRenewal = clientNextRenewal(client);
    return `<tr>
      <td data-label="Client">${renderClientIdentity(client)}</td>
      ${includeContact ? `<td data-label="Contact">${safeText(client.phone || "—")}</td>` : ""}
      <td data-label="Source">${safeText(client.source || "—")}</td>
      <td data-label="Policy">${policyMarkup(client)}</td>
      <td data-label="Status">${statusMarkup(client)}</td>
      <td data-label="Next renewal">${formatDate(nextRenewal)}</td>
      <td data-label="Actions">${rowActions(client)}</td>
    </tr>`;
  }).join("");
}

function clientNextRenewal(client) {
  const dates = getPolicies(client).map((policy) => policy.renewal_date).filter(Boolean).sort();
  return dates.find((date) => daysUntil(date) >= 0) || dates[0] || null;
}

function renewalRowMarkup(item, full = false) {
  const policy = item.policy;
  const date = dateValue(policy.renewal_date);
  const day = date ? new Intl.DateTimeFormat(undefined, { day: "2-digit" }).format(date) : "–";
  const month = date ? new Intl.DateTimeFormat(undefined, { month: "short" }).format(date).toUpperCase() : "TBD";
  const remaining = daysUntil(policy.renewal_date);
  const timing = remaining < 0 ? `Overdue by ${Math.abs(remaining)} day${Math.abs(remaining) === 1 ? "" : "s"}`
    : remaining === 0 ? "Today" : remaining === 1 ? "Tomorrow" : `${remaining} days`;
  const timingClass = remaining < 0 ? "renewal-days renewal-overdue" : "renewal-days";
  if (!full) {
    return `<div class="renewal-row">
      <span class="date-tile"><strong>${day}</strong><span>${month}</span></span>
      <span class="renewal-copy"><strong>${safeText(item.full_name)}</strong><span>${safeText(policy.policy_name)} · ${safeText(policy.insurer)}</span></span>
      <span class="${timingClass}">${safeText(timing)}</span>
    </div>`;
  }
  return `<article class="renewal-full-row">
    <span class="date-tile"><strong>${day}</strong><span>${month}</span></span>
    <span class="renewal-client"><strong>${safeText(item.full_name)}</strong><span>${safeText(item.email || "No email provided")}</span></span>
    <span class="renewal-product"><strong>${safeText(policy.policy_name)}</strong><span>${safeText(policy.insurer)} · ${safeText(policy.policy_type)}</span></span>
    <span class="${timingClass}">${safeText(timing)} · ${formatDate(policy.renewal_date, { month: "short", day: "numeric" })}</span>
    <span class="row-actions">
      ${item.phone ? `<button class="row-action" type="button" data-whatsapp-policy="${safeText(policy.id)}">WhatsApp</button>` : ""}
      ${item.email ? `<button class="row-action" type="button" data-email="${safeText(item.id)}">Email draft</button>` : ""}
      ${remaining >= 0 ? `<button class="row-action" type="button" data-calendar-policy="${safeText(policy.id)}">Calendar</button>` : ""}
    </span>
  </article>`;
}

function renderRenewalRows(target, items, full = false) {
  target.innerHTML = items.length
    ? items.map((item) => renewalRowMarkup(item, full)).join("")
    : full ? "" : '<div class="empty-inline">No upcoming renewals.</div>';
}

function renderLeadFollowUps(target, items) {
  target.innerHTML = items.length
    ? items.map((lead) => {
      const date = dateValue(lead.follow_up_date);
      const day = date ? new Intl.DateTimeFormat(undefined, { day: "2-digit" }).format(date) : "–";
      const month = date ? new Intl.DateTimeFormat(undefined, { month: "short" }).format(date).toUpperCase() : "TBD";
      const days = daysUntil(lead.follow_up_date);
      const timingClass = days !== null && days < 0 ? "renewal-days follow-up-overdue" : "renewal-days";
      return `<div class="renewal-row">
        <span class="date-tile follow-up-date-tile"><strong>${day}</strong><span>${month}</span></span>
        <span class="renewal-copy"><strong>${safeText(lead.full_name)}</strong><span>${safeText(lead.insurer)} · ${safeText(lead.policy_name)}</span></span>
        <span class="${timingClass}">${safeText(followUpLabel(lead.follow_up_date))}</span>
        <span class="follow-up-row-actions">
          <button class="row-action follow-up-toggle" type="button" data-toggle-follow-up="${safeText(lead.id)}">${lead.follow_up_completed ? "Reopen" : "Done"}</button>
          <button class="row-action" type="button" data-edit-lead="${safeText(lead.id)}">Edit</button>
        </span>
      </div>`;
    }).join("")
    : '<div class="empty-inline">No upcoming or overdue lead follow-ups.</div>';
}

function followUpLabel(value) {
  const days = daysUntil(value);
  if (days === null) return "Not set";
  if (days < 0) return `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"}`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `${days} days · ${formatDate(value, { month: "short", day: "numeric" })}`;
}

function stageOptions(selectedStage) {
  return leadStages.map(([value, label]) =>
    `<option value="${value}"${selectedStage === value ? " selected" : ""}>${label}</option>`).join("");
}

function renderLeadRows(target, items) {
  target.innerHTML = items.map((lead) => {
    const age = ageFromDateOfBirth(lead.date_of_birth);
    const followUpDays = daysUntil(lead.follow_up_date);
    const isOverdue = !lead.follow_up_completed && followUpDays !== null && followUpDays < 0;
    const stale = isStaleLead(lead);
    const followUpText = lead.follow_up_completed ? "Completed" : followUpLabel(lead.follow_up_date);
    const whatsappButton = lead.phone
      ? `<button class="row-action" type="button" data-whatsapp-lead="${safeText(lead.id)}">WhatsApp</button>`
      : "";
    const conversionAction = lead.converted_client_id
      ? `<button class="row-action" type="button" data-view-client="${safeText(lead.converted_client_id)}">View client</button>`
      : `<button class="row-action" type="button" data-convert-lead="${safeText(lead.id)}">Convert to client</button>`;
    return `<tr>
      <td data-label="Lead"><span class="client-person"><span class="client-avatar lavender">${safeText(initialsFor(lead.full_name))}</span><span class="client-name">${safeText(lead.full_name)}</span></span></td>
      <td data-label="Contact">${safeText(lead.phone || "—")}${lead.email ? `<span class="client-sub">${safeText(lead.email)}</span>` : ""}</td>
      <td data-label="Source">${safeText(lead.source || "—")}</td>
      <td data-label="Age / DOB">${age === "" ? "—" : safeText(age)}<span class="client-sub">${formatDate(lead.date_of_birth, { month: "short", day: "numeric", year: "numeric" })}</span></td>
      <td data-label="Insurance / policy"><span class="policy-name">${safeText(lead.insurer)}</span><span class="policy-ref">${safeText(leadInsuranceTypeLabel(lead.insurance_type))} · ${safeText(lead.policy_name)} · ${safeText(lead.application_type)}</span></td>
      <td data-label="Pipeline stage">
        <label class="stage-select-wrap"><span class="visually-hidden">Pipeline stage for ${safeText(lead.full_name)}</span>
          <select class="stage-select" data-lead-stage="${safeText(lead.id)}">${stageOptions(lead.stage)}</select>
        </label>
        ${stale ? '<span class="stale-badge">Stale · 14+ days</span>' : ""}
      </td>
      <td data-label="Follow-up">
        <span class="${isOverdue ? "lead-overdue" : lead.follow_up_completed ? "follow-up-completed" : ""}">${safeText(followUpText)}</span>
        ${lead.follow_up_date ? `<span class="client-sub">Set ${formatDate(lead.follow_up_date, { month: "short", day: "numeric" })}</span>` : ""}
      </td>
      <td data-label="Actions"><span class="row-actions">
        <button class="row-action" type="button" data-edit-lead="${safeText(lead.id)}">Edit</button>
        ${whatsappButton}
        ${lead.email ? `<button class="row-action" type="button" data-email-lead="${safeText(lead.id)}">Email</button>` : ""}
        ${lead.follow_up_date ? `<button class="row-action" type="button" data-calendar-lead="${safeText(lead.id)}">Calendar</button>` : ""}
        <button class="row-action follow-up-toggle" type="button" data-toggle-follow-up="${safeText(lead.id)}">${lead.follow_up_completed ? "Reopen" : "Done"}</button>
        <label class="inline-date-field"><span class="visually-hidden">Set follow-up date for ${safeText(lead.full_name)}</span><input type="date" data-follow-up-date="${safeText(lead.id)}" value="${safeText(lead.follow_up_date || "")}" aria-label="Set follow-up date for ${safeText(lead.full_name)}" /></label>
        <button class="row-action" type="button" data-mark-contacted="${safeText(lead.id)}">Mark contacted</button>
        ${conversionAction}
        ${workspaceRole === "owner" ? `<button class="row-action delete-action" type="button" data-delete-lead="${safeText(lead.id)}">Delete</button>` : ""}
      </span></td>
    </tr>`;
  }).join("");
}

function updateSourceFilter(selector, records) {
  const select = document.querySelector(selector);
  const currentValue = select.value;
  const sources = [...new Set(records.map((record) => record.source).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  select.innerHTML = '<option value="">All sources</option>'
    + sources.map((source) => `<option value="${safeText(source)}">${safeText(source)}</option>`).join("");
  if (sources.includes(currentValue)) select.value = currentValue;
}

function render() {
  const upcomingRenewals = allRenewals();
  const allPolicyRenewals = allRenewals(true);
  const next30 = upcomingRenewals.filter((item) => daysUntil(item.policy.renewal_date) <= 30);
  const dashboardRenewals = allPolicyRenewals.filter((item) => daysUntil(item.policy.renewal_date) <= 7);
  const dashboardLeadFollowUps = leads.filter((lead) => {
    const days = lead.follow_up_completed ? null : daysUntil(lead.follow_up_date);
    return (days !== null && days <= 7) || isStaleLead(lead);
  }).sort((a, b) => leadPriority(a) - leadPriority(b)
    || (a.follow_up_date || "9999").localeCompare(b.follow_up_date || "9999"))
    .slice(0, 5);
  const priorityFollowUpCount = leads.filter((lead) => {
    const days = lead.follow_up_completed ? null : daysUntil(lead.follow_up_date);
    return (days !== null && days <= 7) || isStaleLead(lead);
  }).length;
  const priorityRenewalCount = dashboardRenewals.length;
  const activePolicies = clients.reduce((sum, client) =>
    sum + getPolicies(client).filter((policy) => policy.status === "active").length, 0);
  updateSourceFilter("#client-source-filter", clients);
  updateSourceFilter("#lead-source-filter", leads);
  document.querySelector("#total-clients").textContent = clients.length;
  document.querySelector("#active-policies").textContent = activePolicies;
  document.querySelector("#upcoming-renewals").textContent = next30.length;
  document.querySelector("#follow-ups").textContent = priorityRenewalCount + priorityFollowUpCount;
  document.querySelector("#client-nav-count").textContent = clients.length;
  document.querySelector("#lead-nav-count").textContent = leads.length;
  renderRenewalRows(document.querySelector("#dashboard-renewals"), dashboardRenewals.slice(0, 4));
  renderLeadFollowUps(document.querySelector("#dashboard-lead-follow-ups"), dashboardLeadFollowUps);
  renderClientRows(document.querySelector("#recent-clients"), clients.slice(0, 4));
  filterClients(document.querySelector("#client-search").value);
  updatePayoutYearFilter();
  filterPayouts();
  setAnalyticsYearOptions();
  setAnalyticsPolicyTypeOptions();
  renderAnalytics();
  filterLeads(document.querySelector("#lead-search").value);
  filterRenewals();
}

function filterClients(query) {
  const normalized = query.trim().toLowerCase();
  const insurer = document.querySelector("#client-insurer-filter").value;
  const source = document.querySelector("#client-source-filter").value;
  const status = document.querySelector("#client-status-filter").value;
  const renewalFilter = document.querySelector("#client-renewal-filter").value;
  const filtered = clients.filter((client) => {
    const policyText = getPolicies(client).map((policy) =>
      `${policy.policy_type} ${policy.insurer} ${policy.policy_name} ${policy.application_type} ${policy.policy_reference || ""}`).join(" ");
    const matchesSearch = [client.full_name, client.email, client.phone, client.source, client.notes, policyText]
      .some((value) => String(value || "").toLowerCase().includes(normalized));
    const policies = getPolicies(client);
    const matchesInsurer = !insurer || policies.some((policy) => policy.insurer === insurer);
    const matchesSource = !source || client.source === source;
    const clientStatus = policies.some((policy) => policy.status === "active") ? "active"
      : policies.some((policy) => policy.status === "pending") ? "pending"
        : policies.length ? "inactive" : "none";
    const matchesStatus = !status || status === clientStatus;
    const renewalDates = policies.map((policy) => policy.renewal_date).filter(Boolean);
    const matchesRenewal = !renewalFilter
      || (renewalFilter === "no-date" && !renewalDates.length)
      || (renewalFilter === "overdue" && renewalDates.some((date) => daysUntil(date) < 0))
      || (renewalFilter === "next30" && renewalDates.some((date) => daysUntil(date) >= 0 && daysUntil(date) <= 30));
    return matchesSearch && matchesInsurer && matchesSource && matchesStatus && matchesRenewal;
  });
  const sortBy = document.querySelector("#client-sort-filter").value;
  filtered.sort((a, b) => {
    if (sortBy === "name") return a.full_name.localeCompare(b.full_name);
    const dateA = clientNextRenewal(a);
    const dateB = clientNextRenewal(b);
    if (!dateA || !dateB) return dateA ? -1 : dateB ? 1 : a.full_name.localeCompare(b.full_name);
    return (dateA.localeCompare(dateB) * (sortBy === "renewal-desc" ? -1 : 1)) || a.full_name.localeCompare(b.full_name);
  });
  renderClientRows(document.querySelector("#all-clients"), filtered, true);
  document.querySelector("#client-result-count").textContent = filtered.length;
  const hasFilters = normalized || insurer || source || status || renewalFilter;
  document.querySelector("#no-clients").hidden = clients.length > 0 || Boolean(hasFilters);
  document.querySelector("#no-search-results").hidden = filtered.length > 0 || !hasFilters;
}

function filterLeads(query) {
  const normalized = query.trim().toLowerCase();
  const insurer = document.querySelector("#lead-insurer-filter").value;
  const source = document.querySelector("#lead-source-filter").value;
  const stage = document.querySelector("#lead-stage-filter").value;
  const followUpFilter = document.querySelector("#lead-follow-up-filter").value;
  const filtered = leads.filter((lead) =>
    [lead.full_name, lead.email, lead.phone, lead.source, lead.insurer, lead.insurance_type, lead.application_type, lead.policy_name, lead.notes, lead.date_of_birth, lead.follow_up_date]
      .some((value) => String(value || "").toLowerCase().includes(normalized))
      && (!insurer || lead.insurer === insurer)
      && (!source || lead.source === source)
      && (!stage || lead.stage === stage)
      && (!followUpFilter
        || (followUpFilter === "completed" && lead.follow_up_completed)
        || (followUpFilter === "no-date" && !lead.follow_up_date && !lead.follow_up_completed)
        || (followUpFilter === "overdue" && !lead.follow_up_completed && daysUntil(lead.follow_up_date) < 0)
        || (followUpFilter === "today" && !lead.follow_up_completed && daysUntil(lead.follow_up_date) === 0)
        || (followUpFilter === "next7" && !lead.follow_up_completed && daysUntil(lead.follow_up_date) > 0 && daysUntil(lead.follow_up_date) <= 7)
        || (followUpFilter === "upcoming" && !lead.follow_up_completed && daysUntil(lead.follow_up_date) > 7)
        || (followUpFilter === "stale" && isStaleLead(lead))));
  const sortBy = document.querySelector("#lead-sort-filter").value;
  filtered.sort((a, b) => {
    if (sortBy === "name") return a.full_name.localeCompare(b.full_name);
    if (sortBy === "priority") {
      const priorityDifference = leadPriority(a) - leadPriority(b);
      if (priorityDifference) return priorityDifference;
    }
    const dateA = a.follow_up_date;
    const dateB = b.follow_up_date;
    if (!dateA || !dateB) return dateA ? -1 : dateB ? 1 : a.full_name.localeCompare(b.full_name);
    return (dateA.localeCompare(dateB) * (sortBy === "follow-up-desc" ? -1 : 1)) || a.full_name.localeCompare(b.full_name);
  });
  renderLeadRows(document.querySelector("#all-leads"), filtered);
  document.querySelector("#lead-result-count").textContent = filtered.length;
  const hasFilters = normalized || insurer || source || stage || followUpFilter;
  document.querySelector("#no-leads").hidden = leads.length > 0 || Boolean(hasFilters);
  document.querySelector("#no-lead-search-results").hidden = filtered.length > 0 || !hasFilters;
}

function filterRenewals() {
  const insurer = document.querySelector("#renewal-insurer-filter").value;
  const status = document.querySelector("#renewal-status-filter").value;
  const dueWindow = document.querySelector("#renewal-window-filter").value;
  const sortBy = document.querySelector("#renewal-sort-filter").value;
  const filtered = allRenewals(true).filter((item) => {
    const days = daysUntil(item.policy.renewal_date);
    return (!insurer || item.policy.insurer === insurer)
      && (!status || item.policy.status === status)
      && (!dueWindow
        || (dueWindow === "overdue" && days < 0)
        || (dueWindow === "today" && days === 0)
        || (dueWindow === "next7" && days >= 0 && days <= 7)
        || (dueWindow === "next30" && days >= 0 && days <= 30));
  });
  filtered.sort((a, b) => {
    if (sortBy === "name") return a.full_name.localeCompare(b.full_name);
    return a.policy.renewal_date.localeCompare(b.policy.renewal_date)
      * (sortBy === "date-desc" ? -1 : 1);
  });
  renderRenewalRows(document.querySelector("#all-renewals"), filtered, true);
  document.querySelector("#renewal-result-count").textContent = filtered.length;
  const emptyState = document.querySelector("#no-renewals");
  const hasFilters = Boolean(insurer || status || dueWindow);
  emptyState.querySelector("p").textContent = allRenewals(true).length
    ? "No renewals match your filters."
    : "No policy renewal dates yet. Add a renewal date to a policy to see it here.";
  emptyState.hidden = filtered.length > 0;
  document.querySelector("#clear-renewal-filters").hidden = !hasFilters;
}

function payoutFor(policyId, year) {
  return payouts.find((payout) => payout.policy_id === policyId && payout.payout_year === Number(year));
}

function policyForPayout(payout) {
  const client = clients.find((item) => item.id === payout.client_id);
  const policy = client ? getPolicies(client).find((item) => item.id === payout.policy_id) : null;
  return { client, policy };
}

function formatPayoutAmount(amount) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 })
    .format(Number(amount) || 0);
}

function payoutMonth(payout) {
  return dateValue(payout.paid_on)?.getMonth() ?? null;
}

function dateYear(value) {
  const date = dateValue(String(value || "").slice(0, 10));
  return date ? date.getFullYear() : null;
}

function allClientPolicies() {
  return clients.flatMap((client) => getPolicies(client).map((policy) => ({ client, policy })));
}

function selectedAnalyticsYear() {
  return document.querySelector("#analytics-year-filter").value;
}

function selectedAnalyticsMonth() {
  return document.querySelector("#analytics-month-filter").value;
}

function selectedAnalyticsPolicyType() {
  return document.querySelector("#analytics-policy-type-filter").value;
}

function canonicalPolicyType(value) {
  if (policyTypes.includes(value)) return value;
  if (value === "Term" || value === "Life") return "Life insurance";
  if (value === "Health") return "Health insurance";
  return "Other";
}

function leadInsuranceTypeLabel(value) {
  const legacyLabels = {
    Health: "Health insurance",
    Term: "Term insurance",
    Travel: "Travel insurance",
  };
  return legacyLabels[value] || value;
}

function matchesAnalyticsPeriod(value, year, month) {
  if (!year && month === "") return true;
  const date = dateValue(String(value || "").slice(0, 10));
  if (!date) return false;
  return (!year || date.getFullYear() === Number(year))
    && (month === "" || date.getMonth() === Number(month));
}

function setAnalyticsYearOptions() {
  const select = document.querySelector("#analytics-year-filter");
  const selectedYear = select.value;
  const availableYears = [
    ...clients.map((client) => dateYear(client.created_at)),
    ...allClientPolicies().flatMap(({ policy }) => [
      dateYear(policy.inception_date),
      dateYear(policy.renewal_date),
    ]),
    ...payouts.map((payout) => Number(payout.payout_year)),
    new Date().getFullYear(),
  ].filter((year) => Number.isInteger(year));
  const years = [...new Set(availableYears)].sort((a, b) => b - a);
  select.innerHTML = '<option value="">All years</option>'
    + years.map((year) => `<option value="${year}">${year}</option>`).join("");
  if (years.some((year) => String(year) === selectedYear)) select.value = selectedYear;
}

function setAnalyticsPolicyTypeOptions() {
  const select = document.querySelector("#analytics-policy-type-filter");
  const selectedType = select.value;
  select.innerHTML = '<option value="">All policy types</option>'
    + policyTypes.map((type) => `<option value="${safeText(type)}">${safeText(type)}</option>`).join("");
  if (policyTypes.includes(selectedType)) select.value = selectedType;
}

function renderAnalyticsBreakdown(target, items, valueKey = "count") {
  const maximum = Math.max(...items.map((item) => Number(item[valueKey]) || 0), 0);
  target.innerHTML = items.length
    ? items.map((item) => {
      const value = Number(item[valueKey]) || 0;
      const width = maximum ? Math.round((value / maximum) * 100) : 0;
      const metric = item[valueKey];
      const detail = metric !== undefined && valueKey !== "count"
        ? `${formatPayoutAmount(metric)} · ${item.count} polic${item.count === 1 ? "y" : "ies"}`
        : `${item.count} polic${item.count === 1 ? "y" : "ies"}`;
      return `<div class="analytics-breakdown-row">
        <span class="analytics-breakdown-label">${safeText(item.label)}</span>
        <span class="analytics-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
        <strong>${safeText(detail)}</strong>
      </div>`;
    }).join("")
    : '<p class="analytics-empty">No records for this period.</p>';
}

function renderAnalytics() {
  const year = selectedAnalyticsYear();
  const month = selectedAnalyticsMonth();
  const policyType = selectedAnalyticsPolicyType();
  const monthName = month === ""
    ? ""
    : new Intl.DateTimeFormat(undefined, { month: "long" }).format(new Date(2000, Number(month), 1));
  const periodLabel = [monthName, year || "all years"].filter(Boolean).join(" · ");
  const allPolicyRows = allClientPolicies();
  const policyRows = allPolicyRows.filter(({ policy }) =>
    !policyType || canonicalPolicyType(policy.policy_type) === policyType);
  const periodPolicyRows = policyRows.filter(({ policy }) =>
    matchesAnalyticsPeriod(policy.inception_date, year, month));
  const issuedRows = periodPolicyRows.filter(({ policy }) =>
    ["active", "expired"].includes(policy.status)
      && policy.inception_date);
  const issuedPolicies = issuedRows.map(({ policy }) => policy);
  const recordedPremium = issuedPolicies.reduce((sum, policy) => sum + (Number(policy.annual_premium) || 0), 0);
  const totalSumInsured = issuedPolicies.reduce((sum, policy) => sum + (Number(policy.sum_insured) || 0), 0);
  const policiesWithSumInsured = issuedPolicies.filter((policy) => policy.sum_insured !== null
    && policy.sum_insured !== undefined).length;
  const yearClients = clients.filter((client) =>
    matchesAnalyticsPeriod(client.created_at, year, month)
      && (!policyType || getPolicies(client).some((policy) =>
        canonicalPolicyType(policy.policy_type) === policyType)));
  const yearPayouts = payouts.filter((payout) =>
    (!year || Number(payout.payout_year) === Number(year))
      && (month === "" || payoutMonth(payout) === Number(month))
      && (!policyType || policyRows.some(({ policy }) => policy.id === payout.policy_id)));
  const yearPayoutTotal = yearPayouts.reduce((sum, payout) => sum + Number(payout.amount), 0);
  const paidPolicies = new Set(yearPayouts.map((payout) => payout.policy_id).filter(Boolean));
  document.querySelector("#analytics-issued-count").textContent = issuedPolicies.length;
  const typeCaption = policyType ? ` · ${policyType}` : "";
  document.querySelector("#analytics-issued-caption").textContent = `Active/expired · ${periodLabel}${typeCaption}`;
  document.querySelector("#analytics-premium-total").textContent = formatPayoutAmount(recordedPremium);
  document.querySelector("#analytics-premium-caption").textContent =
    `Policies issued · ${periodLabel}${typeCaption}`;
  document.querySelector("#analytics-sum-insured-total").textContent = formatPayoutAmount(totalSumInsured);
  document.querySelector("#analytics-sum-insured-caption").textContent =
    `Recorded on ${policiesWithSumInsured} issued polic${policiesWithSumInsured === 1 ? "y" : "ies"} · ${periodLabel}${typeCaption}`;
  document.querySelector("#analytics-new-clients").textContent = yearClients.length;
  document.querySelector("#analytics-new-clients").parentElement.querySelector(".stat-foot").textContent =
    `Created in ${periodLabel}${typeCaption}`;
  document.querySelector("#analytics-payout-total").textContent = formatPayoutAmount(yearPayoutTotal);
  document.querySelector("#analytics-payout-caption").textContent =
    `${paidPolicies.size} polic${paidPolicies.size === 1 ? "y" : "ies"} · ${yearPayouts.length} records · ${periodLabel}${typeCaption}`;

  const monthTotals = Array.from({ length: 12 }, (_, month) => ({
    month,
    count: 0,
    premium: 0,
    sumInsured: 0,
  }));
  issuedPolicies.forEach((policy) => {
    const month = dateValue(policy.inception_date)?.getMonth();
    if (month === undefined || month === null) return;
    monthTotals[month].count += 1;
    monthTotals[month].premium += Number(policy.annual_premium) || 0;
    monthTotals[month].sumInsured += Number(policy.sum_insured) || 0;
  });
  const maxMonthlyPolicies = Math.max(...monthTotals.map((item) => item.count), 0);
  const visibleMonthTotals = month === ""
    ? monthTotals
    : monthTotals.filter((item) => item.month === Number(month));
  document.querySelector("#analytics-month-trend").innerHTML = visibleMonthTotals.map((item) => {
    const label = new Intl.DateTimeFormat(undefined, { month: "long" })
      .format(new Date(2000, item.month, 1));
    const width = maxMonthlyPolicies ? Math.round((item.count / maxMonthlyPolicies) * 100) : 0;
    return `<div class="analytics-month-row">
      <span>${label}</span>
      <span class="analytics-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
      <strong>${item.count} polic${item.count === 1 ? "y" : "ies"}</strong>
      <small class="analytics-month-values">
        <span>Premium ${formatPayoutAmount(item.premium)}</span>
        <span>Sum insured ${formatPayoutAmount(item.sumInsured)}</span>
      </small>
    </div>`;
  }).join("");

  const policyStatuses = ["active", "pending", "expired", "cancelled"]
    .map((status) => ({
      label: status.charAt(0).toUpperCase() + status.slice(1),
      count: periodPolicyRows.filter(({ policy }) => policy.status === status).length,
    }));
  renderAnalyticsBreakdown(document.querySelector("#analytics-status-breakdown"), policyStatuses);

  const byInsurer = new Map();
  issuedPolicies.forEach((policy) => {
    const label = policy.insurer || "Not recorded";
    const current = byInsurer.get(label) || { label, count: 0, amount: 0 };
    current.count += 1;
    current.amount += Number(policy.annual_premium) || 0;
    byInsurer.set(label, current);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-insurer-breakdown"),
    [...byInsurer.values()].sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
    "amount",
  );

  const sumInsuredByInsurer = new Map();
  issuedPolicies.forEach((policy) => {
    if (policy.sum_insured === null || policy.sum_insured === undefined) return;
    const label = policy.insurer || "Not recorded";
    const current = sumInsuredByInsurer.get(label) || { label, count: 0, amount: 0 };
    current.count += 1;
    current.amount += Number(policy.sum_insured) || 0;
    sumInsuredByInsurer.set(label, current);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-sum-insured-insurer-breakdown"),
    [...sumInsuredByInsurer.values()]
      .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
    "amount",
  );

  const sumInsuredByType = new Map();
  issuedPolicies.forEach((policy) => {
    if (policy.sum_insured === null || policy.sum_insured === undefined) return;
    const label = canonicalPolicyType(policy.policy_type);
    const current = sumInsuredByType.get(label) || { label, count: 0, amount: 0 };
    current.count += 1;
    current.amount += Number(policy.sum_insured) || 0;
    sumInsuredByType.set(label, current);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-sum-insured-type-breakdown"),
    [...sumInsuredByType.values()]
      .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
    "amount",
  );

  const byType = new Map();
  issuedPolicies.forEach((policy) => {
    const label = canonicalPolicyType(policy.policy_type);
    byType.set(label, (byType.get(label) || 0) + 1);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-type-breakdown"),
    [...byType].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
  );
  const byApplication = new Map();
  issuedPolicies.forEach((policy) => {
    const label = policy.application_type || "Not recorded";
    byApplication.set(label, (byApplication.get(label) || 0) + 1);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-application-breakdown"),
    [...byApplication].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
  );

  const clientsWithMatchingPolicies = clients.filter((client) =>
    !policyType || getPolicies(client).some((policy) =>
      canonicalPolicyType(policy.policy_type) === policyType));
  const activeClients = clientsWithMatchingPolicies.filter((client) =>
    getPolicies(client).some((policy) =>
      policy.status === "active"
        && (!policyType || canonicalPolicyType(policy.policy_type) === policyType))).length;
  const clientsWithoutPolicy = clients.filter((client) =>
    policyType
      ? !getPolicies(client).some((policy) => canonicalPolicyType(policy.policy_type) === policyType)
      : getPolicies(client).length === 0).length;
  const matchingPolicyCount = allPolicyRows.filter(({ policy }) =>
    !policyType || canonicalPolicyType(policy.policy_type) === policyType).length;
  const averagePolicies = clientsWithMatchingPolicies.length
    ? (matchingPolicyCount / clientsWithMatchingPolicies.length).toFixed(1)
    : "0.0";
  document.querySelector("#analytics-client-stats").innerHTML = `
    <span><strong>${activeClients}</strong> clients with active ${policyType ? "matching " : ""}policies</span>
    <span><strong>${averagePolicies}</strong> average ${policyType ? "matching " : ""}policies per client</span>
    <span><strong>${clientsWithoutPolicy}</strong> clients without ${policyType ? "matching " : ""}policies</span>`;
  const bySource = new Map();
  yearClients.forEach((client) => {
    const label = client.source || "Not recorded";
    bySource.set(label, (bySource.get(label) || 0) + 1);
  });
  renderAnalyticsBreakdown(
    document.querySelector("#analytics-source-breakdown"),
    [...bySource].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
  );

  const renewals = policyRows
    .filter(({ policy }) => ["active", "pending"].includes(policy.status)
      && policy.renewal_date
      && matchesAnalyticsPeriod(policy.renewal_date, year, month)
      && daysUntil(policy.renewal_date) !== null)
    .map(({ policy }) => policy);
  const overdue = renewals.filter((policy) => daysUntil(policy.renewal_date) < 0).length;
  const dueWithin30 = renewals.filter((policy) => {
    const days = daysUntil(policy.renewal_date);
    return days >= 0 && days <= 30;
  }).length;
  const dueLater = renewals.filter((policy) => daysUntil(policy.renewal_date) > 30).length;
  document.querySelector("#analytics-renewal-stats").innerHTML = `
    <div><strong class="renewal-overdue">${overdue}</strong><span>Overdue</span></div>
    <div><strong>${dueWithin30}</strong><span>Due in next 30 days</span></div>
    <div><strong>${dueLater}</strong><span>Due later</span></div>`;

  const payoutMonths = Array.from({ length: 12 }, (_, month) => ({
    month,
    count: 0,
    amount: 0,
  }));
  yearPayouts.forEach((payout) => {
    const month = payoutMonth(payout);
    if (month === null) return;
    payoutMonths[month].count += 1;
    payoutMonths[month].amount += Number(payout.amount);
  });
  const bestPayoutMonth = payoutMonths.reduce((best, item) =>
    item.amount > best.amount ? item : best, payoutMonths[0]);
  document.querySelector("#analytics-payout-stats").innerHTML = `
    <div><strong>${yearPayouts.length}</strong><span>Payout records</span></div>
    <div><strong>${paidPolicies.size}</strong><span>Policies paid</span></div>
    <div><strong>${bestPayoutMonth.amount
      ? safeText(new Intl.DateTimeFormat(undefined, { month: "short" }).format(new Date(2000, bestPayoutMonth.month, 1)))
      : "—"}</strong><span>Highest month · ${formatPayoutAmount(bestPayoutMonth.amount)}</span></div>`;

  const allPolicies = allPolicyRows.map(({ policy }) => policy);
  const missingPremium = allPolicies.filter((policy) => policy.annual_premium === null || policy.annual_premium === undefined).length;
  const missingSumInsured = allPolicies.filter((policy) => policy.sum_insured === null || policy.sum_insured === undefined).length;
  const missingInception = allPolicies.filter((policy) => !policy.inception_date).length;
  const missingApplied = allPolicies.filter((policy) => !policy.applied_date).length;
  const missingRenewal = allPolicies.filter((policy) =>
    ["active", "pending"].includes(policy.status) && !policy.renewal_date).length;
  const missingClientContact = clients.filter((client) => !client.email && !client.phone).length;
  const payoutsWithoutPolicy = payouts.filter((payout) => !payout.policy_id).length;
  const completenessItems = [
    { label: "Policies missing recorded annual premium", count: missingPremium },
    { label: "Policies missing sum insured", count: missingSumInsured },
    { label: "Policies missing inception date", count: missingInception },
    { label: "Policies missing applied date", count: missingApplied },
    { label: "Active/pending policies missing renewal date", count: missingRenewal },
    { label: "Policies missing insurer or policy name", count: allPolicies.filter((policy) => !policy.insurer || !policy.policy_name).length },
    { label: "Clients missing both email and phone", count: missingClientContact },
    { label: "Payouts needing policy assignment", count: payoutsWithoutPolicy },
  ].filter((item) => item.count > 0);
  document.querySelector("#analytics-completeness").innerHTML = completenessItems.length
    ? completenessItems.map((item) => `<div class="analytics-completeness-row"><span>${safeText(item.label)}</span><strong>${item.count}</strong></div>`).join("")
    : '<p class="analytics-empty">All checked fields are filled in.</p>';
}

function updatePayoutYearFilter() {
  const select = document.querySelector("#payout-year-filter");
  const selectedYear = select.value;
  const years = [...new Set([new Date().getFullYear(), ...payouts.map((payout) => payout.payout_year)])]
    .sort((a, b) => b - a);
  select.innerHTML = '<option value="">All years</option>'
    + years.map((year) => `<option value="${year}">${year}</option>`).join("");
  if (years.some((year) => String(year) === selectedYear)) select.value = selectedYear;
  else if (!payoutYearFilterInitialized) select.value = String(new Date().getFullYear());
  payoutYearFilterInitialized = true;
}

function filterPayouts() {
  const normalized = document.querySelector("#payout-search").value.trim().toLowerCase();
  const year = document.querySelector("#payout-year-filter").value;
  const month = document.querySelector("#payout-month-filter").value;
  const yearPayouts = payouts.filter((payout) => !year || payout.payout_year === Number(year));
  const monthlyTotals = Array.from({ length: 12 }, (_, index) => ({
    month: index,
    count: 0,
    amount: 0,
  }));
  yearPayouts.forEach((payout) => {
    const monthIndex = payoutMonth(payout);
    if (monthIndex === null) return;
    monthlyTotals[monthIndex].count += 1;
    monthlyTotals[monthIndex].amount += Number(payout.amount);
  });
  const yearTotal = yearPayouts.reduce((sum, payout) => sum + Number(payout.amount), 0);
  const policiesPaid = new Set(yearPayouts.map((payout) => payout.policy_id).filter(Boolean)).size;
  const highestMonth = monthlyTotals.reduce((highest, current) =>
    current.amount > highest.amount ? current : highest, monthlyTotals[0]);
  document.querySelector("#payout-year-total").textContent = formatPayoutAmount(yearTotal);
  document.querySelector("#payout-year-caption").textContent = year ? `For ${year}` : "Across all years";
  document.querySelector("#payout-policies-paid").textContent = policiesPaid;
  document.querySelector("#payout-average").textContent = formatPayoutAmount(
    yearPayouts.length ? yearTotal / yearPayouts.length : 0,
  );
  document.querySelector("#payout-highest-month").textContent = highestMonth.amount
    ? new Intl.DateTimeFormat(undefined, { month: "short" }).format(new Date(2000, highestMonth.month, 1))
    : "—";
  document.querySelector("#payout-highest-month-total").textContent = highestMonth.amount
    ? formatPayoutAmount(highestMonth.amount)
    : "No payouts yet";
  const maxMonthlyAmount = Math.max(...monthlyTotals.map((item) => item.amount), 0);
  document.querySelector("#payout-month-breakdown").innerHTML = monthlyTotals.map((item) => {
    const monthName = new Intl.DateTimeFormat(undefined, { month: "long" }).format(new Date(2000, item.month, 1));
    const width = maxMonthlyAmount ? Math.round((item.amount / maxMonthlyAmount) * 100) : 0;
    return `<button class="payout-month-row${String(item.month) === month ? " selected" : ""}" type="button" data-payout-month="${item.month}" aria-label="Filter payout details to ${monthName}: ${formatPayoutAmount(item.amount)}, ${item.count} payout${item.count === 1 ? "" : "s"}">
      <span class="payout-month-name">${monthName}</span>
      <span class="payout-month-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
      <span class="payout-month-count">${item.count} payout${item.count === 1 ? "" : "s"}</span>
      <strong class="payout-month-amount">${formatPayoutAmount(item.amount)}</strong>
    </button>`;
  }).join("");
  const filtered = payouts.filter((payout) => {
    const client = clients.find((item) => item.id === payout.client_id);
    const policy = client ? getPolicies(client).find((item) => item.id === payout.policy_id) : null;
    return (!year || payout.payout_year === Number(year))
      && (month === "" || payoutMonth(payout) === Number(month))
      && [client?.full_name, policy?.policy_name, policy?.insurer, payout.payout_year, payout.amount, payout.paid_on, payout.notes]
        .some((value) => String(value || "").toLowerCase().includes(normalized));
  });
  document.querySelector("#all-payouts").innerHTML = filtered.map((payout) => {
    const { client, policy } = policyForPayout(payout);
    return `<tr>
      <td data-label="Client">${client ? renderClientIdentity(client) : safeText("Unknown client")}</td>
      <td data-label="Policy">${policy ? `${safeText(policy.policy_name)} · ${safeText(policy.insurer)}` : '<span class="payout-status-pending">Needs policy assignment</span>'}</td>
      <td data-label="Year">${payout.payout_year}</td>
      <td data-label="Amount">${formatPayoutAmount(payout.amount)}</td>
      <td data-label="Paid on">${formatDate(payout.paid_on)}</td>
      <td class="payout-notes" data-label="Notes">${safeText(payout.notes || "—")}</td>
      <td data-label="Actions"><button class="row-action" type="button" data-edit-payout="${safeText(payout.id)}">Edit</button></td>
    </tr>`;
  }).join("");
  document.querySelector("#payout-result-count").textContent = filtered.length;
  const hasPayouts = payouts.length > 0;
  document.querySelector("#no-payouts").hidden = hasPayouts;
  document.querySelector("#no-payout-search-results").hidden = filtered.length > 0 || !hasPayouts;
}

function showView(name) {
  if (!panels[name]) return;
  Object.entries(panels).forEach(([key, panel]) => {
    const active = key === name;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  });
  document.querySelectorAll(".nav-item").forEach((item) => {
    const active = item.dataset.view === name;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  const labels = { dashboard: "Overview", clients: "Clients", payouts: "Payouts", analytics: "Analytics", leads: "Leads", renewals: "Renewals" };
  document.querySelector("#breadcrumb-current").textContent = labels[name];
  window.scrollTo({
    top: 0,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  panels[name].querySelector("h1")?.focus();
}

function openModal(client = null) {
  const form = document.querySelector("#client-form");
  const policyTypeSelect = form.elements.policyType;
  policyTypeSelect.querySelectorAll("[data-legacy-policy-type]").forEach((option) => option.remove());
  form.reset();
  document.querySelector("#modal-title").textContent = client ? "Edit client" : "Add a client";
  form.querySelector('button[type="submit"]').textContent = client ? "Save changes" : "Save client";
  document.querySelector(".modal-notice").textContent = "Client details are shared with authorized members of your agency workspace.";
  form.elements.name.value = client?.full_name || "";
  form.elements.email.value = client?.email || "";
  form.elements.phone.value = client?.phone || "";
  form.elements.source.value = client?.source || "";
  form.elements.notes.value = client?.notes || "";
  const policy = client ? primaryPolicy(client) : null;
  if (policy?.policy_type && !policyTypes.includes(policy.policy_type)) {
    const legacyOption = document.createElement("option");
    legacyOption.value = policy.policy_type;
    legacyOption.textContent = `${policy.policy_type} (saved)`;
    legacyOption.dataset.legacyPolicyType = "";
    policyTypeSelect.append(legacyOption);
  }
  policyTypeSelect.value = policy?.policy_type || "Life insurance";
  form.elements.insurer.value = policy?.insurer || "Others";
  form.elements.policyName.value = policy?.policy_name || "";
  form.elements.applicationType.value = policy?.application_type || "New";
  const today = localDateInputValue();
  form.elements.appliedDate.value = policy?.applied_date || today;
  form.elements.inceptionDate.value = policy?.inception_date || today;
  form.elements.policyNumber.value = policy?.policy_reference || "";
  form.elements.policyStatus.value = policy?.status || "active";
  form.elements.premium.value = policy?.annual_premium ?? "";
  form.elements.sumInsured.value = policy?.sum_insured ?? "";
  form.elements.renewalDate.value = policy?.renewal_date || "";
  form.dataset.clientId = client?.id || "";
  clientModalOpener = document.activeElement;
  modal.hidden = false;
  form.elements.name.focus();
}

function focusAfterDialog(opener) {
  if (opener?.isConnected) {
    opener.focus();
    return;
  }
  document.querySelector(".view-panel:not([hidden]) h1")?.focus();
}

function closeModal(restoreFocus = true) {
  modal.hidden = true;
  const form = document.querySelector("#client-form");
  form.reset();
  form.elements.policyType.querySelectorAll("[data-legacy-policy-type]").forEach((option) => option.remove());
  if (restoreFocus) focusAfterDialog(clientModalOpener);
  clientModalOpener = null;
}

function payoutYears() {
  const currentYear = new Date().getFullYear();
  const years = new Set(payouts.map((payout) => payout.payout_year));
  for (let year = currentYear + 2; year >= currentYear - 20; year -= 1) years.add(year);
  return [...years].sort((a, b) => b - a);
}

function setPayoutFormRecord(payout = null) {
  const form = document.querySelector("#payout-form");
  form.dataset.payoutId = payout?.id || "";
  form.elements.amount.value = payout?.amount ?? "";
  form.elements.paidOn.value = payout?.paid_on || localDateInputValue();
  form.elements.notes.value = payout?.notes || "";
  document.querySelector("#payout-modal-title").textContent = payout ? "Edit policy payout" : "Record annual policy payout";
  form.querySelector('button[type="submit"]').textContent = payout ? "Save changes" : "Save payout";
}

function syncPayoutFormRecord() {
  const form = document.querySelector("#payout-form");
  const existing = payoutFor(form.elements.policyId.value, form.elements.payoutYear.value);
  if (existing && existing.id !== form.dataset.payoutId) {
    setPayoutFormRecord(existing);
  } else if (!form.dataset.payoutId) {
    setPayoutFormRecord(null);
  }
}

function openPayoutModal(payout = null, clientId = "") {
  const form = document.querySelector("#payout-form");
  form.reset();
  const policySelect = form.elements.policyId;
  const policyOptions = clients.flatMap((client) => getPolicies(client).map((policy) => ({
    client,
    policy,
  })));
  policySelect.innerHTML = '<option value="">Select a client policy</option>'
    + policyOptions.map(({ client, policy }) =>
      `<option value="${safeText(policy.id)}">${safeText(client.full_name)} — ${safeText(policy.policy_name)} · ${safeText(policy.insurer)}</option>`,
    ).join("");
  const yearSelect = form.elements.payoutYear;
  yearSelect.innerHTML = payoutYears().map((year) => `<option value="${year}">${year}</option>`).join("");
  const client = clients.find((item) => item.id === clientId);
  const clientPolicies = client ? getPolicies(client) : [];
  const policyId = payout?.policy_id
    || (!payout && clientPolicies.length === 1 ? clientPolicies[0].id : "");
  policySelect.value = policyId;
  yearSelect.value = String(payout?.payout_year || new Date().getFullYear());
  setPayoutFormRecord(payout || payoutFor(policySelect.value, yearSelect.value) || null);
  payoutModalOpener = document.activeElement;
  payoutModal.hidden = false;
  if (policySelect.value) form.elements.amount.focus();
  else policySelect.focus();
}

function closePayoutModal(restoreFocus = true) {
  payoutModal.hidden = true;
  document.querySelector("#payout-form").reset();
  if (restoreFocus) focusAfterDialog(payoutModalOpener);
  payoutModalOpener = null;
}

function openLeadModal(lead = null) {
  const form = document.querySelector("#lead-form");
  const insuranceTypeSelect = form.elements.insuranceType;
  insuranceTypeSelect.querySelectorAll("[data-legacy-policy-type]").forEach((option) => option.remove());
  form.reset();
  document.querySelector("#lead-modal-title").textContent = lead ? "Edit lead" : "Add a lead";
  form.querySelector('button[type="submit"]').textContent = lead ? "Save changes" : "Save lead";
  form.dataset.leadId = lead?.id || "";
  form.elements.name.value = lead?.full_name || "";
  form.elements.email.value = lead?.email || "";
  form.elements.phone.value = lead?.phone || "";
  form.elements.source.value = lead?.source || "";
  form.elements.dateOfBirth.value = lead?.date_of_birth || "";
  const age = ageFromDateOfBirth(lead?.date_of_birth);
  form.elements.age.value = age === "" ? "" : age;
  form.elements.insurer.value = lead?.insurer || "Others";
  if (lead?.insurance_type && !policyTypes.includes(lead.insurance_type)) {
    const legacyOption = document.createElement("option");
    legacyOption.value = lead.insurance_type;
    legacyOption.textContent = `${lead.insurance_type} (saved)`;
    legacyOption.dataset.legacyPolicyType = "";
    insuranceTypeSelect.append(legacyOption);
  }
  insuranceTypeSelect.value = lead?.insurance_type || "Health insurance";
  form.elements.applicationType.value = lead?.application_type || "New";
  form.elements.policyName.value = lead?.policy_name || "";
  form.elements.followUpDate.value = lead?.follow_up_date || "";
  form.elements.notes.value = lead?.notes || "";
  form.elements.dateOfBirth.max = localDateInputValue();
  leadModalOpener = document.activeElement;
  leadModal.hidden = false;
  form.elements.name.focus();
}

function closeLeadModal(restoreFocus = true) {
  leadModal.hidden = true;
  const form = document.querySelector("#lead-form");
  form.reset();
  form.elements.insuranceType.querySelectorAll("[data-legacy-policy-type]").forEach((option) => option.remove());
  if (restoreFocus) focusAfterDialog(leadModalOpener);
  leadModalOpener = null;
}

function escapeCalendarText(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function downloadCalendarFile(events, filename, emptyMessage) {
  if (!events.length) {
    announce(emptyMessage);
    return;
  }
  const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PolicyDairy//Workspace//EN", "CALSCALE:GREGORIAN", ...events.flat(), "END:VCALENDAR", ""].join("\r\n");
  const url = URL.createObjectURL(new Blob([body], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  announce(`${events.length} reminder${events.length === 1 ? "" : "s"} downloaded. Import the .ics file into your calendar.`);
}

function calendarEvent({ id, date, summary, description }) {
  const dateStamp = date.replace(/-/g, "");
  const [year, month, day] = date.split("-").map(Number);
  const end = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10).replace(/-/g, "");
  return [
    "BEGIN:VEVENT",
    `UID:policydairy-${id}-${dateStamp}@workspace.invalid`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
    `DTSTART;VALUE=DATE:${dateStamp}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${escapeCalendarText(summary)}`,
    `DESCRIPTION:${escapeCalendarText(description)}`,
    "END:VEVENT",
  ];
}

function downloadCalendar(items) {
  const withDates = items.filter((item) => dateValue(item.policy.renewal_date));
  const events = withDates.map((item) => calendarEvent({
    id: item.policy.id,
    date: item.policy.renewal_date,
    summary: `Policy renewal: ${item.full_name}`,
    description: `${item.policy.insurer} ${item.policy.policy_name} renewal follow-up. Reference: ${item.policy.policy_reference || "not provided"}.`,
  }));
  downloadCalendarFile(events, "policydairy-renewals.ics", "There are no upcoming renewal dates to add.");
}

function downloadLeadCalendar(lead) {
  if (!dateValue(lead.follow_up_date)) {
    announce("Add a follow-up date to this lead first.", true);
    return;
  }
  const events = [calendarEvent({
    id: lead.id,
    date: lead.follow_up_date,
    summary: `Lead follow-up: ${lead.full_name}`,
    description: `${lead.insurer} ${leadInsuranceTypeLabel(lead.insurance_type)} (${lead.application_type}) ${lead.policy_name} follow-up.`,
  })];
  downloadCalendarFile(events, "policydairy-lead-follow-up.ics", "Add a follow-up date to this lead first.");
}

function emailClient(client) {
  if (!client.email) {
    announce("Add an email address to this client's record first.", true);
    return;
  }
  const policy = primaryPolicy(client);
  const subject = `A quick note about your ${policy?.policy_name || "insurance policy"}`;
  const renewal = policy?.renewal_date ? formatDate(policy.renewal_date) : "upcoming policy date";
  const body = `Hi ${client.full_name.split(" ")[0]},\r\n\r\nI wanted to get in touch about your ${policy?.insurer || ""} ${policy?.policy_name || "insurance policy"} renewal on ${renewal}. Let me know a convenient time to talk.\r\n\r\nBest,`;
  window.location.href = `mailto:${encodeURIComponent(client.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function emailLead(lead) {
  if (!lead.email) {
    announce("Add an email address to this lead first.", true);
    return;
  }
  const followUp = lead.follow_up_date ? formatDate(lead.follow_up_date) : "soon";
  const subject = `Following up about ${lead.policy_name}`;
  const body = `Hi ${lead.full_name.split(" ")[0]},\r\n\r\nI wanted to follow up about ${lead.insurer} ${leadInsuranceTypeLabel(lead.insurance_type)} (${lead.application_type}) ${lead.policy_name}${lead.follow_up_date ? ` on ${followUp}` : ""}. Let me know a convenient time to talk.\r\n\r\nBest,`;
  window.location.href = `mailto:${encodeURIComponent(lead.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function openWhatsApp(phone, message) {
  const rawPhone = String(phone || "").trim();
  const digits = rawPhone.replace(/\D/g, "");
  if (!digits) {
    announce("Add a phone number with at least one digit to use WhatsApp.", true);
    return;
  }
  const internationalNumber = rawPhone.startsWith("00") ? digits.slice(2) : digits;
  const openedWindow = window.open(
    `https://wa.me/${internationalNumber}?text=${encodeURIComponent(message)}`,
    "_blank",
  );
  if (!openedWindow) {
    announce("Allow pop-ups for PolicyDairy to open WhatsApp.", true);
    return;
  }
  openedWindow.opener = null;
}

function whatsappClient(client) {
  const policy = primaryPolicy(client);
  const message = `Hi ${client.full_name.split(" ")[0]}, I wanted to check in about your ${policy?.policy_name || "insurance policy"}${policy?.renewal_date ? ` renewal on ${formatDate(policy.renewal_date)}` : ""}. Let me know a convenient time to talk.`;
  openWhatsApp(client.phone, message);
}

function whatsappLead(lead) {
  const message = `Hi ${lead.full_name.split(" ")[0]}, I wanted to follow up about ${lead.insurer} ${leadInsuranceTypeLabel(lead.insurance_type)} (${lead.application_type}) ${lead.policy_name}. Let me know a convenient time to talk.`;
  openWhatsApp(lead.phone, message);
}

function whatsappRenewal(item) {
  const message = `Hi ${item.full_name.split(" ")[0]}, I wanted to check in about your ${item.policy.policy_name} policy renewal on ${formatDate(item.policy.renewal_date)}. Let me know a convenient time to talk.`;
  openWhatsApp(item.phone, message);
}

async function handleLogin(event) {
  event.preventDefault();
  clearAuthMessage();
  if (!supabase) {
    showAuthMessage("Supabase isn’t configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your Vercel project settings.");
    return;
  }
  const form = new FormData(event.currentTarget);
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  showAuthMessage("Signing in…", false);
  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: String(form.get("email")).trim(),
      password: String(form.get("password")),
    });
    if (error) throw error;
  } catch (error) {
    reportError("Sign in failed", error);
  } finally {
    submit.disabled = false;
  }
}

async function handlePasswordReset(event) {
  event.preventDefault();
  clearAuthMessage();
  if (!supabase) {
    showAuthMessage("Supabase isn’t configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your Vercel project settings.");
    return;
  }
  const form = new FormData(event.currentTarget);
  try {
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { error } = await supabase.auth.resetPasswordForEmail(String(form.get("email")).trim(), { redirectTo });
    if (error) throw error;
    showAuthMessage("If an account exists for that email, a password reset link has been sent.", false);
  } catch (error) {
    reportError("Could not send password reset email", error);
  }
}

async function handlePasswordUpdate(event) {
  event.preventDefault();
  clearAuthMessage();
  if (!supabase) {
    showAuthMessage("Supabase isn’t configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your Vercel project settings.");
    return;
  }
  const password = String(new FormData(event.currentTarget).get("password"));
  if (password.length < 12) {
    showAuthMessage("Choose a password with at least 12 characters.");
    return;
  }
  try {
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;
    displaySignIn("Password updated. Sign in with your new password.");
  } catch (error) {
    reportError("Could not update password", error);
  }
}

function formValues(form) {
  const values = new FormData(form);
  const premiumValue = String(values.get("premium") || "").trim();
  const sumInsuredValue = String(values.get("sumInsured") || "").trim();
  return {
    p_workspace_id: workspaceId,
    p_full_name: String(values.get("name") || "").trim(),
    p_email: String(values.get("email") || "").trim() || null,
    p_phone: String(values.get("phone") || "").trim() || null,
    p_source: String(values.get("source") || "").trim() || null,
    p_notes: String(values.get("notes") || "").trim() || null,
    p_policy_type: String(values.get("policyType") || "Other"),
    p_insurer: String(values.get("insurer") || "Others"),
    p_policy_name: String(values.get("policyName") || "").trim(),
    p_application_type: String(values.get("applicationType") || "New"),
    p_applied_date: String(values.get("appliedDate") || "") || null,
    p_inception_date: String(values.get("inceptionDate") || "") || null,
    p_policy_reference: String(values.get("policyNumber") || "").trim() || null,
    p_policy_status: String(values.get("policyStatus") || "active"),
    p_annual_premium: premiumValue ? Number(premiumValue) : null,
    p_sum_insured: sumInsuredValue ? Number(sumInsuredValue) : null,
    p_renewal_date: String(values.get("renewalDate") || "") || null,
  };
}

async function saveClient(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const payload = formValues(form);
  if (!payload.p_full_name) {
    form.elements.name.focus();
    return;
  }
  submit.disabled = true;
  try {
    const clientId = form.dataset.clientId || null;
    const { error } = await supabase.rpc("save_client_with_policy_and_sum_insured", {
      ...payload,
      p_client_id: clientId,
    });
    if (error) throw error;
    closeModal();
    await loadClients();
    focusAfterDialog(null);
    announce(clientId ? "Client details updated." : "Client added to your workspace.");
  } catch (error) {
    reportError("Could not save client", error);
  } finally {
    submit.disabled = false;
  }
}

async function savePayout(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const values = new FormData(form);
  const policyId = String(values.get("policyId") || "");
  const payoutYear = Number(values.get("payoutYear"));
  const amount = Number(values.get("amount"));
  const paidOn = String(values.get("paidOn") || "");
  const notes = String(values.get("notes") || "").trim() || null;
  const client = clients.find((item) => getPolicies(item).some((policy) => policy.id === policyId));
  if (!client || !Number.isInteger(payoutYear) || !amount || amount <= 0 || !paidOn) {
    announce("Choose a client policy and enter a valid year, amount, and payout date.", true);
    return;
  }
  submit.disabled = true;
  try {
    const payoutId = form.dataset.payoutId;
    const { error } = payoutId
      ? await supabase.from("client_payouts")
        .update({ client_id: client.id, policy_id: policyId, payout_year: payoutYear, amount, paid_on: paidOn, notes })
        .eq("id", payoutId)
      : await supabase.from("client_payouts")
        .insert({ workspace_id: workspaceId, client_id: client.id, policy_id: policyId, payout_year: payoutYear, amount, paid_on: paidOn, notes });
    if (error) throw error;
    closePayoutModal();
    await loadPayouts();
    announce(payoutId ? "Payout details updated." : "Annual payout recorded.");
  } catch (error) {
    reportError("Could not save payout", error);
  } finally {
    submit.disabled = false;
  }
}

async function deleteClient(client) {
  if (!window.confirm(`Permanently delete ${client.full_name} and their policy records? This cannot be undone.`)) return;
  try {
    const { error } = await supabase.from("clients").delete().eq("id", client.id);
    if (error) throw error;
    await loadClients();
    await loadPayouts();
    announce("Client and related policy records deleted.");
  } catch (error) {
    reportError("Could not delete client", error);
  }
}

async function saveLead(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const values = new FormData(form);
  const dateOfBirth = String(values.get("dateOfBirth") || "") || null;
  if (dateOfBirth && dateOfBirth > localDateInputValue()) {
    announce("Date of birth cannot be in the future.", true);
    form.elements.dateOfBirth.focus();
    return;
  }
  const lead = {
    full_name: String(values.get("name") || "").trim(),
    email: String(values.get("email") || "").trim() || null,
    phone: String(values.get("phone") || "").trim() || null,
    source: String(values.get("source") || "").trim() || null,
    date_of_birth: dateOfBirth,
    insurer: String(values.get("insurer") || ""),
    insurance_type: String(values.get("insuranceType") || ""),
    application_type: String(values.get("applicationType") || ""),
    policy_name: String(values.get("policyName") || "").trim(),
    notes: String(values.get("notes") || "").trim() || null,
    follow_up_date: String(values.get("followUpDate") || "") || null,
  };
  if (!lead.full_name || !lead.insurer || !lead.insurance_type || !lead.application_type || !lead.policy_name) {
    announce("Enter the lead name, insurer, insurance type, application type, and policy.", true);
    return;
  }
  submit.disabled = true;
  try {
    const leadId = form.dataset.leadId || null;
    let result;
    if (leadId) {
      result = await supabase.from("leads").update(lead).eq("id", leadId).select("id").single();
    } else {
      result = await supabase.from("leads").insert({ ...lead, workspace_id: workspaceId }).select("id").single();
    }
    if (result.error) throw result.error;
    closeLeadModal();
    await loadLeads();
    render();
    focusAfterDialog(null);
    announce(leadId ? "Lead details updated." : "Lead added to your workspace.");
  } catch (error) {
    reportError("Could not save lead", error);
  } finally {
    submit.disabled = false;
  }
}

async function updateLeadFollowUp(lead, changes, control) {
  const previousDate = lead.follow_up_date;
  control.disabled = true;
  try {
    const { data, error } = await supabase
      .from("leads")
      .update(changes)
      .eq("id", lead.id)
      .select("id, follow_up_date, follow_up_completed")
      .single();
    if (error) throw error;
    Object.assign(lead, data);
    render();
    announce(lead.follow_up_completed ? "Follow-up marked complete." : "Follow-up updated.");
  } catch (error) {
    if (control.matches("[data-follow-up-date]")) control.value = previousDate || "";
    reportError("Could not update lead follow-up", error);
  } finally {
    if (control.isConnected) control.disabled = false;
  }
}

async function markLeadContacted(lead, control) {
  const changes = {
    last_contacted_at: new Date().toISOString(),
    ...(lead.stage === "new" ? { stage: "contacted" } : {}),
  };
  control.disabled = true;
  try {
    const { data, error } = await supabase
      .from("leads")
      .update(changes)
      .eq("id", lead.id)
      .select("stage, last_contacted_at")
      .single();
    if (error) throw error;
    Object.assign(lead, data);
    render();
    announce("Lead marked as contacted.");
  } catch (error) {
    reportError("Could not update lead contact date", error);
  } finally {
    if (control.isConnected) control.disabled = false;
  }
}

async function updateLeadStage(lead, stage, control) {
  if (stage === "won") {
    await convertLead(lead, control);
    return;
  }
  if (!leadStages.some(([value]) => value === stage)) {
    control.value = lead.stage;
    return;
  }

  control.disabled = true;
  try {
    const changes = {
      stage,
      ...(stage === "contacted" ? { last_contacted_at: new Date().toISOString() } : {}),
      ...(stage === "lost" ? { follow_up_completed: true } : {}),
    };
    const { data, error } = await supabase
      .from("leads")
      .update(changes)
      .eq("id", lead.id)
      .select("stage, last_contacted_at, follow_up_completed")
      .single();
    if (error) throw error;
    Object.assign(lead, data);
    render();
    announce(`Lead moved to ${leadStages.find(([value]) => value === stage)[1]}.`);
  } catch (error) {
    control.value = lead.stage;
    reportError("Could not update lead stage", error);
  } finally {
    if (control.isConnected) control.disabled = false;
  }
}

async function convertLead(lead, control = null) {
  if (lead.converted_client_id) {
    if (control?.matches("[data-lead-stage]")) control.value = lead.stage;
    announce("This lead has already been converted.");
    return;
  }
  const confirmed = window.confirm(
    `Convert ${lead.full_name} to a client and create a pending policy with no renewal date?`,
  );
  if (!confirmed) {
    if (control?.matches("[data-lead-stage]")) control.value = lead.stage;
    return;
  }

  if (control) control.disabled = true;
  try {
    const { data: clientId, error } = await supabase.rpc("convert_lead_to_client", {
      p_lead_id: lead.id,
    });
    if (error) throw error;
    if (!clientId) throw new Error("The lead conversion did not return a client record.");
    await Promise.all([loadClients(), loadLeads()]);
    render();
    announce("Lead converted. A client and pending policy were created.");
  } catch (error) {
    if (control?.matches("[data-lead-stage]")) control.value = lead.stage;
    reportError("Could not convert lead", error);
  } finally {
    if (control?.isConnected) control.disabled = false;
  }
}

async function deleteLead(lead) {
  if (!window.confirm(`Permanently delete the lead for ${lead.full_name}? This cannot be undone.`)) return;
  try {
    const { error } = await supabase.from("leads").delete().eq("id", lead.id);
    if (error) throw error;
    await loadLeads();
    render();
    announce("Lead deleted.");
  } catch (error) {
    reportError("Could not delete lead", error);
  }
}

function updatePushStatus(message) {
  document.querySelector("#push-notification-status").textContent = message;
}

function applicationServerKeyBytes(value) {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

async function refreshPushNotificationSettings() {
  const button = document.querySelector("#push-notification-button");
  button.disabled = false;
  button.dataset.enabled = "false";
  button.textContent = "Enable push";
  pushEndpointForCurrentUser = null;

  if (!import.meta.env.PROD) {
    button.disabled = true;
    updatePushStatus("Push reminders are available on the deployed, secure app.");
    return;
  }
  if (!currentUser || !supabase || !("serviceWorker" in navigator) || !("PushManager" in window)
    || !("Notification" in window) || !window.isSecureContext) {
    button.disabled = true;
    updatePushStatus("This browser does not support secure push notifications.");
    return;
  }
  try {
    const registration = serviceWorkerRegistrationPromise
      ? await serviceWorkerRegistrationPromise
      : await navigator.serviceWorker.getRegistration();
    if (!registration) {
      button.disabled = true;
      updatePushStatus("Install or reload the app to prepare phone notifications.");
      return;
    }

    const subscription = await registration.pushManager.getSubscription();
    const { data, error } = await supabase
      .from("push_subscriptions")
      .select("endpoint")
      .eq("user_id", currentUser.id);
    if (error) throw error;
    const enabled = Boolean(subscription && (data || []).some((row) => row.endpoint === subscription.endpoint));
    if (enabled) pushEndpointForCurrentUser = subscription.endpoint;
    button.dataset.enabled = String(enabled);
    button.textContent = enabled ? "Turn off this device" : "Enable push";

    if (enabled) {
      updatePushStatus(Notification.permission === "denied"
        ? "Notifications are blocked in browser settings. Turn off this device or allow them again."
        : "Push reminders are enabled on this device. Due items are also shown on your dashboard.");
    } else if (Notification.permission === "denied") {
      button.disabled = true;
      updatePushStatus("Notifications are blocked in browser settings. Allow them for PolicyDairy to enable reminders.");
    } else if (!vapidPublicKey) {
      button.disabled = true;
      updatePushStatus("Push delivery needs the public VAPID key configured by your workspace administrator.");
    } else {
      updatePushStatus("Get a push reminder one day before and on the due date.");
    }
  } catch (error) {
    console.error("Could not load push notification settings.", error);
    button.disabled = true;
    updatePushStatus("Push setup is not ready. Ask your workspace administrator to apply the notifications migration.");
  }
}

async function togglePushNotifications() {
  const button = document.querySelector("#push-notification-button");
  if (!currentUser || !supabase) return;
  button.disabled = true;
  try {
    const registration = serviceWorkerRegistrationPromise
      ? await serviceWorkerRegistrationPromise
      : await navigator.serviceWorker.ready;
    if (!registration) throw new Error("The PolicyDairy service worker is not available.");
    const existingSubscription = await registration.pushManager.getSubscription();

    if (button.dataset.enabled === "true") {
      if (!existingSubscription || existingSubscription.endpoint !== pushEndpointForCurrentUser) {
        throw new Error("This device's saved push subscription is not available. Reload the app and try again.");
      }
      const { error } = await supabase
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", existingSubscription.endpoint)
        .eq("user_id", currentUser.id);
      if (error) throw error;
      await existingSubscription.unsubscribe();
      pushEndpointForCurrentUser = null;
      await refreshPushNotificationSettings();
      announce("Phone reminders turned off for this device.");
      return;
    }

    if (!vapidPublicKey) {
      throw new Error("Push reminders need the public VAPID key configured by your workspace administrator.");
    }
    const permission = Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
    if (permission !== "granted") {
      await refreshPushNotificationSettings();
      updatePushStatus("Notification permission was not granted. You can enable it in browser settings.");
      return;
    }

    const subscription = existingSubscription || await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKeyBytes(vapidPublicKey),
    });
    const { error } = await supabase.from("push_subscriptions").upsert({
      endpoint: subscription.endpoint,
      workspace_id: workspaceId,
      user_id: currentUser.id,
      subscription: subscription.toJSON(),
    }, { onConflict: "endpoint" });
    if (error) throw error;
    await refreshPushNotificationSettings();
    announce("Phone reminders enabled on this device.");
  } catch (error) {
    reportError("Could not update phone reminders", error);
    await refreshPushNotificationSettings();
  }
}

async function removeCurrentPushSubscription() {
  if (!pushEndpointForCurrentUser || !currentUser || !supabase) return;
  const registration = serviceWorkerRegistrationPromise
    ? await serviceWorkerRegistrationPromise
    : await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription || subscription.endpoint !== pushEndpointForCurrentUser) return;

  const { error } = await supabase
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", subscription.endpoint)
    .eq("user_id", currentUser.id);
  if (error) throw error;
  await subscription.unsubscribe();
  pushEndpointForCurrentUser = null;
}

function bindEvents() {
  const installButtons = document.querySelectorAll("[data-install-app]");
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    installButtons.forEach((button) => { button.hidden = false; });
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    installButtons.forEach((button) => { button.hidden = true; });
  });
  installButtons.forEach((button) => button.addEventListener("click", async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    installButtons.forEach((installButton) => { installButton.hidden = true; });
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (error) {
      console.error("Could not show the app installation prompt.", error);
    }
  }));
  document.querySelectorAll(".nav-item").forEach((item) =>
    item.addEventListener("click", () => showView(item.dataset.view)));
  document.querySelectorAll("[data-view-link]").forEach((button) =>
    button.addEventListener("click", () => showView(button.dataset.viewLink)));
  document.querySelectorAll("[data-open-client]").forEach((button) =>
    button.addEventListener("click", () => openModal()));
  document.querySelectorAll("[data-open-payout]").forEach((button) =>
    button.addEventListener("click", () => openPayoutModal()));
  document.querySelectorAll("[data-close-modal]").forEach((button) =>
    button.addEventListener("click", closeModal));
  document.querySelectorAll("[data-close-payout-modal]").forEach((button) =>
    button.addEventListener("click", closePayoutModal));
  document.querySelectorAll("[data-open-lead]").forEach((button) =>
    button.addEventListener("click", () => openLeadModal()));
  document.querySelectorAll("[data-close-lead-modal]").forEach((button) =>
    button.addEventListener("click", closeLeadModal));
  document.querySelector("#client-search").addEventListener("input", (event) => filterClients(event.target.value));
  document.querySelector("#payout-search").addEventListener("input", filterPayouts);
  document.querySelector("#payout-year-filter").addEventListener("change", filterPayouts);
  document.querySelector("#payout-month-filter").addEventListener("change", filterPayouts);
  document.querySelector("#analytics-year-filter").addEventListener("change", renderAnalytics);
  document.querySelector("#analytics-month-filter").addEventListener("change", renderAnalytics);
  document.querySelector("#analytics-policy-type-filter").addEventListener("change", renderAnalytics);
  document.querySelector("#lead-search").addEventListener("input", (event) => filterLeads(event.target.value));
  document.querySelector("#clear-client-filters").addEventListener("click", () => {
    document.querySelector("#client-search").value = "";
    ["#client-insurer-filter", "#client-source-filter", "#client-status-filter", "#client-renewal-filter"]
      .forEach((selector) => { document.querySelector(selector).value = ""; });
    document.querySelector("#client-sort-filter").value = "name";
    filterClients("");
    document.querySelector("#client-search").focus();
  });
  document.querySelector("#clear-renewal-filters").addEventListener("click", () => {
    ["#renewal-insurer-filter", "#renewal-status-filter", "#renewal-window-filter"]
      .forEach((selector) => { document.querySelector(selector).value = ""; });
    document.querySelector("#renewal-sort-filter").value = "date-asc";
    filterRenewals();
    document.querySelector("#renewal-insurer-filter").focus();
  });
  ["#client-insurer-filter", "#client-source-filter", "#client-status-filter", "#client-renewal-filter", "#client-sort-filter"]
    .forEach((selector) => document.querySelector(selector).addEventListener("change", () =>
      filterClients(document.querySelector("#client-search").value)));
  ["#lead-insurer-filter", "#lead-source-filter", "#lead-stage-filter", "#lead-follow-up-filter", "#lead-sort-filter"]
    .forEach((selector) => document.querySelector(selector).addEventListener("change", () =>
      filterLeads(document.querySelector("#lead-search").value)));
  ["#renewal-insurer-filter", "#renewal-status-filter", "#renewal-window-filter", "#renewal-sort-filter"]
    .forEach((selector) => document.querySelector(selector).addEventListener("change", filterRenewals));
  document.addEventListener("change", (event) => {
    const stageSelect = event.target.closest("[data-lead-stage]");
    if (stageSelect) {
      const lead = leads.find((item) => item.id === stageSelect.dataset.leadStage);
      if (lead) void updateLeadStage(lead, stageSelect.value, stageSelect);
      return;
    }
    const dateInput = event.target.closest("[data-follow-up-date]");
    if (!dateInput) return;
    const lead = leads.find((item) => item.id === dateInput.dataset.followUpDate);
    if (!lead) return;
    void updateLeadFollowUp(lead, {
      follow_up_date: dateInput.value || null,
      follow_up_completed: false,
    }, dateInput);
  });
  document.querySelector("#lead-form").addEventListener("submit", saveLead);
  document.querySelector("#payout-form").addEventListener("submit", savePayout);
  document.querySelector("#payout-form").elements.policyId.addEventListener("change", syncPayoutFormRecord);
  document.querySelector("#payout-form").elements.payoutYear.addEventListener("change", syncPayoutFormRecord);
  document.querySelector("#lead-form").elements.dateOfBirth.addEventListener("input", (event) => {
    document.querySelector("#lead-form").elements.age.value = ageFromDateOfBirth(event.target.value);
  });
  document.querySelector("#dismiss-notice").addEventListener("click", () => {
    document.querySelector(".demo-notice").hidden = true;
  });
  document.querySelector("#help-button").addEventListener("click", () =>
    announce("Records are stored in your agency’s Supabase workspace and visible to its authorized members."));
  document.querySelector("#calendar-all-button").addEventListener("click", () => downloadCalendar(allRenewals()));
  document.querySelector("#push-notification-button").addEventListener("click", () => void togglePushNotifications());
  document.querySelector("#client-form").addEventListener("submit", saveClient);
  document.querySelector("#login-form").addEventListener("submit", handleLogin);
  document.querySelector("#reset-form").addEventListener("submit", handlePasswordReset);
  document.querySelector("#password-update-form").addEventListener("submit", handlePasswordUpdate);
  document.querySelector("#forgot-password").addEventListener("click", () => {
    clearAuthMessage();
    document.querySelector("#login-form").hidden = true;
    document.querySelector("#reset-form").hidden = false;
    document.querySelector("#forgot-password").hidden = true;
  });
  document.querySelector("#sign-out").addEventListener("click", async () => {
    try {
      await removeCurrentPushSubscription();
    } catch (error) {
      reportError("Could not turn off phone reminders before signing out", error);
      return;
    }
    const { error } = await supabase.auth.signOut();
    if (error) reportError("Could not sign out", error);
  });
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });
  payoutModal.addEventListener("click", (event) => {
    if (event.target === payoutModal) closePayoutModal();
  });
  leadModal.addEventListener("click", (event) => {
    if (event.target === leadModal) closeLeadModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) closeModal();
    if (event.key === "Escape" && !payoutModal.hidden) closePayoutModal();
    if (event.key === "Escape" && !leadModal.hidden) closeLeadModal();
    const openDialog = !modal.hidden ? modal : !payoutModal.hidden ? payoutModal : !leadModal.hidden ? leadModal : null;
    if (event.key !== "Tab" || !openDialog) return;
    const focusable = [...openDialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((element) => element.getClientRects().length > 0);
    if (!focusable.length) {
      event.preventDefault();
      openDialog.querySelector('[role="dialog"]')?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !openDialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !openDialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  });
  document.addEventListener("click", (event) => {
    const payoutMonthButton = event.target.closest("[data-payout-month]");
    if (payoutMonthButton) {
      document.querySelector("#payout-month-filter").value = payoutMonthButton.dataset.payoutMonth;
      filterPayouts();
      document.querySelector("#payout-month-filter").focus();
      return;
    }
    const payoutAction = event.target.closest("[data-edit-payout], [data-add-payout]");
    if (payoutAction) {
      if (payoutAction.hasAttribute("data-edit-payout")) {
        const payout = payouts.find((item) => item.id === payoutAction.dataset.editPayout);
        if (payout) openPayoutModal(payout);
      } else {
        const clientId = payoutAction.dataset.addPayout;
        const client = clients.find((item) => item.id === clientId);
        const clientPolicies = client ? getPolicies(client) : [];
        const payout = clientPolicies.length === 1
          ? payoutFor(clientPolicies[0].id, new Date().getFullYear())
          : null;
        openPayoutModal(payout || null, clientId);
      }
      return;
    }
    const viewClientAction = event.target.closest("[data-view-client]");
    if (viewClientAction) {
      const client = clients.find((item) => item.id === viewClientAction.dataset.viewClient);
      if (client) {
        showView("clients");
        document.querySelector("#client-search").value = client.full_name;
        filterClients(client.full_name);
      }
      return;
    }
    const policyCalendarAction = event.target.closest("[data-calendar-policy]");
    if (policyCalendarAction) {
      const renewal = allRenewals(true).find((item) => item.policy.id === policyCalendarAction.dataset.calendarPolicy);
      if (renewal) downloadCalendar([renewal]);
      return;
    }
    const policyWhatsAppAction = event.target.closest("[data-whatsapp-policy]");
    if (policyWhatsAppAction) {
      const renewal = allRenewals(true).find((item) => item.policy.id === policyWhatsAppAction.dataset.whatsappPolicy);
      if (renewal) whatsappRenewal(renewal);
      return;
    }
    const leadAction = event.target.closest("[data-edit-lead], [data-email-lead], [data-calendar-lead], [data-delete-lead], [data-toggle-follow-up], [data-whatsapp-lead], [data-mark-contacted], [data-convert-lead]");
    if (leadAction) {
      const leadId = leadAction.dataset.editLead
        || leadAction.dataset.emailLead
        || leadAction.dataset.calendarLead
        || leadAction.dataset.deleteLead
        || leadAction.dataset.toggleFollowUp
        || leadAction.dataset.whatsappLead
        || leadAction.dataset.markContacted
        || leadAction.dataset.convertLead;
      const lead = leads.find((item) => item.id === leadId);
      if (!lead) return;
      if (leadAction.hasAttribute("data-edit-lead")) openLeadModal(lead);
      if (leadAction.hasAttribute("data-email-lead")) emailLead(lead);
      if (leadAction.hasAttribute("data-calendar-lead")) downloadLeadCalendar(lead);
      if (leadAction.hasAttribute("data-whatsapp-lead")) whatsappLead(lead);
      if (leadAction.hasAttribute("data-mark-contacted")) void markLeadContacted(lead, leadAction);
      if (leadAction.hasAttribute("data-convert-lead")) void convertLead(lead, leadAction);
      if (leadAction.hasAttribute("data-delete-lead")) void deleteLead(lead);
      if (leadAction.hasAttribute("data-toggle-follow-up")) {
        void updateLeadFollowUp(lead, { follow_up_completed: !lead.follow_up_completed }, leadAction);
      }
      return;
    }
    const target = event.target.closest("[data-email], [data-calendar], [data-edit], [data-delete], [data-whatsapp-client]");
    if (!target) return;
    const client = clients.find((item) => item.id === target.dataset.email
      || item.id === target.dataset.calendar
      || item.id === target.dataset.edit
      || item.id === target.dataset.delete
      || item.id === target.dataset.whatsappClient);
    if (!client) return;
    if (target.hasAttribute("data-email")) emailClient(client);
    if (target.hasAttribute("data-whatsapp-client")) whatsappClient(client);
    if (target.hasAttribute("data-calendar")) {
      const policy = primaryPolicy(client);
      if (policy) downloadCalendar([{ ...client, policy }]);
    }
    if (target.hasAttribute("data-edit")) openModal(client);
    if (target.hasAttribute("data-delete")) void deleteClient(client);
  });
}

async function initialize() {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    serviceWorkerRegistrationPromise = navigator.serviceWorker.register("/service-worker.js")
      .catch((error) => {
        console.error("Could not register the app service worker.", error);
        return null;
      });
  }
  bindEvents();
  if (!supabaseConfigReady || !supabase) {
    showAuthMessage("Connect your Supabase project by setting VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.");
    return;
  }

  supabase.auth.onAuthStateChange((event, session) => {
    window.setTimeout(() => {
      if (event === "PASSWORD_RECOVERY") {
        authScreen.hidden = false;
        appShell.hidden = true;
        document.querySelector("#login-form").hidden = true;
        document.querySelector("#reset-form").hidden = true;
        document.querySelector("#password-update-form").hidden = false;
        document.querySelector("#forgot-password").hidden = true;
        clearAuthMessage();
      } else if (session?.user) {
        void showWorkspace(session.user);
      } else {
        displaySignIn();
      }
    }, 0);
  });

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    reportError("Could not restore sign-in session", error);
    return;
  }
  if (data.session?.user) await showWorkspace(data.session.user);
}

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(undefined, {
  weekday: "long", month: "long", day: "numeric",
}).format(new Date()).toUpperCase();
initialize().catch((error) => reportError("Application startup failed", error));
