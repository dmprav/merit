import { isLoopbackHostname } from "@merit/http";
import { SpanKind, SpanStatusCode, withSpan } from "@merit/telemetry";

type OutgoingEmail = { id: string; to: string; subject: string; html: string; text: string };

export type EmailSender = (message: OutgoingEmail) => Promise<void>;

type EmailProvider = "Mailpit" | "Resend";

type EmailFailure =
  | { kind: "configuration"; provider: EmailProvider; status?: number }
  | { kind: "network"; provider: EmailProvider }
  | { kind: "rejected"; provider: EmailProvider; status: number }
  | { kind: "rendering" };

export class EmailDeliveryError extends Error {
  readonly failure: EmailFailure;

  constructor(message: string, failure: EmailFailure) {
    super(message);
    this.failure = failure;
  }
}

const sendRequest = (provider: EmailProvider, url: string | URL, options: RequestInit) =>
  withSpan(
    "email.send",
    async (span) => {
      let response: Response;
      try {
        response = await fetch(url, {
          ...options,
          redirect: "error",
          // Shorter than the 10 s attempt of the delivery activity, so a request has ended
          // before Temporal retries the attempt and two never overlap.
          signal: AbortSignal.timeout(9000),
        });
      } catch {
        span.setStatus({ code: SpanStatusCode.ERROR, message: "EmailDeliveryNetworkError" });
        throw new EmailDeliveryError("Email delivery request failed.", {
          kind: "network",
          provider,
        });
      }

      // Delivery is decided by the response status even if discarding its body fails.
      await response.body?.cancel().catch(() => undefined);
      span.setAttribute("http.response.status_code", response.status);
      if (!response.ok) {
        const { status } = response;
        span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${status}` });
        const kind =
          provider === "Resend" && (status === 401 || status === 403)
            ? "configuration"
            : "rejected";
        throw new EmailDeliveryError("Email was not accepted by the sender.", {
          kind,
          provider,
          status,
        });
      }
    },
    {
      kind: SpanKind.CLIENT,
      attributes: { "email.provider": provider },
    },
  );

const createMailpitSender =
  (config: { url: string; from: string }): EmailSender =>
  async (message) => {
    const url = URL.parse(config.url);
    if (!url || url.protocol !== "http:" || !isLoopbackHostname(url.hostname)) {
      throw new EmailDeliveryError("Mailpit must use a local HTTP endpoint.", {
        kind: "configuration",
        provider: "Mailpit",
      });
    }
    if (!config.from) {
      throw new EmailDeliveryError("Email delivery is not configured.", {
        kind: "configuration",
        provider: "Mailpit",
      });
    }

    await sendRequest("Mailpit", new URL("/api/v1/send", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        From: { Email: config.from },
        To: [{ Email: message.to }],
        Subject: message.subject,
        Text: message.text,
        HTML: message.html,
      }),
    });
  };

const createResendSender =
  (config: { key: string; from: string }): EmailSender =>
  async (message) => {
    if (!config.key || !config.from) {
      throw new EmailDeliveryError("Email delivery is not configured.", {
        kind: "configuration",
        provider: "Resend",
      });
    }

    await sendRequest("Resend", "https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.key}`,
        "Idempotency-Key": message.id,
      },
      body: JSON.stringify({
        from: config.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });
  };

export const createEmailSender = ({
  from,
  resendKey,
  mailpitUrl,
}: {
  from: string;
  resendKey: string;
  mailpitUrl?: string;
}): EmailSender => {
  const send = mailpitUrl
    ? createMailpitSender({ from, url: mailpitUrl })
    : createResendSender({ from, key: resendKey });
  return (message) => send({ ...message, subject: message.subject.replace(/[\r\n]+/g, " ") });
};
