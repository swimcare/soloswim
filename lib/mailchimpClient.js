import crypto from "crypto";

/**
 * Mailchimp Marketing API helpers for the SwimCare audience.
 * Env: MAILCHIMP_API_KEY, MAILCHIMP_AUDIENCE_ID,
 * optional MAILCHIMP_SERVER_PREFIX (else taken from API key suffix),
 * optional MAILCHIMP_TAG (default SoloSwim),
 * optional MAILCHIMP_STATUS_IF_NEW (pending|subscribed, default pending).
 */
export function getMailchimpConfig() {
  const apiKey = String(process.env.MAILCHIMP_API_KEY || "").trim();
  const audienceId = String(process.env.MAILCHIMP_AUDIENCE_ID || "").trim();
  const serverPrefix = String(
    process.env.MAILCHIMP_SERVER_PREFIX || apiKey.split("-").pop() || ""
  ).trim();
  const tag = String(process.env.MAILCHIMP_TAG || "SoloSwim").trim();
  const statusIfNew = String(
    process.env.MAILCHIMP_STATUS_IF_NEW || "pending"
  )
    .trim()
    .toLowerCase();

  return {
    apiKey,
    audienceId,
    serverPrefix,
    tag,
    statusIfNew:
      statusIfNew === "subscribed" ? "subscribed" : "pending",
    configured: Boolean(apiKey && audienceId && serverPrefix),
  };
}

export function subscriberHash(email) {
  return crypto
    .createHash("md5")
    .update(String(email).toLowerCase().trim())
    .digest("hex");
}

async function mailchimpFetch(path, { method = "GET", body } = {}) {
  const { apiKey, serverPrefix } = getMailchimpConfig();
  const url = `https://${serverPrefix}.api.mailchimp.com/3.0${path}`;
  // Marketing API keys use HTTP Basic: username can be any string, password = API key.
  // (Bearer is for OAuth tokens, not the Dashboard API key.)
  const basicAuth = Buffer.from(`anystring:${apiKey}`).toString("base64");

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text };
  }

  return { ok: res.ok, status: res.status, data };
}

/**
 * Upsert subscriber on the SwimCare list and ensure the SoloSwim tag.
 */
export async function subscribeWithSoloSwimTag({ email, firstName }) {
  const config = getMailchimpConfig();
  if (!config.configured) {
    const err = new Error("Mailchimp is not configured");
    err.code = "NOT_CONFIGURED";
    throw err;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const hash = subscriberHash(normalizedEmail);
  const mergeFields = {};
  if (firstName) mergeFields.FNAME = String(firstName).trim();

  let member = await mailchimpFetch(
    `/lists/${config.audienceId}/members/${hash}`,
    {
      method: "PUT",
      body: {
        email_address: normalizedEmail,
        status_if_new: config.statusIfNew,
        ...(Object.keys(mergeFields).length
          ? { merge_fields: mergeFields }
          : {}),
      },
    }
  );

  if (!member.ok) {
    throw mailchimpError(
      "MEMBER_ERROR",
      member.status,
      member.data,
      "Mailchimp member error"
    );
  }

  const currentStatus = String(member.data?.status || "").toLowerCase();

  // Cleaned/archived contacts cannot be re-added via the API.
  if (currentStatus === "cleaned" || currentStatus === "archived") {
    const err = new Error(
      "Dit e-mailadres kan niet (opnieuw) worden ingeschreven."
    );
    err.code = "MEMBER_ERROR";
    err.status = 400;
    err.details = member.data;
    throw err;
  }

  // status_if_new is ignored for existing contacts. Re-trigger opt-in when they
  // previously unsubscribed so the signup actually lands in Mailchimp again.
  if (currentStatus === "unsubscribed") {
    member = await mailchimpFetch(
      `/lists/${config.audienceId}/members/${hash}`,
      {
        method: "PATCH",
        body: { status: config.statusIfNew },
      }
    );
    if (!member.ok) {
      throw mailchimpError(
        "MEMBER_ERROR",
        member.status,
        member.data,
        "Mailchimp resubscribe error"
      );
    }
  }

  const tags = await mailchimpFetch(
    `/lists/${config.audienceId}/members/${hash}/tags`,
    {
      method: "POST",
      body: {
        tags: [{ name: config.tag, status: "active" }],
      },
    }
  );

  if (!tags.ok) {
    throw mailchimpError(
      "TAG_ERROR",
      tags.status,
      tags.data,
      "Mailchimp tag error"
    );
  }

  return {
    status: member.data?.status || config.statusIfNew,
    tag: config.tag,
  };
}

function mailchimpError(code, status, data, fallback) {
  const err = new Error(data?.detail || data?.title || fallback);
  err.code = code;
  err.status = status;
  err.details = data;
  return err;
}
