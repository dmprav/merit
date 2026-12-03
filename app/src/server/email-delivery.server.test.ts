import { assert, afterEach, expect, it, vi } from "vite-plus/test";

import { createEmailSender, EmailDeliveryError } from "./email-delivery.server";

const message = {
  id: "invitation-id",
  to: "recipient@example.test",
  subject: "A rendered\r\nsubject",
  text: "Rendered plain text",
  html: "<p>Rendered HTML</p>",
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("sends supplied HTML and plain text to Mailpit over HTTP", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  await createEmailSender({
    from: "invite@merit.local",
    resendKey: "test-only",
    mailpitUrl: "http://127.0.0.1:8025",
  })(message);
  const call = fetch.mock.calls[0];

  assert.isDefined(call);

  const [url, options] = call;

  assert.isDefined(options);

  assert(typeof options.body === "string");
  assert(url instanceof URL);

  expect(url.href).toBe("http://127.0.0.1:8025/api/v1/send");

  const body: unknown = JSON.parse(options.body);

  expect(body).toMatchObject({
    To: [{ Email: message.to }],
    Subject: "A rendered subject",
    Text: message.text,
    HTML: message.html,
  });
});

it.each([undefined, ""])(
  "sends through Resend with authentication and retry identity when the Mailpit URL is %s",
  async (mailpitUrl) => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json({ id: "accepted-message" }));
    vi.stubGlobal("fetch", fetch);
    await createEmailSender({ from: "invite@merit.example", resendKey: "test-only", mailpitUrl })(
      message,
    );

    expect(fetch).toHaveBeenCalledOnce();

    const call = fetch.mock.calls[0];

    assert.isDefined(call);

    const [url, options] = call;

    assert.isDefined(options);

    assert(typeof options.body === "string");

    expect(url).toBe("https://api.resend.com/emails");
    expect(options.method).toBe("POST");
    expect(new Headers(options.headers).get("Authorization")).toBe("Bearer test-only");
    expect(new Headers(options.headers).get("Content-Type")).toBe("application/json");
    expect(new Headers(options.headers).get("Idempotency-Key")).toBe(message.id);
    expect(JSON.parse(options.body)).toEqual({
      from: "invite@merit.example",
      to: [message.to],
      subject: "A rendered subject",
      text: message.text,
      html: message.html,
    });
  },
);

const senders = [
  {
    name: "Mailpit",
    send: createEmailSender({
      from: "invite@merit.local",
      resendKey: "",
      mailpitUrl: "http://127.0.0.1:8025",
    }),
  },
  {
    name: "Resend",
    send: createEmailSender({ from: "invite@merit.example", resendKey: "test-only" }),
  },
];

it.each(senders)("rejects redirects and discards response bodies for $name", async ({ send }) => {
  const accepted = new Response("accepted");
  const rejected = new Response("rejected", { status: 503 });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce(rejected);
  vi.stubGlobal("fetch", fetch);
  await send(message);
  await expect(send(message)).rejects.toThrow("Email was not accepted by the sender.");
  expect(fetch.mock.calls.map(([, options]) => options?.redirect)).toEqual(["error", "error"]);
  expect(accepted.bodyUsed).toBe(true);
  expect(rejected.bodyUsed).toBe(true);
});

it("preserves provider acceptance when discarding its response fails", async () => {
  const body = new ReadableStream({
    cancel() {
      throw new Error("Connection closed");
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
  await expect(senders[0]!.send(message)).resolves.toBeUndefined();
});

it.each(senders)(
  "describes $name rejection without exposing the response",
  async ({ name, send }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("private provider detail", { status: 503 })),
    );

    const error = await send(message).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect(error).toMatchObject({
      message: "Email was not accepted by the sender.",
      failure: { kind: "rejected", provider: name, status: 503 },
    });
    expect(error).not.toHaveProperty("cause");
  },
);

it.each(senders)(
  "describes $name network failure without exposing the raw error",
  async ({ name, send }) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private URL and credentials")));

    const error = await send(message).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(EmailDeliveryError);
    expect(error).toMatchObject({
      message: "Email delivery request failed.",
      failure: { kind: "network", provider: name },
    });
    expect(error).not.toHaveProperty("cause");
  },
);

it.each([
  [401, "configuration"],
  [403, "configuration"],
  [409, "rejected"],
  [429, "rejected"],
])("classifies a Resend HTTP %s response as %s", async (status, kind) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
  const send = createEmailSender({ from: "invite@merit.example", resendKey: "test-only" });

  await expect(send(message)).rejects.toMatchObject({
    failure: { kind, provider: "Resend", status },
  });
});

it.each([
  "https://example.com",
  "http://example.com",
  "https://localhost",
  "http://localhost.example.com",
  "invalid-url",
])("refuses the Mailpit target %s before making a request", async (url) => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);

  await expect(
    createEmailSender({ from: "invite@merit.local", resendKey: "test-only", mailpitUrl: url })(
      message,
    ),
  ).rejects.toMatchObject({
    message: "Mailpit must use a local HTTP endpoint.",
    failure: { kind: "configuration", provider: "Mailpit" },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  {
    name: "Mailpit",
    send: createEmailSender({ from: "", resendKey: "", mailpitUrl: "http://localhost:8025" }),
  },
  {
    name: "Resend",
    send: createEmailSender({ from: "invite@merit.example", resendKey: "" }),
  },
  {
    name: "Resend",
    send: createEmailSender({ from: "", resendKey: "test-only" }),
  },
])("checks missing $name configuration only when sending", async ({ name, send }) => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);

  await expect(send(message)).rejects.toMatchObject({
    message: "Email delivery is not configured.",
    failure: { kind: "configuration", provider: name },
  });
  expect(fetch).not.toHaveBeenCalled();
});
