import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

async function sendPasswordLink(admin: SupabaseClient, userId: string, email: string) {
  const redirectTo = Deno.env.get("TIMESHEET_SITE_URL");
  let deliveryError: string | null = null;
  try {
    if (!redirectTo) throw new Error("Configure TIMESHEET_SITE_URL for this function.");
    const mailClient = createClient(url, anonKey, { auth });
    const { error } = await mailClient.auth.resetPasswordForEmail(email, { redirectTo });
    deliveryError = error?.message ?? null;
  } catch (error) {
    deliveryError = error instanceof Error ? error.message : "The email request failed.";
  }
  const delivery = deliveryError ? "Failed" : "Accepted";
  const { error } = await admin.from("profiles").update({
    activation_delivery: delivery, activation_error: deliveryError,
  }).eq("id", userId);
  return {
    user_id: userId, delivery, delivery_error: deliveryError,
    status_error: error ? "Could not save delivery status. Check the Auth email logs before retrying." : null,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const token = /^Bearer (\S+)$/i.exec(req.headers.get("Authorization") ?? "")?.[1];
  if (!token) return json({ error: "Sign in to continue." }, 401);
  const caller = createClient(url, anonKey, { auth, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: { user }, error: userError } = await caller.auth.getUser(token);
  if (userError || !user) return json({ error: "This session is invalid or expired. Ask your admin for a new link if needed." }, 401);
  const { data: profile } = await caller.from("profiles").select("role,active,activation_required").eq("id", user.id).single();
  if (!profile?.active) return json({ error: "This account is inactive or has not been provisioned." }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch { return json({ error: "Invalid request." }, 400); }
  const admin = createClient(url, serviceKey, { auth });

  try {
    if (body.action === "activate") {
      if (!profile.activation_required) return json({ error: "This account is already activated. Sign in with your password." }, 409);
      const password = typeof body.password === "string" ? body.password : "";
      if (password !== body.confirmation || password.length < 12 || new TextEncoder().encode(password).length > 72 ||
          !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9\s]/.test(password)) {
        return json({ error: "Enter matching passwords with at least 12 characters, uppercase and lowercase letters, a number and a symbol (maximum 72 bytes)." }, 400);
      }
      const { error } = await admin.auth.admin.updateUserById(user.id, { password });
      if (error) return json({ error: error.message }, 400);
      const { error: profileError } = await admin.from("profiles").update({ activation_required: false }).eq("id", user.id);
      if (profileError) return json({ error: "The password was saved, but activation could not finish. Retry or ask your admin for a new link." }, 500);
      return json({ ok: true });
    }

    if (profile.role !== "admin" || profile.activation_required) return json({ error: "Admin access required." }, 403);
    if (body.action === "create") {
      const email = String(body.email || "").trim().toLowerCase();
      const fullName = String(body.full_name || "").trim();
      const role = body.role === "admin" ? "admin" : "employee";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName || !body.category_id) {
        return json({ error: "Enter the employee name, official email and category." }, 400);
      }
      const { data, error } = await admin.auth.admin.createUser({
        email, email_confirm: true,
        password: `Aa1!${crypto.randomUUID()}`,
        app_metadata: { timesheet_setup: {
          full_name: fullName, role, category_id: body.category_id,
          team_id: body.team_id || null, shift_id: body.shift_id || null, actor_id: user.id,
        } },
      });
      if (error) return json({ error: error.message }, 400);
      return json(await sendPasswordLink(admin, data.user.id, email));
    }
    if (body.action === "send_link") {
      const { data, error } = await admin.from("profiles").select("id,email,active").eq("id", String(body.user_id || "")).single();
      if (error || !data?.active || !data.email) return json({ error: "Choose an active account with an email address." }, 400);
      return json(await sendPasswordLink(admin, data.id, data.email));
    }
    if (body.action === "set_password") {
      const { data, error } = await admin.from("profiles").select("id,active").eq("id", String(body.user_id || "")).single();
      if (error || !data?.active) return json({ error: "Choose an active account." }, 400);
      const password = `Aa1!${crypto.randomUUID()}`;
      const { error: authError } = await admin.auth.admin.updateUserById(data.id, { password });
      if (authError) return json({ error: authError.message }, 400);
      const { error: profileError } = await admin.from("profiles").update({ activation_required: true }).eq("id", data.id);
      if (profileError) return json({ error: "The password was set, but the account could not be marked for activation." }, 500);
      return json({ user_id: data.id, temporary_password: password });
    }
    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "The account operation failed." }, 500);
  }
});
