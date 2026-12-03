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
    .update(String(email).trim().toLowerCase())
    .digest("hex");
}

async function mailchimpFetch(path, { method = "GET", body } = {}) {
  const { apiKey, serverPrefix } = getMailchimpConfig();
  const url = `https://${serverPrefix}.api.mailchimp.com/3.0${path}`;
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

function memberRejected(userMessage, { status = 400, details = null, reason } = {}) {
  const err = new Error(userMessage);
  err.code = "MEMBER_REJECTED";
  err.status = status;
  err.userMessage = userMessage;
  err.reason = reason;
  err.details = details;
  return err;
}

function mailchimpError(code, status, data, fallback) {
  const err = new Error(data?.detail || data?.title || fallback);
  err.code = code;
  err.status = status;
  err.details = data;
  return err;
}

function classifyMemberFailure(data, status) {
  const title = String(data?.title || "");
  const detail = String(data?.detail || "");
  const blob = `${title} ${detail}`.toLowerCase();

  if (
    title === "Forgotten Email Not Subscribed" ||
    blob.includes("permanently deleted") ||
    blob.includes("cannot be re-imported")
  ) {
    return memberRejected(
      "Dit e-mailadres is permanent verwijderd uit Mailchimp en kan via deze site niet opnieuw worden toegevoegd. Schrijf opnieuw in via het officiële Mailchimp-inschrijfformulier, of herstel het contact in Mailchimp.",
      { status, details: data, reason: "forgotten" }
    );
  }

  if (blob.includes("cleaned") || blob.includes("bounced")) {
    return memberRejected(
      "Dit e-mailadres staat als 'cleaned' (hard bounce) in Mailchimp en kan via de API niet opnieuw worden ingeschreven. Herstel of verwijder het contact in Mailchimp, of gebruik een ander adres.",
      { status, details: data, reason: "cleaned" }
    );
  }

  if (
    blob.includes("looks fake") ||
    blob.includes("invalid") ||
    blob.includes("domain")
  ) {
    return memberRejected(
      "Dit e-mailadres kan niet worden ingeschreven. Controleer of het klopt.",
      { status, details: data, reason: "invalid_email" }
    );
  }

  return mailchimpError(
    "MEMBER_ERROR",
    status,
    data,
    "Mailchimp member error"
  );
}

/**
 * Upsert subscriber on the SwimCare list and ensure the SoloSwim tag.
 *
 * Outcomes:
 * - subscribed / pending: new contact
 * - already_subscribed / already_pending: already on the list
 * - resubscribed: was unsubscribed or archived; opt-in re-triggered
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
  const mergePayload = Object.keys(mergeFields).length
    ? { merge_fields: mergeFields }
    : {};

  const existing = await mailchimpFetch(
    `/lists/${config.audienceId}/members/${hash}`
  );
  const previousStatus = existing.ok
    ? String(existing.data?.status || "").toLowerCase()
    : null;

  // Hard bounces cannot be re-subscribed through the API.
  if (previousStatus === "cleaned") {
    throw memberRejected(
      "Dit e-mailadres staat als 'cleaned' (hard bounce) in Mailchimp en kan via deze site niet opnieuw worden ingeschreven. Herstel het contact in Mailchimp (Audience → zoek het adres) of gebruik een ander e-mailadres.",
      { details: existing.data, reason: "cleaned" }
    );
  }

  let member;
  let outcome;

  if (previousStatus === "archived" || previousStatus === "unsubscribed") {
    // Force a fresh opt-in; also unarchives archived contacts.
    member = await mailchimpFetch(
      `/lists/${config.audienceId}/members/${hash}`,
      {
        method: "PUT",
        body: {
          email_address: normalizedEmail,
          status: config.statusIfNew,
          ...mergePayload,
        },
      }
    );
    if (!member.ok) {
      throw classifyMemberFailure(member.data, member.status);
    }
    outcome = "resubscribed";
  } else {
    member = await mailchimpFetch(
      `/lists/${config.audienceId}/members/${hash}`,
      {
        method: "PUT",
        body: {
          email_address: normalizedEmail,
          status_if_new: config.statusIfNew,
          ...mergePayload,
        },
      }
    );
    if (!member.ok) {
      throw classifyMemberFailure(member.data, member.status);
    }

    const status = String(member.data?.status || "").toLowerCase();
    if (!previousStatus) {
      outcome =
        status === "pending" || config.statusIfNew === "pending"
          ? "pending"
          : "subscribed";
    } else if (previousStatus === "subscribed") {
      outcome = "already_subscribed";
    } else if (previousStatus === "pending") {
      outcome = "already_pending";
    } else {
      outcome = status === "pending" ? "pending" : "subscribed";
    }
  }

  const status = String(
    member.data?.status || config.statusIfNew
  ).toLowerCase();

  // Tagging is best-effort: the member upsert (and double opt-in mail) already
  // succeeded. Failing the whole request here made the form show an error even
  // though Mailchimp had already sent the confirmation email.
  let tagged = true;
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
    tagged = false;
    console.error("Mailchimp SoloSwim tag failed (subscribe kept):", {
      email: normalizedEmail,
      status: tags.status,
      details: tags.data,
    });
  }

  return {
    status,
    tag: config.tag,
    tagged,
    outcome,
    alreadyOnList: Boolean(previousStatus),
  };
}
