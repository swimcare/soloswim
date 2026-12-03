import { subscribeWithSoloSwimTag } from "../../lib/mailchimpClient";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ status: "NOT OK", error: "Method not allowed" });
  }

  try {
    const body =
      typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

    // Honeypot — bots fill this; real users leave it empty
    if (body.website) {
      return res.status(200).json({ status: "OK" });
    }

    const email = String(body.email || "").trim();
    const name = String(body.name || "").trim();
    const consent = Boolean(body.consent);

    if (!email || !EMAIL_RE.test(email)) {
      return res.status(400).json({
        status: "NOT OK",
        error: "Geef een geldig e-mailadres op.",
      });
    }

    if (!consent) {
      return res.status(400).json({
        status: "NOT OK",
        error: "Bevestig dat je je wilt inschrijven op de mailinglijst.",
      });
    }

    const result = await subscribeWithSoloSwimTag({
      email,
      firstName: name,
    });

    return res.status(200).json({
      status: "OK",
      subscriptionStatus: result.status,
      outcome: result.outcome,
      alreadyOnList: result.alreadyOnList,
    });
  } catch (error) {
    console.error("Newsletter subscribe error:", {
      message: error?.message,
      code: error?.code,
      status: error?.status,
      details: error?.details,
    });

    if (error?.code === "NOT_CONFIGURED") {
      return res.status(503).json({
        status: "NOT OK",
        error: "Inschrijving is tijdelijk niet beschikbaar.",
      });
    }

    // Mailchimp rejects reserved/fake domains (example.com, …) and some
    // compliance-blocked addresses with HTTP 400 — surface that clearly.
    if (
      error?.code === "MEMBER_ERROR" &&
      (error?.status === 400 || error?.status === 404)
    ) {
      const detail = String(error?.message || "").toLowerCase();
      const invalidEmail =
        detail.includes("email") ||
        detail.includes("looks fake") ||
        detail.includes("invalid") ||
        detail.includes("domain") ||
        detail.includes("cleaned") ||
        detail.includes("cannot be");

      return res.status(400).json({
        status: "NOT OK",
        error: invalidEmail
          ? "Dit e-mailadres kan niet worden ingeschreven. Controleer of het klopt."
          : "Inschrijving mislukt. Probeer het later opnieuw.",
      });
    }

    return res.status(500).json({
      status: "NOT OK",
      error: "Inschrijving mislukt. Probeer het later opnieuw.",
    });
  }
}

export default handler;
